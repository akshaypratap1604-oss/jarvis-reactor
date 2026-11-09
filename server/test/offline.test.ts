import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OllamaFallback, buildMessages, replyLanguage } from '../src/ai/providers/ollama.js';
import { TaskRouter, type OfflineChat } from '../src/ai/router.js';
import { isSmallTalk } from '../src/ai/language.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider } from '../src/ai/types.js';

// A tiny stand-in for Ollama: /api/tags lists models, /api/chat streams NDJSON.
let server: http.Server;
let models: string[] = ['test-model:1b'];
let lastBody: { model?: string; messages?: { role: string; content: string }[] } = {};
let url = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
      return;
    }
    if (req.url === '/api/chat') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        lastBody = JSON.parse(raw);
        res.setHeader('Content-Type', 'application/x-ndjson');
        for (const part of ['जी ', 'सर, ', 'ऑफलाइन हूँ।']) res.write(`${JSON.stringify({ message: { role: 'assistant', content: part }, done: false })}\n`);
        res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true })}\n`);
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const failingCloud = (): AiProvider =>
  ({
    id: 'gemini',
    label: 'Gemini',
    capabilities: ['chat'],
    modelFor: () => 'cloud-model',
    chat: () => Promise.reject(new AiError('NETWORK', 'offline')),
  }) as unknown as AiProvider;

const makeRouter = (opts: { cloud: boolean; modelNames?: string[] }) => {
  models = opts.modelNames ?? ['test-model:1b'];
  return new TaskRouter({
    providers: { gemini: failingCloud() },
    settings: () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) }),
    hasKey: () => opts.cloud,
    offline: new OllamaFallback(url),
  });
};

describe('offline chat fallback', () => {
  it('never answers from the local model when the cloud fails: the provider error is reported', async () => {
    const router = makeRouter({ cloud: true });
    const picks: string[] = [];
    await expect(router.chat('chat', [{ role: 'user', content: 'hello' }], { onPick: (id) => picks.push(id) })).rejects.toMatchObject({ code: 'NETWORK' });
    expect(picks).not.toContain('ollama');
  });

  it('with no cloud key the labelled mock reply is used, never the local model', async () => {
    const router = makeRouter({ cloud: false });
    const out = await router.chat('chat', [{ role: 'user', content: 'hi' }], {});
    expect(out.provider).toBe('mock');
  });

  it('keeps the cloud error when no local model is installed', async () => {
    const router = makeRouter({ cloud: true, modelNames: [] });
    await expect(router.chat('chat', [{ role: 'user', content: 'hi' }], {})).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('still returns the labeled mock reply with no key and no local model', async () => {
    const router = makeRouter({ cloud: false, modelNames: [] });
    const out = await router.chat('chat', [{ role: 'user', content: 'hi' }], {});
    expect(out.provider).toBe('mock');
  });

  it('is silent (null model) when Ollama is not running', async () => {
    const dead = new OllamaFallback('http://127.0.0.1:9');
    expect(await dead.model()).toBeNull();
  });
});

describe('offline reply language', () => {
  it('keeps English questions English and sends Hindi / Hinglish to Devanagari', () => {
    expect(replyLanguage('What is the capital of France?')).toBe('en');
    expect(replyLanguage('Tell me a short joke')).toBe('en');
    expect(replyLanguage('Paris ke baare mein ek line batao')).toBe('hi');
    expect(replyLanguage('mujhe samay batao')).toBe('hi');
    expect(replyLanguage('भारत की राजधानी क्या है?')).toBe('hi');
  });

  it('puts the language reminder on the last user turn only and keeps the examples first', () => {
    const msgs = buildMessages([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'Hi.' },
      { role: 'user', content: 'What is 2 plus 2?' },
    ]);
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].content).toBe('What is the capital of France?');
    const last = msgs[msgs.length - 1].content;
    expect(last.startsWith('What is 2 plus 2?')).toBe(true);
    expect(last).toContain('English only');
    expect(msgs[msgs.length - 3].content).toBe('hello'); // earlier user turn is untouched
  });
});

describe('fast lane (small talk -> warm local model)', () => {
  const cloud = (): AiProvider =>
    ({
      id: 'gemini',
      label: 'Gemini',
      capabilities: ['chat'],
      modelFor: () => 'cloud-model',
      chat: (_task: string, _turns: unknown, o: { onText?: (d: string) => void }) => {
        o.onText?.('Tokyo.');
        return Promise.resolve('Tokyo.');
      },
    }) as unknown as AiProvider;
  const local = (warm: boolean) => {
    const calls: string[] = [];
    const offline: OfflineChat = {
      model: async () => 'qwen-test',
      ready: async () => warm,
      ensureWarm: () => void calls.push('warm'),
      chat: async (_turns, o) => {
        calls.push('local');
        o.onText?.('जी सर।');
        return { text: 'जी सर।', model: 'qwen-test' };
      },
    };
    return { calls, offline };
  };
  const route = (offline: OfflineChat) =>
    new TaskRouter({
      providers: { gemini: cloud() },
      settings: () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) }),
      hasKey: () => true,
      offline,
    });

  it('recognises greetings and thanks, but not questions', () => {
    for (const t of ['hello jarvis', 'thank you', 'Hello Jarvis, kaise ho?', 'नमस्ते जार्विस', 'ok thanks', 'good morning sir']) expect(isSmallTalk(t)).toBe(true);
    for (const t of ['What is the capital of Japan?', 'hello jarvis india ki capital kya hai', 'thank you, ab chrome kholo', '']) expect(isSmallTalk(t)).toBe(false);
  });

  it('small talk also goes to the one cloud speaker (the local model is no longer a speaker)', async () => {
    const { calls, offline } = local(true);
    const out = await route(offline).chat('chat', [{ role: 'user', content: 'hello jarvis' }], {});
    expect(out.lane).toBe('cloud');
    expect(calls).not.toContain('local');
  });

  it('sends real questions to the cloud even when the local model is warm', async () => {
    const { calls, offline } = local(true);
    const out = await route(offline).chat('chat', [{ role: 'user', content: 'What is the capital of Japan?' }], {});
    expect(out.lane).toBe('cloud');
    expect(calls).not.toContain('local');
  });

  it('never waits for a cold local model: small talk goes to the cloud and the model starts loading', async () => {
    const { calls, offline } = local(false);
    const out = await route(offline).chat('chat', [{ role: 'user', content: 'thank you' }], {});
    expect(out.lane).toBe('cloud');
    expect(calls).toEqual(['warm']);
  });
});
