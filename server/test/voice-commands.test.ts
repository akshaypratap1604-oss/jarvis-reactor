// Parser tests for the browser voice commands (src/voice/commands.js). Run from the server's vitest
// because the frontend has no test runner of its own; the parser is plain JS with no DOM access.
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module outside this package
import { SAY, hindiTime, isNo, isYes, matchCommand, normalize } from '../../src/voice/commands.js';

function run(phrase: string) {
  const ctx = {
    say: vi.fn(),
    openUrl: vi.fn(),
    openApp: vi.fn(),
    openDesktopApp: vi.fn(),
    pc: vi.fn(),
    confirm: vi.fn(),
    stopListening: vi.fn(),
  };
  const match = matchCommand(phrase);
  const label = match ? match.command.action(ctx, match.args, match.text, phrase) : null;
  return { rule: match?.command.name ?? null, args: match?.args, label, ctx };
}

describe('normalize', () => {
  it('lowercases, strips punctuation and folds Devanagari to Roman keywords', () => {
    expect(normalize('  Open, YouTube!! ')).toBe('open youtube');
    expect(normalize('यूट्यूब खोलो')).toBe('youtube kholo');
    expect(normalize('आवाज़ कम करो')).toBe('awaaz kam karo');
    expect(normalize('आवाज कम करो')).toBe('awaaz kam karo'); // with and without the nukta
    expect(normalize('हाँ')).toBe('haan');
    expect(normalize('')).toBe('');
  });
});

describe('opening sites and apps', () => {
  it.each(['open youtube', 'youtube kholo', 'youtube khol do', 'youtube chalao', 'यूट्यूब खोलो', 'ओपन यूट्यूब'])('%s -> YouTube', (p) => {
    const r = run(p);
    expect(r.rule).toBe('YouTube');
    expect(r.ctx.openUrl).toHaveBeenCalledWith('https://www.youtube.com', 'YouTube');
  });

  it('opens Instagram, Facebook, Netflix by name', () => {
    expect(run('instagram kholo').rule).toBe('Instagram');
    expect(run('open facebook').rule).toBe('Facebook');
    expect(run('netflix chalao').rule).toBe('Netflix');
  });

  it('prefers the installed app for WhatsApp / Spotify / Telegram, with the website as fallback', () => {
    const wa = run('whatsapp kholo');
    expect(wa.ctx.openDesktopApp).toHaveBeenCalledWith('whatsapp', expect.objectContaining({ url: 'https://web.whatsapp.com', label: 'WhatsApp' }));
    const sp = run('spotify kholo');
    expect(sp.ctx.openDesktopApp).toHaveBeenCalledWith('spotify', expect.objectContaining({ appUrl: 'spotify:' }));
    expect(run('open telegram').ctx.openDesktopApp).toHaveBeenCalled();
  });

  it.each(['notepad kholo', 'open calculator', 'chrome chalao', 'open task manager'])('%s -> installed app via the server', (p) => {
    const r = run(p);
    expect(r.rule).toBe('open-anything');
    expect(r.ctx.openDesktopApp).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ url: expect.stringContaining('btnI'), fallbackSpoken: expect.stringContaining('ऐप नहीं मिला') }),
    );
  });

  it('keeps the multi-word app name', () => {
    expect(run('open task manager').args).toEqual({ name: 'task manager' });
    expect(run('notion kholo').args).toEqual({ name: 'notion' });
  });
});

describe('spotify, search and play', () => {
  it.each([
    ['spotify pe believer chalao', 'believer'],
    ['believer spotify par bajao', 'believer'],
    ['play believer on spotify', 'believer'],
    ['spotify par arijit singh ke gaane chalao', 'arijit singh ke gaane'],
  ])('%s -> Spotify play %s', (p, q) => {
    const r = run(p);
    expect(r.rule).toBe('spotify-play');
    expect(r.args).toEqual({ query: q });
    expect(r.ctx.pc).toHaveBeenCalledWith({ action: 'spotify_play', query: q }, expect.objectContaining({ timeoutMs: 15000 }));
  });

  it('searches on a named platform', () => {
    const insta = run('instagram pe virat kohli search karo');
    expect(insta.rule).toBe('platform-search');
    expect(insta.ctx.openUrl).toHaveBeenCalledWith(expect.stringContaining('instagram.com/explore/search/keyword/?q=virat%20kohli'), 'Instagram', expect.any(String));
    expect(run('youtube pe lofi search karo').ctx.openUrl).toHaveBeenCalledWith(expect.stringContaining('youtube.com/results?search_query=lofi'), 'YouTube', expect.any(String));
    expect(run('google par weather dhundo').ctx.openUrl).toHaveBeenCalledWith(expect.stringContaining('google.com/search?q=weather'), 'Google', expect.any(String));
  });

  it('plain search goes to Google; play goes to YouTube', () => {
    expect(run('search best laptops').rule).toBe('search');
    expect(run('best laptops search karo').args).toEqual({ query: 'best laptops' });
    expect(run('black holes ke baare mein batao').args).toEqual({ query: 'black holes' });
    const play = run('play believer');
    expect(play.rule).toBe('play');
    expect(play.args).toEqual({ query: 'believer' });
    expect(run('arijit singh ke gaane chalao').rule).toBe('play');
  });

  it('answers the time in Hindi', () => {
    const r = run('time kya hua hai');
    expect(r.rule).toBe('time');
    expect(r.ctx.say).toHaveBeenCalledWith(expect.stringMatching(/^अभी .* के .*।$/));
  });
});

describe('PC control', () => {
  it.each([
    ['volume kam karo', 'down'],
    ['awaaz badhao', 'up'],
    ['volume up', 'up'],
    ['आवाज़ कम करो', 'down'],
    ['sound tez karo', 'up'],
    ['mute', 'mute'],
    ['volume band karo', 'mute'], // must not be "stop listening"
  ])('%s -> volume %s', (p, dir) => {
    const r = run(p);
    expect(r.rule).toBe('volume');
    expect(r.ctx.pc).toHaveBeenCalledWith(expect.objectContaining({ action: 'volume', direction: dir }), expect.anything());
  });

  it('scales the volume step', () => {
    expect(run('thoda volume kam karo').args).toMatchObject({ steps: 3 });
    expect(run('volume full karo').args).toMatchObject({ direction: 'up', steps: 25 });
    expect(run('volume kam karo').args).toMatchObject({ steps: 5 });
  });

  it.each([
    ['pause', 'play_pause'],
    ['gaana pause karo', 'play_pause'],
    ['gaana band karo', 'play_pause'], // not "stop listening"
    ['next song', 'next'],
    ['agla gaana', 'next'],
    ['pichla gaana', 'prev'],
    ['play', 'play_pause'],
    ['music chalao', 'play_pause'],
  ])('%s -> media %s', (p, cmd) => {
    const r = run(p);
    expect(r.rule).toBe('media');
    expect(r.ctx.pc).toHaveBeenCalledWith({ action: 'media', command: cmd }, expect.anything());
  });

  it('"band karo" alone still stops listening', () => {
    const r = run('band karo');
    expect(r.rule).toBe('stop');
    expect(r.ctx.stopListening).toHaveBeenCalled();
    expect(run('stop listening').rule).toBe('stop');
  });

  it('screenshot, lock and show-desktop', () => {
    expect(run('screenshot lo').ctx.pc).toHaveBeenCalledWith({ action: 'screenshot' }, expect.anything());
    expect(run('स्क्रीनशॉट लो').rule).toBe('screenshot');
    expect(run('lock karo').ctx.pc).toHaveBeenCalledWith({ action: 'lock' }, expect.anything());
    expect(run('computer lock kar do').rule).toBe('lock');
    expect(run('minimize all').ctx.pc).toHaveBeenCalledWith({ action: 'minimize_all' }, expect.anything());
    expect(run('desktop dikhao').rule).toBe('show-desktop');
  });

  it('shutdown and restart ask first and only then run, with confirm: true', () => {
    for (const phrase of ['shutdown', 'computer band karo', 'shut down the pc', 'कंप्यूटर बंद करो']) {
      const r = run(phrase);
      expect(r.rule).toBe('shutdown');
      expect(r.ctx.confirm).toHaveBeenCalledTimes(1);
      expect(r.ctx.pc).not.toHaveBeenCalled(); // nothing happens before "haan"
      const onYes = r.ctx.confirm.mock.calls[0][1];
      onYes();
      expect(r.ctx.pc).toHaveBeenCalledWith({ action: 'shutdown', confirm: true }, expect.anything());
    }
    const restart = run('restart karo');
    expect(restart.args).toEqual({ kind: 'restart' });
    restart.ctx.confirm.mock.calls[0][1]();
    expect(restart.ctx.pc).toHaveBeenCalledWith({ action: 'restart', confirm: true }, expect.anything());
  });

  it('can cancel a pending shutdown by voice', () => {
    for (const phrase of ['shutdown cancel karo', 'cancel shutdown', 'restart roko']) {
      const r = run(phrase);
      expect(r.rule).toBe('cancel-shutdown');
      expect(r.ctx.pc).toHaveBeenCalledWith({ action: 'cancel_shutdown' }, expect.anything());
    }
  });
});

describe('confirmation words', () => {
  it('understands yes and no in Hinglish', () => {
    for (const y of ['haan', 'हाँ', 'yes', 'haan kar do', 'theek hai', 'confirm']) expect(isYes(normalize(y))).toBe(true);
    for (const n of ['nahi', 'नहीं', 'no', 'cancel', 'nahi rehne do']) {
      expect(isNo(normalize(n))).toBe(true);
      expect(isYes(normalize(n))).toBe(false);
    }
    expect(isYes(normalize('open youtube please and then play some music'))).toBe(false); // too long to be an answer
  });
});

describe('not a command', () => {
  it.each(['what is the weather like', 'kya haal hai', 'hello jarvis', 'tell me a joke', ''])('"%s" is left for the AI chat', (p) => {
    expect(matchCommand(p)).toBeNull();
  });
});

describe('hindiTime', () => {
  it('speaks the time in Devanagari words', () => {
    expect(hindiTime(new Date(2026, 9, 29, 16, 7))).toBe('अभी शाम के चार बजकर सात मिनट हुए हैं।');
    expect(hindiTime(new Date(2026, 9, 29, 12, 0))).toBe('अभी दोपहर के बारह बजे हैं।');
    expect(hindiTime(new Date(2026, 9, 29, 0, 30))).toBe('अभी रात के बारह बजकर तीस मिनट हुए हैं।');
    expect(hindiTime(new Date(2026, 9, 29, 9, 45))).toBe('अभी सुबह के नौ बजकर पैंतालीस मिनट हुए हैं।');
  });

  it('has Hindi lines for every PC failure code the server can return', () => {
    for (const code of ['offline', 'unsupported', 'forbidden', 'not_found', 'not_installed', 'failed', 'not_running', 'protected', 'no_device', 'invalid']) {
      expect(SAY.pcFail[code]).toMatch(/[ऀ-ॿ]/);
    }
  });
});

describe('volume spelling variants', () => {
  it.each([
    ['volume jada karo', 'up'],
    ['volume zyada karo', 'up'],
    ['volume badao', 'up'],
    ['आवाज़ ज़्यादा करो', 'up'],
    ['वॉल्यूम ज्यादा', 'up'],
    ['volume dheere karo', 'down'],
    ['volume kamm karo', 'down'],
    ['आवाज़ धीमी करो', 'down'],
    ['sound kam karo', 'down'],
  ])('%s -> volume %s', (p, direction) => {
    const r = run(p);
    expect(r.rule).toBe('volume');
    expect(r.ctx.pc.mock.calls[0][0]).toMatchObject({ action: 'volume', direction });
  });
});

describe('spotify, close app, type, brightness, lights, keys', () => {
  it.each([
    ['play believer on spotify', 'believer'],
    ['spotify pe kesariya chalao', 'kesariya'],
    ['play arijit singh tum hi ho spotify par', 'arijit singh tum hi ho'],
  ])('%s -> spotify_play "%s"', (p, query) => {
    const r = run(p);
    expect(r.rule).toBe('spotify-play');
    expect(r.ctx.pc).toHaveBeenCalledWith({ action: 'spotify_play', query }, expect.objectContaining({ timeoutMs: 15000 }));
  });

  it('speaks an honest line when Spotify keys are missing or the track was not found', () => {
    const r = run('play believer on spotify');
    const lines = r.ctx.pc.mock.calls[0][1];
    expect(lines.ok({ code: 'no_keys' })).toContain('key');
    expect(lines.ok({ code: 'search_only' })).toContain('खोज');
    expect(lines.ok({ code: 'ok', label: 'Believer - Imagine Dragons' })).toContain('Believer - Imagine Dragons');
  });

  it.each([
    ['chrome band karo', 'chrome'],
    ['close notepad', 'notepad'],
    ['spotify close kar do', 'spotify'],
    ['क्रोम बंद करो', 'chrome'],
  ])('%s -> close_app %s', (p, name) => {
    const r = run(p);
    expect(r.rule).toBe('close-app');
    expect(r.ctx.pc.mock.calls[0][0]).toEqual({ action: 'close_app', name });
  });

  it('keeps "stop listening", mic and media phrases away from close-app', () => {
    expect(run('mic band karo').rule).toBe('stop');
    expect(run('band karo').rule).toBe('stop');
    expect(run('gaana band karo').rule).toBe('media');
    expect(run('volume band karo').rule).toBe('volume');
  });

  it.each([
    ['type hello world', 'hello world'],
    ['Type Hello World', 'Hello World'],
    ['likho mera naam akshay hai', 'mera naam akshay hai'],
    ['good morning type karo', 'good morning'],
    ['टाइप नमस्ते दोस्त', 'नमस्ते दोस्त'],
  ])('%s -> type_text', (p, text) => {
    const r = run(p);
    expect(r.rule).toBe('type-text');
    expect(r.ctx.pc.mock.calls[0][0]).toEqual({ action: 'type_text', text, enter: false });
  });

  it('can press enter after typing, and does not type questions about "type of"', () => {
    expect(run('type hello and enter').ctx.pc.mock.calls[0][0]).toEqual({ action: 'type_text', text: 'hello', enter: true });
    expect(run('type of rocket fuel').rule).not.toBe('type-text');
    expect(run('what is your favourite type').rule).not.toBe('type-text');
  });

  it.each([
    ['brightness badhao', { direction: 'up' }],
    ['brightness kam karo', { direction: 'down' }],
    ['brightness 40', { level: 40 }],
    ['brightness full', { level: 100 }],
    ['ब्राइटनेस कम करो', { direction: 'down' }],
  ])('%s -> brightness', (p, expected) => {
    const r = run(p);
    expect(r.rule).toBe('brightness');
    expect(r.ctx.pc.mock.calls[0][0]).toEqual({ action: 'brightness', ...expected });
  });

  it.each([
    ['light on karo', 'light', 'on'],
    ['light band karo', 'light', 'off'],
    ['pankha chalu karo', 'fan', 'on'],
    ['fan off', 'fan', 'off'],
    ['sab lights band kar do', 'all', 'off'],
    ['batti jalao', 'light', 'on'],
    ['लाइट बंद करो', 'light', 'off'],
    ['पंखा चालू करो', 'fan', 'on'],
  ])('%s -> device %s %s', (p, target, state) => {
    const r = run(p);
    expect(r.rule).toBe('device');
    expect(r.ctx.pc.mock.calls[0][0]).toEqual({ action: 'device', target, state });
  });

  it.each([
    ['enter dabao', 'enter'],
    ['select all', 'select_all'],
    ['copy', 'copy'],
    ['paste karo', 'paste'],
    ['new tab', 'new_tab'],
    ['scroll down', 'page_down'],
    ['switch window', 'switch_window'],
  ])('%s -> key %s', (p, key) => {
    const r = run(p);
    expect(r.rule).toBe('key');
    expect(r.ctx.pc.mock.calls[0][0]).toEqual({ action: 'key', key });
  });
});

describe('loose "play a song on youtube" phrasing (speech recognition spellings)', () => {
  it.each([
    'alan walker ka song play kr youtube pa',
    'alan walker ka song play kar youtube par',
    'youtube pa alan walker ka song play kr',
    'youtube pe alan walker ka song play kar',
    'alan walker ka song youtube pe chalao',
    'play alan walker song on youtube',
    'alan walker ka song laga do',
    'Alan Walker \u0915\u093e \u0938\u0949\u0928\u094d\u0917 \u092a\u094d\u0932\u0947 \u0915\u0930 YouTube \u092a\u0930',
  ])('%s -> youtube_play "alan walker song"', (p) => {
    const r = run(p);
    expect(r.rule).toBe('play');
    expect(r.args).toEqual({ query: 'alan walker song' });
    expect(r.ctx.pc).toHaveBeenCalledWith({ action: 'youtube_play', query: 'alan walker song' }, expect.objectContaining({ timeoutMs: 12000 }));
  });

  it.each(['ac laga do', 'light laga do', 'mujhe ek joke sunao'])('%s is not a song request', (p) => {
    expect(run(p).rule).not.toBe('play');
  });
});
