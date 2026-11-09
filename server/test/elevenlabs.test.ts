import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElevenLabsProvider } from '../src/ai/providers/elevenlabs.js';
import { TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider } from '../src/ai/types.js';

afterEach(() => vi.unstubAllGlobals());

describe('ElevenLabs provider', () => {
  it('speaks with the fixed voice and returns mp3 audio', async () => {
    let seen: { url: string; key: string; body: { text: string; model_id: string } } | null = null;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen = { url, key: String((init.headers as Record<string, string>)['xi-api-key']), body: JSON.parse(String(init.body)) };
      return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'Content-Type': 'audio/mpeg' } });
    });
    const p = new ElevenLabsProvider(() => 'xi-test-key', 'VOICE123', 'eleven_flash_v2_5');
    const out = await p.tts('voice_tts', 'नमस्ते सर');
    expect(out).toMatchObject({ mime: 'audio/mpeg', voice: 'VOICE123', model: 'eleven_flash_v2_5' });
    expect(out.audio.length).toBe(4);
    expect(seen!.url).toContain('/text-to-speech/VOICE123');
    expect(seen!.key).toBe('xi-test-key');
    expect(seen!.body).toMatchObject({ text: 'नमस्ते सर', model_id: 'eleven_flash_v2_5' });
  });

  it('maps errors to the uniform codes', async () => {
    await expect(new ElevenLabsProvider(() => undefined).tts('voice_tts', 'x')).rejects.toMatchObject({ code: 'MISSING_KEY' });
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    await expect(new ElevenLabsProvider(() => 'k'.repeat(10)).tts('voice_tts', 'x')).rejects.toMatchObject({ code: 'INVALID_KEY' });
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 429 }));
    await expect(new ElevenLabsProvider(() => 'k'.repeat(10)).tts('voice_tts', 'x')).rejects.toMatchObject({ code: 'RATE_LIMIT' });
  });
});

describe('router: ElevenLabs is the first voice, Gemini the backup', () => {
  const settings = () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) });
  const gem = { id: 'gemini', label: 'Gemini', capabilities: ['tts'], modelFor: () => 'g', tts: async () => ({ audio: Buffer.from('g'), mime: 'audio/wav' }) } as unknown as AiProvider;
  const el = (fail: boolean) =>
    ({ id: 'elevenlabs', label: 'ElevenLabs', capabilities: ['tts'], modelFor: () => 'e', tts: async () => { if (fail) throw new AiError('RATE_LIMIT', 'quota'); return { audio: Buffer.from('e'), mime: 'audio/mpeg' }; } }) as unknown as AiProvider;

  it('uses ElevenLabs when it has a key', async () => {
    const r = new TaskRouter({ providers: { gemini: gem, elevenlabs: el(false) } as never, settings, hasKey: () => true });
    expect(await r.synthesize('hi')).toMatchObject({ provider: 'elevenlabs' });
  });

  it('falls back to Gemini when ElevenLabs fails, and skips it without a key', async () => {
    const failing = new TaskRouter({ providers: { gemini: gem, elevenlabs: el(true) } as never, settings, hasKey: () => true });
    expect(await failing.synthesize('hi')).toMatchObject({ provider: 'gemini' });
    const noKey = new TaskRouter({ providers: { gemini: gem, elevenlabs: el(false) } as never, settings, hasKey: (id) => id === 'gemini' });
    expect(await noKey.synthesize('hi')).toMatchObject({ provider: 'gemini' });
  });
});
