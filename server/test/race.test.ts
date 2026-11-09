import { describe, expect, it } from 'vitest';
import { TaskRouter, type OfflineChat } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider, type ChatRequestOptions } from '../src/ai/types.js';

/** A fake provider that speaks after `delayMs` (or fails), and notices when it is aborted. */
function fake(id: 'gemini' | 'openrouter', behaviour: { delayMs?: number; fail?: AiError }) {
  const stats = { calls: 0, aborted: 0, order: [] as string[] };
  const provider = {
    id,
    label: id,
    capabilities: ['chat'],
    modelFor: () => `${id}-model`,
    chat: (_task: string, _turns: unknown, o: ChatRequestOptions) => {
      stats.calls++;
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

const localModel = (delayMs: number): OfflineChat => ({
  model: async () => 'local-model',
  chat: (_turns, o) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        o.onText?.('from ollama');
        resolve({ text: 'from ollama', model: 'local-model' });
      }, delayMs);
      o.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }),
});

const makeRouter = (gemini: AiProvider, openrouter: AiProvider, offline?: OfflineChat, hedgeMs = 100, tierFirstWordMs = 300) =>
  new TaskRouter({
    providers: { gemini, openrouter },
    settings: () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) }),
    hasKey: () => true,
    offline,
    hedgeMs,
    tierFirstWordMs,
  });

const ask = (router: TaskRouter, content = 'India ki capital kya hai') => {
  const deltas: string[] = [];
  const t0 = Date.now();
  return router
    .chat('chat', [{ role: 'user', content }], { onText: (d) => deltas.push(d) })
    .then((out) => ({ out, deltas, ms: Date.now() - t0 }));
};

describe('one speaker: tiers in priority order, never raced against each other', () => {
  it('a fast first provider answers alone: the backup is never started (no extra cost)', async () => {
    const g = fake('gemini', { delayMs: 20 });
    const o = fake('openrouter', { delayMs: 20 });
    const { out } = await ask(makeRouter(g.provider, o.provider, undefined, 300));
    expect(out.provider).toBe('gemini');
    expect(o.stats.calls).toBe(0);
  });

  it('a slower speaker still answers when it speaks within the tier time: the next tier is never started', async () => {
    const g = fake('gemini', { delayMs: 200 });
    const o = fake('openrouter', { delayMs: 5 });
    const { out, deltas } = await ask(makeRouter(g.provider, o.provider, undefined, 50, 1000));
    expect(out).toMatchObject({ provider: 'gemini', lane: 'cloud' });
    expect(deltas).toEqual(['from gemini']);
    expect(o.stats.calls).toBe(0); // a faster provider of another tier never jumps in
    expect(out.reason).toMatch(/gemini \(speaker tier 1/);
  });

  it('a silent speaker is given up after the tier time: the next tier answers and the reason is logged', async () => {
    const g = fake('gemini', { delayMs: 2000 });
    const o = fake('openrouter', { delayMs: 30 });
    const { out, deltas, ms } = await ask(makeRouter(g.provider, o.provider, undefined, 50, 300));
    expect(out).toMatchObject({ provider: 'openrouter', lane: 'cloud' });
    expect(deltas).toEqual(['from openrouter']); // only the answering speaker's words reach the client
    expect(g.stats.aborted).toBe(1);
    expect(ms).toBeLessThan(1000);
    expect(out.reason).toMatch(/gemini failed: no first word in 300 ms -> openrouter/);
  });

  it('a failing first provider starts the next one at once, without the hedge wait', async () => {
    const g = fake('gemini', { fail: new AiError('INVALID_KEY', 'bad key') });
    const o = fake('openrouter', { delayMs: 10 });
    const { out, ms } = await ask(makeRouter(g.provider, o.provider, undefined, 5000));
    expect(out.provider).toBe('openrouter');
    expect(ms).toBeLessThan(1000);
  });

  it('starts a provider that just failed last on the next request', async () => {
    const order: string[] = [];
    const g = fake('gemini', { fail: new AiError('RATE_LIMIT', 'limit') });
    const o = fake('openrouter', { delayMs: 10 });
    const spy = (p: AiProvider, id: string) => ({ ...p, chat: (...args: Parameters<AiProvider['chat']>) => (order.push(id), p.chat(...args)) }) as AiProvider;
    const router = makeRouter(spy(g.provider, 'gemini'), spy(o.provider, 'openrouter'), undefined, 5000);
    await ask(router);
    order.length = 0;
    const { out } = await ask(router);
    expect(out.provider).toBe('openrouter');
    expect(order[0]).toBe('openrouter'); // gemini goes to the back of the line for a while
  });

  it('when every cloud speaker is silent, even an English question never gets the local model', async () => {
    const g = fake('gemini', { delayMs: 3000 });
    const o = fake('openrouter', { delayMs: 3000 });
    let localCalls = 0;
    const counted: OfflineChat = { ...localModel(5), chat: (t, o2) => (localCalls++, localModel(5).chat(t, o2)) };
    const { out, ms } = await ask(makeRouter(g.provider, o.provider, counted, 50, 200), 'What is the capital of India?');
    expect(out.provider).toBe('offline');
    expect(out.text).toMatch(/cannot reach any AI/);
    expect(localCalls).toBe(0);
    expect(ms).toBeLessThan(1500);
  });

  it('one slow reply does not change the speaker for the next request (consistency); two in a row do', async () => {
    let slow = true;
    const order: string[] = [];
    const g = { ...fake('gemini', {}).provider, chat: (_t: string, _turns: unknown, o: ChatRequestOptions) => (order.push('gemini'), new Promise<string>((resolve, reject) => { const ms = slow ? 2000 : 5; const timer = setTimeout(() => (o.onText?.('from gemini'), resolve('from gemini')), ms); o.signal?.addEventListener('abort', () => (clearTimeout(timer), reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))); })) } as AiProvider;
    const o = fake('openrouter', { delayMs: 5 });
    const router = makeRouter(g, o.provider, undefined, 50, 150);
    expect((await ask(router)).out.provider).toBe('openrouter'); // gemini slow once
    slow = false;
    order.length = 0;
    expect((await ask(router)).out.provider).toBe('gemini'); // tried first again at once
    slow = true;
    await ask(router); // slow again
    await ask(router); // ... and again: now it cools down
    order.length = 0;
    slow = false;
    expect((await ask(router)).out.provider).toBe('openrouter');
  });

  it('a Hindi question never gets a local-model answer: an honest offline line instead', async () => {
    const g = fake('gemini', { delayMs: 3000 });
    const o = fake('openrouter', { delayMs: 3000 });
    let localCalls = 0;
    const counted: OfflineChat = { ...localModel(5), chat: (t, o2) => (localCalls++, localModel(5).chat(t, o2)) };
    const { out, deltas } = await ask(makeRouter(g.provider, o.provider, counted, 50, 150));
    expect(out.provider).toBe('offline');
    expect(deltas.join('')).toMatch(/[\u0900-\u097F]/);
    expect(localCalls).toBe(0);
  });

  it('prewarm() opens every cloud connection and the local model, at most once every few seconds', async () => {
    let warmed = 0;
    let localWarm = 0;
    const g = fake('gemini', { delayMs: 10 });
    const o = fake('openrouter', { delayMs: 10 });
    const withWarm = (p: AiProvider) => ({ ...p, warm: async () => void warmed++ }) as AiProvider;
    const router = new TaskRouter({
      providers: { gemini: withWarm(g.provider), openrouter: withWarm(o.provider) },
      settings: () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) }),
      hasKey: () => true,
      offline: { ...localModel(10), ensureWarm: () => void localWarm++ },
    });
    router.prewarm();
    router.prewarm(); // throttled
    await new Promise((r) => setTimeout(r, 10));
    expect(warmed).toBe(2);
    expect(localWarm).toBe(1);
    expect(g.stats.calls + o.stats.calls).toBe(0); // warming never sends a chat request (no tokens, no cost)
  });

  it('stops every racer at once when the user interrupts (client abort)', async () => {
    const g = fake('gemini', { delayMs: 3000 });
    const o = fake('openrouter', { delayMs: 3000 });
    const router = makeRouter(g.provider, o.provider);
    const ac = new AbortController();
    const pending = router.chat('chat', [{ role: 'user', content: 'India ki capital kya hai' }], { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 150)); // the first speaker is talking now
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(g.stats.aborted).toBe(1);
    expect(o.stats.calls).toBe(0); // the next tier is never started after the user left
  });

  it('reports the first provider error when nobody can answer', async () => {
    const g = fake('gemini', { fail: new AiError('RATE_LIMIT', 'limit') });
    const o = fake('openrouter', { fail: new AiError('NETWORK', 'down') });
    await expect(ask(makeRouter(g.provider, o.provider))).rejects.toMatchObject({ code: 'RATE_LIMIT' });
  });

  it('moves to Tier 2 at firstWordMs even if Tier 1 hangs and ignores abort', async () => {
    const hungGemini: AiProvider = {
      id: 'gemini',
      label: 'gemini',
      capabilities: ['chat', 'reasoning'],
      hasKey: () => true,
      modelFor: () => 'gemini-model',
      chat: () => new Promise<string>(() => {}), // never settles, ignores signal
      stt: async () => '',
      tts: async () => ({ audio: Buffer.alloc(0), mime: 'audio/wav' }),
      image: async () => ({ image: Buffer.alloc(0), mime: 'image/png' }),
      testConnection: async () => {},
    };
    const o = fake('openrouter', { delayMs: 10, text: 'दिल्ली' });
    const t0 = Date.now();
    const { out } = await ask(makeRouter(hungGemini, o.provider, undefined, 40, 80));
    expect(out.provider).toBe('openrouter');
    expect(Date.now() - t0).toBeLessThan(400);
  });
});

describe('screen questions (an image with the message)', () => {
  it('go to Gemini only, with no race even when Gemini is slow', async () => {
    const g = fake('gemini', { delayMs: 250 });
    const o = fake('openrouter', { delayMs: 0 });
    const router = makeRouter(g.provider, o.provider, localModel(0), 50);
    const out = await router.chat('chat', [{ role: 'user', content: "what's on my screen?" }], { image: { mimeType: 'image/jpeg', data: 'AAAA' } });
    expect(out.provider).toBe('gemini');
    expect(o.stats.calls).toBe(0);
  });
});
