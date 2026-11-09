/**
 * Router log (Stage 5): one JSON line per reply in data/router-log.jsonl, for the weekly review of where
 * Jarvis went wrong. Each line says which intent was detected, which speaker answered and WHY (tier, fallbacks),
 * what the post-check found, which tools ran and how long it took.
 *
 * Privacy: the file stays on this PC (data/ is git-ignored). Text is cut to 120 characters, phone numbers are
 * masked and API keys / tokens never reach it (maskSecrets). Rotates at 2 MB, keeping 3 old files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { maskNumbersIn } from '../pc/contacts.js';
import { maskSecrets } from '../agents/log.js';

export type RouterLogEntry = {
  at: string;
  source: string; // voice | chat | telegram | eval
  intent: string;
  intentBy: string;
  route: 'agent' | 'chat' | 'research' | 'memory' | 'tasks' | 'phone' | 'confirm';
  provider: string;
  model: string;
  reason: string;
  lang: 'hi' | 'en';
  devanagariPct: number | null;
  problems: string[];
  rewritten: boolean;
  tools: { tool: string; ok: boolean; code: string; ms: number }[];
  firstMs: number | null;
  totalMs: number;
  user: string;
  reply: string;
};

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP = 3;
const cut = (s: string) => maskSecrets(maskNumbersIn(s.replace(/\s+/g, ' ').trim())).slice(0, 120);

export class RouterLog {
  constructor(private readonly file: string | null) {}

  add(entry: Omit<RouterLogEntry, 'at'>): void {
    if (!this.file) return;
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry, user: cut(entry.user), reply: cut(entry.reply) });
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.rotate();
      fs.appendFileSync(this.file, `${line}\n`, 'utf8');
    } catch {
      /* logging must never break a reply */
    }
  }

  /** Newest first. */
  recent(limit = 50): RouterLogEntry[] {
    if (!this.file || !fs.existsSync(this.file)) return [];
    try {
      const lines = fs.readFileSync(this.file, 'utf8').trim().split('\n').filter(Boolean);
      return lines
        .slice(-limit)
        .reverse()
        .map((l) => JSON.parse(l) as RouterLogEntry);
    } catch {
      return [];
    }
  }

  private rotate(): void {
    if (!this.file) return;
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return;
    }
    if (size < MAX_BYTES) return;
    for (let i = KEEP - 1; i >= 1; i--) {
      const from = `${this.file}.${i}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${this.file}.${i + 1}`);
    }
    fs.renameSync(this.file, `${this.file}.1`);
  }
}
