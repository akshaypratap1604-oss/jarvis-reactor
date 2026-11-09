import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('POST /api/chat with a screen frame', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: ':memory:' }));
  });
  afterAll(async () => app.close());

  it('accepts a base64 JPEG larger than the normal 64 KB body limit', async () => {
    const data = 'A'.repeat(300_000);
    const res = await app.inject({ method: 'POST', url: '/api/chat', payload: { message: "what's on my screen?", history: [], image: { mimeType: 'image/jpeg', data } } });
    expect(res.statusCode).toBe(200);
    // No Gemini key in tests: a clear error event instead of a reply.
    expect(res.body).toContain('event: error');
    // The frame is never stored with the chat history.
    const history = await app.inject({ url: '/api/chat/history' });
    expect(history.body).not.toContain('AAAAAAAA');
  });

  it('rejects other image types, non-base64 data and oversized frames', async () => {
    const send = (image: unknown) => app.inject({ method: 'POST', url: '/api/chat', payload: { message: 'look', image } });
    expect((await send({ mimeType: 'image/svg+xml', data: 'AAAA' })).statusCode).toBe(400);
    expect((await send({ mimeType: 'image/jpeg', data: 'not base64!' })).statusCode).toBe(400);
    expect((await send({ mimeType: 'image/jpeg', data: 'A'.repeat(4_000_004) })).statusCode).toBe(400);
  });
});
