/**
 * YouTube with a chosen speed and quality ("play faded 1.5x 1080p").
 *
 * YouTube has no link switch for these any more, so the video is opened in a Chrome/Edge window that Jarvis owns
 * (its own profile folder, so your normal browser, tabs and logins are never touched; the debugging port is picked
 * at random by the browser and only listens on 127.0.0.1) and the player is told what to do through the browser's
 * DevTools protocol. Nothing the user types is ever run as code: only two numbers go into the page script.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

export type YtTune = { speed?: number; quality?: number };
export type YtTuneResult = { ok: boolean; speed?: number; quality?: string; note?: string; error?: string };

export const YT_QUALITIES = [144, 240, 360, 480, 720, 1080, 1440, 2160] as const;
const LEVEL: Record<number, string> = { 144: 'tiny', 240: 'small', 360: 'medium', 480: 'large', 720: 'hd720', 1080: 'hd1080', 1440: 'hd1440', 2160: 'hd2160' };
const LABEL: Record<string, string> = { tiny: '144p', small: '240p', medium: '360p', large: '480p', hd720: '720p', hd1080: '1080p', hd1440: '1440p', hd2160: '2160p (4K)', highres: '4K+' };

/** YouTube plays 0.25x to 2x. */
export const clampSpeed = (n: number): number => Math.min(2, Math.max(0.25, Math.round(n * 100) / 100));

/** Chrome first, then Edge (both ship with most Windows PCs). */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | null {
  const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA']].filter((d): d is string => Boolean(d));
  for (const rel of ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe']) {
    for (const root of roots) {
      const p = `${root}\\${rel}`;
      if (exists(p)) return p;
    }
  }
  return null;
}

/** The script that runs inside the YouTube page. Only validated numbers/constants are put into it. */
export function pageScript(speed: number | null, height: number | null): string {
  const want = height ? LEVEL[height] : undefined;
  if (height && !want) throw new Error('Unsupported quality');
  const s = speed === null ? 'null' : String(clampSpeed(speed));
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const speed = ${s};
  const want = ${want ? JSON.stringify(want) : 'null'};
  let p = null;
  for (let i = 0; i < 60; i++) {
    p = document.getElementById('movie_player');
    if (p && typeof p.getAvailableQualityLevels === 'function' && p.getAvailableQualityLevels().length) break;
    await sleep(400);
  }
  if (!p || typeof p.setPlaybackRate !== 'function') return JSON.stringify({ ok: false, error: 'YouTube player load nahi hua' });
  // An ad plays first in a fresh browser, and during it only the ad's own (low) qualities exist: wait until the video itself plays.
  for (let i = 0; i < 90 && p.classList.contains('ad-showing'); i++) {
    const skip = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
    if (skip) skip.click();
    await sleep(500);
  }
  await sleep(800);
  const out = { ok: true };
  if (typeof p.playVideo === 'function') p.playVideo();
  if (speed) {
    p.setPlaybackRate(speed);
    const v = document.querySelector('video');
    if (v) v.playbackRate = speed;
    out.speed = p.getPlaybackRate();
  }
  if (want) {
    const order = ['tiny', 'small', 'medium', 'large', 'hd720', 'hd1080', 'hd1440', 'hd2160', 'highres'];
    const levels = p.getAvailableQualityLevels().filter((l) => order.includes(l)).sort((a, b) => order.indexOf(b) - order.indexOf(a));
    let pick = want;
    if (!levels.includes(want)) pick = levels.find((l) => order.indexOf(l) <= order.indexOf(want)) || levels[levels.length - 1] || want;
    for (let i = 0; i < 8 && p.getPlaybackQuality() !== pick; i++) {
      p.setPlaybackQualityRange(pick, pick);
      if (typeof p.setPlaybackQuality === 'function') p.setPlaybackQuality(pick);
      await sleep(600);
    }
    if (p.getPlaybackQuality() !== pick) {
      // The API call was ignored: do what a person does, Settings -> Quality -> the row.
      try {
        const label = ${JSON.stringify(LABEL)}[pick].split(' ')[0];
        document.querySelector('.ytp-settings-button').click();
        await sleep(500);
        const rows = [...document.querySelectorAll('.ytp-panel-menu .ytp-menuitem')];
        rows[rows.length - 1].click();
        await sleep(500);
        const opt = [...document.querySelectorAll('.ytp-panel-menu .ytp-menuitem')].find((el) => (el.textContent || '').trim().startsWith(label));
        if (opt) opt.click(); else document.querySelector('.ytp-settings-button').click();
        await sleep(1500);
      } catch (e) {}
    }
    out.got = p.getPlaybackQuality();
    out.pick = pick;
    out.want = want;
  }
  return JSON.stringify(out);
})()`;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
interface Cdp {
  send(method: string, params?: object, sessionId?: string, timeoutMs?: number): Promise<any>;
  close(): void;
}

/** A minimal DevTools-protocol client over the WebSocket that Node ships with. */
function connect(wsUrl: string, timeoutMs: number): Promise<Cdp> {
  const WS = (globalThis as { WebSocket?: new (url: string) => any }).WebSocket;
  if (!WS) return Promise.reject(new Error('WebSocket not available in this Node version'));
  return new Promise((resolve, reject) => {
    const ws = new WS(wsUrl);
    const waiting = new Map<number, Pending>();
    let nextId = 1;
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      reject(new Error('DevTools connect timeout'));
    }, timeoutMs);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve({
        send(method, params = {}, sessionId, ms = 15_000) {
          const id = nextId++;
          return new Promise((res, rej) => {
            const t = setTimeout(() => {
              waiting.delete(id);
              rej(new Error(`${method} timed out`));
            }, ms);
            waiting.set(id, {
              resolve: (v) => (clearTimeout(t), res(v)),
              reject: (e) => (clearTimeout(t), rej(e)),
            });
            ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          });
        },
        close() {
          try {
            ws.close();
          } catch {
            /* already closed */
          }
        },
      });
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('DevTools connection failed'));
    };
    ws.onmessage = (ev: { data: unknown }) => {
      let m: { id?: number; result?: unknown; error?: { message: string } };
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const w = m.id === undefined ? undefined : waiting.get(m.id);
      if (!w || m.id === undefined) return;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message));
      else w.resolve(m.result);
    };
    ws.onclose = () => {
      for (const [, w] of waiting) w.reject(new Error('DevTools connection closed'));
      waiting.clear();
    };
  });
}

async function attach(portFile: string): Promise<Cdp | null> {
  try {
    const [port, wsPath] = readFileSync(portFile, 'utf8').split(/\r?\n/);
    if (!port || !wsPath || !/^\d+$/.test(port)) return null;
    return await connect(`ws://127.0.0.1:${port}${wsPath}`, 1500);
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface PlayOptions {
  dataDir: string;
  /** Extra browser flags (for tests: --mute-audio). */
  extraArgs?: string[];
}

/** Opens the video in Jarvis's own browser window and sets the speed/quality. Never throws for an ordinary failure. */
export async function playTuned(videoId: string, tune: YtTune, opts: PlayOptions): Promise<YtTuneResult> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return { ok: false, error: 'invalid video id' };
  const exe = findBrowser();
  if (!exe) return { ok: false, error: 'Chrome ya Edge nahi mila' };
  const profile = path.join(opts.dataDir, 'yt-profile');
  mkdirSync(profile, { recursive: true });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const url = `https://www.youtube.com/watch?v=${videoId}`;

  let cdp = await attach(portFile);
  try {
    if (cdp) {
      await cdp.send('Target.createTarget', { url }); // Jarvis's window is already open: a new tab in it
    } else {
      rmSync(portFile, { force: true }); // a leftover from a crashed run
      const args = [
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--autoplay-policy=no-user-gesture-required',
        ...(opts.extraArgs ?? []),
        url,
      ];
      spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
      for (let i = 0; i < 40 && !cdp; i++) {
        await sleep(500);
        cdp = await attach(portFile);
      }
      if (!cdp) return { ok: false, error: 'Browser ka debug port nahi mila' };
    }

    // Find the tab that shows this video, bring it to the front and attach to it.
    let targetId = '';
    for (let i = 0; i < 30 && !targetId; i++) {
      const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; type: string; url: string }[] };
      targetId = targetInfos.find((t) => t.type === 'page' && t.url.includes(`v=${videoId}`))?.targetId ?? '';
      if (!targetId) await sleep(400);
    }
    if (!targetId) return { ok: false, error: 'Video ka tab nahi mila' };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Target.activateTarget', { targetId }).catch(() => undefined);
    await cdp.send('Page.bringToFront', {}, sessionId).catch(() => undefined);

    // The page must have a JavaScript context first (right after the tab opens it does not).
    await cdp.send('Runtime.enable', {}, sessionId).catch(() => undefined);
    const speed = tune.speed === undefined ? null : clampSpeed(tune.speed);
    let evaluated: { result?: { value?: string } } | undefined;
    // A fresh page can still reload itself right after it opens (redirect, consent): wait for it again and retry.
    for (let attempt = 0; attempt < 4 && !evaluated; attempt++) {
      let ready = false;
      // The very first start of a fresh browser profile can take a minute; later starts take 5-15 seconds.
      for (let i = 0; i < 160 && !ready; i++) {
        try {
          const probe = (await cdp.send('Runtime.evaluate', { expression: "document.readyState + '|' + location.href", returnByValue: true }, sessionId, 5000)) as { result?: { value?: string } };
          const value = probe.result?.value ?? '';
          ready = /^(?:interactive|complete)\|/.test(value) && value.includes(`v=${videoId}`);
        } catch {
          /* no context yet */
        }
        if (!ready) await sleep(500);
      }
      if (!ready) return { ok: false, error: 'YouTube page load nahi hua' };
      await sleep(1500); // let a late redirect happen before the script starts
      try {
        evaluated = (await cdp.send(
          'Runtime.evaluate',
          { expression: pageScript(speed, tune.quality ?? null), awaitPromise: true, returnByValue: true },
          sessionId,
          90_000,
        )) as { result?: { value?: string } };
      } catch (err) {
        if (attempt === 3 || !/navigated|closed|context/i.test(err instanceof Error ? err.message : '')) throw err;
      }
    }
    if (!evaluated) return { ok: false, error: 'YouTube page load nahi hua' };
    const page = JSON.parse(evaluated.result?.value ?? '{"ok":false,"error":"no answer from the page"}') as {
      ok: boolean;
      error?: string;
      speed?: number;
      got?: string;
      pick?: string;
      want?: string;
    };
    if (!page.ok) return { ok: false, error: page.error ?? 'failed' };
    // "unknown" is what the player says until the first frames play: then the level that was chosen is the answer.
    const level = page.got && page.got !== 'unknown' ? page.got : page.pick;
    const shown = level ? (LABEL[level] ?? level) : undefined;
    const asked = tune.quality ? `${tune.quality}p` : undefined;
    const downgraded = Boolean(page.pick && page.want && page.pick !== page.want);
    return {
      ok: true,
      ...(page.speed ? { speed: page.speed } : {}),
      ...(shown ? { quality: shown } : {}),
      ...(asked && shown && downgraded ? { note: `${asked} is video me nahi hai, ${shown} laga diya` } : {}),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'failed' };
  } finally {
    cdp?.close();
  }
}
