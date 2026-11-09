/**
 * Shared ACTIVITY log: what the Telegram bot, the dashboard and voice were asked to do, and how it went.
 * The dashboard shows it live (GET /api/activity/stream); the bot answers /status from it.
 *
 * Kept in memory (last MAX_ENTRIES) and in data/activity.json. Every text is cleaned before it is stored:
 * phone numbers are masked ("+91 98xxxxx210") and nothing longer than a short line is kept. A screenshot
 * is copied to data/activity-shots/<id>.png so the dashboard can show a thumbnail of exactly that picture.
 */
import fs from 'node:fs';
import path from 'node:path';
import { maskNumbersIn } from './pc/contacts.js';

export type ActivitySource = 'telegram' | 'dashboard' | 'voice';
export type ActivityType = 'task' | 'command' | 'message' | 'call' | 'status';
export type ActivityStatus = 'pending' | 'running' | 'done' | 'failed';
export type Activity = {
  id: number;
  at: string;
  updatedAt: string;
  source: ActivitySource;
  type: ActivityType;
  text: string;
  status: ActivityStatus;
  /** Short outcome (the reply, or why it failed). */
  result?: string;
  /** A screenshot belongs to this entry: GET /api/activity/:id/image. */
  image?: boolean;
};
/** One change, numbered for the live stream (reconnects replay everything after the last seq they saw). */
export type ActivityChange = { seq: number; entry: Activity };

const MAX_ENTRIES = 200;
const MAX_CHANGES = 400;
const MAX_SHOTS = 30;
const SAVE_DELAY_MS = 1500;
const TEXT_MAX = 300;
const RESULT_MAX = 400;

export const cleanText = (s: string, max: number) => maskNumbersIn(s.replace(/\s+/g, ' ').trim()).slice(0, max);

export class ActivityLog {
  private entries: Activity[] = [];
  private changes: ActivityChange[] = [];
  private nextId = 1;
  private seq = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  private listeners = new Set<(change: ActivityChange) => void>();

  constructor(private readonly dataDir: string | null) {
    if (!dataDir) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file!, 'utf8')) as Activity[];
      if (Array.isArray(raw)) {
        this.entries = raw.filter((e) => e && typeof e.id === 'number' && typeof e.text === 'string').slice(-MAX_ENTRIES);
        // Anything still "running" when the server stopped never finished.
        for (const e of this.entries) if (e.status === 'running') Object.assign(e, { status: 'failed', result: e.result ?? 'Interrupted (server restarted)' });
        this.nextId = (this.entries.at(-1)?.id ?? 0) + 1;
      }
    } catch {
      /* no log yet */
    }
  }

  private get file(): string | null {
    return this.dataDir ? path.join(this.dataDir, 'activity.json') : null;
  }
  private get shotsDir(): string | null {
    return this.dataDir ? path.join(this.dataDir, 'activity-shots') : null;
  }

  add(e: { source: ActivitySource; type: ActivityType; text: string; status?: ActivityStatus; result?: string }): Activity {
    const now = new Date().toISOString();
    const entry: Activity = {
      id: this.nextId++,
      at: now,
      updatedAt: now,
      source: e.source,
      type: e.type,
      text: cleanText(e.text, TEXT_MAX) || '(empty)',
      status: e.status ?? 'running',
      ...(e.result ? { result: cleanText(e.result, RESULT_MAX) } : {}),
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) {
      for (const old of this.entries.splice(0, this.entries.length - MAX_ENTRIES)) this.dropShot(old.id);
    }
    this.emit(entry);
    return entry;
  }

  update(id: number, patch: Partial<Pick<Activity, 'status' | 'result' | 'type' | 'text'>>): Activity | null {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return null;
    if (patch.status) entry.status = patch.status;
    if (patch.type) entry.type = patch.type;
    if (patch.text !== undefined) entry.text = cleanText(patch.text, TEXT_MAX);
    if (patch.result !== undefined) entry.result = cleanText(patch.result, RESULT_MAX);
    entry.updatedAt = new Date().toISOString();
    this.emit(entry);
    return entry;
  }

  /** Copies a screenshot next to the log and marks the entry; the original file may be overwritten later. */
  attachImage(id: number, filePath: string): void {
    const entry = this.entries.find((e) => e.id === id);
    const dir = this.shotsDir;
    if (!entry || !dir) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(filePath, path.join(dir, `${id}.png`));
      entry.image = true;
      entry.updatedAt = new Date().toISOString();
      this.emit(entry);
      this.pruneShots();
    } catch {
      /* the picture is optional */
    }
  }

  imagePath(id: number): string | null {
    const dir = this.shotsDir;
    const entry = this.entries.find((e) => e.id === id);
    if (!dir || !entry?.image) return null;
    const file = path.join(dir, `${id}.png`);
    return fs.existsSync(file) ? file : null;
  }

  /** Newest first. */
  recent(limit = 50, filter?: (e: Activity) => boolean): Activity[] {
    const list = filter ? this.entries.filter(filter) : this.entries;
    return list.slice(-limit).reverse();
  }

  /** Changes after `seq`, or null when they are no longer all kept (the caller sends a fresh snapshot). */
  since(seq: number): ActivityChange[] | null {
    if (seq > this.seq) return null; // the server restarted: numbers began again
    const first = this.changes[0]?.seq ?? this.seq + 1;
    if (seq < first - 1) return null;
    return this.changes.filter((c) => c.seq > seq);
  }

  get lastSeq(): number {
    return this.seq;
  }

  onChange(listener: (change: ActivityChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(entry: Activity) {
    const change = { seq: ++this.seq, entry: { ...entry } };
    this.changes.push(change);
    if (this.changes.length > MAX_CHANGES) this.changes.splice(0, this.changes.length - MAX_CHANGES);
    for (const l of this.listeners) l(change);
    this.scheduleSave();
  }

  private pruneShots() {
    const dir = this.shotsDir;
    if (!dir) return;
    const withShots = this.entries.filter((e) => e.image);
    for (const old of withShots.slice(0, Math.max(0, withShots.length - MAX_SHOTS))) {
      old.image = false;
      this.dropShot(old.id);
    }
  }

  private dropShot(id: number) {
    const dir = this.shotsDir;
    if (dir) fs.rm(path.join(dir, `${id}.png`), { force: true }, () => {});
  }

  private scheduleSave() {
    const file = this.file;
    if (!file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(this.entries), 'utf8');
      } catch {
        /* disk full or read-only: the in-memory log still works */
      }
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }
}

/** "✅ 14:02 [telegram] mummy ko call kr" lines for the bot's /status. */
export function statusSummary(entries: Activity[]): string {
  if (!entries.length) return 'Abhi tak koi activity nahi hai.';
  const icon = { pending: '⏳', running: '🔄', done: '✅', failed: '⚠️' } as const;
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return [
    'Last 5 activities:',
    ...entries.map((e) => `${icon[e.status]} ${time(e.at)} [${e.source}] ${e.text.slice(0, 80)}${e.result ? ` → ${e.result.slice(0, 80)}` : ''}`),
  ].join('\n');
}
