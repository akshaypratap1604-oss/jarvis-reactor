import { describe, expect, it } from 'vitest';
import { TaskRouter, type OfflineChat } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { UsageStore } from '../src/ai/usage.js';
import type { AiProvider, ChatRequestOptions } from '../src/ai/types.js';
import { routerCommand } from '../src/telegram/routerCommands.js';
import { parseRemoteMessage, permissionsFor } from '../src/telegram/remote.js';

const fake = (id: string) => {
  const calls = { n: 0 };
  const provider = {
    id,
    label: id,
    capabilities: ['chat'],
    modelFor: () => `${id}-model`,
    chat: (_t: string, _turns: unknown, o: ChatRequestOptions) => {
      calls.n++;
      o.onText?.(`from ${id}`);
      return Promise.resolve(`from ${id}`);
    },
  } as unknown as AiProvider;
  return { provider, calls };
};

const local: OfflineChat = {
  model: async () => 'gemma3:4b',
  chat: async (_t, o) => {
    o.onText?.('from ollama');
    return { text: 'from ollama', model: 'gemma3:4b' };
  },
};

function setup(withClaude = true) {
  const claude = fake('anthropic');
  const gemini = fake('gemini');
  const groq = fake('groq');
  const usage = new UsageStore(null);
  const providers: Record<string, AiProvider> = { gemini: gemini.provider, groq: groq.provider };
  if (withClaude) providers.anthropic = claude.provider;
  const router = new TaskRouter({
    providers: providers as never,
    settings: () => ({ updatedAt: '', chatAuto: true, routing: { ...structuredClone(DEFAULT_ROUTING), chat: { primary: 'gemini', fallbacks: [] }, reasoning: { primary: 'gemini', fallbacks: [] } } }),
    hasKey: () => true,
    offline: local,
    hedgeMs: 50,
    usage,
  });
  const deps = { router, usage, localModel: async () => 'gemma3:4b' as string | null };
  return { router, usage, deps, claude, gemini, groq };
}

describe('parsing + permissions', () => {
  it('parses the four commands', () => {
    expect(parseRemoteMessage('/model top')).toEqual({ kind: 'router', cmd: 'model', arg: 'top' });
    expect(parseRemoteMessage('/why')).toEqual({ kind: 'router', cmd: 'why', arg: '' });
    expect(parseRemoteMessage('/models')).toMatchObject({ kind: 'router', cmd: 'models' });
    expect(parseRemoteMessage('/usage')).toMatchObject({ kind: 'router', cmd: 'usage' });
  });
  it('needs the agents-view permission', () => {
    expect(permissionsFor({ kind: 'router', cmd: 'why', arg: '' })).toEqual(['agents-view']);
  });
});

describe('/model modes steer the router', () => {
  it('defaults to auto and rejects an unknown mode', async () => {
    const { deps, router } = setup();
    expect(await routerCommand(deps, 'model', '')).toContain('Abhi mode: auto');
    expect(await routerCommand(deps, 'model', 'turbo')).toContain('mode nahi hai');
    expect(router.getMode()).toBe('auto');
  });

  it('top uses Claude, strong never does, fast always picks the chat task', async () => {
    const { deps, router, claude } = setup();
    await routerCommand(deps, 'model', 'top');
    expect(router.taskForChat('hi')).toBe('chat'); // everyday messages stay with the fast chat speaker
    expect(router.taskForChat('explain recursion with an example')).toBe('reasoning');
    expect((await router.chat('reasoning', [{ role: 'user', content: 'explain recursion' }], {})).provider).toBe('anthropic');

    await routerCommand(deps, 'model', 'strong');
    const out = await router.chat('reasoning', [{ role: 'user', content: 'explain recursion' }], {});
    expect(out.provider).not.toBe('anthropic');
    expect(claude.calls.n).toBe(1);

    await routerCommand(deps, 'model', 'fast');
    expect(router.taskForChat('explain recursion in detail please with examples')).toBe('chat');
  });

  it('local mode never hands the reply to the laptop model (it only tags intents)', async () => {
    const { deps, router } = setup();
    await routerCommand(deps, 'model', 'local');
    const out = await router.chat('chat', [{ role: 'user', content: 'India ki capital kya hai' }], {});
    expect(out.provider).not.toBe('ollama');
  });

  it('warns that top falls back to strong without a Claude key', async () => {
    const { deps } = setup(false);
    expect(await routerCommand(deps, 'model', 'top')).toContain('Claude abhi connected nahi');
  });
});

describe('/why, /models, /usage', () => {
  it('/why explains the last reply, including privacy skips', async () => {
    const { deps, router } = setup();
    expect(await routerCommand(deps, 'why', '')).toContain('Abhi tak koi jawab nahi');
    await router.chat('chat', [{ role: 'user', content: 'mera password hunter2 hai' }], {});
    const why = await routerCommand(deps, 'why', '');
    expect(why).toContain('private');
    expect(why).toContain('Skip (private): gemini');
  });

  it('/models shows the chains and the Claude state', async () => {
    const { deps } = setup();
    const text = await routerCommand(deps, 'models', '');
    expect(text).toContain('Local: ✅ gemma3:4b');
    expect(text).toContain('Reasoning order: anthropic');
    expect(text).toContain('Claude: ✅ connected');
    expect(await routerCommand(setup(false).deps, 'models', '')).toContain('Claude: ❌ not connected');
  });

  it('/usage lists calls and the Claude cost against its cap', async () => {
    const { deps, router } = setup();
    await router.chat('reasoning', [{ role: 'user', content: 'explain recursion' }], {});
    const text = await routerCommand(deps, 'usage', '');
    expect(text).toContain('anthropic: 1 calls');
    expect(text).toMatch(/of \$5\.00/);
  });
});

describe('router dashboard route', () => {
  it('returns the state, switches the mode and keeps recent decisions', async () => {
    const Fastify = (await import('fastify')).default;
    const { routerRoutes } = await import('../src/routes/router.js');
    const { router, usage } = setup();
    const app = Fastify();
    const { KillSwitch } = await import('../src/killswitch.js');
    const killSwitch = new KillSwitch(null);
    await app.register(routerRoutes, { router, usage, killSwitch, localModel: async () => 'gemma3:4b', allowedOrigins: [] });
    await router.chat('reasoning', [{ role: 'user', content: 'explain recursion' }], {});

    const first = (await app.inject({ method: 'GET', url: '/api/router' })).json();
    expect(first.mode).toBe('auto');
    expect(first.local).toBe('gemma3:4b');
    expect(first.claude).toBe('connected');
    expect(first.recent[0]).toMatchObject({ provider: 'anthropic', task: 'reasoning' });

    const res = await app.inject({ method: 'PUT', url: '/api/router/mode', payload: { mode: 'local' } });
    expect(res.json().mode).toBe('local');
    expect(router.getMode()).toBe('local');

    const stop = await app.inject({ method: 'PUT', url: '/api/router/stop', payload: { engaged: true } });
    expect(stop.json().stopped.engaged).toBe(true);
    expect(killSwitch.isEngaged()).toBe(true);
    await app.close();
  });
});
