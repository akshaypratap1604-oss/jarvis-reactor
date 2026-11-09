/**
 * Agent HEALTH: can each agent do its job right now? (Status = what it is doing; health = whether it can.)
 *
 * Light checks only, never an AI call (no tokens): keys present, internet (one DNS lookup), Ollama answering,
 * phone connected over adb, Telegram polling, an Arduino COM port present, the data folder writable.
 * A missing dependency never throws: the agent is just { ok: false, reason, hint }.
 * Runs every 30 s and on demand; a change (ok -> not ok or back) is written to the agent log (source "health").
 */
import { execFile } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentLog } from './log.js';
import { AGENTS, type AgentId } from './shared.js';

export type Health = { ok: boolean; reason: string; hint?: string; disabled?: boolean; checkedAt: string };
export type HealthMap = Record<AgentId, Health>;

export interface HealthDeps {
  log: AgentLog;
  /** At least one cloud AI key is set (Gemini / OpenRouter / Groq / GitHub...). */
  aiKeys: () => string[];
  /** Local Ollama model name, or null when Ollama is not running / has no model. */
  ollama?: () => Promise<string | null>;
  tavily?: () => boolean;
  contacts: () => number;
  phone?: () => Promise<{ adb: boolean; active: string | null }>;
  telegram?: () => { configured: boolean; connected: boolean };
  memory?: () => boolean;
  dataDir: string | null;
  /** Task storage works (reminders are tasks). */
  tasks?: () => boolean;
  arduinoPort?: string;
  platform?: NodeJS.Platform;
  /** Tests replace the slow / system parts. */
  internet?: () => Promise<boolean>;
  serialPorts?: () => Promise<string[] | null>;
  /** Agent Library: folder found, app count, running count. */
  library?: () => { found: boolean; root: string; apps: number; running: number } | null;
}

const INTERVAL_MS = 30_000;
const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms).unref?.())]);

async function hasInternet(): Promise<boolean> {
  return withTimeout(
    dns.promises.lookup('generativelanguage.googleapis.com').then(() => true, () => false),
    3000,
    false,
  );
}

/** COM ports Windows can see (no port is opened: opening one resets an Arduino). null = could not check. */
function listSerialPorts(): Promise<string[] | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', '[System.IO.Ports.SerialPort]::GetPortNames() -join ","'], { timeout: 5000, windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      resolve(String(out).trim().split(',').map((p) => p.trim().toUpperCase()).filter(Boolean));
    });
  });
}

const ok = (reason: string): Omit<Health, 'checkedAt'> => ({ ok: true, reason });
const bad = (reason: string, hint: string): Omit<Health, 'checkedAt'> => ({ ok: false, reason, hint });

export class AgentHealth {
  private current: HealthMap | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<HealthMap> | null = null;
  private listeners = new Set<(h: HealthMap) => void>();

  constructor(private readonly deps: HealthDeps) {}

  start(): void {
    if (this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  latest(): HealthMap | null {
    return this.current;
  }

  onChange(listener: (h: HealthMap) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs every check (one run at a time; callers during a run share it). */
  check(): Promise<HealthMap> {
    this.running ??= this.runAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runAll(): Promise<HealthMap> {
    const d = this.deps;
    const platform = d.platform ?? process.platform;
    // Shared facts, each fetched once per run and never allowed to throw.
    const safe = async <T,>(f: (() => Promise<T> | T) | undefined, fallback: T): Promise<T> => {
      try {
        return f ? await f() : fallback;
      } catch {
        return fallback;
      }
    };
    const [internet, ollama, phone, ports] = await Promise.all([
      safe(d.internet ?? hasInternet, false),
      safe(d.ollama, null),
      safe(d.phone, null),
      safe(d.serialPorts ?? listSerialPorts, null),
    ]);
    const keys = await safe(d.aiKeys, [] as string[]);
    const telegram = await safe(d.telegram, null);
    const contacts = await safe(d.contacts, 0);
    const windows = platform === 'win32';
    const cloudAi = keys.length > 0 && internet;
    const aiWhy = keys.length === 0 ? 'Koi AI key nahi mili (Gemini / OpenRouter / Groq)' : 'Internet nahi hai';

    const checks: Record<AgentId, () => Omit<Health, 'checkedAt'>> = {
      router: () =>
        cloudAi ? ok(`AI ready: ${keys.join(', ')}`) : ollama ? ok(`Offline AI: Ollama (${ollama})`) : bad(`${aiWhy}, aur Ollama bhi nahi chal raha`, 'Dashboard > API Keys me Gemini key daalo, ya Ollama chalao (ollama serve).'),
      safety: () => ok('Confirm system loaded'),
      reminder: () =>
        (d.tasks ? safeSync(d.tasks) : true) ? ok('Reminders Tasks me save hote hain (bajne wala alarm abhi nahi)') : bad('Task storage nahi khul raha', 'Server restart karo; data folder check karo.'),
      search: () =>
        !internet
          ? bad('Internet nahi hai', 'Wi-Fi / internet connection check karo.')
          : keys.length === 0
            ? bad('Koi AI key nahi mili', 'Dashboard > API Keys me Gemini key daalo.')
            : ok(d.tavily?.() ? 'Internet + AI + live web search (Tavily)' : 'Internet + AI (live web results ke liye Tavily key daal sakte ho)'),
      media: () => (windows ? ok('PC par Spotify / YouTube link khul sakta hai') : bad('Media sirf Windows PC par chalta hai', 'Jarvis server ko Windows PC par chalao.')),
      comms: () => {
        if (contacts === 0) return bad('Koi contact save nahi hai', 'Dashboard > Contacts me contact add karo.');
        if (phone?.active) return ok(`Phone connected · ${contacts} contacts`);
        if (telegram?.connected) return ok(`Telegram connected (phone abhi nahi juda) · ${contacts} contacts`);
        return bad(phone && !phone.adb ? 'adb nahi mila, aur Telegram bhi connected nahi' : 'Phone connect nahi, aur Telegram bhi connected nahi', 'Dashboard > Devices > Connect Phone (USB debugging on), ya Telegram bot token set karo.');
      },
      home: () => {
        if (!windows) return bad('Arduino control sirf Windows par', 'Jarvis server Windows PC par chalao.');
        if (ports === null) return bad('COM ports check nahi ho paye', 'PowerShell chal raha hai? Server restart karo.');
        if (!ports.length) return bad('Arduino connect nahi', 'Arduino / HC-05 ko pair karke connect karo; server/.env me ARDUINO_PORT=COMx likho.');
        const want = d.arduinoPort?.toUpperCase();
        if (want && !ports.includes(want)) return bad(`Arduino connect nahi (${want} nahi mila; mile: ${ports.join(', ')})`, 'Bluetooth pairing check karo, ya ARDUINO_PORT sahi COM port par set karo.');
        return ok(`COM port: ${want ?? ports[0]}${want ? '' : ' (ARDUINO_PORT set nahi, pehla port use hoga)'}`);
      },
      memory: () => {
        const disk = writable(d.dataDir);
        if (!disk) return bad('Data folder me likh nahi pa raha', 'server/data folder ki permission / disk space check karo.');
        return ok(d.memory?.() ? 'Notes + long-term memory (Supabase)' : 'Notes save ho sakte hain (long-term memory ke liye Supabase key daalo)');
      },
      vision: () => (windows ? ok('Screenshot le sakta hai (camera permission browser deta hai)') : bad('Screenshot sirf Windows par', 'Jarvis server Windows PC par chalao.')),
      files: () => (writable(d.dataDir) || !d.dataDir ? ok('PC ki files dhoondh / dikha / organise kar sakta hai (delete kabhi nahi)') : bad('Data folder me likh nahi pa raha', 'server/data folder ki permission check karo.')),
      browser: () =>
        !internet ? bad('Internet nahi hai', 'Wi-Fi check karo (website kholne / padhne ke liye).') : cloudAi || ollama ? ok('Website khol sakta hai aur page padh ke summary de sakta hai') : ok('Website khol sakta hai (summary ke liye AI chahiye)'),
      coder: () => (cloudAi || ollama ? ok(`Code likh sakta hai (${cloudAi ? keys[0] : `Ollama ${ollama}`}), "haan" ke baad chalata hai`) : bad(`${aiWhy}, aur Ollama bhi nahi`, 'AI key daalo ya Ollama chalao.')),
      library: () => {
        const l = d.library?.();
        if (!l) return bad('Agent Library connect nahi', 'Server restart karo.');
        if (!l.found) return bad(`Library folder nahi mila (${l.root})`, 'server/.env me AGENT_LIBRARY_DIR=<folder> likho.');
        return ok(`${l.apps} agents · ${l.running} chal rahe${ollama ? ` · local AI: ${ollama}` : ''}`);
      },
    };

    const at = new Date().toISOString();
    const next = {} as HealthMap;
    for (const a of AGENTS) {
      const enabled = d.log.state_(a.id).enabled;
      let h: Omit<Health, 'checkedAt'>;
      try {
        h = checks[a.id]();
      } catch (err) {
        h = bad(`Check fail: ${err instanceof Error ? err.message : 'unknown'}`, 'Server log dekho.');
      }
      next[a.id] = enabled ? { ...h, checkedAt: at } : { ok: false, disabled: true, reason: 'Agent band hai', hint: 'AGENTS tab me switch on karo.', checkedAt: at };
    }
    this.logChanges(next);
    this.current = next;
    for (const l of this.listeners) l(next);
    return next;
  }

  /** green -> red or red -> green goes into the agent log (source "health"). Disabled agents are not "red". */
  private logChanges(next: HealthMap) {
    const prev = this.current;
    if (!prev) return;
    for (const a of AGENTS) {
      const was = prev[a.id];
      const now = next[a.id];
      if (!was || now.disabled || was.disabled || was.ok === now.ok) continue;
      this.deps.log.add({ agentId: a.id, type: now.ok ? 'result' : 'error', text: now.ok ? `Health OK: ${now.reason}` : `Health ❌ ${now.reason}`, source: 'health' });
    }
  }
}

function safeSync(f: () => boolean): boolean {
  try {
    return f();
  } catch {
    return false;
  }
}

function writable(dir: string | null): boolean {
  if (!dir) return true; // tests: nothing on disk
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.health-probe');
    fs.writeFileSync(probe, 'ok');
    const back = fs.readFileSync(probe, 'utf8');
    fs.rmSync(probe, { force: true });
    return back === 'ok';
  } catch {
    return false;
  }
}

/** Telegram lines: "✅ Media" / "❌ Home: Arduino connect nahi" / "⚫ Vision: off". */
export function healthLine(name: string, h: Health | undefined, withReason = true): string {
  if (!h) return `… ${name}`;
  if (h.disabled) return `⚫ ${name}: off`;
  return h.ok ? `✅ ${name}` : `❌ ${name}${withReason ? `: ${h.reason}` : ''}`;
}
