import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ActivityLog, statusSummary } from '../src/activity.js';
import { ContactStore, maskNumbersIn } from '../src/pc/contacts.js';
import { parseNoteCommand } from '../src/ai/note-intent.js';
import { TelegramRemote, type ActivitySink, type RemoteDeps } from '../src/telegram/remote.js';
import type { IncomingMessage } from '../src/ai/providers/telegram.js';
import type { PhoneAction } from '../src/pc/adb.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sync-'));

describe('shared contact book', () => {
  it('converts the old Telegram list and merges old Instagram usernames, keeping every entry', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'contacts.json'), JSON.stringify({ mummy: '919917793216' }));
    fs.writeFileSync(path.join(dir, 'instagram.json'), JSON.stringify({ mummy: 'mummy.insta', akshay: '_akshay1604' }));
    const book = ContactStore.inDir(dir);
    const list = book.list();
    expect(list.map((c) => c.name)).toEqual(['Akshay', 'Mummy']);
    expect(book.findOne('mom')).toMatchObject({ name: 'Mummy', phone: '+919917793216', instagram: 'mummy.insta' });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'contacts.json'), 'utf8')).version).toBe(2);
    // Old callers still work.
    expect(book.get('maa')).toEqual({ name: 'mummy', number: '919917793216' });
    expect(book.all().mummy).toBe('919917793216');
  });

  it('edits in place by id, saves Instagram from the bot onto the same contact, and notifies', () => {
    const book = ContactStore.inDir(tmp());
    const seen: number[] = [];
    book.onChange((l) => seen.push(l.length));
    const papa = book.create({ name: 'Papa', aliases: ['dad'], phone: '98765 43210', whatsappSame: true, instagram: '' });
    expect(papa.phone).toBe('+919876543210');
    book.update(papa.id, { ...papa, aliases: ['dad', 'pitaji'] });
    book.upsertInstagram('dad', '@Papa.Ji');
    expect(book.list()).toHaveLength(1);
    expect(book.findOne('pitaji')).toMatchObject({ id: papa.id, instagram: 'papa.ji' });
    expect(seen).toEqual([1, 1, 1]);
    expect(() => book.create({ name: 'Papa, Rahul', aliases: [], phone: '9876543211', whatsappSame: true, instagram: '' })).toThrow(/one name/i);
  });
});

describe('activity log', () => {
  it('masks numbers, replays changes after a seq, and summarises for /status', () => {
    const log = new ActivityLog(null);
    const a = log.add({ source: 'telegram', type: 'call', text: 'mummy ko call kr 9917793216' });
    expect(a.text).toBe('mummy ko call kr +91 99xxxxx216');
    const seq = log.lastSeq;
    log.update(a.id, { status: 'done', result: 'Calling +919917793216' });
    expect(log.since(seq)!.map((c) => c.entry.status)).toEqual(['done']);
    expect(log.since(seq)![0]!.entry.result).toBe('Calling +91 99xxxxx216');
    expect(log.since(999)).toBeNull(); // unknown (server restarted): snapshot instead
    expect(statusSummary(log.recent(5))).toMatch(/✅ .*\[telegram\] mummy ko call kr \+91 99xxxxx216/);
    expect(maskNumbersIn('9876543210 aur +91 98765 43210')).toBe('+91 98xxxxx210 aur +91 98xxxxx210');
  });
});

describe('note commands', () => {
  it('reads notes in Hinglish and English, and asks when nothing is given', () => {
    expect(parseNoteCommand('note bana do ki kal 5 baje meeting hai')).toMatchObject({ text: 'kal 5 baje meeting hai' });
    expect(parseNoteCommand('notes mein likh do: doodh lana')).toMatchObject({ text: 'doodh lana' });
    expect(parseNoteCommand('make a note: call the bank')).toMatchObject({ text: 'call the bank' });
    expect(parseNoteCommand('kal 5 baje meeting note kar lo')).toMatchObject({ text: 'kal 5 baje meeting' });
    expect(parseNoteCommand('kuch notes bana do')).toEqual({ title: '', text: '' });
    expect(parseNoteCommand('what is a note')).toBeNull();
    expect(parseNoteCommand('chrome kholo')).toBeNull();
  });
});

describe('Telegram bot: owner lock, activity, shared contacts, /status', () => {
  const OWNER = 5550001;
  const msg = (text: string, over: Partial<IncomingMessage> = {}): IncomingMessage => ({ updateId: 1, chatId: OWNER, chatType: 'private', fromBot: false, fromId: OWNER, text, ...over });

  function setup(over: Partial<RemoteDeps> = {}) {
    const replies: string[] = [];
    const acts: PhoneAction[] = [];
    const log = new ActivityLog(null);
    const book = ContactStore.inDir(tmp());
    book.create({ name: 'Mummy', aliases: ['maa'], phone: '9917793216', whatsappSame: true, instagram: 'mummy.insta' });
    const sink: ActivitySink = {
      start: (text) => {
        const e = log.add({ source: 'telegram', type: 'command', text });
        let failed = false;
        return {
          setText: (t) => void log.update(e.id, { text: t }),
          setType: (t) => void log.update(e.id, { type: t }),
          reply: (t) => {
            if (t.startsWith('⚠️')) failed = true;
            log.update(e.id, { result: t });
          },
          image: () => {},
          finish: (st) => void log.update(e.id, { status: failed ? 'failed' : st }),
        };
      },
      summary: () => statusSummary(log.recent(6).slice(1, 6)),
    };
    const warn = vi.fn();
    const remote = new TelegramRemote({
      telegram: { hasToken: () => true, pinnedChat: () => OWNER, poll: vi.fn(async () => ({ next: 0, messages: [] })), replyTo: async (_c, t) => void replies.push(t), sendPhotoTo: async () => {} },
      pc: { execute: async () => ({ ok: true, code: 'ok', message: 'ok' }) },
      phone: { act: async (a) => (acts.push(a), { ok: true, code: 'ok', message: 'done' }) },
      ask: async (t) => `AI: ${t}`,
      log: { info: () => {}, warn },
      ownerId: OWNER,
      book,
      contacts: book,
      activity: sink,
      local: (t) => (/^task add karo: (.+)$/.test(t) ? { type: 'task', reply: `✅ Task add ho gaya: ${t.slice(15)}` } : null),
      ...over,
    });
    return { remote, replies, acts, log, warn };
  }

  it('ignores everyone except TELEGRAM_OWNER_ID, on every message', async () => {
    const { remote, replies, log, warn } = setup();
    await remote.handle(msg('/ping', { fromId: 42, chatId: 42 }), OWNER);
    await remote.handle(msg('/ping', { fromId: 42 }), OWNER); // right chat id, wrong sender
    expect(replies).toEqual([]);
    expect(log.recent()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
    await remote.handle(msg('/ping'), OWNER);
    expect(replies).toEqual(['Online ✅']);
  });

  it('calls a dashboard contact by alias after "haan", and logs it masked', async () => {
    const { remote, replies, acts, log } = setup();
    await remote.handle(msg('maa ko call kr'), OWNER);
    expect(replies.at(-1)).toMatch(/maa \(\+91 99xxxxx216\) ko phone se call karu\?/);
    expect(log.recent()[0]).toMatchObject({ type: 'call', status: 'pending' });
    await remote.handle(msg('haan'), OWNER);
    expect(acts).toEqual([{ action: 'call', number: '919917793216', confirm: true }]);
    expect(log.recent()[0]).toMatchObject({ status: 'done' });
    expect(JSON.stringify(log.recent())).not.toContain('9917793216');
  });

  it('uses the Instagram username from the contact book (no /insta needed)', async () => {
    const { remote, replies } = setup();
    await remote.handle(msg('instagram pa mummy ko message kr "hello"'), OWNER);
    expect(replies.at(-1)).toMatch(/@mummy\.insta ko Instagram pe "hello" bhejun\?/);
  });

  it('adds tasks locally and answers /status with the last activities', async () => {
    const { remote, replies, log } = setup();
    await remote.handle(msg('task add karo: doodh lana'), OWNER);
    expect(replies.at(-1)).toBe('✅ Task add ho gaya: doodh lana');
    expect(log.recent()[0]).toMatchObject({ type: 'task', status: 'done' });
    await remote.handle(msg('/status'), OWNER);
    expect(replies.at(-1)).toMatch(/Last 5 activities:\n✅ .*task add karo: doodh lana/);
  });
});

describe('contacts + activity endpoints', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const dir = tmp();
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: path.join(dir, 'jarvis.db') }));
  });
  afterAll(async () => {
    await app.close();
  });
  const local = { host: 'localhost:3001' };

  it('creates, edits in place, lists and deletes contacts', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/contacts', headers: local, payload: { name: 'Rahul Sharma', aliases: ['rahul'], phone: '98111 11111', instagram: '@rahul.s' } });
    expect(created.statusCode).toBe(201);
    const c = created.json();
    expect(c).toMatchObject({ phone: '+919811111111', whatsapp: '+919811111111', instagram: 'rahul.s' });
    const put = await app.inject({ method: 'PUT', url: `/api/contacts/${c.id}`, headers: local, payload: { ...c, name: 'Rahul S' } });
    expect(put.json()).toMatchObject({ id: c.id, name: 'Rahul S' });
    const list = await app.inject({ method: 'GET', url: '/api/contacts', headers: local });
    expect(list.json().items).toHaveLength(1);
    const bad = await app.inject({ method: 'POST', url: '/api/contacts', headers: local, payload: { name: 'Papa, Rahul', phone: '9876543210' } });
    expect(bad.statusCode).toBe(400);
    const imp = await app.inject({ method: 'POST', url: '/api/contacts/import', headers: local, payload: { contacts: [{ name: 'Rahul S', phone: '9811111111' }, { name: 'Papa', phone: '9876543210' }] } });
    expect(imp.json()).toMatchObject({ added: 1, skipped: 1 });
    expect((await app.inject({ method: 'DELETE', url: `/api/contacts/${c.id}`, headers: local })).statusCode).toBe(204);
    // The activity feed only has names and masked numbers.
    const feed = await app.inject({ method: 'GET', url: '/api/activity', headers: local });
    const text = JSON.stringify(feed.json());
    expect(text).toContain('Contact added: Rahul Sharma +91 98xxxxx111');
    expect(text).not.toMatch(/9811111111|9876543210/);
    expect(feed.json().telegram).toEqual({ configured: false, linked: false, ownerLocked: false, connected: false, lastOkAt: null });
  });

  it('refuses requests that do not come from this computer', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/contacts', headers: { host: '192.168.1.5:3001' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/activity', headers: { host: 'localhost:3001', origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/telegram/status', headers: { host: 'evil.example' } })).statusCode).toBe(403);
  });
});
