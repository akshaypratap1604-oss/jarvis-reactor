import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeepgramProvider } from '../src/ai/providers/deepgram.js';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('DeepgramProvider', () => {
  it('sends the audio with a Token header and returns the transcript', async () => {
    const fetchMock = vi.fn(async () => ok({ results: { channels: [{ alternatives: [{ transcript: ' jarvis spotify pe believer chalao ' }] }] } }));
    vi.stubGlobal('fetch', fetchMock);
    const text = await new DeepgramProvider(() => 'dg-key').stt('voice_stt', Buffer.from('abc'), 'audio/webm');
    expect(text).toBe('jarvis spotify pe believer chalao');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/v1/listen');
    expect(url).toContain('model=nova-3');
    expect(url).toContain('language=multi');
    expect((init.headers as Record<string, string>).Authorization).toBe('Token dg-key');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('audio/webm');
  });

  it('fails with MISSING_KEY without a key and does not call the network', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(new DeepgramProvider(() => undefined).stt('voice_stt', Buffer.from('a'), 'audio/webm')).rejects.toMatchObject({ code: 'MISSING_KEY' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps a 401 to INVALID_KEY and an empty transcript to an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    await expect(new DeepgramProvider(() => 'bad').stt('voice_stt', Buffer.from('a'), 'audio/webm')).rejects.toMatchObject({ code: 'INVALID_KEY' });
    vi.stubGlobal('fetch', vi.fn(async () => ok({ results: { channels: [{ alternatives: [{ transcript: '' }] }] } })));
    await expect(new DeepgramProvider(() => 'k').stt('voice_stt', Buffer.from('a'), 'audio/webm')).rejects.toMatchObject({ code: 'SERVER' });
  });

  it('tests the key through the token-details endpoint', async () => {
    const fetchMock = vi.fn(async () => ok({ token_id: 'x' }));
    vi.stubGlobal('fetch', fetchMock);
    await new DeepgramProvider(() => 'dg-key').testConnection();
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toContain('/v1/auth/token');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })));
    await expect(new DeepgramProvider(() => 'dg-key').testConnection()).rejects.toMatchObject({ code: 'INVALID_KEY' });
  });
});