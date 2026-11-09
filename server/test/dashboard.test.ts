import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { parseTaskCommand } from '../src/ai/task-intent.js';
import { EventLog } from '../src/events.js';
import { ToolList } from '../src/tools.js';

describe('task commands', () => {
  const now = new Date('2026-10-30T15:44:00');
  const due = (text: string) => parseTaskCommand(text, now)?.due?.toString() ?? null;

  it('reads the title, time, day and priority', () => {
    expect(parseTaskCommand('add task study at 7 pm', now)).toMatchObject({ title: 'Study', priority: 'medium' });
    expect(due('add task study at 7 pm')).toBe(new Date('2026-10-30T19:00:00').toString());
    expect(due('add task study at 7')).toBe(new Date('2026-10-30T19:00:00').toString()); // the next 7 o'clock
    expect(due('create a task call mom tomorrow at 10:30')).toBe(new Date('2026-10-31T10:30:00').toString());
    expect(due('kal 9 baje meeting ka task bana do')).toBe(new Date('2026-10-31T09:00:00').toString());
    expect(parseTaskCommand('new task pay bills, high priority', now)).toMatchObject({ title: 'Pay bills', priority: 'high', due: null });
  });

  it('ignores ordinary sentences', () => {
    expect(parseTaskCommand('what is a task manager', now)).toBeNull();
    expect(parseTaskCommand('open task manager', now)).toBeNull();
  });
});

describe('tools whitelist', () => {
  it('accepts app names, http links and power, and nothing that looks like a command', () => {
    expect(ToolList.safeParse([{ id: 'calc', label: 'Calc', open: { app: 'calculator' } }]).success).toBe(true);
    expect(ToolList.safeParse([{ id: 'x', label: 'X', open: { app: 'calc & del C:\\*' } }]).success).toBe(false);
    expect(ToolList.safeParse([{ id: 'x', label: 'X', open: { url: 'javascript:alert(1)' } }]).success).toBe(false);
    expect(ToolList.safeParse([{ id: 'x', label: 'X', open: { command: 'cmd.exe' } }]).success).toBe(false);
    expect(ToolList.safeParse([{ id: 'a', label: 'A', open: { app: 'notepad' } }, { id: 'a', label: 'B', open: { app: 'calc' } }]).success).toBe(false);
  });
});

describe('event log', () => {
  it('keeps the newest events first and notifies listeners', () => {
    const log = new EventLog(null);
    const seen: string[] = [];
    log.onEvent((e) => seen.push(e.message));
    log.add('info', 'one');
    log.add('warn', 'two');
    expect(log.recent(5).map((e) => e.message)).toEqual(['two', 'one']);
    expect(seen).toEqual(['one', 'two']);
  });
});

describe('dashboard routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: ':memory:' }));
  });
  afterAll(async () => app.close());

  it('lists the default tools and rejects unknown ids', async () => {
    const list = await app.inject({ url: '/api/tools', headers: { host: 'localhost:3001' } });
    expect(list.json().tools.map((t: { id: string }) => t.id)).toEqual(['browser', 'calculator', 'spotify', 'vscode', 'notepad', 'power']);
    const unknown = await app.inject({ method: 'POST', url: '/api/tools/open', headers: { host: 'localhost:3001' }, payload: { id: 'format-c' } });
    expect(unknown.statusCode).toBe(404);
  });

  it('never powers off without confirmation, and refuses other hosts and sites', async () => {
    const power = await app.inject({ method: 'POST', url: '/api/tools/open', headers: { host: 'localhost:3001' }, payload: { id: 'power' } });
    expect(power.json()).toMatchObject({ ok: false, code: 'needs_confirm' });
    const rebinding = await app.inject({ method: 'POST', url: '/api/tools/open', headers: { host: 'evil.example' }, payload: { id: 'power' } });
    expect(rebinding.statusCode).toBe(403);
    const foreign = await app.inject({ method: 'POST', url: '/api/tools/open', headers: { host: 'localhost:3001', origin: 'https://evil.example' }, payload: { id: 'notepad' } });
    expect(foreign.statusCode).toBe(403);
  });

  it('adds UI events to the log, newest first', async () => {
    const add = await app.inject({ method: 'POST', url: '/api/events', headers: { host: 'localhost:3001' }, payload: { level: 'warn', message: 'Camera denied' } });
    expect(add.statusCode).toBe(204);
    const events = (await app.inject({ url: '/api/events?limit=5' })).json().events;
    expect(events[0]).toMatchObject({ level: 'warn', message: 'Camera denied', source: 'ui' });
  });

  it('saves tasks with a due time and priority, and "add task …" in chat creates one', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: 'Gym', due: '2026-10-30T13:30:00.000Z', priority: 'high' } });
    expect(created.json()).toMatchObject({ title: 'Gym', due: '2026-10-30T13:30:00.000Z', priority: 'high', status: 'pending' });
    const chat = await app.inject({ method: 'POST', url: '/api/chat', payload: { message: 'add task buy milk', history: [] } });
    expect(chat.body).toContain('Task added: Buy milk.');
    const titles = (await app.inject({ url: '/api/tasks' })).json().items.map((t: { title: string }) => t.title);
    expect(titles).toContain('Buy milk');
  });
});
