import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { KeyStore, maskKey } from '../src/lib/keystore.js';

const GEMINI = 'AIzaSyTESTONLY0000000000000000000000x9f3k';
const ENV_GEMINI = 'AIzaSyENVONLY11111111111111111111111111abcd';

describe('key vault metadata', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-keys-'));
  const file = path.join(dir, 'keys.json');
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('masks keys as first 4 + last 4 and never stores or returns the key in clear', () => {
    const store = new KeyStore(file, 'test-secret-123', {});
    store.set('gemini', GEMINI);
    const info = store.info('gemini');
    expect(info).toMatchObject({ provider: 'gemini', configured: true, source: 'saved', masked: 'AIza…9f3k', enabled: true, status: 'active' });
    expect(JSON.stringify(info)).not.toContain(GEMINI);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(GEMINI);
    expect(maskKey(undefined, 'abcd')).toBe('…abcd');
  });

  it('a switched-off saved key falls back to the server/.env key', () => {
    const store = new KeyStore(file, 'test-secret-123', { GEMINI_API_KEY: ENV_GEMINI });
    expect(store.get('gemini')).toBe(GEMINI);
    store.setEnabled('gemini', false);
    expect(store.info('gemini').status).toBe('inactive');
    expect(store.get('gemini')).toBe(ENV_GEMINI);
    store.setEnabled('gemini', true);
    expect(store.get('gemini')).toBe(GEMINI);
  });

  it('keeps test results and use times, and forgets them on delete', () => {
    const store = new KeyStore(file, 'test-secret-123', {});
    store.recordTest('gemini', false, 'The provider rejected this key.');
    expect(store.info('gemini')).toMatchObject({ status: 'failed', lastTest: { ok: false } });
    store.markUsed('gemini');
    expect(store.info('gemini').lastUsedAt).not.toBeNull();
    store.remove('gemini');
    expect(store.info('gemini')).toMatchObject({ configured: false, status: 'not_configured', masked: null, lastTest: null });
  });
});

describe('key routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: ':memory:' }));
  });
  afterAll(async () => app.close());

  it('lists the manager rows with metadata only', async () => {
    const res = await app.inject({ url: '/api/keys' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.keys.map((k: { provider: string }) => k.provider)).toEqual(['gemini', 'tavily', 'elevenlabs', 'openai', 'huggingface']);
    for (const k of body.keys) expect(Object.keys(k).sort()).toEqual(['addedAt', 'configured', 'enabled', 'lastTest', 'lastUsedAt', 'masked', 'provider', 'source', 'status']);
    expect(body.ollama.url).toMatch(/^http/);
  });

  it('rejects badly formatted keys before saving, and non-local Ollama addresses', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/keys/gemini', payload: { key: 'sk-not-a-gemini-key-000000' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('INVALID_KEY_FORMAT');
    expect(bad.body).not.toContain('sk-not-a-gemini-key');
    const badTavily = await app.inject({ method: 'POST', url: '/api/keys/tavily', payload: { key: 'AIzaSyNotATavilyKey000000000' } });
    expect(badTavily.json().error.code).toBe('INVALID_KEY_FORMAT');
    const url = await app.inject({ method: 'PUT', url: '/api/keys/ollama', payload: { url: 'http://example.com:11434' } });
    expect(url.statusCode).toBe(400);
  });

  it('refuses requests from other sites', async () => {
    const foreign = await app.inject({ url: '/api/keys', headers: { origin: 'https://evil.example' } });
    expect(foreign.statusCode).toBe(403);
    const crossSite = await app.inject({ url: '/api/keys', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.statusCode).toBe(403);
    const local = await app.inject({ url: '/api/keys', headers: { origin: 'http://localhost:5173' } });
    expect(local.statusCode).toBe(200);
  });
});
