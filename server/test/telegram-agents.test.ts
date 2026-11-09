import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TelegramAccess } from '../src/telegram/access.js';
import { HELP_TEXT, NO_PERMISSION, TelegramRemote, parseRemoteMessage, permissionsFor } from '../src/telegram/remote.js';
import { AgentLog } from '../src/agents/log.js';
import { AgentRunner } from '../src/agents/runner.js';
import type { IncomingMessage } from '../src/ai/providers/telegram.js';
import type { PcAction } from '../src/pc/controller.js';
import type { PhoneAction } from '../src/pc/adb.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const OWNER = 1001;
const GUEST = 2002;
const msg = (from: number, text: string): IncomingMessage => ({ updateId: 1, chatId: from, chatType: 'private', fromBot: false, fromId: from, text });

function setup(dataDir: string | null = null) {
  const sent: { chat: number; text: string }[] = [];
  const executed: PcAction[] = [];
  const acts: PhoneAction[] = [];
  const access = new TelegramAccess(null, () => OWNER);
  const log = new AgentLog(dataDir);
  const pc = { execute: async (a: PcAction) => (executed.push(a), { ok: true, code: 'ok', message: `done ${a.action}`, path: a.action === 'screenshot' ? 'C:\\shot.png' : undefined }) };
  let remote!: TelegramRemote;
  const runner = new AgentRunner({ log, pc, local: (t) => (/add task/.test(t) ? { reply: `✅ Task add ho gaya: ${t.replace('add task ', '')}` } : null), pendingText: () => remote.pendingSummary() });
  remote = new TelegramRemote({
    telegram: { hasToken: () => true, pinnedChat: () => OWNER, poll: vi.fn(async () => ({ next: 0, messages: [] })), replyTo: async (chat, text) => void sent.push({ chat, text }), sendPhotoTo: async () => {} },
    pc,
    phone: { act: async (a) => (acts.push(a), { ok: true, code: 'ok', message: 'Calling' }) },
    contacts: { set: () => null, all: () => ({ papa: '919876543210' }) },
    ask: async (t) => `AI: ${t}`,
    log: { info: () => {}, warn: () => {} },
    access,
    agents: { log, runner },
  });
  return { remote, access, log, sent, executed, acts };
}

describe('Telegram agent commands', () => {
  it('parses the new commands and the help lists them', () => {
    expect(parseRemoteMessage('/agents')).toEqual({ kind: 'agents' });
    expect(parseRemoteMessage('/log media')).toEqual({ kind: 'agentlog', agent: 'media' });
    expect(parseRemoteMessage('/last')).toEqual({ kind: 'last' });
    expect(parseRemoteMessage('/errors')).toEqual({ kind: 'errors' });
    expect(parseRemoteMessage('/agent media Kesariya chalao')).toEqual({ kind: 'agent', parse: { kind: 'run', agentId: 'media', task: 'Kesariya chalao' } });
    expect(permissionsFor(parseRemoteMessage('/agent media x'))).toEqual(['media']);
    expect(permissionsFor(parseRemoteMessage('/agent comms papa ko call karo'))).toEqual(['comms']);
    expect(permissionsFor(parseRemoteMessage('/agent router kesariya chalao'))).toEqual(['media']); // the routed agent's permission
    expect(permissionsFor(parseRemoteMessage('/last'))).toEqual(['agents-view']);
    for (const c of ['/agents', '/agent <naam> <kaam>', '/log <agent>', '/last', '/errors']) expect(HELP_TEXT).toContain(c);
  });

  it('runs media on the server, logs every step with the user name, and /log /last show it', async () => {
    const { remote, log, sent, executed } = setup();
    await remote.handle(msg(OWNER, '/agent media Kesariya chalao'), OWNER);
    expect(executed).toEqual([{ action: 'spotify_play', query: 'Kesariya' }]);
    expect(sent.at(-1)!.text).toBe('✅ Spotify pe Kesariya chala diya.');
    const ev = log.recent({ agent: 'media' });
    expect(ev.map((e) => e.type)).toEqual(['input', 'action', 'result']);
    expect(ev.every((e) => e.source === 'telegram' && e.user === 'Owner')).toBe(true);
    await remote.handle(msg(OWNER, '/log gaana'), OWNER);
    expect(sent.at(-1)!.text).toMatch(/^Media \(last 10\):\n.*INPUT \(Owner\): Kesariya chalao/);
    await remote.handle(msg(OWNER, '/agents'), OWNER);
    expect(sent.at(-1)!.text).toMatch(/⚪ Media: idle/);
  });

  it('comms is handed to the bot: a guest needs the permission, and the owner confirms', async () => {
    const { remote, access, log, sent, acts } = setup();
    access.addUser({ id: GUEST, name: 'Rahul', role: 'trusted' });
    await remote.handle(msg(GUEST, '/agent comms papa ko call karo'), OWNER);
    expect(sent.at(-1)).toEqual({ chat: GUEST, text: NO_PERMISSION });
    expect(log.recent()).toEqual([]); // refused before the agent ran
    access.update(GUEST, { permissions: ['chat', 'comms', 'phone', 'agents-view'] });
    await remote.handle(msg(GUEST, '/agent comms papa ko call karo'), OWNER);
    expect(acts).toEqual([]);
    expect(sent.some((s) => s.chat === OWNER && /Rahul .*call karu\?/s.test(s.text))).toBe(true);
    expect(log.state_('comms').status).toBe('waiting-confirm');
    expect(log.recent({ agent: 'safety' }).at(-1)!.text).toMatch(/Owner confirm ka intezaar/);
    await remote.handle(msg(GUEST, '/agent safety'), OWNER); // needs agents-view; only looks, does not cancel
    expect(sent.at(-1)!.text).toBe('Confirm pending: phone: call');
    await remote.handle(msg(OWNER, 'haan'), OWNER);
    expect(acts).toEqual([{ action: 'call', number: '919876543210', confirm: true }]);
  });

  it('a delegated command still needs its own permission (vision screenshot needs pc)', async () => {
    const { remote, access, sent, executed } = setup();
    access.addUser({ id: GUEST, name: 'G', role: 'guest' });
    access.update(GUEST, { permissions: ['chat', 'agents-view'] });
    await remote.handle(msg(GUEST, '/agent vision screenshot'), OWNER);
    expect(executed).toEqual([]);
    expect(sent.at(-1)!.text).toBe(NO_PERMISSION);
  });

  it('a disabled agent says so; unknown and empty commands help; /errors lists errors', async () => {
    const { remote, log, sent } = setup();
    log.setEnabled('media', false);
    await remote.handle(msg(OWNER, '/agent media lofi'), OWNER);
    expect(sent.at(-1)!.text).toBe('Media agent band hai, AGENTS tab se on karo.');
    await remote.handle(msg(OWNER, '/agent medai lofi'), OWNER);
    expect(sent.at(-1)!.text).toMatch(/"medai" naam ka koi agent nahi hai\. Kya aapka matlab "media"/);
    await remote.handle(msg(OWNER, '/agent home'), OWNER);
    expect(sent.at(-1)!.text).toMatch(/^Home: /);
    await remote.handle(msg(OWNER, '/agent home dance karo'), OWNER);
    await remote.handle(msg(OWNER, '/errors'), OWNER);
    expect(sent.at(-1)!.text).toMatch(/Last errors:\n.*\[Media\].*band hai[\s\S]*\[Home\].*Aise likho/);
  });

  it('reminder saves a task through the bot', async () => {
    const { remote, sent } = setup();
    await remote.handle(msg(OWNER, '/agent reminder kal 7 baje doodh lana'), OWNER);
    expect(sent.at(-1)!.text).toBe('✅ Task add ho gaya: kal 7 baje doodh lana');
  });
});

describe('agent log file', () => {
  it('writes jsonl, masks secrets, reloads, and rotates over 5 MB', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-agents-'));
    const log = new AgentLog(dir);
    log.add({ agentId: 'comms', type: 'action', text: 'call 9876543210 token 123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ1234567', source: 'telegram', user: 'Owner' });
    const file = path.join(dir, 'agent-logs.jsonl');
    const line = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    expect(line.text).toBe('call +91 98xxxxx210 token [secret]');
    expect(new AgentLog(dir).recent()).toHaveLength(1);
    fs.appendFileSync(file, 'x'.repeat(5 * 1024 * 1024));
    log.add({ agentId: 'media', type: 'input', text: 'next', source: 'chat' });
    expect(fs.readdirSync(dir).some((f) => /^agent-logs-.+\.jsonl$/.test(f))).toBe(true);
    expect(fs.statSync(file).size).toBeLessThan(1000);
  });
});

describe('agent endpoints', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ag-')), 'j.db') }));
  });
  afterAll(async () => {
    await app.close();
  });
  const h = { host: 'localhost:3001' };
  it('status, dashboard events (no forged telegram source), on/off, localhost only', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/agents/status', headers: h })).json().agents).toHaveLength(13); // + files, browser, coder, library
    const post = await app.inject({ method: 'POST', url: '/api/agents/logs', headers: h, payload: { events: [{ id: 'abcd-1', agentId: 'media', type: 'input', text: 'x', source: 'chat' }, { id: 'abcd-1', agentId: 'media', type: 'input', text: 'x', source: 'chat' }] } });
    expect(post.json()).toEqual({ added: 1 });
    expect((await app.inject({ method: 'POST', url: '/api/agents/logs', headers: h, payload: { events: [{ agentId: 'media', type: 'input', text: 'x', source: 'telegram' }] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/agents/media/enabled', headers: h, payload: { enabled: false } })).json()).toMatchObject({ id: 'media', enabled: false });
    expect((await app.inject({ method: 'GET', url: '/api/agents/logs?agent=media&limit=5', headers: h })).json().events).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/agents/status', headers: { host: '10.1.1.1:3001' } })).statusCode).toBe(403);
  });
});
