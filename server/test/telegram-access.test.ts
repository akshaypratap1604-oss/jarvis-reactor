import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TelegramAccess } from '../src/telegram/access.js';
import { NO_PERMISSION, REQUEST_SENT, TelegramRemote, permissionsFor, parseRemoteMessage } from '../src/telegram/remote.js';
import type { IncomingMessage } from '../src/ai/providers/telegram.js';
import type { PhoneAction } from '../src/pc/adb.js';
import type { PcAction } from '../src/pc/controller.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const OWNER = 1001;
const GUEST = 2002;
const STRANGER = 3003;
const msg = (from: number, text: string, over: Partial<IncomingMessage> = {}): IncomingMessage => ({ updateId: 1, chatId: from, chatType: 'private', fromBot: false, fromId: from, fromName: `U${from}`, text, ...over });

function setup() {
  const sent: { chat: number; text: string }[] = [];
  const buttons: { chat: number; text: string; data: string[] }[] = [];
  const executed: PcAction[] = [];
  const acts: PhoneAction[] = [];
  let clock = 1_000_000;
  const access = new TelegramAccess(null, () => OWNER, () => clock);
  const warn = vi.fn();
  const remote = new TelegramRemote({
    telegram: {
      hasToken: () => true,
      pinnedChat: () => OWNER,
      poll: vi.fn(async () => ({ next: 0, messages: [] })),
      replyTo: async (chat, text) => void sent.push({ chat, text }),
      sendPhotoTo: async () => {},
      sendButtons: async (chat, text, rows) => void buttons.push({ chat, text, data: rows.flat().map((b) => b.data) }),
      answerCallback: async () => {},
    },
    pc: { execute: async (a) => (executed.push(a), { ok: a.action !== 'shutdown' || Boolean((a as { confirm?: boolean }).confirm), code: 'ok', message: `done ${a.action}` }) },
    phone: { act: async (a) => (acts.push(a), { ok: true, code: 'ok', message: 'done' }) },
    contacts: { set: () => null, all: () => ({ mummy: '919876543210' }) },
    ask: async (t) => `AI: ${t}`,
    log: { info: () => {}, warn },
    access,
    now: () => clock,
  });
  return { remote, access, sent, buttons, executed, acts, warn, tick: (ms: number) => (clock += ms) };
}

describe('Telegram access: roles and permissions', () => {
  it('maps commands to permissions; pc / phone / comms are never in trusted or guest', () => {
    expect(permissionsFor(parseRemoteMessage('/pc open chrome'))).toEqual(['pc']);
    expect(permissionsFor(parseRemoteMessage('/spotify kesariya'))).toEqual(['media']);
    expect(permissionsFor(parseRemoteMessage('/light on'))).toEqual(['home']);
    expect(permissionsFor(parseRemoteMessage('mummy ko call kr'))).toEqual(['phone', 'comms']);
    expect(permissionsFor(parseRemoteMessage('/contact mummy 9876543210'))).toEqual(['comms']);
    expect(permissionsFor(parseRemoteMessage('aaj ka mausam kaisa hai'))).toEqual(['search']);
    expect(permissionsFor(parseRemoteMessage('kaise ho'))).toEqual(['chat']);
    expect(permissionsFor(parseRemoteMessage('/myaccess'))).toEqual([]);
  });
});

describe('Telegram access: the bot gate', () => {
  it('unknown sender: nothing runs, a request is made, the owner gets Approve / Deny buttons', async () => {
    const { remote, access, sent, buttons, executed, warn } = setup();
    await remote.handle(msg(STRANGER, '/pc shutdown'), OWNER);
    expect(executed).toEqual([]);
    expect(sent).toEqual([{ chat: STRANGER, text: REQUEST_SENT }]);
    expect(buttons[0]).toMatchObject({ chat: OWNER, data: [`acc:a:${STRANGER}:guest`, `acc:a:${STRANGER}:trusted`, `acc:d:${STRANGER}`, `acc:b:${STRANGER}`] });
    expect(access.snapshot().requests[0]).toMatchObject({ id: STRANGER, firstMessage: '/pc shutdown' });
    expect(access.snapshot().log.at(0)).toMatchObject({ userId: STRANGER, command: 'unauthorized attempt', allowed: false });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('shutdown'); // the server log has the id only
  });

  it('spam from an unknown id is rate-limited and auto-blocked', async () => {
    const { remote, access, sent } = setup();
    for (let i = 0; i < 8; i++) await remote.handle(msg(STRANGER, `hi ${i}`), OWNER);
    expect(sent.filter((s) => s.chat === STRANGER)).toHaveLength(1); // only the first gets an answer
    expect(access.identify(STRANGER).kind).toBe('blocked');
    expect(access.snapshot().requests).toEqual([]);
  });

  it('owner approves with a button; the guest can chat but not use /pc, /phone or /contact', async () => {
    const { remote, access, sent, executed, acts } = setup();
    await remote.handle(msg(GUEST, 'hello'), OWNER);
    await remote.handle(msg(OWNER, '', { callback: { id: 'cb1', data: `acc:a:${GUEST}:guest` } }), OWNER);
    expect(access.identify(GUEST).kind).toBe('user');
    expect(sent.some((s) => s.chat === GUEST && /access mil gaya \(guest\)/.test(s.text))).toBe(true);
    sent.length = 0;
    await remote.handle(msg(GUEST, 'kaise ho'), OWNER);
    expect(sent).toEqual([{ chat: GUEST, text: 'AI: kaise ho' }]);
    for (const t of ['/pc open chrome', '/phone screenshot', '/contact rahul 9876543210', 'mummy ko call kr']) await remote.handle(msg(GUEST, t), OWNER);
    expect(executed).toEqual([]);
    expect(acts).toEqual([]);
    expect(sent.filter((s) => s.text === NO_PERMISSION)).toHaveLength(4);
    await remote.handle(msg(GUEST, '/myaccess'), OWNER);
    expect(sent.at(-1)!.text).toMatch(/Role: guest\nPermissions: chat, search/);
    const log = access.snapshot().log;
    expect(log.some((l) => l.command === 'pc:open_app' && !l.allowed)).toBe(true);
    expect(JSON.stringify(log)).not.toContain('9876543210');
  });

  it("a non-owner's button press does nothing", async () => {
    const { remote, access } = setup();
    access.addUser({ id: GUEST, name: 'G', role: 'trusted' });
    await remote.handle(msg(STRANGER, 'hi'), OWNER);
    await remote.handle(msg(GUEST, '', { callback: { id: 'x', data: `acc:a:${STRANGER}:trusted` } }), OWNER);
    expect(access.identify(STRANGER).kind).toBe('unknown');
  });

  it('a permitted risky request from someone else is confirmed by the OWNER, and the result goes to both', async () => {
    const { remote, access, sent, acts } = setup();
    access.addUser({ id: GUEST, name: 'Rahul', role: 'trusted' });
    access.update(GUEST, { permissions: ['chat', 'phone', 'comms'] });
    await remote.handle(msg(GUEST, 'mummy ko call kr'), OWNER);
    expect(acts).toEqual([]);
    expect(sent.find((s) => s.chat === GUEST && /owner se confirm/i.test(s.text))).toBeTruthy();
    expect(sent.find((s) => s.chat === GUEST && /karu\?/.test(s.text))).toBeFalsy(); // the question did not go to the guest
    expect(sent.find((s) => s.chat === OWNER && /Rahul \(ID 2002\).*\n.*call karu\?/s.test(s.text))).toBeTruthy();
    await remote.handle(msg(GUEST, 'haan'), OWNER); // the guest cannot confirm it
    expect(acts).toEqual([]);
    await remote.handle(msg(GUEST, '/confirm'), OWNER);
    expect(acts).toEqual([]);
    sent.length = 0;
    await remote.handle(msg(OWNER, 'haan'), OWNER);
    expect(acts).toEqual([{ action: 'call', number: '919876543210', confirm: true }]);
    expect(sent.some((s) => s.chat === GUEST && /✅/.test(s.text))).toBe(true);
    expect(sent.some((s) => s.chat === OWNER && /✅/.test(s.text))).toBe(true);
  });

  it('blocked and expired users are refused; the owner is never blocked or removed', async () => {
    const { remote, access, sent, tick } = setup();
    access.addUser({ id: GUEST, name: 'G', role: 'guest', expiresAt: new Date(1_000_000 + 60_000).toISOString() });
    tick(120_000);
    await remote.handle(msg(GUEST, 'kaise ho'), OWNER);
    expect(sent.at(-1)).toEqual({ chat: GUEST, text: 'Aapka access khatam ho gaya hai.' });
    access.update(GUEST, { expiresAt: null, blocked: true });
    sent.length = 0;
    await remote.handle(msg(GUEST, 'kaise ho'), OWNER);
    expect(sent).toEqual([]);
    expect(() => access.block(OWNER)).toThrow();
    expect(() => access.remove(OWNER)).toThrow();
    expect(() => access.update(OWNER, { blocked: true })).toThrow();
    access.addUser({ id: 4004, name: 'X', role: 'trusted' });
    expect(access.blockAll()).toBe(1);
    expect(access.identify(OWNER).kind).toBe('owner');
  });
});

describe('Telegram access endpoints', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-acc-'));
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: path.join(dir, 'jarvis.db'), TELEGRAM_ALLOWED_CHAT_ID: String(OWNER) }));
  });
  afterAll(async () => {
    await app.close();
  });
  const h = { host: 'localhost:3001' };

  it('adds, edits, refuses owner changes, and is localhost only', async () => {
    const add = await app.inject({ method: 'POST', url: '/api/telegram/access/users', headers: h, payload: { id: GUEST, name: 'Rahul', role: 'trusted', expires: '1w' } });
    expect(add.statusCode).toBe(201);
    expect(add.json()).toMatchObject({ role: 'trusted', permissions: ['chat', 'search', 'media', 'reminder', 'agents-view'], blocked: false });
    expect(add.json().expiresAt).toBeTruthy();
    const patch = await app.inject({ method: 'PATCH', url: `/api/telegram/access/users/${GUEST}`, headers: h, payload: { permissions: ['chat', 'pc'] } });
    expect(patch.json().permissions).toEqual(['chat', 'pc']);
    expect((await app.inject({ method: 'PATCH', url: `/api/telegram/access/users/${OWNER}`, headers: h, payload: { blocked: true } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/telegram/access/users/${OWNER}`, headers: h })).statusCode).toBe(409);
    const snap = (await app.inject({ method: 'GET', url: '/api/telegram/access', headers: h })).json();
    expect(snap.users[0]).toMatchObject({ id: OWNER, role: 'admin' });
    expect((await app.inject({ method: 'POST', url: '/api/telegram/access/block-all', headers: h })).json()).toEqual({ blocked: 1 });
    expect((await app.inject({ method: 'GET', url: '/api/telegram/access', headers: { host: '10.0.0.5:3001' } })).statusCode).toBe(403);
  });
});
