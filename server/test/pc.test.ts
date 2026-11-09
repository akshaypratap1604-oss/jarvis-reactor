import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { findShortcut, normalizeAppName, resolveApp, type Shortcut } from '../src/pc/apps.js';
import { PcController, type Runner } from '../src/pc/controller.js';

function fakeRunner(protocols: string[] = ['spotify', 'whatsapp', 'ms-settings']) {
  const calls: { kind: string; command: string; args?: string[]; script?: string }[] = [];
  const runner: Runner = {
    async hasProtocol(scheme) {
      return protocols.includes(scheme.toLowerCase());
    },
    async powershell(script) {
      calls.push({ kind: 'powershell', command: 'powershell', script });
      return 'C:\\Users\\test\\Pictures\\Jarvis\\screenshot.png';
    },
    launch(command, args) {
      calls.push({ kind: 'launch', command, args });
    },
    async run(command, args) {
      calls.push({ kind: 'run', command, args });
    },
  };
  return { runner, calls };
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pc-'));
afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe('app names', () => {
  it('normalizes spoken names and keeps Devanagari vowel signs', () => {
    expect(normalizeAppName('The Task Manager app')).toBe('taskmanager');
    expect(normalizeAppName('कैलकुलेटर')).toBe('कैलकुलेटर');
  });

  it('resolves built-ins, aliases and Hindi names', () => {
    expect(resolveApp('notepad', dataDir)).toMatchObject({ kind: 'command', target: 'notepad' });
    expect(resolveApp('Task Manager', dataDir)).toMatchObject({ target: 'taskmgr' });
    expect(resolveApp('कैलकुलेटर', dataDir)).toMatchObject({ target: 'calc' });
    expect(resolveApp('Spotify', dataDir)).toMatchObject({ target: 'spotify:' });
  });

  it('uses apps.json over built-ins', () => {
    fs.writeFileSync(path.join(dataDir, 'apps.json'), JSON.stringify({ notepad: { target: 'C:\\X\\np.exe', label: 'My Notepad' } }));
    expect(resolveApp('notepad', dataDir)).toMatchObject({ target: 'C:\\X\\np.exe', label: 'My Notepad' });
    fs.rmSync(path.join(dataDir, 'apps.json'));
  });

  it('finds Start Menu shortcuts: exact, prefix, then substring', () => {
    const items: Shortcut[] = [
      { key: 'visualstudiocode', label: 'Visual Studio Code', file: 'C:\\a\\Visual Studio Code.lnk' },
      { key: 'vlcmediaplayer', label: 'VLC media player', file: 'C:\\a\\VLC.lnk' },
      { key: 'obsstudio', label: 'OBS Studio', file: 'C:\\a\\OBS.lnk' },
    ];
    expect(findShortcut('vlcmediaplayer', items)?.file).toBe('C:\\a\\VLC.lnk');
    expect(findShortcut('vlc', items)?.label).toBe('VLC media player');
    expect(findShortcut('studio', items)?.label).toBe('OBS Studio');
    expect(findShortcut('zzz', items)).toBeNull();
    expect(findShortcut('v', items)).toBeNull(); // too short to guess
  });

  it('does not match short queries inside a word ("obs" must not open VobSubStrip)', () => {
    const items: Shortcut[] = [{ key: 'vobsubstrip', label: 'VobSubStrip', file: 'C:\\a\\VobSubStrip.lnk' }];
    expect(findShortcut('obs', items)).toBeNull();
    expect(findShortcut('vobsub', items)?.label).toBe('VobSubStrip');
  });
});

describe('PcController', () => {
  it('opens a mapped app through cmd start with verbatim arguments', async () => {
    const { runner, calls } = fakeRunner();
    const res = await new PcController({ dataDir, platform: 'win32', runner }).execute({ action: 'open_app', name: 'notepad' });
    expect(res).toMatchObject({ ok: true, label: 'Notepad' });
    expect(calls[0]).toMatchObject({ kind: 'launch', command: 'cmd.exe' });
    expect(calls[0].args?.join(' ')).toContain('start "" "notepad"');
  });

  it('does not launch a protocol app that is not installed (no Windows "get an app" dialog)', async () => {
    const { runner, calls } = fakeRunner([]); // nothing registered
    const res = await new PcController({ dataDir, platform: 'win32', runner }).execute({ action: 'open_app', name: 'whatsapp' });
    expect(res).toMatchObject({ ok: false, code: 'not_installed' });
    expect(calls).toHaveLength(0);
    const installed = fakeRunner(['whatsapp']);
    const ok = await new PcController({ dataDir, platform: 'win32', runner: installed.runner }).execute({ action: 'open_app', name: 'whatsapp' });
    expect(ok.ok).toBe(true);
    expect(installed.calls[0].args?.join(' ')).toContain('start "" "whatsapp:"');
  });

  it('reports an unknown app instead of guessing', async () => {
    const { runner, calls } = fakeRunner();
    const res = await new PcController({ dataDir, platform: 'win32', runner }).execute({ action: 'open_app', name: 'qqqzzzxxx' });
    expect(res).toMatchObject({ ok: false, code: 'not_found' });
    expect(calls).toHaveLength(0);
  });

  it('rejects unsafe targets from apps.json', async () => {
    fs.writeFileSync(path.join(dataDir, 'apps.json'), JSON.stringify({ evil: { target: 'calc" & calc & "' } }));
    const { runner, calls } = fakeRunner();
    const res = await new PcController({ dataDir, platform: 'win32', runner }).execute({ action: 'open_app', name: 'evil' });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(calls).toHaveLength(0);
    fs.rmSync(path.join(dataDir, 'apps.json'));
  });

  it('opens only http(s) links', async () => {
    const { runner, calls } = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    expect((await pc.execute({ action: 'open_url', url: 'https://example.com/a?b=1' })).ok).toBe(true);
    expect(calls[0]).toMatchObject({ command: 'cmd.exe' });
    expect(calls[0].args?.join(' ')).toContain('start "" "https://example.com/a?b=1"');
    expect((await pc.execute({ action: 'open_url', url: 'file:///C:/Windows/System32/cmd.exe' })).code).toBe('invalid');
    expect((await pc.execute({ action: 'open_url', url: 'javascript:alert(1)' })).code).toBe('invalid');
    expect(calls).toHaveLength(1);
  });

  it('sends volume and media keys, clamping the step count', async () => {
    const { runner, calls } = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    await pc.execute({ action: 'volume', direction: 'up', steps: 500 as number });
    expect(calls[0].script).toContain('1..25'); // clamped
    expect(calls[0].script).toContain('[char]175'); // 0xAF volume up
    expect(calls[0].script).not.toContain('Add-Type'); // no slow compile step
    await pc.execute({ action: 'media', command: 'next' });
    expect(calls[1].script).toContain('[char]176'); // 0xB0 next track
  });

  it('screenshot returns the saved path; lock uses LockWorkStation', async () => {
    const { runner, calls } = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    expect(await pc.execute({ action: 'screenshot' })).toMatchObject({ ok: true, path: expect.stringContaining('screenshot') });
    await pc.execute({ action: 'lock' });
    expect(calls[1]).toMatchObject({ command: 'rundll32.exe', args: ['user32.dll,LockWorkStation'] });
  });

  it('never shuts down without confirmation, and keeps a 30 s cancel window', async () => {
    const { runner, calls } = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    expect(await pc.execute({ action: 'shutdown' })).toMatchObject({ ok: false, needsConfirm: true });
    expect(await pc.execute({ action: 'restart' })).toMatchObject({ needsConfirm: true });
    expect(calls).toHaveLength(0);
    await pc.execute({ action: 'shutdown', confirm: true });
    expect(calls[0]).toMatchObject({ command: 'shutdown', args: ['/s', '/t', '30'] });
    await pc.execute({ action: 'cancel_shutdown' });
    expect(calls[1]).toMatchObject({ command: 'shutdown', args: ['/a'] });
  });

  describe('spotify_play', () => {
    const creds = { clientId: 'id', clientSecret: 'secret' };
    const fakeFetch = (trackId: string | null) =>
      (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('/api/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
        return new Response(
          JSON.stringify({ tracks: { items: trackId ? [{ id: trackId, name: 'Believer', artists: [{ name: 'Imagine Dragons' }] }] : [] } }),
        );
      }) as unknown as typeof fetch;

    it('resolves the track and launches spotify:track:<id>:play, nudging play when Spotify loaded paused', async () => {
      const calls: string[] = [];
      const base = fakeRunner();
      base.runner.powershell = async (script) => {
        calls.push(script);
        return script.includes('GetSessions') ? 'SpotifyAB.SpotifyMusic!Spotify | Paused |' : '';
      };
      const pc = new PcController({
        dataDir, platform: 'win32', runner: base.runner, spotify: { clientId: 'a1', clientSecret: 'b1' },
        fetch: fakeFetch('0pqnGHJpmpxLKifKRmU6WP'), sleep: async () => undefined,
      });
      const res = await pc.execute({ action: 'spotify_play', query: 'believer imagine dragons' });
      expect(res).toMatchObject({ ok: true, code: 'ok', label: 'Believer - Imagine Dragons' });
      expect(base.calls[0]).toMatchObject({ kind: 'launch', command: 'cmd.exe' });
      expect(base.calls[0].args?.join(' ')).toContain('spotify:track:0pqnGHJpmpxLKifKRmU6WP:play');
      expect(calls.some((s) => s.includes('[char]179'))).toBe(true); // play/pause nudge
    });

    it('does not nudge when it is already playing', async () => {
      const calls: string[] = [];
      const base = fakeRunner();
      base.runner.powershell = async (script) => {
        calls.push(script);
        return script.includes('GetSessions') ? 'x!Spotify | Playing |' : '';
      };
      const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner, spotify: creds, fetch: fakeFetch('0pqnGHJpmpxLKifKRmU6WP'), sleep: async () => undefined });
      await pc.execute({ action: 'spotify_play', query: 'kesariya' });
      expect(calls.some((s) => s.includes('[char]179'))).toBe(false);
    });

    it('falls back to the search page with a clear code when it cannot pick a track', async () => {
      const base = fakeRunner();
      const none = new PcController({ dataDir, platform: 'win32', runner: base.runner, spotify: creds, fetch: fakeFetch(null), sleep: async () => undefined });
      expect(await none.execute({ action: 'spotify_play', query: 'zzzz' })).toMatchObject({ ok: true, code: 'search_only' });
      expect(base.calls[0].args?.join(' ')).toContain('spotify:search:zzzz');
      const prev = { id: process.env.SPOTIFY_CLIENT_ID, secret: process.env.SPOTIFY_CLIENT_SECRET };
      delete process.env.SPOTIFY_CLIENT_ID;
      delete process.env.SPOTIFY_CLIENT_SECRET;
      const nokeys = new PcController({ dataDir, platform: 'win32', runner: fakeRunner().runner, fetch: fakeFetch(null) });
      expect(await nokeys.execute({ action: 'spotify_play', query: 'believer' })).toMatchObject({ ok: true, code: 'no_keys' });
      if (prev.id) process.env.SPOTIFY_CLIENT_ID = prev.id;
      if (prev.secret) process.env.SPOTIFY_CLIENT_SECRET = prev.secret;
    });
  });

  it('closes apps by name (graceful) and refuses protected processes', async () => {
    const base = fakeRunner();
    base.runner.powershell = async (script) => {
      base.calls.push({ kind: 'powershell', command: 'powershell', script });
      return script.includes("'*zzz*'") ? '0' : '1';
    };
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner });
    expect(await pc.execute({ action: 'close_app', name: 'Google Chrome' })).toMatchObject({ ok: true });
    expect(base.calls[0].script).toContain("'*chrome*'");
    expect(base.calls[0].script).toContain('CloseMainWindow');
    expect(await pc.execute({ action: 'close_app', name: 'zzz' })).toMatchObject({ ok: false, code: 'not_running' });
    expect(await pc.execute({ action: 'close_app', name: 'powershell' })).toMatchObject({ ok: false, code: 'protected' });
    expect(await pc.execute({ action: 'close_app', name: "x'; Remove-Item *" })).toMatchObject({ ok: true });
    expect(base.calls.at(-1)?.script).not.toContain("';"); // quotes and punctuation stripped from the name
  });

  it('types text through the clipboard (base64, so Hindi and quotes are safe) and maps keys from a whitelist', async () => {
    const { runner, calls } = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner });
    await pc.execute({ action: 'type_text', text: "नमस्ते 'world'; rm -rf", enter: true });
    const b64 = Buffer.from("नमस्ते 'world'; rm -rf", 'utf8').toString('base64');
    expect(calls[0].script).toContain(b64);
    expect(calls[0].script).toContain('{ENTER}');
    expect(calls[0].script).not.toContain('rm -rf');
    expect(await pc.execute({ action: 'type_text', text: '   ' })).toMatchObject({ code: 'invalid' });
    await pc.execute({ action: 'key', key: 'select_all' });
    expect(calls[1].script).toContain('keybd_event(17,'); // Ctrl held
    expect(calls[1].script).toContain('keybd_event(65,'); // A
    expect(await pc.execute({ action: 'key', key: 'format_c' as never })).toMatchObject({ code: 'invalid' });
  });

  it('sets brightness (clamped) and reports unsupported displays', async () => {
    const base = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner });
    base.runner.powershell = async (script) => {
      base.calls.push({ kind: 'powershell', command: 'powershell', script });
      return '70';
    };
    expect(await pc.execute({ action: 'brightness', level: 250 })).toMatchObject({ ok: true });
    expect(base.calls[0].script).toContain('$t=100');
    await pc.execute({ action: 'brightness', direction: 'down' });
    expect(base.calls[1].script).toContain('(-15)');
    base.runner.powershell = async () => 'unsupported';
    expect(await pc.execute({ action: 'brightness', direction: 'up' })).toMatchObject({ ok: false, code: 'unsupported' });
  });

  it('sends only fixed Arduino commands and reports a missing board or missing OK reply', async () => {
    const base = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner, arduinoPort: 'COM7' });
    base.runner.powershell = async (script) => {
      base.calls.push({ kind: 'powershell', command: 'powershell', script });
      return 'sent COM7 OK LIGHT_ON';
    };
    expect(await pc.execute({ action: 'device', target: 'light', state: 'on' })).toMatchObject({ ok: true });
    expect(base.calls[0].script).toContain("$p='COM7'");
    expect(base.calls[0].script).toContain("WriteLine('LIGHT_ON')");
    await pc.execute({ action: 'device', target: 'all', state: 'off' });
    expect(base.calls[1].script).toContain("WriteLine('ALL_OFF')");
    base.runner.powershell = async () => 'sent COM7';
    expect(await pc.execute({ action: 'device', target: 'light', state: 'on' })).toMatchObject({ ok: false, code: 'no_reply' });
    base.runner.powershell = async () => 'no_device';
    expect(await pc.execute({ action: 'device', target: 'fan', state: 'on' })).toMatchObject({ ok: false, code: 'no_device' });
    const bad = new PcController({ dataDir, platform: 'win32', runner: base.runner, arduinoPort: "COM1';calc" });
    expect(await bad.execute({ action: 'device', target: 'fan', state: 'on' })).toMatchObject({ code: 'invalid' });
  });

  it('refuses on non-Windows and logs each action', async () => {
    const { runner, calls } = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'linux', runner });
    expect(await pc.execute({ action: 'lock' })).toMatchObject({ ok: false, code: 'unsupported' });
    expect(calls).toHaveLength(0);
    expect(pc.recent()[0]).toMatchObject({ action: 'lock', ok: false });
  });
});

describe('POST /api/pc/action guard', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DB_FILE: ':memory:' }));
  });
  afterAll(async () => app.close());

  it('rejects other websites (Origin) and non-loopback hosts', async () => {
    const evil = await app.inject({ method: 'POST', url: '/api/pc/action', headers: { origin: 'https://evil.example' }, payload: { action: 'lock' } });
    expect(evil.statusCode).toBe(403);
    const rebind = await app.inject({ method: 'POST', url: '/api/pc/action', headers: { host: 'evil.example:3001' }, payload: { action: 'lock' } });
    expect(rebind.statusCode).toBe(403);
  });

  it('validates the body', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/pc/action', payload: { action: 'format_disk' } });
    expect(res.statusCode).toBe(400);
    const bad = await app.inject({ method: 'POST', url: '/api/pc/action', payload: { action: 'volume', direction: 'sideways' } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('key-less song play (no Spotify / YouTube API key)', () => {
  const ytHtml = '..."videoRenderer":{"videoId":"60ItHLz5WEA","thumbnail":...';
  const ddgHtml = '<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F1brwdYwjltrJo7WHpIvbYt">Faded</a>';
  const fakeWeb = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('youtube.com/results')) return new Response(ytHtml);
    if (u.includes('duckduckgo.com')) return new Response(ddgHtml);
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  const emptyWeb = (async () => new Response('nothing here')) as unknown as typeof fetch;

  it('youtube_play opens the first video directly', async () => {
    const base = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner, fetch: fakeWeb });
    const res = await pc.execute({ action: 'youtube_play', query: 'alan walker faded' });
    expect(res).toMatchObject({ ok: true, code: 'ok' });
    expect(base.calls[0].args?.join(' ')).toContain('https://www.youtube.com/watch?v=60ItHLz5WEA');
  });

  it('youtube_play falls back to the search page when no video is found', async () => {
    const base = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner, fetch: emptyWeb });
    expect(await pc.execute({ action: 'youtube_play', query: 'zzzz' })).toMatchObject({ ok: true, code: 'search_only' });
    expect(base.calls[0].args?.join(' ')).toContain('results?search_query=zzzz');
  });

  it('spotify_play without API keys finds the track by web search and plays it', async () => {
    delete process.env.SPOTIFY_CLIENT_ID;
    delete process.env.SPOTIFY_CLIENT_SECRET;
    const base = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner, fetch: fakeWeb, sleep: async () => undefined });
    const res = await pc.execute({ action: 'spotify_play', query: 'alan walker faded' });
    expect(res).toMatchObject({ ok: true, code: 'ok' });
    expect(base.calls[0].args?.join(' ')).toContain('spotify:track:1brwdYwjltrJo7WHpIvbYt:play');
  });

  it('spotify_play without keys and without a match opens the search and says no_keys', async () => {
    delete process.env.SPOTIFY_CLIENT_ID;
    delete process.env.SPOTIFY_CLIENT_SECRET;
    const base = fakeRunner();
    const pc = new PcController({ dataDir, platform: 'win32', runner: base.runner, fetch: emptyWeb });
    expect(await pc.execute({ action: 'spotify_play', query: 'zzzz' })).toMatchObject({ ok: true, code: 'no_keys' });
  });
});
