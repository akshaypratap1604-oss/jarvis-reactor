import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ContactStore, contactKey, maskNumber, normalizeNumber } from '../src/pc/contacts.js';
import { PcController, type PcAction, type PcResult, type Runner } from '../src/pc/controller.js';
import { TelegramRemote, parseRemoteMessage, type RemoteDeps } from '../src/telegram/remote.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wa-'));

describe('contacts', () => {
  it('normalises names and Indian numbers', () => {
    expect(contactKey('Mumma')).toBe('mummy');
    expect(contactKey('meri Maa')).toBe('mummy');
    expect(contactKey('Papa ji')).toBe('papa');
    expect(contactKey('Rahul')).toBe('rahul');
    expect(normalizeNumber('98765 43210')).toBe('919876543210');
    expect(normalizeNumber('+91-98765-43210')).toBe('919876543210');
    expect(normalizeNumber('09876543210')).toBe('919876543210');
    expect(normalizeNumber('12345')).toBeNull();
    expect(maskNumber('919876543210')).toBe('+91 98xxxxx210');
  });
  it('saves and finds by any alias', () => {
    const store = ContactStore.inDir(tmp());
    expect(store.set('mummy', '9876543210')).toEqual({ name: 'mummy', number: '919876543210' });
    expect(store.get('mom')).toEqual({ name: 'mummy', number: '919876543210' });
    expect(store.get('papa')).toBeNull();
  });
});

describe('parseRemoteMessage: WhatsApp', () => {
  it('understands the screenshot request from the chat', () => {
    expect(parseRemoteMessage('Screenshot le kar whatsapp ma mummy ko send kar de')).toEqual({
      kind: 'pc', action: { action: 'whatsapp_send', to: 'mummy', screenshot: true }, dangerous: true,
    });
    expect(parseRemoteMessage('mummy ko whatsapp pe screenshot bhej do')).toMatchObject({ action: { to: 'mummy', screenshot: true } });
    expect(parseRemoteMessage('send screenshot to papa on whatsapp')).toMatchObject({ action: { to: 'papa', screenshot: true } });
    // Without the word "whatsapp" (as typed in Telegram):
    expect(parseRemoteMessage('screenshot lekar mummy ko bhej de')).toMatchObject({ kind: 'pc', action: { action: 'whatsapp_send', to: 'mummy', screenshot: true } });
    expect(parseRemoteMessage('papa ko screenshot bhejo')).toMatchObject({ action: { to: 'papa', screenshot: true } });
  });
  it('a screenshot for me comes back here, not over WhatsApp', () => {
    const shot = { kind: 'pc', action: { action: 'screenshot' } };
    expect(parseRemoteMessage('screenshot bhej na ha')).toEqual(shot);
    expect(parseRemoteMessage('mujhe screenshot bhej do')).toEqual(shot);
    expect(parseRemoteMessage('ss chahiye')).toEqual(shot);
    expect(parseRemoteMessage('screenshot kaise lete hai')).toMatchObject({ kind: 'ask' });
  });
  it('takes the message text after "ki" in the user’s own words', () => {
    expect(parseRemoteMessage('Mummy ko whatsapp kar do ki Main 8 baje tak aa jaunga')).toEqual({
      kind: 'pc', action: { action: 'whatsapp_send', to: 'mummy', text: 'Main 8 baje tak aa jaunga' }, dangerous: true,
    });
    expect(parseRemoteMessage('whatsapp pe papa ko bol do ki khana kha liya')).toMatchObject({ action: { to: 'papa', text: 'khana kha liya' } });
    expect(parseRemoteMessage('/whatsapp didi hello')).toMatchObject({ action: { to: 'didi', text: 'hello' } });
    // Exactly what was typed in Telegram, without the word "whatsapp":
    expect(parseRemoteMessage('Mummy ko message kr " ma ghar pauch gaya"')).toEqual({
      kind: 'pc', action: { action: 'whatsapp_send', to: 'mummy', text: 'ma ghar pauch gaya' }, dangerous: true,
    });
    expect(parseRemoteMessage('papa ko msg kar do main aa gaya')).toMatchObject({ action: { to: 'papa', text: 'main aa gaya' } });
    expect(parseRemoteMessage('mummy ko message bhej do ki khana kha liya')).toMatchObject({ action: { to: 'mummy', text: 'khana kha liya' } });
    expect(parseRemoteMessage('/wa mummy screenshot')).toMatchObject({ action: { to: 'mummy', screenshot: true } });
  });
  it('asks back instead of guessing, and leaves normal chat alone', () => {
    expect(parseRemoteMessage('whatsapp pe screenshot bhej do')).toMatchObject({ kind: 'say' });
    expect(parseRemoteMessage('mummy ko whatsapp kar do')).toMatchObject({ kind: 'say' });
    expect(parseRemoteMessage('whatsapp kya hota hai')).toMatchObject({ kind: 'ask' });
    expect(parseRemoteMessage('mummy ko bol do main aa raha hu')).toMatchObject({ kind: 'ask' });
  });
  it('saves contacts from a slash command or a sentence', () => {
    expect(parseRemoteMessage('/contact mummy 98765 43210')).toEqual({ kind: 'contact_save', name: 'mummy', number: '98765 43210' });
    expect(parseRemoteMessage('papa ka number 9876543210 save kar do')).toEqual({ kind: 'contact_save', name: 'papa', number: '9876543210' });
    expect(parseRemoteMessage('/contacts')).toEqual({ kind: 'contacts' });
  });
});

function fakeRunner(): Runner & { scripts: string[] } {
  const scripts: string[] = [];
  return {
    scripts,
    powershell: vi.fn(async (s: string) => {
      scripts.push(s);
      return s.includes('CopyFromScreen') ? 'C:\\shot.png' : 'sent';
    }),
    launch: vi.fn(),
    run: vi.fn(async () => {}),
    hasProtocol: vi.fn(async () => true),
  };
}

describe('PcController whatsapp_send', () => {
  it('refuses unknown contacts and asks before sending', async () => {
    const dataDir = tmp();
    const runner = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    expect((await pc.execute({ action: 'whatsapp_send', to: 'mummy', screenshot: true })).code).toBe('no_contact');
    ContactStore.inDir(dataDir).set('mummy', '9876543210');
    const ask = await pc.execute({ action: 'whatsapp_send', to: 'mom', screenshot: true });
    expect(ask).toMatchObject({ code: 'needs_confirm', label: 'mummy (+91 98xxxxx210)' });
    expect(runner.scripts).toHaveLength(0); // nothing touched the PC yet
  });
  it('opens the chat by number and never puts the text into the script as code', async () => {
    const dataDir = tmp();
    ContactStore.inDir(dataDir).set('mummy', '9876543210');
    const runner = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    const r = await pc.execute({ action: 'whatsapp_send', to: 'mummy', text: "'; Remove-Item C:\\ -Recurse; '", screenshot: true, confirm: true });
    expect(r).toMatchObject({ ok: true, label: 'mummy', path: 'C:\\shot.png' });
    const wa = runner.scripts.find((s) => s.includes('whatsapp://send'))!;
    expect(wa).toContain('phone=919876543210');
    expect(wa).not.toContain('Remove-Item');
  });
  it('reports a locked PC', async () => {
    const dataDir = tmp();
    ContactStore.inDir(dataDir).set('papa', '9876543210');
    const runner = fakeRunner();
    runner.powershell = vi.fn(async (s: string) => (s.includes('whatsapp://') ? 'locked' : 'C:\\shot.png'));
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    expect((await pc.execute({ action: 'whatsapp_send', to: 'papa', text: 'hi', confirm: true })).code).toBe('locked');
  });
});

describe('TelegramRemote WhatsApp flow', () => {
  function setup(results: (a: PcAction) => PcResult) {
    const replies: string[] = [];
    const photos: string[] = [];
    const executed: PcAction[] = [];
    const saved: Record<string, string> = {};
    const deps: RemoteDeps = {
      telegram: {
        hasToken: () => true,
        pinnedChat: () => 1,
        poll: vi.fn(async () => ({ next: 0, messages: [] })),
        replyTo: async (_c: number, t: string) => void replies.push(t),
        sendPhotoTo: async (_c: number, p: string) => void photos.push(p),
      },
      pc: { execute: async (a: PcAction) => (executed.push(a), results(a)) },
      contacts: {
        set: (n: string, num: string) => ((saved[n] = `91${num}`), { name: n, number: `91${num}` }),
        all: () => saved,
      },
      ask: async (t) => `AI: ${t}`,
      log: { info: () => {}, warn: () => {} },
      now: () => 1000,
    };
    const remote = new TelegramRemote(deps);
    const send = (text: string) => remote.handle({ updateId: 1, chatId: 1, chatType: 'private', fromBot: false, text }, 1);
    return { send, replies, photos, executed, saved };
  }

  it('asks "bhejun?", sends only after "haan", and shows the screen afterwards', async () => {
    const t = setup((a) =>
      a.action === 'whatsapp_send' && !a.confirm
        ? { ok: false, code: 'needs_confirm', message: 'confirm', label: 'mummy (+91 98xxxxx210)', needsConfirm: true }
        : { ok: true, code: 'ok', message: 'sent', label: 'mummy', path: 'C:\\after.png' },
    );
    await t.send('Screenshot le kar whatsapp ma mummy ko send kar de');
    expect(t.replies.at(-1)).toContain('mummy (+91 98xxxxx210) ko WhatsApp pe PC ka screenshot bhejun?');
    await t.send('haan');
    expect(t.executed.at(-1)).toMatchObject({ action: 'whatsapp_send', to: 'mummy', screenshot: true, confirm: true });
    expect(t.replies.at(-1)).toContain('bhej diya');
    expect(t.photos).toEqual(['C:\\after.png']);
  });
  it('explains how to save a missing contact', async () => {
    const t = setup(() => ({ ok: false, code: 'no_contact', message: 'none' }));
    await t.send('mummy ko whatsapp pe screenshot bhej do');
    expect(t.replies.at(-1)).toContain('/contact mummy');
    await t.send('/contact mummy 9876543210');
    expect(t.saved).toEqual({ mummy: '919876543210' });
  });
  it('"haan" without a waiting WhatsApp message is just chat, and never confirms a shutdown', async () => {
    const t = setup(() => ({ ok: true, code: 'ok', message: 'x' }));
    await t.send('haan');
    expect(t.replies.at(-1)).toBe('AI: haan');
    await t.send('/shutdown');
    await t.send('ok');
    expect(t.executed.some((a) => a.action === 'shutdown')).toBe(false);
  });
});
