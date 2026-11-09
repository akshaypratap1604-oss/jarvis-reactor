import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramProvider } from '../src/ai/providers/telegram.js';
import { PcController } from '../src/pc/controller.js';
import { matchCommand } from '../../src/voice/commands.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-tg-'));
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});
const dir = () => {
  const d = tmp();
  dirs.push(d);
  return d;
};
const updates = (chatId: number, type = 'private', isBot = false) => json({ ok: true, result: [{ message: { chat: { id: chatId, type }, from: { is_bot: isBot } } }] });

describe('TelegramProvider', () => {
  it('finds the chat that pressed START, pins it, and sends the text', async () => {
    const d = dir();
    const calls: { url: string; body: any }[] = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, body: JSON.parse(String(init?.body ?? '{}')) });
      return u.endsWith('/getUpdates') ? updates(777) : json({ ok: true, result: {} });
    }) as unknown as typeof fetch;
    const tg = new TelegramProvider(() => 'TOKEN', d, fetchFn);
    await tg.send('  download   ho gaya ');
    const send = calls.find((c) => c.url.endsWith('/sendMessage'))!;
    expect(send.url).toContain('/botTOKEN/');
    expect(send.body).toEqual({ chat_id: 777, text: 'download ho gaya' });
    expect(JSON.parse(fs.readFileSync(path.join(d, 'telegram.json'), 'utf8'))).toEqual({ chatId: 777 });
    // second send: pinned chat, no getUpdates again
    calls.length = 0;
    await new TelegramProvider(() => 'TOKEN', d, fetchFn).send('again');
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['sendMessage']);
  });

  it('ignores group chats and bots when linking, and asks for START', async () => {
    const fetchFn = vi.fn(async () => updates(5, 'group')) as unknown as typeof fetch;
    await expect(new TelegramProvider(() => 'T', dir(), fetchFn).send('hi')).rejects.toThrow(/press START/);
    const botFetch = vi.fn(async () => updates(6, 'private', true)) as unknown as typeof fetch;
    await expect(new TelegramProvider(() => 'T', dir(), botFetch).send('hi')).rejects.toThrow(/press START/);
  });

  it('fails with MISSING_KEY without a token and INVALID_KEY on 401', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    await expect(new TelegramProvider(() => undefined, dir(), fetchFn).send('x')).rejects.toMatchObject({ code: 'MISSING_KEY' });
    expect(fetchFn).not.toHaveBeenCalled();
    const bad = vi.fn(async () => json({ ok: false, error_code: 401, description: 'Unauthorized' }, 401)) as unknown as typeof fetch;
    await expect(new TelegramProvider(() => 'bad', dir(), bad).testConnection()).rejects.toMatchObject({ code: 'INVALID_KEY' });
  });
});

describe('phone_message action', () => {
  const win = (notify?: (t: string) => Promise<void>) => new PcController({ dataDir: dir(), platform: 'win32', notify });

  it('sends through notify and reports ok', async () => {
    const notify = vi.fn(async () => {});
    const res = await win(notify).execute({ action: 'phone_message', text: 'hello' });
    expect(res).toMatchObject({ ok: true, code: 'ok' });
    expect(notify).toHaveBeenCalledWith('hello');
  });

  it('maps a missing setup, an unlinked chat and other failures to distinct codes', async () => {
    expect((await win().execute({ action: 'phone_message', text: 'x' })).code).toBe('no_key');
    const missing = Object.assign(new Error('no key'), { code: 'MISSING_KEY' });
    expect((await win(async () => { throw missing; }).execute({ action: 'phone_message', text: 'x' })).code).toBe('no_key');
    expect((await win(async () => { throw new Error('Open your bot in Telegram and press START, then try again.'); }).execute({ action: 'phone_message', text: 'x' })).code).toBe('not_linked');
    expect((await win(async () => { throw new Error('boom'); }).execute({ action: 'phone_message', text: 'x' })).code).toBe('failed');
  });
});

describe('phone-message voice rule', () => {
  const run = (phrase: string) => {
    const pc = vi.fn();
    const m = matchCommand(phrase);
    if (m) m.command.action({ say: vi.fn(), openApp: vi.fn(), openDesktopApp: vi.fn(), openUrl: vi.fn(), pc, confirm: vi.fn(), stopListening: vi.fn() }, m.args, m.text, phrase);
    return { rule: m?.command.name ?? null, pc };
  };

  it.each([
    ['telegram pe bhej do download ho gaya', 'download ho gaya'],
    ['phone par message bhejo kaam ho gaya', 'kaam ho gaya'],
    ['send message to my phone hello there', 'hello there'],
    ['download ho gaya phone pe bhej do', 'download ho gaya'],
    ['Jarvis telegram par message bhejo meeting 5 baje hai', 'meeting 5 baje hai'],
  ])('%s -> phone message', (phrase, text) => {
    const { rule, pc } = run(phrase);
    expect(rule).toBe('phone-message');
    expect(pc.mock.calls[0]![0]).toEqual({ action: 'phone_message', text });
  });

  it('does not steal other commands', () => {
    expect(run('type hello world').rule).toBe('type-text');
    expect(run('phone kholo').rule).not.toBe('phone-message');
    expect(run('play believer on spotify').rule).not.toBe('phone-message');
  });
});