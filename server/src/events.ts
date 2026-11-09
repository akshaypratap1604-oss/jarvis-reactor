/**
 * System log for the dashboard: short, human-readable events ("Camera initialized", "API key
 * saved"), written by the server and by the browser. Kept in memory (last MAX_EVENTS) and in
 * data/events.json so the log survives a restart. Never put secrets, keys or chat text in here.
 */
import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';
export type LogEvent = { id: number; at: string; level: LogLevel; source: 'server' | 'ui'; message: string };

const MAX_EVENTS = 200;
const SAVE_DELAY_MS = 2000;

export class EventLog {
  private events: LogEvent[] = [];
  private nextId = 1;
  private saveTimer: NodeJS.Timeout | null = null;
  private listeners = new Set<(event: LogEvent) => void>();

  constructor(private readonly file: string | null) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as LogEvent[];
      if (Array.isArray(raw)) {
        this.events = raw.filter((e) => e && typeof e.message === 'string').slice(-MAX_EVENTS);
        this.nextId = (this.events.at(-1)?.id ?? 0) + 1;
      }
    } catch {
      /* no log yet */
    }
  }

  add(level: LogLevel, message: string, source: LogEvent['source'] = 'server'): LogEvent {
    const event: LogEvent = { id: this.nextId++, at: new Date().toISOString(), level, source, message: message.replace(/\s+/g, ' ').trim().slice(0, 200) };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    for (const listener of this.listeners) listener(event);
    this.scheduleSave();
    return event;
  }

  /** Newest first. */
  recent(limit = 50): LogEvent[] {
    return this.events.slice(-limit).reverse();
  }

  onEvent(listener: (event: LogEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.file!), { recursive: true });
        fs.writeFileSync(this.file!, JSON.stringify(this.events), 'utf8');
      } catch {
        /* disk full or read-only: the in-memory log still works */
      }
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }
}
