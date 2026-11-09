import { describe, expect, it } from 'vitest';
import { PhoneAssistant, type PhoneAssistantDeps } from '../src/pc/phone-assistant.js';
import { parseRemoteMessage } from '../src/telegram/remote.js';
import type { PhoneAction, PhoneResult } from '../src/pc/adb.js';

// The message that used to reach only the chat model, which answered "I cannot send messages on Instagram".
const REAL = "phone se akshay ko instagram pa messeage bhej ki 'ma ghar pa hu'";

function setup(over: Partial<PhoneAssistantDeps> = {}, result: (a: PhoneAction) => PhoneResult = () => ({ ok: true, code: 'ok', message: 'done' })) {
  const acts: PhoneAction[] = [];
  const photos: string[] = [];
  let clock = 1_000_000;
  const assistant = new PhoneAssistant({
    phone: {
      act: async (a) => {
        acts.push(a);
        return a.action === 'screenshot' ? { ok: true, code: 'ok', message: 'shot', path: 'D:\\data\\phone-screenshot.png' } : result(a);
      },
    },
    contacts: { all: () => ({ mummy: '919876543210' }) },
    instagram: { get: (n: string) => (n.toLowerCase() === 'akshay' ? { name: 'akshay', username: '_akshay1604' } : null) },
    sendPhoto: async (p) => {
      photos.push(p);
      return true;
    },
    now: () => clock,
    ...over,
  });
  return { assistant, acts, photos, tick: (ms: number) => (clock += ms) };
}

describe('parsing the dashboard wording', () => {
  it('understands misspelt "message" and single-quoted text', () => {
    expect(parseRemoteMessage(REAL)).toEqual({ kind: 'insta_message', to: 'akshay', text: 'ma ghar pa hu' });
    expect(parseRemoteMessage("instagram pe mesage kr akshay ko 'hi'")).toEqual({ kind: 'insta_message', to: 'akshay', text: 'hi' });
    expect(parseRemoteMessage('akshay ko massage bhej de instagram pa "kal milte hain"')).toEqual({ kind: 'insta_message', to: 'akshay', text: 'kal milte hain' });
  });

  it('keeps an apostrophe inside a word as text (it is refused later, never cut off)', () => {
    expect(parseRemoteMessage("instagram pa akshay ko message kr it's done")).toEqual({ kind: 'insta_message', to: 'akshay', text: "it's done" }); // spoken form: the words after the verb
    expect(parseRemoteMessage('instagram pa akshay ko message kr "it\'s done"')).toEqual({ kind: 'insta_message', to: 'akshay', text: "it's done" });
  });
});

describe('PhoneAssistant', () => {
  it('asks before sending an Instagram message, sends it on "ha", and sends the screen to Telegram as proof', async () => {
    const { assistant, acts, photos } = setup();
    const ask = await assistant.handle(REAL);
    expect(ask).toContain('@_akshay1604');
    expect(ask).toContain('ma ghar pa hu');
    expect(acts).toEqual([]);
    const done = await assistant.handle('ha');
    expect(acts).toEqual([{ action: 'instagram_message', username: '_akshay1604', text: 'ma ghar pa hu', confirm: true }, { action: 'screenshot' }]);
    expect(done).toContain('भेज दिया'); // Hinglish in, Hindi out
    expect(done).toContain('Telegram');
    expect(photos).toEqual(['D:\\data\\phone-screenshot.png']);
  });

  it('answers in English when the user wrote English', async () => {
    const { assistant } = setup();
    expect(await assistant.handle('instagram dm "hello"')).toContain('I did not catch that fully'); // nobody named
    const ask = await assistant.handle('instagram dm akshay ko "see you at home"');
    expect(ask).toContain('Send "see you at home" to @_akshay1604 on Instagram?');
    expect(await assistant.handle('yes')).toContain('Instagram message sent to @_akshay1604');
  });

  it('does nothing without a yes: another message cancels, and a lone "ha" is just chat', async () => {
    const a = setup();
    await a.assistant.handle(REAL);
    expect(await a.assistant.handle('aaj mausam kaisa hai')).toBeNull(); // goes to the chat model, cancels the question
    expect(await a.assistant.handle('ha')).toBeNull();
    expect(a.acts).toEqual([]);

    const b = setup();
    expect(await b.assistant.handle('ha')).toBeNull();
    expect(b.acts).toEqual([]);
  });

  it('lets the question lapse after a minute', async () => {
    const { assistant, acts, tick } = setup();
    await assistant.handle(REAL);
    tick(61_000);
    expect(await assistant.handle('ha')).toContain('समय निकल गया');
    expect(acts).toEqual([]);
  });

  it('refuses text the phone cannot type, and unknown people', async () => {
    const { assistant, acts } = setup();
    expect(await assistant.handle('instagram pa akshay ko message kr "hi \u{1F600}"')).toContain('English letters'); // emoji cannot be typed (Devanagari is spelled out in Roman letters instead)
    expect(await assistant.handle('instagram pa chacha ko message kr "hi"')).toContain('username');
    expect(await assistant.handle('ha')).toBeNull(); // nothing is waiting
    expect(acts).toEqual([]);
  });

  it('takes an @username that is not saved', async () => {
    const { assistant, acts } = setup();
    expect(await assistant.handle('instagram pa @papa_01 ko message kr "hi"')).toContain('@papa_01');
    await assistant.handle('yes');
    expect(acts[0]).toEqual({ action: 'instagram_message', username: 'papa_01', text: 'hi', confirm: true });
  });

  it('calls only after a yes, by number or saved name, normal or WhatsApp', async () => {
    const { assistant, acts } = setup();
    expect(await assistant.handle('9917793216 ko call kr')).toContain('9917793216');
    expect(acts).toEqual([]);
    await assistant.handle('haan');
    expect(acts).toEqual([{ action: 'call', number: '9917793216', confirm: true }]);

    await assistant.handle('whatsapp se mummy ko call kr');
    await assistant.handle('ha');
    expect(acts.at(-1)).toEqual({ action: 'whatsapp_call', number: '919876543210', confirm: true });

    expect(await assistant.handle('chacha ko call kr')).toContain('save नहीं');
  });

  it('runs the no-risk jobs at once: screenshot to Telegram, open an app, end a call', async () => {
    const { assistant, acts, photos } = setup();
    expect(await assistant.handle('phone ka screenshot bhej')).toContain('Telegram पर भेज दिया');
    expect(photos).toHaveLength(1);
    expect(await assistant.handle('phone me youtube khol')).toContain('youtube');
    expect(await assistant.handle('call kaat do')).toContain('काट दी');
    expect(acts).toEqual([{ action: 'screenshot' }, { action: 'open_app', name: 'youtube' }, { action: 'end_call' }]);
  });

  it('is honest when there is no phone or the phone refuses', async () => {
    const none = setup({}, () => ({ ok: false, code: 'no_device', message: 'No phone' }));
    await none.assistant.handle('phone me youtube khol');
    expect(await none.assistant.handle('phone me youtube khol')).toContain('Devices');

    const failed = setup({}, () => ({ ok: false, code: 'failed', message: 'Could not find the Message button' }));
    await failed.assistant.handle(REAL);
    const out = await failed.assistant.handle('ha');
    expect(out).toContain('नहीं हो पाया');
    expect(out).toContain('Could not find the Message button');
    expect(out).not.toContain('भेज दिया');
    expect(failed.photos).toEqual([]); // no "proof" screenshot for a message that did not go
  });

  it('leaves ordinary chat and PC commands to the others', async () => {
    const { assistant, acts } = setup();
    for (const text of ['tum kon ho', 'chrome kholo', 'screenshot lo', 'volume kam karo', 'mummy ko whatsapp pe message kr ki main aa raha hu']) {
      expect(await assistant.handle(text)).toBeNull();
    }
    expect(acts).toEqual([]);
  });
});
