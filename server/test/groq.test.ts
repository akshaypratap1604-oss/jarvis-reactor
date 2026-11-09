import { afterEach, describe, expect, it, vi } from 'vitest';
import { GroqProvider } from '../src/ai/providers/groq.js';
import { TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider } from '../src/ai/types.js';

const sse = (parts: string[]) =>
  new Response(
    [
      ': GROQ PROCESSING\n\n',
      ...parts.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`),
      'data: [DONE]\n\n',
    ].join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );

afterEach(() => vi.unstubAllGlobals());

describe('Groq provider', () => {
  it('streams a chat reply and sends the key, model and system prompt', async () => {
    let seen: { url: string; auth: string; body: { model: string; stream: boolean; messages: { role: string }[] } } | null = null;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen = { url, auth: String((init.headers as Record<string, string>).Authorization), body: JSON.parse(String(init.body)) };
      return sse(['Hello', ' sir']);
    });
    const p = new GroqProvider(() => 'sk-or-test-key', 'test/model');
    const deltas: string[] = [];
    const text = await p.chat('chat', [{ role: 'user', content: 'hi' }], { onText: (d) => deltas.push(d) });
    expect(text).toBe('Hello sir');
    expect(deltas).toEqual(['Hello', ' sir']);
    expect(seen!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(seen!.auth).toBe('Bearer sk-or-test-key');
    expect(seen!.body).toMatchObject({ model: 'test/model', stream: true });
    expect(seen!.body.messages[0]!.role).toBe('system');
  });

  it('reports a missing key, a rejected key and a rate limit with the uniform codes', async () => {
    await expect(new GroqProvider(() => undefined, 'm').chat('chat', [], {})).rejects.toMatchObject({ code: 'MISSING_KEY' });
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    await expect(new GroqProvider(() => 'k'.repeat(10), 'm').chat('chat', [], {})).rejects.toMatchObject({ code: 'INVALID_KEY' });
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 429 }));
    await expect(new GroqProvider(() => 'k'.repeat(10), 'm').chat('chat', [], {})).rejects.toMatchObject({ code: 'RATE_LIMIT' });
  });

  it('testConnection checks the key endpoint', async () => {
    vi.stubGlobal('fetch', async (url: string) => (url.endsWith('/models') ? new Response('{}') : new Response('', { status: 404 })));
    await expect(new GroqProvider(() => 'k'.repeat(10), 'm').testConnection()).resolves.toBeUndefined();
  });
});

describe('router: Groq backs up Gemini', () => {
  const failing = { id: 'gemini', label: 'Gemini', capabilities: ['chat'], modelFor: () => 'g', chat: () => Promise.reject(new AiError('RATE_LIMIT', 'limit')) } as unknown as AiProvider;
  const working = { id: 'groq', label: 'Groq', capabilities: ['chat'], modelFor: () => 'or-model', chat: async (_t: unknown, _h: unknown, o: { onText?: (d: string) => void }) => { o.onText?.('ok'); return 'ok'; } } as unknown as AiProvider;
  const settings = () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) });

  it('answers from Groq when Gemini fails', async () => {
    const router = new TaskRouter({ providers: { gemini: failing, groq: working }, settings, hasKey: () => true });
    const out = await router.chat('chat', [{ role: 'user', content: 'hi' }], {});
    expect(out).toMatchObject({ provider: 'groq', text: 'ok' });
  });

  it('is not used without a key', async () => {
    const router = new TaskRouter({ providers: { gemini: failing, groq: working }, settings, hasKey: (id) => id === 'gemini' });
    await expect(router.chat('chat', [{ role: 'user', content: 'hi' }], {})).rejects.toMatchObject({ code: 'RATE_LIMIT' });
  });
});
