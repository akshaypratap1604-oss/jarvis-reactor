import { describe, expect, it, vi } from 'vitest';
import { TelegramRemote, parsePhone, parseRemoteMessage, type RemoteDeps } from '../src/telegram/remote.js';
import type { IncomingMessage } from '../src/ai/providers/telegram.js';
import type { PcAction } from '../src/pc/controller.js';
import type { PhoneAction } from '../src/pc/adb.js';

const OWNER = 111;
const msg = (text: string, over: Partial<IncomingMessage> = {}): IncomingMessage => ({
  updateId: 1,
  chatId: OWNER,
  chatType: 'private',
  fromBot: false,
  text,
  ...over,
});

function setup(over: Partial<RemoteDeps> = {}) {
  const replies: string[] = [];
  const photos: string[] = [];
  const executed: PcAction[] = [];
  let clock = 1_000_000;
  const deps: RemoteDeps = {
    telegram: {
      hasToken: () => true,
      pinnedChat: () => OWNER,
      poll: vi.fn(async () => ({ next: 0, messages: [] })),
      replyTo: async (_c: number, t: string) => void replies.push(t),
      sendPhotoTo: async (_c: number, p: string) => void photos.push(p),
    },
    pc: {
      execute: async (a: PcAction) => {
        executed.push(a);
        return { ok: true, code: 'ok', message: `done ${a.action}`, path: a.action === 'screenshot' ? 'C:\\shot.png' : undefined };
      },
    },
    ask: async (t) => `AI: ${t}`,
    log: { info: () => {}, warn: () => {} },
    now: () => clock,
    ...over,
  };
  return { remote: new TelegramRemote(deps), replies, photos, executed, tick: (ms: number) => (clock += ms) };
}

describe('parseRemoteMessage', () => {
  it('maps slash commands to whitelisted actions', () => {
    expect(parseRemoteMessage('/open chrome')).toEqual({ kind: 'pc', action: { action: 'open_app', name: 'chrome' } });
    expect(parseRemoteMessage('/volup 3')).toEqual({ kind: 'pc', action: { action: 'volume', direction: 'up', steps: 3 } });
    expect(parseRemoteMessage('/light off')).toEqual({ kind: 'pc', action: { action: 'device', target: 'light', state: 'off' } });
    expect(parseRemoteMessage('/screenshot@my_bot')).toEqual({ kind: 'pc', action: { action: 'screenshot' } });
    expect(parseRemoteMessage('/shutdown')).toMatchObject({ kind: 'pc', dangerous: true });
  });
  it('rejects bad arguments instead of guessing', () => {
    expect(parseRemoteMessage('/open')).toEqual({ kind: 'help' });
    expect(parseRemoteMessage('/url javascript:alert(1)')).toEqual({ kind: 'help' });
    expect(parseRemoteMessage('/nonsense')).toEqual({ kind: 'help' });
  });
  it('understands short Hinglish phrases', () => {
    expect(parseRemoteMessage('Chrome kholo')).toEqual({ kind: 'pc', action: { action: 'open_app', name: 'chrome' } });
    expect(parseRemoteMessage('volume kam karo')).toEqual({ kind: 'pc', action: { action: 'volume', direction: 'down' } });
    expect(parseRemoteMessage('screenshot lo')).toEqual({ kind: 'pc', action: { action: 'screenshot' } });
    expect(parseRemoteMessage('pc band karo')).toMatchObject({ kind: 'pc', dangerous: true });
    expect(parseRemoteMessage('Close youtube')).toEqual({ kind: 'pc', action: { action: 'key', key: 'close_tab' } });
    expect(parseRemoteMessage('notepad band karo')).toEqual({ kind: 'pc', action: { action: 'close_app', name: 'notepad' } });
  });
  it('opens websites as links and plays music on the right service', () => {
    expect(parseRemoteMessage('Open youtube')).toEqual({ kind: 'pc', action: { action: 'open_url', url: 'https://www.youtube.com' } });
    expect(parseRemoteMessage('open youtube.web')).toEqual({ kind: 'pc', action: { action: 'open_url', url: 'https://www.youtube.com' } });
    expect(parseRemoteMessage('open github.com')).toEqual({ kind: 'pc', action: { action: 'open_url', url: 'https://github.com' } });
    expect(parseRemoteMessage('youtube pe arijit singh ke gaane chalao')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'arijit singh ke gaane' } });
    expect(parseRemoteMessage('kesariya spotify pe chalao')).toEqual({ kind: 'pc', action: { action: 'spotify_play', query: 'kesariya' } });
  });

  it('understands everyday music and search phrases', () => {
    expect(parseRemoteMessage('Play Bones song')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'bones' } });
    expect(parseRemoteMessage('YouTube ma bones song play kr de')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'bones song' } });
    expect(parseRemoteMessage('Play music')).toEqual({ kind: 'pc', action: { action: 'media', command: 'play_pause' } });
    expect(parseRemoteMessage('bones song youtube pa play kr de')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'bones song' } });
    expect(parseRemoteMessage('Search bones song')).toEqual({ kind: 'pc', action: { action: 'open_url', url: 'https://www.google.com/search?q=bones%20song' } });
    expect(parseRemoteMessage('Open Google and search for bones song')).toEqual({ kind: 'pc', action: { action: 'open_url', url: 'https://www.google.com/search?q=bones%20song' } });
  });

  it('sets an exact volume, alone or together with another request', () => {
    expect(parseRemoteMessage('volume 40 kar do')).toEqual({ kind: 'pc', action: { action: 'volume', direction: 'up', level: 40 } });
    expect(parseRemoteMessage('Mere laptop ma fadeed song play kar de 50 ki volume pa')).toEqual({
      kind: 'pc',
      action: { action: 'volume', direction: 'up', level: 50 },
      then: [{ action: 'youtube_play', query: 'fadeed' }],
    });
    expect(parseRemoteMessage('volume kam karo')).toEqual({ kind: 'pc', action: { action: 'volume', direction: 'down' } });
  });
  it('switches the Arduino light and fan', () => {
    expect(parseRemoteMessage('Light on')).toEqual({ kind: 'pc', action: { action: 'device', target: 'light', state: 'on' } });
    expect(parseRemoteMessage('fan off kar do')).toEqual({ kind: 'pc', action: { action: 'device', target: 'fan', state: 'off' } });
    expect(parseRemoteMessage('pankha chalu karo')).toEqual({ kind: 'pc', action: { action: 'device', target: 'fan', state: 'on' } });
    expect(parseRemoteMessage('sab band kar do')).toEqual({ kind: 'pc', action: { action: 'device', target: 'all', state: 'off' } });
  });
  it('sends ordinary conversation to the AI', () => {
    expect(parseRemoteMessage('kal mausam kaisa rahega')).toEqual({ kind: 'ask', text: 'kal mausam kaisa rahega' });
  });
});

describe('TelegramRemote.handle', () => {
  it('ignores every chat except the pinned private one', async () => {
    const { remote, replies, executed } = setup();
    await remote.handle(msg('/lock', { chatId: 999 }), OWNER);
    await remote.handle(msg('/lock', { chatType: 'group' }), OWNER);
    await remote.handle(msg('/lock', { fromBot: true }), OWNER);
    expect(executed).toEqual([]);
    expect(replies).toEqual([]);
  });

  it('runs a command and reports the result', async () => {
    const { remote, replies, executed } = setup();
    await remote.handle(msg('/lock'), OWNER);
    expect(executed).toEqual([{ action: 'lock' }]);
    expect(replies[0]).toContain('done lock');
  });

  it('sends the screenshot as a photo', async () => {
    const { remote, photos, replies } = setup();
    await remote.handle(msg('/screenshot'), OWNER);
    expect(photos).toEqual(['C:\\shot.png']);
    expect(replies).toEqual([]);
  });

  it('needs /confirm within 30 s for shutdown', async () => {
    const { remote, replies, executed, tick } = setup();
    await remote.handle(msg('/shutdown'), OWNER);
    expect(executed).toEqual([]);
    expect(replies[0]).toContain('/confirm');
    await remote.handle(msg('/confirm'), OWNER);
    expect(executed).toEqual([{ action: 'shutdown', confirm: true }]);

    await remote.handle(msg('/restart'), OWNER);
    tick(31_000);
    await remote.handle(msg('/confirm'), OWNER);
    expect(executed).toHaveLength(1); // expired: nothing ran
  });

  it('another message cancels a pending shutdown', async () => {
    const { remote, executed } = setup();
    await remote.handle(msg('/shutdown'), OWNER);
    await remote.handle(msg('/ping'), OWNER);
    await remote.handle(msg('/confirm'), OWNER);
    expect(executed).toEqual([]);
  });

  it('answers plain text with the AI, and survives an AI failure', async () => {
    const a = setup();
    await a.remote.handle(msg('kya haal hai'), OWNER);
    expect(a.replies).toEqual(['AI: kya haal hai']);
    const b = setup({ ask: async () => { throw new Error('down'); } });
    await b.remote.handle(msg('kya haal hai'), OWNER);
    expect(b.replies[0]).toContain('AI se jawab nahi');
  });
});

describe('TelegramRemote loop', () => {
  it('skips the backlog, then handles only new owner messages', async () => {
    const calls: number[] = [];
    let remote!: TelegramRemote;
    const executed: PcAction[] = [];
    const poll = vi.fn(async (offset: number) => {
      calls.push(offset);
      if (offset === -1) return { next: 51, messages: [] }; // backlog ends at 50
      remote.stop();
      return { next: 60, messages: [msg('/lock'), msg('/lock', { chatId: 5 })] };
    });
    const s = setup({
      telegram: { hasToken: () => true, pinnedChat: () => OWNER, poll, replyTo: async () => {}, sendPhotoTo: async () => {} },
      pc: { execute: async (a) => (executed.push(a), { ok: true, code: 'ok', message: 'ok' }) },
      sleep: async () => {},
    });
    remote = s.remote;
    remote.start();
    await vi.waitFor(() => expect(executed.length).toBe(1));
    expect(calls).toEqual([-1, 51]);
  });

  it('does nothing until a chat is pinned', async () => {
    const poll = vi.fn(async () => ({ next: 0, messages: [] }));
    let remote!: TelegramRemote;
    let sleeps = 0;
    const s = setup({
      telegram: { hasToken: () => true, pinnedChat: () => null, poll, replyTo: async () => {}, sendPhotoTo: async () => {} },
      sleep: async () => {
        if (++sleeps >= 2) remote.stop();
      },
    });
    remote = s.remote;
    remote.start();
    await vi.waitFor(() => expect(sleeps).toBeGreaterThanOrEqual(2));
    expect(poll).not.toHaveBeenCalled();
  });
});

describe('phone commands (connected phone over adb)', () => {
  it('understands the messages that used to get no answer', () => {
    expect(parseRemoteMessage('WhatsApp se 9917793216 ko call kr')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: '9917793216' });
    expect(parseRemoteMessage('Phone ma whatsapp open kr 9917793216 pa call kr')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: '9917793216' });
    expect(parseRemoteMessage('9917793216 pe call kr')).toEqual({ kind: 'phone_call', via: 'phone', to: '9917793216' });
    expect(parseRemoteMessage('99177 93216 ko call kar do')).toEqual({ kind: 'phone_call', via: 'phone', to: '9917793216' });
    expect(parseRemoteMessage('+91 99177 93216 ko whatsapp call lagao')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: '+919917793216' });
  });

  it('calls a saved contact by name', () => {
    expect(parseRemoteMessage('mummy ko call kr')).toEqual({ kind: 'phone_call', via: 'phone', to: 'mummy' });
    expect(parseRemoteMessage('whatsapp se mummy ko call kr')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: 'mummy' });
    expect(parseRemoteMessage('papa ji ko whatsapp call kr')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: 'papa ji' });
  });

  it('ends a call and opens apps without asking', () => {
    expect(parseRemoteMessage('call kaat do')).toEqual({ kind: 'phone', action: { action: 'end_call' } });
    expect(parseRemoteMessage('phone ma youtube khol')).toEqual({ kind: 'phone', action: { action: 'open_app', name: 'youtube' } });
    expect(parseRemoteMessage('Phone me whatsapp open kr')).toEqual({ kind: 'phone', action: { action: 'open_app', name: 'whatsapp' } });
  });

  it('asks who to call when no number or contact is given', () => {
    expect(parseRemoteMessage('phone se call kr')).toMatchObject({ kind: 'say' });
    expect(parseRemoteMessage('9917 ko call kr')).toMatchObject({ kind: 'ask' }); // too short to be a number: stays chat
  });

  it('leaves ordinary sentences and PC commands alone', () => {
    expect(parsePhone('call me later')).toBeNull();
    expect(parsePhone('phone par call aa raha hai')).toBeNull();
    expect(parsePhone('chrome kholo')).toBeNull();
    expect(parseRemoteMessage('chrome kholo')).toEqual({ kind: 'pc', action: { action: 'open_app', name: 'chrome' } });
    expect(parseRemoteMessage('mummy ko whatsapp pe screenshot bhej do')).toMatchObject({ kind: 'pc', action: { action: 'whatsapp_send' } });
  });

  const phoneSetup = (over: Partial<RemoteDeps> = {}) => {
    const acts: PhoneAction[] = [];
    const base = setup({
      phone: {
        act: async (a) => {
          acts.push(a);
          return { ok: true, code: 'ok', message: a.action === 'whatsapp_call' ? 'WhatsApp call started' : `phone did ${a.action}` };
        },
      },
      ...over,
    });
    return { ...base, acts };
  };

  it('asks before calling, then calls on "haan"', async () => {
    const { remote, replies, acts } = phoneSetup();
    await remote.handle(msg('WhatsApp se 9917793216 ko call kr'), OWNER);
    expect(replies.at(-1)).toContain('9917793216 ko WhatsApp pe call karu?');
    expect(acts).toEqual([]);
    await remote.handle(msg('haan'), OWNER);
    expect(acts).toEqual([{ action: 'whatsapp_call', number: '9917793216', confirm: true }]);
    expect(replies.at(-1)).toBe('✅ WhatsApp call started');
  });

  it('also accepts /confirm, and a normal call goes out as a phone call', async () => {
    const { remote, acts } = phoneSetup();
    await remote.handle(msg('9917793216 pe call kr'), OWNER);
    await remote.handle(msg('/confirm'), OWNER);
    expect(acts).toEqual([{ action: 'call', number: '9917793216', confirm: true }]);
  });

  it('does not call when something else is written, or when 30 seconds pass', async () => {
    const a = phoneSetup();
    await a.remote.handle(msg('9917793216 ko call kr'), OWNER);
    await a.remote.handle(msg('screenshot lo'), OWNER); // cancels the waiting call
    await a.remote.handle(msg('haan'), OWNER); // nothing waits any more: this is just chat
    expect(a.acts).toEqual([]);
    expect(a.replies.at(-1)).toBe('AI: haan');

    const b = phoneSetup();
    await b.remote.handle(msg('9917793216 ko call kr'), OWNER);
    b.tick(31_000);
    await b.remote.handle(msg('haan'), OWNER);
    expect(b.acts).toEqual([]);
    expect(b.replies.at(-1)).toContain('30 sec nikal gaye');
  });

  it('runs end call and open app straight away', async () => {
    const { remote, replies, acts } = phoneSetup();
    await remote.handle(msg('call kaat do'), OWNER);
    await remote.handle(msg('phone me youtube khol'), OWNER);
    expect(acts).toEqual([{ action: 'end_call' }, { action: 'open_app', name: 'youtube' }]);
    expect(replies).toEqual(['✅ phone did end_call', '✅ phone did open_app']);
  });

  it('calls a saved contact, and asks to save an unknown one', async () => {
    const contacts = { set: () => null, all: () => ({ mummy: '919876543210' }) };
    const { remote, replies, acts } = phoneSetup({ contacts });
    await remote.handle(msg('mummy ko call kr'), OWNER);
    expect(replies.at(-1)).toContain('mummy (');
    await remote.handle(msg('haan'), OWNER);
    expect(acts).toEqual([{ action: 'call', number: '919876543210', confirm: true }]);

    await remote.handle(msg('chacha ko call kr'), OWNER);
    expect(replies.at(-1)).toContain('/contact chacha');
    expect(acts).toHaveLength(1);
  });

  it('sends the phone screen to Telegram, and the PC screen is still the PC screen', async () => {
    expect(parseRemoteMessage('phone ka screenshot bhej')).toEqual({ kind: 'phone', action: { action: 'screenshot' } });
    expect(parseRemoteMessage('mere phone ki screen ka screenshot bhej do')).toEqual({ kind: 'phone', action: { action: 'screenshot' } });
    expect(parseRemoteMessage('mobile ka ss bhej')).toEqual({ kind: 'phone', action: { action: 'screenshot' } });
    expect(parseRemoteMessage('screenshot lo')).toEqual({ kind: 'pc', action: { action: 'screenshot' } });

    const { remote, photos, replies } = phoneSetup({
      phone: { act: async () => ({ ok: true, code: 'ok', message: 'Phone screenshot ready', path: 'D:\\data\\phone-screenshot.png' }) },
    });
    await remote.handle(msg('phone ka screenshot bhej'), OWNER);
    expect(photos).toEqual(['D:\\data\\phone-screenshot.png']);
    expect(replies).toEqual([]);
  });

  it('does not pretend: an app-open sentence with extra jobs is refused, not turned into a bare "opened"', async () => {
    // Reels are a real job now (asks "haan?" first), so the refused example is a screenshot on top of an app-open.
    expect(parseRemoteMessage('phone me instagram khol aur reel like kr')).toMatchObject({ kind: 'phone', action: { action: 'instagram_reels', like: true } });
    expect(parseRemoteMessage('phone me instagram khol aur screenshot bhej')).toMatchObject({ kind: 'say' });
    const { remote, replies, acts } = phoneSetup();
    await remote.handle(msg('phone me instagram khol aur screenshot bhej'), OWNER);
    expect(acts).toEqual([]);
    expect(replies.at(-1)).toContain('ek hi kaam');
  });

  it('plays a song on the phone and asks before liking / commenting on reels', async () => {
    expect(parseRemoteMessage('/phone open youtube play bones song')).toMatchObject({ kind: 'phone', action: { action: 'youtube_play', query: 'bones' } });
    const { remote, replies, acts } = phoneSetup();
    await remote.handle(msg('/phone instagram pa 10 reel dek aur like kr'), OWNER);
    expect(acts).toEqual([]); // nothing happens before the "haan"
    expect(replies.at(-1)).toContain('10 reel');
    await remote.handle(msg('haan'), OWNER);
    expect(acts[0]).toMatchObject({ action: 'instagram_reels', count: 10, like: true, confirm: true });
  });

  it('understands the Instagram messages that used to be taken for WhatsApp', () => {
    expect(parseRemoteMessage('Instagram pa Akshay ko message kr "ma Jarvis hu"')).toEqual({ kind: 'insta_message', to: 'akshay', text: 'ma Jarvis hu' });
    expect(parseRemoteMessage('Akshay ko message bhej de instagram pa "ma Jarvis hu"')).toEqual({ kind: 'insta_message', to: 'akshay', text: 'ma Jarvis hu' });
    expect(parseRemoteMessage('Akshay ko message bhej de "ma Jarvis hu "instagram pa')).toEqual({ kind: 'insta_message', to: 'akshay', text: 'ma Jarvis hu' });
    expect(parseRemoteMessage('Mere phone pa instagram open kar ke message kr akshay ko ki maine kam kr diya h aur muje screenshot bhej')).toEqual({
      kind: 'insta_message',
      to: 'akshay',
      text: 'maine kam kr diya h',
    });
    expect(parseRemoteMessage('instagram pa _akshay1604 ko message kr "hi"')).toEqual({ kind: 'insta_message', to: '_akshay1604', text: 'hi' });
  });

  it('keeps WhatsApp the default, and asks for what is missing', () => {
    expect(parseRemoteMessage('Akshay ko message bhej de ma Jarvis hu')).toMatchObject({ kind: 'pc', action: { action: 'whatsapp_send' } });
    expect(parseRemoteMessage('mummy ko whatsapp pe message kr ki main aa raha hu')).toMatchObject({ kind: 'pc', action: { action: 'whatsapp_send' } });
    expect(parseRemoteMessage('instagram pa message kr "hi"')).toMatchObject({ kind: 'say' }); // nobody named
    expect(parseRemoteMessage('instagram pa akshay ko message kr')).toMatchObject({ kind: 'say' }); // no text
    expect(parseRemoteMessage('/insta akshay @_akshay1604')).toEqual({ kind: 'insta_save', name: 'akshay', username: '_akshay1604' });
  });

  const instaSetup = (handles: Record<string, string> = { akshay: '_akshay1604' }) => {
    const saved: [string, string][] = [];
    const instagram = {
      get: (name: string) => (handles[name.toLowerCase()] ? { name: name.toLowerCase(), username: handles[name.toLowerCase()]! } : null),
      set: (name: string, username: string) => {
        saved.push([name, username]);
        return { name, username };
      },
    };
    const acts: PhoneAction[] = [];
    const base = setup({
      instagram,
      phone: {
        act: async (a) => {
          acts.push(a);
          return a.action === 'screenshot' ? { ok: true, code: 'ok', message: 'shot', path: 'D:\\data\\phone-screenshot.png' } : { ok: true, code: 'ok', message: 'Instagram message sent to @_akshay1604' };
        },
      },
    });
    return { ...base, acts, saved };
  };

  it('asks first, then sends the Instagram message and shows the phone screen as proof', async () => {
    const { remote, replies, acts, photos } = instaSetup();
    await remote.handle(msg('Instagram pa Akshay ko message kr "ma Jarvis hu"'), OWNER);
    expect(replies.at(-1)).toContain('@_akshay1604 ko Instagram pe "ma Jarvis hu" bhejun?');
    expect(acts).toEqual([]);
    await remote.handle(msg('haan'), OWNER);
    expect(acts).toEqual([{ action: 'instagram_message', username: '_akshay1604', text: 'ma Jarvis hu', confirm: true }, { action: 'screenshot' }]);
    expect(replies.at(-1)).toContain('check kar lo');
    expect(photos).toEqual(['D:\\data\\phone-screenshot.png']);
  });

  it('never sends without the go-ahead', async () => {
    const { remote, acts } = instaSetup();
    await remote.handle(msg('Instagram pa Akshay ko message kr "hi"'), OWNER);
    await remote.handle(msg('screenshot lo'), OWNER); // anything else cancels
    await remote.handle(msg('haan'), OWNER);
    expect(acts).toEqual([]);
  });

  it('refuses text the phone cannot type, and unknown names', async () => {
    const { remote, replies, acts } = instaSetup();
    await remote.handle(msg('Instagram pa Akshay ko message kr "मैंने काम कर दिया"'), OWNER);
    expect(replies.at(-1)).toContain('English letters');
    await remote.handle(msg('Instagram pa Akshay ko message kr "it\'s done; rm -rf"'), OWNER);
    expect(replies.at(-1)).toContain('English letters'); // an apostrophe could break out of the phone shell
    await remote.handle(msg('Instagram pa chacha ko message kr "hi"'), OWNER);
    expect(replies.at(-1)).toContain('/insta chacha');
    expect(acts).toEqual([]);
  });

  it('saves a username with /insta and accepts a typed @username without saving', async () => {
    const { remote, replies, saved } = instaSetup({});
    await remote.handle(msg('/insta papa @papa_01'), OWNER);
    expect(saved).toEqual([['papa', 'papa_01']]);
    expect(replies.at(-1)).toContain('@papa_01');
    await remote.handle(msg('instagram pa @_akshay1604 ko message kr "hi"'), OWNER);
    expect(replies.at(-1)).toContain('@_akshay1604 ko Instagram pe "hi" bhejun?');
  });

  it('says so when no phone is connected or phone control is not set up', async () => {
    const none = phoneSetup({ phone: { act: async () => ({ ok: false, code: 'no_device', message: 'No phone is connected.' }) } });
    await none.remote.handle(msg('call kaat do'), OWNER);
    expect(none.replies.at(-1)).toContain('Dashboard → Devices');

    const off = setup();
    await off.remote.handle(msg('call kaat do'), OWNER);
    expect(off.replies.at(-1)).toContain('set up nahi');
    await off.remote.handle(msg('9917793216 ko call kr'), OWNER);
    expect(off.replies.at(-1)).toContain('set up nahi');
  });
});
