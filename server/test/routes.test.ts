import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const driveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-drive-'));
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: ':memory:', DRIVE_DIR: driveDir });
  app = await buildApp(config);
});
afterAll(async () => {
  await app.close();
  fs.rmSync(driveDir, { recursive: true, force: true });
});

describe('routes', () => {
  it('accepts a warm-up ping and a numbers-only latency report, and rejects anything else', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/chat/warm' })).statusCode).toBe(204);
    const ok = await app.inject({ method: 'POST', url: '/api/latency', payload: { wait: 500, ai: 900, split: 20, voice: 180, total: 1600, kind: 'browser: Microsoft Swara (Natural)' } });
    expect(ok.statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url: '/api/latency', payload: { total: -5 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/latency', payload: { kind: '<script>' } })).statusCode).toBe(400);
  });

  it('returns consistent JSON validation errors', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: '' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('runs a task through create, status changes and delete', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: 'Test', estimate: '2h' } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: 'pending', estimate: '2h', done: false });
    const { id } = created.json();
    const started = await app.inject({ method: 'PATCH', url: `/api/tasks/${id}`, payload: { status: 'in_progress' } });
    expect(started.json()).toMatchObject({ status: 'in_progress', done: false, estimate: '2h' });
    const patched = await app.inject({ method: 'PATCH', url: `/api/tasks/${id}`, payload: { done: true } });
    expect(patched.json()).toMatchObject({ status: 'completed', done: true });
    const reopened = await app.inject({ method: 'PATCH', url: `/api/tasks/${id}`, payload: { done: false, estimate: null } });
    expect(reopened.json()).toMatchObject({ status: 'pending', estimate: null });
    expect((await app.inject({ method: 'DELETE', url: `/api/tasks/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/tasks/${id}` })).statusCode).toBe(404);
  });

  it('creates, edits and searches notes by title or text, treating % and _ literally', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/notes', payload: { title: 'Groceries', text: 'buy milk' } });
    expect(created.json()).toMatchObject({ title: 'Groceries', text: 'buy milk' });
    await app.inject({ method: 'POST', url: '/api/notes', payload: { text: '100% done' } });
    expect((await app.inject({ url: '/api/notes?q=milk' })).json().items).toHaveLength(1);
    expect((await app.inject({ url: '/api/notes?q=grocer' })).json().items).toHaveLength(1);
    expect((await app.inject({ url: '/api/notes?q=%25' })).json().items).toHaveLength(1);
    const edited = await app.inject({ method: 'PATCH', url: `/api/notes/${created.json().id}`, payload: { title: 'Shopping' } });
    expect(edited.json()).toMatchObject({ title: 'Shopping', text: 'buy milk' });
  });

  it('streams a labeled mock chat reply and stores history', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/chat', payload: { message: 'Which planet is closest to the sun?' } });
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('event: start');
    expect(res.body).toContain('MOCK REPLY');
    expect(res.body).toContain('event: done');
    const history = (await app.inject({ url: '/api/chat/history' })).json();
    expect(history.items.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
  });

  it('rejects path traversal on download', async () => {
    const res = await app.inject({ url: '/api/files/..%2F..%2Fpackage.json' });
    expect(res.statusCode).toBe(400);
  });
});
