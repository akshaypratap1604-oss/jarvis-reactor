/**
 * Android phone control through adb (USB or Wi-Fi). Same safety rules as controller.ts: a strict
 * WHITELIST of actions, adb is always started with an argument array (never through a local shell),
 * and every value that came from the user is validated before it reaches the phone. The URL given to
 * `am start` is the only text interpreted by the phone's shell, so it is single-quoted and any quote
 * inside it is percent-encoded first.
 *
 * The device that does the work is the "active" one: the one the user picked in the dashboard
 * (remembered in data/device.json) or, when only one phone is connected, that phone.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INSTAGRAM_USERNAME } from './instagram.js';

export type DeviceState = 'device' | 'unauthorized' | 'offline' | 'other';

export type PhoneDevice = {
  serial: string;
  state: DeviceState;
  model: string | null;
  transport: 'usb' | 'wifi';
  /** The phone that currently runs phone actions. */
  active: boolean;
};

export type DeviceListing = {
  /** False when adb itself could not be started. */
  adb: boolean;
  devices: PhoneDevice[];
  /** Serial of the active phone, or null when no phone is ready. */
  active: string | null;
};

export const PHONE_KEYS = ['home', 'back', 'recent', 'power', 'volume_up', 'volume_down'] as const;
export type PhoneKey = (typeof PHONE_KEYS)[number];

export type PhoneAction =
  | { action: 'call'; number: string; confirm?: boolean }
  | { action: 'end_call' }
  | { action: 'whatsapp_message'; number: string; text: string; confirm?: boolean }
  | { action: 'whatsapp_call'; number: string; confirm?: boolean }
  | { action: 'open_app'; name: string }
  | { action: 'open_url'; url: string }
  | { action: 'key'; key: PhoneKey }
  /** A direct message on Instagram: opens the profile, taps Message, types the text and sends it. */
  | { action: 'instagram_message'; username: string; text: string; confirm?: boolean }
  /** Searches YouTube in the phone's app and plays the first result. */
  | { action: 'youtube_play'; query: string }
  /** Watches `count` Instagram reels one after another; likes each and, when `comment` is set, comments on each (public). */
  | { action: 'instagram_reels'; count: number; like: boolean; comment?: string | string[]; confirm?: boolean }
  /** A picture of the phone's screen, saved on this PC (result.path). */
  | { action: 'screenshot' };

export type PhoneResult = {
  ok: boolean;
  /** ok | needs_confirm | no_device | not_found | failed | invalid */
  code: string;
  message: string;
  needsConfirm?: boolean;
  /** Screenshot: where the picture was saved on this PC. */
  path?: string;
};

/** The side-effecting part, injectable so tests never touch a real phone. */
export interface AdbRunner {
  adb(args: string[], timeoutMs?: number): Promise<string>;
  sleep(ms: number): Promise<void>;
}

export class AdbMissingError extends Error {}

/** Where adb may live on a Windows PC; ADB_PATH in server/.env wins. */
function adbCandidates(env: NodeJS.ProcessEnv): string[] {
  const list = [
    env.ADB_PATH,
    'C:\\platform-tools\\adb.exe',
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe') : undefined,
    env.USERPROFILE ? path.join(env.USERPROFILE, 'platform-tools', 'adb.exe') : undefined,
  ];
  return list.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim());
}

export function createRunner(env: NodeJS.ProcessEnv = process.env): AdbRunner {
  let bin: string | null = null;
  const resolve = () => {
    bin ??= adbCandidates(env).find((p) => fs.existsSync(p)) ?? 'adb';
    return bin;
  };
  return {
    adb: (args, timeoutMs = 15_000) =>
      new Promise((resolveRun, reject) => {
        execFile(resolve(), args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 5 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
          if (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new AdbMissingError('adb not found'));
            // adb prints its reason on stdout or stderr; keep it, the caller shows a short version.
            return reject(new Error((String(stderr) || String(stdout) || err.message).trim()));
          }
          resolveRun(String(stdout) + String(stderr));
        });
      }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** Parses `adb devices -l`. */
export function parseDevices(output: string): { serial: string; state: DeviceState; model: string | null }[] {
  const rows: { serial: string; state: DeviceState; model: string | null }[] = [];
  for (const line of output.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2 || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const [serial, rawState] = parts;
    const state: DeviceState = rawState === 'device' || rawState === 'unauthorized' || rawState === 'offline' ? rawState : 'other';
    const model = parts.find((p) => p.startsWith('model:'))?.slice(6).replace(/_/g, ' ') ?? null;
    rows.push({ serial, state, model });
  }
  return rows;
}

const SERIAL = /^[A-Za-z0-9._:\-]{3,100}$/;
const ADDRESS = /^(\d{1,3}\.){3}\d{1,3}(:\d{2,5})?$/;
const PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i;

export const isWifiSerial = (serial: string) => serial.includes(':') || serial.includes('._adb-tls');

/**
 * "99177 93216", "09917793216", "+91 99177 93216" -> "+919917793216". Ten digits are taken as an
 * Indian mobile number. Returns null when it cannot be a phone number.
 */
export function normalizeNumber(raw: string, countryCode = '91'): string | null {
  const cleaned = raw.replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(cleaned)) return null;
  let n = cleaned;
  if (!n.startsWith('+')) {
    if (/^0\d{10}$/.test(n)) n = n.slice(1);
    n = /^\d{10}$/.test(n) ? `+${countryCode}${n}` : `+${n}`;
  }
  return /^\+\d{8,15}$/.test(n) ? n : null;
}

export const APP_PACKAGES: Record<string, string> = {
  whatsapp: 'com.whatsapp',
  youtube: 'com.google.android.youtube',
  instagram: 'com.instagram.android',
  chrome: 'com.android.chrome',
  gmail: 'com.google.android.gm',
  maps: 'com.google.android.apps.maps',
  spotify: 'com.spotify.music',
  telegram: 'org.telegram.messenger',
  facebook: 'com.facebook.katana',
  photos: 'com.google.android.apps.photos',
  'play store': 'com.android.vending',
  settings: 'com.android.settings',
};

const KEYCODES: Record<PhoneKey, string> = {
  home: 'KEYCODE_HOME',
  back: 'KEYCODE_BACK',
  recent: 'KEYCODE_APP_SWITCH',
  power: 'KEYCODE_POWER',
  volume_up: 'KEYCODE_VOLUME_UP',
  volume_down: 'KEYCODE_VOLUME_DOWN',
};

const TYPEABLE = /^[A-Za-z0-9 .,!?@:;()\-_+=/]+$/;
export const TYPEABLE_HINT = 'Only plain English letters, numbers and . , ! ? @ : ; ( ) - _ + = / can be typed this way (no Hindi letters or emoji).';

/**
 * Text that `adb shell input text` can type into a phone field. Only a small safe ASCII set is allowed,
 * because the phone's shell reads the text; spaces become %s, which `input text` turns back into spaces.
 */
export function typeableText(text: string): { ok: true; encoded: string } | { ok: false; message: string } {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return { ok: false, message: 'The message is empty' };
  if (t.length > 300) return { ok: false, message: 'The message is too long (300 characters at most)' };
  if (!TYPEABLE.test(t)) return { ok: false, message: TYPEABLE_HINT };
  return { ok: true, encoded: t.replace(/ /g, '%s') };
}

/** Single-quotes a URL for the phone's shell. Quotes inside it are percent-encoded first. */
const shellUrl = (url: string) => `'${url.replace(/'/g, '%27')}'`;

type Node = { desc: string; text: string; x: number; y: number };

/** Centres of the elements in a uiautomator dump. */
export function parseNodes(xml: string): Node[] {
  const out: Node[] = [];
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const tag = m[0];
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag);
    if (!bounds) continue;
    const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
    out.push({
      desc: /content-desc="([^"]*)"/.exec(tag)?.[1] ?? '',
      text: /\stext="([^"]*)"/.exec(tag)?.[1] ?? '',
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
    });
  }
  return out;
}

export class AdbManager {
  private readonly stateFile: string | null;
  /** Where phone screenshots are written (the server's data folder, else the system temp folder). */
  private readonly shotDir: string;
  private picked: string | null = null;
  private readonly names = new Map<string, string>();
  /** Hardware serials (ro.serialno) of phones that were connected before: only these are reconnected by themselves. */
  private readonly known = new Set<string>();
  private readonly serialNos = new Map<string, string>();
  private lastWifi: string | null = null;
  private readonly knownFile: string | null;
  private autoTimer: NodeJS.Timeout | null = null;
  private autoBusy = false;

  constructor(opts: { dataDir?: string; runner?: AdbRunner } = {}) {
    this.runner = opts.runner ?? createRunner();
    this.shotDir = opts.dataDir ?? os.tmpdir();
    this.knownFile = opts.dataDir ? path.join(opts.dataDir, 'phone-known.json') : null;
    this.loadKnown();
    this.stateFile = opts.dataDir ? path.join(opts.dataDir, 'device.json') : null;
    try {
      if (this.stateFile) this.picked = (JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as { serial?: string }).serial ?? null;
    } catch {
      this.picked = null;
    }
  }

  private readonly runner: AdbRunner;

  /** Connected phones and which of them is the active one. */
  async list(): Promise<DeviceListing> {
    let raw: string;
    try {
      raw = await this.runner.adb(['devices', '-l']);
    } catch (err) {
      if (err instanceof AdbMissingError) return { adb: false, devices: [], active: null };
      throw err;
    }
    const rows = parseDevices(raw);
    const ready = rows.filter((r) => r.state === 'device');
    const active = (this.picked && ready.find((r) => r.serial === this.picked)?.serial) || (ready.length === 1 ? ready[0].serial : null);
    const devices: PhoneDevice[] = [];
    for (const r of rows) {
      let model = r.model;
      if (r.state === 'device') {
        if (!this.names.has(r.serial)) {
          const name = await this.runner.adb(['-s', r.serial, 'shell', 'getprop', 'ro.product.model'], 5000).catch(() => '');
          if (name.trim()) this.names.set(r.serial, name.trim());
        }
        model = this.names.get(r.serial) ?? model;
        await this.learn(r.serial);
      }
      devices.push({ serial: r.serial, state: r.state, model, transport: isWifiSerial(r.serial) ? 'wifi' : 'usb', active: r.serial === active });
    }
    return { adb: true, devices, active };
  }

  /** The phone that should do the work right now, or null. */
  async activeSerial(): Promise<string | null> {
    return (await this.list()).active;
  }

  async select(serial: string): Promise<DeviceListing> {
    if (!SERIAL.test(serial)) throw new Error('Invalid device id');
    const listing = await this.list();
    if (!listing.devices.some((d) => d.serial === serial && d.state === 'device')) throw new Error('That device is not connected');
    this.picked = serial;
    if (this.stateFile) {
      try {
        fs.writeFileSync(this.stateFile, JSON.stringify({ serial }));
      } catch {
        // Not remembered across restarts; the choice still holds for this run.
      }
    }
    return this.list();
  }

  /** Reads data/phone-known.json (also edited by hand): serial numbers of phones that may be reconnected by themselves. */
  private loadKnown() {
    try {
      if (!this.knownFile) return;
      const saved = JSON.parse(fs.readFileSync(this.knownFile, 'utf8')) as { serials?: unknown; last?: unknown };
      for (const s of Array.isArray(saved.serials) ? saved.serials : []) if (typeof s === 'string' && SERIAL.test(s)) this.known.add(s);
      if (typeof saved.last === 'string' && ADDRESS.test(saved.last)) this.lastWifi = saved.last;
    } catch {
      // first run: nothing known yet
    }
  }

  private saveKnown() {
    if (!this.knownFile) return;
    try {
      fs.writeFileSync(this.knownFile, JSON.stringify({ serials: [...this.known], last: this.lastWifi }));
    } catch {
      // not remembered across restarts
    }
  }

  /** A phone that is ready right now: remember its hardware serial (and its Wi-Fi address) for auto-reconnect. */
  private async learn(serial: string) {
    if (!this.serialNos.has(serial)) {
      const sn = (await this.runner.adb(['-s', serial, 'shell', 'getprop', 'ro.serialno'], 5000).catch(() => '')).trim();
      if (sn && SERIAL.test(sn)) {
        this.serialNos.set(serial, sn);
        if (!this.known.has(sn)) {
          this.known.add(sn);
          this.saveKnown();
        }
      }
    }
    if (isWifiSerial(serial) && ADDRESS.test(serial) && this.lastWifi !== serial) {
      this.lastWifi = serial;
      this.saveKnown();
    }
  }

  /**
   * One reconnect attempt. Samsung (and other Android 11+) phones change the wireless-debugging port every time the
   * feature restarts, and the old Wi-Fi entry turns "offline". This clears stale entries, finds the phone's new port
   * through mDNS (`adb mdns services`) and connects again. Only phones seen before are reconnected, and nothing
   * happens while a phone is already ready or plugged in by USB. Returns the address it connected to, or null.
   */
  async reconnectOnce(log?: (message: string) => void): Promise<string | null> {
    if (!this.known.size && !this.lastWifi) this.loadKnown(); // the file may have been filled in after start-up
    if (!this.known.size && !this.lastWifi) return null;
    let raw: string;
    try {
      raw = await this.runner.adb(['devices', '-l']);
    } catch {
      return null;
    }
    const rows = parseDevices(raw);
    for (const r of rows) if (r.state === 'offline' && isWifiSerial(r.serial)) await this.runner.adb(['disconnect', r.serial], 5000).catch(() => '');
    if (rows.some((r) => r.state === 'device' || r.state === 'unauthorized')) return null; // a phone is ready (USB or Wi-Fi)
    const targets: string[] = [];
    try {
      const mdns = await this.runner.adb(['mdns', 'services'], 8000);
      for (const line of mdns.split(/\r?\n/)) {
        const m = /^adb-(.+)-[A-Za-z0-9]{6}\s+_adb-tls-connect\._tcp\.?\s+(\d{1,3}(?:\.\d{1,3}){3}:\d{2,5})/.exec(line.trim());
        if (m && this.known.has(m[1])) targets.push(m[2]);
      }
    } catch {
      // mDNS not available: only the fixed-port address below is tried
    }
    if (!targets.length && this.lastWifi?.endsWith(':5555')) targets.push(this.lastWifi); // "Go wireless" mode keeps port 5555
    for (const target of targets) {
      const res = await this.connect(target);
      if (res.ok) {
        log?.(`Phone reconnected over Wi-Fi (${target})`);
        return target;
      }
    }
    return null;
  }

  /** Tries `reconnectOnce` every few seconds while the server runs; safe to call twice. */
  startAutoReconnect(intervalMs = 15_000, log?: (message: string) => void) {
    if (this.autoTimer) return;
    const tick = async () => {
      if (this.autoBusy) return;
      this.autoBusy = true;
      try {
        await this.reconnectOnce(log);
      } catch {
        // the next tick tries again
      } finally {
        this.autoBusy = false;
      }
    };
    this.autoTimer = setInterval(() => void tick(), intervalMs);
    this.autoTimer.unref?.();
    void tick();
  }

  stopAutoReconnect() {
    if (this.autoTimer) clearInterval(this.autoTimer);
    this.autoTimer = null;
  }

  /** `adb connect host[:port]` for a phone that already has wireless debugging on. */
  async connect(address: string): Promise<PhoneResult> {
    const target = address.trim();
    if (!ADDRESS.test(target)) return { ok: false, code: 'invalid', message: 'Address looks like 192.168.1.20:5555' };
    const full = target.includes(':') ? target : `${target}:5555`;
    try {
      const out = (await this.runner.adb(['connect', full], 12_000)).trim();
      const ok = /connected to|already connected/i.test(out);
      return { ok, code: ok ? 'ok' : 'failed', message: ok ? `Connected to ${full}` : out || 'Could not connect' };
    } catch (err) {
      return { ok: false, code: 'failed', message: errorLine(err) };
    }
  }

  async disconnect(serial: string): Promise<PhoneResult> {
    if (!SERIAL.test(serial) || !isWifiSerial(serial)) return { ok: false, code: 'invalid', message: 'Only a Wi-Fi connection can be disconnected here' };
    try {
      await this.runner.adb(['disconnect', serial]);
      return { ok: true, code: 'ok', message: `Disconnected ${serial}` };
    } catch (err) {
      return { ok: false, code: 'failed', message: errorLine(err) };
    }
  }

  /** USB phone -> Wi-Fi: read the phone's Wi-Fi address, switch adb to TCP and connect. */
  async goWireless(serial: string): Promise<PhoneResult & { address?: string }> {
    if (!SERIAL.test(serial) || isWifiSerial(serial)) return { ok: false, code: 'invalid', message: 'Pick a phone that is connected with a USB cable' };
    try {
      const out = await this.runner.adb(['-s', serial, 'shell', 'ip', '-f', 'inet', 'addr', 'show', 'wlan0']);
      const ip = /inet (\d{1,3}(?:\.\d{1,3}){3})/.exec(out)?.[1];
      if (!ip) return { ok: false, code: 'failed', message: 'The phone is not on Wi-Fi. Connect it to the same Wi-Fi as this PC first.' };
      await this.runner.adb(['-s', serial, 'tcpip', '5555']);
      await this.runner.sleep(2500);
      const res = await this.connect(`${ip}:5555`);
      return res.ok ? { ...res, address: `${ip}:5555`, message: `Wireless on: ${ip}:5555. You can unplug the cable.` } : res;
    } catch (err) {
      return { ok: false, code: 'failed', message: errorLine(err) };
    }
  }

  /** Runs one whitelisted action on the active phone. */
  async act(action: PhoneAction): Promise<PhoneResult> {
    let serial: string | null;
    try {
      serial = await this.activeSerial();
    } catch (err) {
      return { ok: false, code: 'failed', message: errorLine(err) };
    }
    if (!serial) return { ok: false, code: 'no_device', message: 'No phone is connected. Connect one in Devices first.' };
    const run = (...args: string[]) => this.runner.adb(['-s', serial, ...args], 20_000);
    try {
      switch (action.action) {
        case 'call': {
          const n = normalizeNumber(action.number);
          if (!n) return invalid('That is not a phone number');
          if (!action.confirm) return needsConfirm(`Call ${n}?`);
          await run('shell', 'am', 'start', '-a', 'android.intent.action.CALL', '-d', `tel:${n}`);
          return done(`Calling ${n}`);
        }
        case 'end_call':
          await run('shell', 'input', 'keyevent', 'KEYCODE_ENDCALL');
          return done('Call ended');
        case 'whatsapp_message': {
          const n = normalizeNumber(action.number);
          if (!n) return invalid('That is not a phone number');
          if (!action.text.trim()) return invalid('The message is empty');
          if (!action.confirm) return needsConfirm(`Send "${action.text.slice(0, 60)}" to ${n} on WhatsApp?`);
          await openWhatsApp(run, n, action.text);
          await this.runner.sleep(3500);
          const sent = await this.tapNode(run, (nd) => /^send$/i.test(nd.desc), [0.934, 0.96]);
          return sent ? done(`WhatsApp message sent to ${n}`) : failed('WhatsApp opened but the Send button was not found');
        }
        case 'whatsapp_call': {
          const n = normalizeNumber(action.number);
          if (!n) return invalid('That is not a phone number');
          if (!action.confirm) return needsConfirm(`Start a WhatsApp call with ${n}?`);
          await openWhatsApp(run, n);
          await this.runner.sleep(3500);
          const started = await this.tapNode(run, (nd) => /voice call/i.test(nd.desc), [0.874, 0.059]);
          return started ? done(`WhatsApp call started with ${n}`) : failed('WhatsApp opened but the call button was not found');
        }
        case 'open_app': {
          const key = action.name.trim().toLowerCase();
          const pkg = APP_PACKAGES[key] ?? (PACKAGE.test(action.name.trim()) ? action.name.trim() : null);
          if (!pkg) return { ok: false, code: 'not_found', message: `Unknown app "${action.name}"` };
          const out = await run('shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1');
          return /No activities found|monkey aborted/i.test(out) ? { ok: false, code: 'not_found', message: `${action.name} is not installed on the phone` } : done(`Opened ${action.name}`);
        }
        case 'open_url': {
          let url: URL;
          try {
            url = new URL(action.url);
          } catch {
            return invalid('That is not a web address');
          }
          if (url.protocol !== 'http:' && url.protocol !== 'https:') return invalid('Only http and https links can be opened');
          await run('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellUrl(url.href));
          return done(`Opened ${url.host} on the phone`);
        }
        case 'key':
          await run('shell', 'input', 'keyevent', KEYCODES[action.key]);
          return done(`Pressed ${action.key.replace('_', ' ')}`);
        case 'instagram_message': {
          if (!INSTAGRAM_USERNAME.test(action.username)) return invalid('That is not an Instagram username');
          const typed = typeableText(action.text);
          if (!typed.ok) return invalid(typed.message);
          if (!action.confirm) return needsConfirm(`Send "${action.text.slice(0, 60)}" to @${action.username} on Instagram?`);
          await run('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
          await run('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellUrl(`https://www.instagram.com/${action.username}`), '-p', 'com.instagram.android');
          await this.runner.sleep(4500);
          // The "Message" button of the profile (the bottom tab bar has one too, so only the upper part counts).
          const opened = await this.tapNode(run, (nd) => (nd.text === 'Message' || nd.desc === 'Message') && nd.y < 1200, null);
          if (!opened) return failed(`Could not find the Message button on @${action.username}'s profile. Is the phone unlocked and the username right?`);
          await this.runner.sleep(3000);
          await this.tapFraction(run, 0.37, 0.956); // the message box at the bottom of the chat
          await this.runner.sleep(800);
          await run('shell', 'input', 'text', `'${typed.encoded}'`);
          await this.runner.sleep(800);
          const sent = await this.tapNode(run, (nd) => /^send$/i.test(nd.desc) || /^send$/i.test(nd.text), [0.918, 0.567]);
          if (!sent) return failed('The text was typed, but the Send button was not found');
          await this.runner.sleep(1500);
          await run('shell', 'input', 'keyevent', 'KEYCODE_BACK'); // closes the keyboard
          return done(`Instagram message sent to @${action.username}`);
        }
        case 'youtube_play': {
          const query = action.query.trim().slice(0, 120);
          if (!query) return invalid('What should I play on YouTube?');
          if (await this.isLocked(run)) return failed('The phone is locked. Unlock it first.');
          await run('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellUrl(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`), '-p', 'com.google.android.youtube');
          await this.runner.sleep(4500);
          // A result row reads "<title> - 3 minutes - Go to channel ... - play video".
          const played = await this.tapNode(run, (nd) => /play video/i.test(nd.desc) && nd.y > 350, [0.5, 0.3]);
          if (!played) return failed('YouTube opened, but I could not tap a video');
          return done(`Playing "${query}" on YouTube`);
        }
        case 'instagram_reels': {
          const count = Math.min(Math.max(Math.trunc(action.count) || 1, 1), 10);
          const comments = (Array.isArray(action.comment) ? action.comment : action.comment ? [action.comment] : []).filter(Boolean);
          for (const c of comments) {
            const typed = typeableText(c);
            if (!typed.ok) return invalid(typed.message);
          }
          if (!action.confirm) {
            return needsConfirm(`Watch ${count} Instagram reel${count > 1 ? 's' : ''}${action.like ? ', like' : ''}${comments.length ? ' and comment on each (public)' : ''}?`);
          }
          if (await this.isLocked(run)) return failed('The phone is locked. Unlock it first.');
          await run('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellUrl('https://www.instagram.com/reels/'), '-p', 'com.instagram.android');
          await this.runner.sleep(6000);
          let liked = 0;
          let commented = 0;
          for (let i = 0; i < count; i++) {
            await this.runner.sleep(5000); // actually watch it for a few seconds
            if (action.like && (await this.tapNode(run, (nd) => /^like$/i.test(nd.desc), null))) liked++; // "Unlike" means it is already liked
            if (comments.length) {
              const typed = typeableText(comments[i % comments.length]!);
              if (typed.ok && (await this.tapNode(run, (nd) => /^comment$/i.test(nd.desc), null))) {
                await this.runner.sleep(2000);
                await this.tapNode(run, (nd) => /add a comment|comment as|comment for/i.test(`${nd.text} ${nd.desc}`), [0.4, 0.93]);
                await this.runner.sleep(900);
                await run('shell', 'input', 'text', `'${typed.encoded}'`);
                await this.runner.sleep(900);
                const posted = await this.tapNode(run, (nd) => /^post$/i.test(nd.text) || /^post$/i.test(nd.desc), null);
                await this.runner.sleep(1500);
                if (posted) commented++;
                // Back closes the keyboard, then the comments sheet; stop once the reel's Like button is visible again.
                for (let b = 0; b < 3; b++) {
                  await run('shell', 'input', 'keyevent', 'KEYCODE_BACK');
                  await this.runner.sleep(700);
                  if (await this.hasNode(run, (nd) => /^(like|unlike)$/i.test(nd.desc))) break;
                }
              }
            }
            if (i < count - 1) await run('shell', 'input', 'swipe', '540', '1750', '540', '500', '300'); // next reel
          }
          return done(`Watched ${count} reel${count > 1 ? 's' : ''}${action.like ? `, liked ${liked}` : ''}${comments.length ? `, commented on ${commented}` : ''}`);
        }
        case 'screenshot': {
          const file = path.join(this.shotDir, 'phone-screenshot.png');
          // A sleeping screen would give a black picture; wake it first (harmless when it is already on).
          await run('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
          await this.runner.sleep(1200);
          await run('shell', 'screencap', '-p', '/sdcard/jarvis_shot.png');
          await run('pull', '/sdcard/jarvis_shot.png', file);
          await run('shell', 'rm', '/sdcard/jarvis_shot.png').catch(() => '');
          return { ok: true, code: 'ok', message: 'Phone screenshot ready', path: file };
        }
      }
    } catch (err) {
      return failed(errorLine(err));
    }
  }

  /** Taps the first screen element matching `match`; falls back to a spot given as fractions of the screen. */
  private async tapNode(run: (...args: string[]) => Promise<string>, match: (n: Node) => boolean, fallback: [number, number] | null): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await run('shell', 'uiautomator', 'dump', '/sdcard/jarvis_ui.xml');
        const hit = parseNodes(await run('shell', 'cat', '/sdcard/jarvis_ui.xml')).find(match);
        if (hit) {
          await run('shell', 'input', 'tap', String(hit.x), String(hit.y));
          return true;
        }
        break;
      } catch {
        await this.runner.sleep(700); // the screen was still animating; try again
      }
    }
    return fallback ? this.tapFraction(run, fallback[0], fallback[1]) : false;
  }

  /** True while the lock screen is up: taps and typing would go nowhere, and the PIN is never entered by Jarvis. */
  private async isLocked(run: (...args: string[]) => Promise<string>): Promise<boolean> {
    await run('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP').catch(() => '');
    const out = await run('shell', 'dumpsys', 'window').catch(() => '');
    return /(?:isKeyguardShowing|mShowingLockscreen|mKeyguardShowing)=true/.test(out) && !/mCurrentFocus=.*(?:youtube|instagram)/i.test(out);
  }

  /** True when the current screen has an element matching `match`. */
  private async hasNode(run: (...args: string[]) => Promise<string>, match: (n: Node) => boolean): Promise<boolean> {
    try {
      await run('shell', 'uiautomator', 'dump', '/sdcard/jarvis_ui.xml');
      return parseNodes(await run('shell', 'cat', '/sdcard/jarvis_ui.xml')).some(match);
    } catch {
      return false;
    }
  }

  /** Taps a spot given as fractions of the screen size (0..1). */
  private async tapFraction(run: (...args: string[]) => Promise<string>, fx: number, fy: number): Promise<boolean> {
    const size = /(\d+)x(\d+)/.exec(await run('shell', 'wm', 'size').catch(() => ''));
    if (!size) return false;
    await run('shell', 'input', 'tap', String(Math.round(Number(size[1]) * fx)), String(Math.round(Number(size[2]) * fy)));
    return true;
  }
}

async function openWhatsApp(run: (...args: string[]) => Promise<string>, number: string, text?: string) {
  const url = `https://wa.me/${number.slice(1)}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  await run('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellUrl(url), '-p', 'com.whatsapp');
}

const done = (message: string): PhoneResult => ({ ok: true, code: 'ok', message });
const failed = (message: string): PhoneResult => ({ ok: false, code: 'failed', message });
const invalid = (message: string): PhoneResult => ({ ok: false, code: 'invalid', message });
const needsConfirm = (message: string): PhoneResult => ({ ok: false, code: 'needs_confirm', message, needsConfirm: true });
const errorLine = (err: unknown) => (err instanceof AdbMissingError ? 'adb is not installed (set ADB_PATH in server/.env)' : (err as Error).message.split(/\r?\n/)[0] || 'adb failed');
