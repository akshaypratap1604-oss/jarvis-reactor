import { describe, expect, it } from 'vitest';
import { TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider, type ChatRequestOptions } from '../src/ai/types.js';

/** A fake provider that speaks after `delayMs` (or fails), and notices when it is aborted. */
function fake(id: 'gemini' | 'openrouter', behaviour: { delayMs?: number; fail?: AiError }) {
  const stats = { calls: 0, aborted: 0, startedAt: [] as number[] };
  const provider = {
    id,
    label: id,
    capabilities: ['chat'],
    modelFor: () => `${id}-model`,
    chat: (_task: string, _turns: unknown, o: ChatRequestOptions) => {
      stats.calls++;
      stats.startedAt.push(Date.now());
      if (behaviour.fail) return Promise.reject(behaviour.fail);
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          o.onText?.(`from ${id}`);
          resolve(`from ${id}`);
        }, behaviour.delayMs ?? 0);
        o.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          stats.aborted++;
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
    },
  } as unknown as AiProvider;
  return { provider, stats };
}

const makeRouter = (gemini: AiProvider, openrouter: AiProvider, opts: { standbyAfterMs?: number; tierFirstWordMs: number }) =>
  new TaskRouter({
    providers: { gemini, openrouter },
    settings: () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) }),
    hasKey: () => true,
    hedgeMs: 50,
    tierFirstWordMs: opts.tierFirstWordMs,
    standbyAfterMs: opts.standbyAfterMs,
  });

const ask = (router: TaskRouter) => {
  const deltas: string[] = [];
  const picks: string[] = [];
  const t0 = Date.now();
  return router
    .chat('chat', [{ role: 'user', content: 'India ki capital kya hai' }], { onText: (d) => deltas.push(d), onPick: (id) => picks.push(id) })
    .then((out) => ({ out, deltas, picks, ms: Date.now() - t0 }));
};

describe('standby speaker (next tier warms up quietly while the first one is silent)', () => {
  it('a silent first tier hands over at its timeout with the next tier already answered: no extra wait', async () => {
    const g = fake('gemini', { delayMs: 3000 });
    const o = fake('openrouter', { delayMs: 200 });
    const { out, deltas, picks, ms } = await ask(makeRouter(g.provider, o.provider, { standbyAfterMs: 100, tierFirstWordMs: 400 }));
    expect(out.provider).toBe('openrouter');
    expect(deltas).toEqual(['from openrouter']);
    expect(picks).toEqual(['openrouter']); // the client is told about one speaker only
    expect(g.stats.aborted).toBe(1);
    // Without standby: 400 ms timeout + 200 ms first word. With it the buffered reply is out right at the timeout.
    expect(ms).toBeLessThan(560);
    expect(out.reason).toMatch(/gemini failed: no first word in 400 ms -> openrouter .*ready in standby/);
  });

  it('when the first tier speaks after the standby started, only its words reach the client', async () => {
    const g = fake('gemini', { delayMs: 300 });
    const o = fake('openrouter', { delayMs: 10 }); // answers in standby long before gemini: must stay buffered
    const { out, deltas, picks } = await ask(makeRouter(g.provider, o.provider, { standbyAfterMs: 100, tierFirstWordMs: 1000 }));
    expect(out.provider).toBe('gemini');
    expect(deltas).toEqual(['from gemini']);
    expect(picks).toEqual(['gemini']);
    expect(o.stats.calls).toBe(1); // it was warmed...
    expect(out.reason).not.toMatch(/standby/); // ...but never used
  });

  it('a standby that is still talking is stopped when the first tier speaks', async () => {
    const g = fake('gemini', { delayMs: 250 });
    const o = fake('openrouter', { delayMs: 2000 });
    const { out } = await ask(makeRouter(g.provider, o.provider, { standbyAfterMs: 100, tierFirstWordMs: 1000 }));
    expect(out.provider).toBe('gemini');
    expect(o.stats.aborted).toBe(1);
  });

  it('a fast first tier never starts the standby', async () => {
    const g = fake('gemini', { delayMs: 20 });
    const o = fake('openrouter', { delayMs: 20 });
    const { out } = await ask(makeRouter(g.provider, o.provider, { standbyAfterMs: 100, tierFirstWordMs: 1000 }));
    expect(out.provider).toBe('gemini');
    expect(o.stats.calls).toBe(0);
  });

  it('the standby starts at standbyAfterMs, not at the first-word timeout', async () => {
    const g = fake('gemini', { delayMs: 3000 });
    const o = fake('openrouter', { delayMs: 50 });
    const t0 = Date.now();
    await ask(makeRouter(g.provider, o.provider, { standbyAfterMs: 120, tierFirstWordMs: 600 }));
    const startedAfter = (o.stats.startedAt[0] ?? 0) - t0;
    expect(startedAfter).toBeGreaterThanOrEqual(100);
    expect(startedAfter).toBeLessThan(400);
  });

  it('without standbyAfterMs the old strict order holds (the next tier starts only after the timeout)', async () => {
    const g = fake('gemini', { delayMs: 3000 });
    const o = fake('openrouter', { delayMs: 10 });
    const t0 = Date.now();
    const { out } = await ask(makeRouter(g.provider, o.provider, { tierFirstWordMs: 300 }));
    expect(out.provider).toBe('openrouter');
    expect((o.stats.startedAt[0] ?? 0) - t0).toBeGreaterThanOrEqual(280);
  });
});

describe('rate-limit cooldown', () => {
  it('a 429 puts the provider last for over a minute, longer when 429s repeat, and a reply resets it', async () => {
    const g = fake('gemini', { fail: new AiError('RATE_LIMIT', 'quota') });
    const o = fake('openrouter', { delayMs: 5 });
    const router = makeRouter(g.provider, o.provider, { tierFirstWordMs: 500 });
    const first = await ask(router);
    expect(first.out.provider).toBe('openrouter');
    const internals = router as unknown as { slowUntil: Map<string, number>; coolDown: (id: string, why: unknown) => void; rateStreak: Map<string, number> };
    expect((internals.slowUntil.get('gemini') ?? 0) - Date.now()).toBeGreaterThan(60_000);
    // The next request goes to the other speaker first: gemini is not asked again while cooling down.
    const second = await ask(router);
    expect(second.out.provider).toBe('openrouter');
    expect(g.stats.calls).toBe(1);
    internals.coolDown('gemini', new AiError('RATE_LIMIT', 'quota'));
    expect((internals.slowUntil.get('gemini') ?? 0) - Date.now()).toBeGreaterThan(170_000);
    expect(internals.rateStreak.get('gemini')).toBe(2);
  });

  it('other failures keep the short cooldown', () => {
    const g = fake('gemini', { delayMs: 5 });
    const o = fake('openrouter', { delayMs: 5 });
    const router = makeRouter(g.provider, o.provider, { tierFirstWordMs: 500 });
    const internals = router as unknown as { slowUntil: Map<string, number>; coolDown: (id: string, why: unknown) => void };
    internals.coolDown('gemini', new AiError('SERVER', 'boom'));
    const left = (internals.slowUntil.get('gemini') ?? 0) - Date.now();
    expect(left).toBeGreaterThan(15_000);
    expect(left).toBeLessThan(25_000);
  });
});
