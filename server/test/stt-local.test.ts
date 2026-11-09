import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { describe, expect, it, vi } from 'vitest';
import { voiceRoutes } from '../src/routes/voice.js';
import { buildPrompt, looksLikeHallucination, type LocalStt, type WhisperResult } from '../src/stt/whisper.js';
import type { TaskRouter } from '../src/ai/router.js';
import { isUnclear, unclearReason } from '../../src/voice/unclear.js';
import { matchesPhrase } from '../../src/voice/phrases.js';

const ORIGIN = 'http://localhost:5173';

function wavBody(boundary: string, mime = 'audio/wav') {
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="speech.wav"\r\nContent-Type: ${mime}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return Buffer.concat([head, Buffer.alloc(3200, 1), tail]);
}

const result = (over: Partial<WhisperResult> = {}): WhisperResult => ({
  text: 'YouTube pe gaana chalao',
  language: 'hi',
  languageProb: 0.9,
  avgLogprob: -0.3,
  noSpeechProb: 0.01,
  confidence: 0.84,
  device: 'cuda',
  ms: 420,
  ...over,
});

async function makeApp({ local, busy = false, cloud = vi.fn(async () => ({ text: 'cloud text', provider: 'gemini' })) }: { local?: LocalStt; busy?: boolean; cloud?: ReturnType<typeof vi.fn> }) {
  const app = Fastify();
  await app.register(multipart);
  await app.register(voiceRoutes, {
    router: { transcribe: cloud } as unknown as TaskRouter,
    localStt: local,
    gpuBusy: () => busy,
    contactNames: () => ['Papa', 'Rahul Sharma'],
    allowedOrigins: [ORIGIN],
  });
  return { app, cloud };
}

const post = (app: Awaited<ReturnType<typeof makeApp>>['app'], query = 'engine=local&assistant=Jarvis&user=Akshay', headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url: `/api/stt?${query}`,
    headers: { host: '127.0.0.1:3001', origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=XB', ...headers },
    payload: wavBody('XB'),
  });

function fakeLocal(over: Partial<WhisperResult> = {}, ready = true) {
  const transcribe = vi.fn(async (_wav: Buffer, _o: { prompt: string; device: 'auto' | 'cpu' }) => result(over));
  const local: LocalStt = {
    status: () => ({ available: true, ready, loading: !ready, device: ready ? 'cuda' : null, model: 'small', error: null }),
    transcribe,
  };
  return { local, transcribe };
}

describe('local Whisper STT route', () => {
  it('transcribes on this PC and returns confidence + language (never the cloud)', async () => {
    const { local, transcribe } = fakeLocal();
    const { app, cloud } = await makeApp({ local });
    const res = await post(app);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ text: 'YouTube pe gaana chalao', provider: 'whisper-local', language: 'hi', confidence: 0.84, device: 'cuda' });
    expect(cloud).not.toHaveBeenCalled();
    const [, opts] = transcribe.mock.calls[0]!;
    expect(opts.device).toBe('auto');
    expect(opts.prompt).toContain('Jarvis');
    expect(opts.prompt).toContain('Akshay');
    expect(opts.prompt).toContain('Rahul Sharma'); // contact names spelled right; never numbers
    expect(opts.prompt).not.toMatch(/\d{5,}/);
  });

  it('uses the CPU model while Video Studio renders on the GPU', async () => {
    const { local, transcribe } = fakeLocal();
    const { app } = await makeApp({ local, busy: true });
    await post(app);
    expect(transcribe.mock.calls[0]![1].device).toBe('cpu');
  });

  it('engine=local answers 503 when Whisper is not ready (the browser then uses its own recognizer)', async () => {
    const { local } = fakeLocal({}, false);
    const { app, cloud } = await makeApp({ local });
    const res = await post(app);
    expect(res.statusCode).toBe(503);
    expect(cloud).not.toHaveBeenCalled();
  });

  it('drops Whisper hallucinations on noise', async () => {
    const { local } = fakeLocal({ text: 'Thank you for watching.', noSpeechProb: 0.7, avgLogprob: -1.2 });
    const { app } = await makeApp({ local });
    const body = (await post(app)).json();
    expect(body.text).toBe('');
    expect(body.dropped).toBe(true);
  });

  it('is reachable only from this computer', async () => {
    const { local } = fakeLocal();
    const { app } = await makeApp({ local });
    expect((await post(app, 'engine=local', { host: '192.168.1.5:3001' })).statusCode).toBe(403);
    expect((await post(app, 'engine=local', { origin: 'https://evil.example' })).statusCode).toBe(403);
    const status = await app.inject({ method: 'GET', url: '/api/stt/status', headers: { host: 'localhost:3001' } });
    expect(status.statusCode).toBe(200);
    expect(status.json().local).toMatchObject({ ready: true, device: 'cuda' });
    expect(JSON.stringify(status.json())).not.toMatch(/token/i);
  });

  it('falls back to the cloud router for engine=auto when Whisper is missing', async () => {
    const { app, cloud } = await makeApp({});
    const res = await post(app, 'engine=auto');
    expect(res.statusCode).toBe(200);
    expect(res.json().provider).toBe('gemini');
    expect(cloud).toHaveBeenCalledOnce();
  });
});

describe('whisper prompt + hallucination filter', () => {
  it('prompt carries the names and Hinglish hint', () => {
    const p = buildPrompt({ assistant: 'Friday', user: 'Akshay', contacts: ['Papa'] });
    expect(p).toMatch(/Friday/);
    expect(p).toMatch(/Jarvis/);
    expect(p).toMatch(/Hinglish/);
    expect(p).toMatch(/Spotify/);
    expect(buildPrompt({ assistant: '<script>' })).not.toMatch(/</);
  });

  it('flags noise, keeps real speech', () => {
    expect(looksLikeHallucination({ text: '', noSpeechProb: 0, avgLogprob: 0 })).toBe(true);
    expect(looksLikeHallucination({ text: 'Thank you.', noSpeechProb: 0.5, avgLogprob: -0.6 })).toBe(true);
    expect(looksLikeHallucination({ text: 'Thank you Jarvis', noSpeechProb: 0.05, avgLogprob: -0.3 })).toBe(false);
    expect(looksLikeHallucination({ text: 'light on karo', noSpeechProb: 0.02, avgLogprob: -0.4 })).toBe(false);
  });
});

describe('unclear voice turns (ask again instead of guessing)', () => {
  it('low confidence asks again', () => {
    expect(unclearReason('mausam kaisa hai aaj', 0.45)).toMatch(/low confidence/);
    expect(isUnclear('mausam kaisa hai aaj', 0.9)).toBe(false);
    expect(isUnclear('mausam kaisa hai aaj', 0)).toBe(false); // no confidence given: never blocks alone
  });

  it('1-2 stray words ask again, common short phrases do not', () => {
    expect(isUnclear('the', 0.9)).toBe(true);
    expect(isUnclear('uh so', 0)).toBe(true);
    expect(isUnclear('hmm', 0)).toBe(true);
    expect(isUnclear('banana phone', 0.65)).toBe(true);
    expect(isUnclear('thank you', 0.62)).toBe(false);
    expect(isUnclear('कैसे हो', 0.7)).toBe(false);
    expect(isUnclear('weather', 0.9)).toBe(false);
  });
});

describe('wake phrase greetings', () => {
  it('hey / hi / oi jarvis all wake', () => {
    for (const t of ['hey jarvis', 'hi jarvis', 'oi jarvis', 'oye jarvis', 'हे जार्विस']) expect(matchesPhrase(t, 'hey jarvis', { optionalGreeting: true })).toBe(true);
    expect(matchesPhrase('i told him about jarvis yesterday', 'hey jarvis', { optionalGreeting: true })).toBe(false);
  });
});
