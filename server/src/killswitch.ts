/**
 * Kill switch: one flag that stops everything Jarvis does on its own. While it is engaged the router refuses AI calls
 * (and aborts the ones in flight), the PC controller refuses actions (except lock), and the Telegram bot only answers
 * read-only commands. It survives a restart (data/kill-switch.json), so a stop is never undone by a crash loop.
 */
import fs from 'node:fs';
import path from 'node:path';

export type KillState = { engaged: boolean; reason: string; at: string | null };

export class KillSwitch {
  private state: KillState = { engaged: false, reason: '', at: null };
  private listeners = new Set<(s: KillState) => void>();

  constructor(private readonly file: string | null) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<KillState>;
      if (raw.engaged === true) this.state = { engaged: true, reason: String(raw.reason ?? ''), at: typeof raw.at === 'string' ? raw.at : null };
    } catch {
      /* first run */
    }
  }

  isEngaged(): boolean {
    return this.state.engaged;
  }

  snapshot(): KillState {
    return { ...this.state };
  }

  engage(reason: string): void {
    if (this.state.engaged) return;
    this.set({ engaged: true, reason: reason.slice(0, 80), at: new Date().toISOString() });
  }

  release(): void {
    if (!this.state.engaged) return;
    this.set({ engaged: false, reason: '', at: null });
  }

  onChange(fn: (s: KillState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(next: KillState): void {
    this.state = next;
    if (this.file) {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(next), 'utf8');
      } catch {
        /* best effort: the flag still works in memory */
      }
    }
    for (const fn of this.listeners) fn(this.snapshot());
  }
}

export const STOPPED_TEXT = 'Jarvis is stopped (kill switch). Use /resume or the Resume button to continue.';
