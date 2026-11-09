/**
 * The agent log and agent state, kept on the server so the Telegram bot (/log, /last, /errors, /agents)
 * and every dashboard see the same thing.
 *
 *  - Events go to data/agent-logs.jsonl, one JSON object per line. Over 5 MB the file is renamed to
 *    agent-logs-<date>.jsonl (the 3 newest archives are kept) and a new one starts.
 *  - The newest MAX_MEMORY events stay in memory for fast reads and the live stream.
 *  - On/off per agent lives in data/agents.json; status (idle / working / ...) is live only.
 *  - Text is masked before it is stored: phone numbers, bot tokens and API-key-like strings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { maskNumbersIn } from '../pc/contacts.js';
import { AGENTS, type AgentId } from './shared.js';

export type AgentEventType = 'input' | 'thought' | 'action' | 'result' | 'error';
export type AgentEventSource = 'voice' | 'chat' | 'telegram' | 'manual' | 'health';
export type AgentStatus = 'idle' | 'thinking' | 'working' | 'waiting-confirm' | 'error';
export type AgentEvent = { id: string; agentId: AgentId; time: string; type: AgentEventType; text: string; source: AgentEventSource; user?: string };
export type AgentState = { id: AgentId; name: string; enabled: boolean; status: AgentStatus; lastAction: string; lastAt: string | null };

const MAX_MEMORY = 500;
const ROTATE_BYTES = 5 * 1024 * 1024;
const KEEP_ARCHIVES = 3;

export const maskSecrets = (s: string) =>
  maskNumbersIn(
    s
      .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[secret]') // Telegram bot token
      .replace(/\b(?:sk|pk|ghp|gho|github_pat|AIza|xox[abp])[-_A-Za-z0-9]{12,}\b/g, '[secret]'),
  );

const isAgent = (id: unknown): id is AgentId => typeof id === 'string' && AGENTS.some((a) => a.id === id);
const uid = () => `s${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export class AgentLog {
  private events: AgentEvent[] = [];
  private ids = new Set<string>();
  private state = new Map<AgentId, AgentState>();
  private listeners = new Set<(e: { event?: AgentEvent; states?: AgentState[] }) => void>();

  constructor(private readonly dataDir: string | null) {
    const enabled = this.readEnabled();
    for (const a of AGENTS) this.state.set(a.id, { id: a.id, name: a.name, enabled: enabled[a.id] !== false, status: 'idle', lastAction: '', lastAt: null });
    if (!dataDir) return;
    try {
      const lines = fs.readFileSync(this.file!, 'utf8').split('\n').filter(Boolean).slice(-MAX_MEMORY);
      for (const line of lines) {
        try {
          const e = JSON.parse(line) as AgentEvent;
          if (isAgent(e.agentId) && typeof e.text === 'string' && !this.ids.has(e.id)) this.keep(e);
        } catch {
          /* a broken line (crash mid-write) is skipped */
        }
      }
    } catch {
      /* no log yet */
    }
  }

  private get file(): string | null {
    return this.dataDir ? path.join(this.dataDir, 'agent-logs.jsonl') : null;
  }
  private get enabledFile(): string | null {
    return this.dataDir ? path.join(this.dataDir, 'agents.json') : null;
  }

  private readEnabled(): Partial<Record<AgentId, boolean>> {
    try {
      return this.enabledFile ? (JSON.parse(fs.readFileSync(this.enabledFile, 'utf8')) as Partial<Record<AgentId, boolean>>) : {};
    } catch {
      return {};
    }
  }

  private keep(e: AgentEvent) {
    this.events.push(e);
    this.ids.add(e.id);
    if (this.events.length > MAX_MEMORY) for (const old of this.events.splice(0, this.events.length - MAX_MEMORY)) this.ids.delete(old.id);
    if (e.type !== 'input') {
      const s = this.state.get(e.agentId)!;
      s.lastAction = e.text;
      s.lastAt = e.time;
    }
  }

  /** Adds one event (from the server's runner or a dashboard). Returns null for a duplicate id. */
  add(input: Omit<AgentEvent, 'id' | 'time'> & { id?: string; time?: string }): AgentEvent | null {
    if (!isAgent(input.agentId)) return null;
    const id = typeof input.id === 'string' && /^[\w-]{4,40}$/.test(input.id) ? input.id : uid();
    if (this.ids.has(id)) return null;
    const time = input.time && !Number.isNaN(Date.parse(input.time)) ? new Date(input.time).toISOString() : new Date().toISOString();
    const event: AgentEvent = {
      id,
      agentId: input.agentId,
      time,
      type: input.type,
      source: input.source,
      text: maskSecrets(String(input.text)).replace(/\s+/g, ' ').trim().slice(0, 1000),
      ...(input.user ? { user: maskSecrets(input.user).slice(0, 60) } : {}),
    };
    this.keep(event);
    this.append(event);
    this.emit({ event });
    return event;
  }

  setStatus(id: AgentId, status: AgentStatus) {
    const s = this.state.get(id);
    if (!s || s.status === status) return;
    s.status = status;
    this.emit({ states: this.states() });
  }

  setEnabled(id: AgentId, enabled: boolean) {
    const s = this.state.get(id);
    if (!s) return;
    s.enabled = enabled;
    s.status = 'idle';
    if (this.enabledFile) {
      try {
        fs.mkdirSync(path.dirname(this.enabledFile), { recursive: true });
        fs.writeFileSync(this.enabledFile, JSON.stringify(Object.fromEntries([...this.state.values()].map((x) => [x.id, x.enabled])), null, 2));
      } catch {
        /* lasts for this run */
      }
    }
    this.emit({ states: this.states() });
  }

  states(): AgentState[] {
    return AGENTS.map((a) => ({ ...this.state.get(a.id)! }));
  }

  state_(id: AgentId): AgentState {
    return { ...this.state.get(id)! };
  }

  /** Newest last. */
  recent(opts: { agent?: AgentId; errorsOnly?: boolean; limit?: number } = {}): AgentEvent[] {
    let list = this.events;
    if (opts.agent) list = list.filter((e) => e.agentId === opts.agent);
    if (opts.errorsOnly) list = list.filter((e) => e.type === 'error');
    return list.slice(-(opts.limit ?? 50));
  }

  onChange(listener: (e: { event?: AgentEvent; states?: AgentState[] }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: { event?: AgentEvent; states?: AgentState[] }) {
    for (const l of this.listeners) l(e);
  }

  private append(e: AgentEvent) {
    const file = this.file;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      this.rotateIfBig(file);
      fs.appendFileSync(file, `${JSON.stringify(e)}\n`, 'utf8');
    } catch {
      /* disk full / read-only: memory still has it */
    }
  }

  private rotateIfBig(file: string) {
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    if (size < ROTATE_BYTES) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.renameSync(file, path.join(path.dirname(file), `agent-logs-${stamp}.jsonl`));
    const archives = fs
      .readdirSync(path.dirname(file))
      .filter((f) => /^agent-logs-.+\.jsonl$/.test(f))
      .sort();
    for (const old of archives.slice(0, Math.max(0, archives.length - KEEP_ARCHIVES))) fs.rmSync(path.join(path.dirname(file), old), { force: true });
  }
}

/** "14:02:11 ACTION text" lines for Telegram (masked already). */
export function formatEvents(events: AgentEvent[], withAgent = false): string {
  if (!events.length) return 'Abhi koi event nahi hai.';
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const name = (id: AgentId) => AGENTS.find((a) => a.id === id)?.name ?? id;
  return events
    .map((e) => `${time(e.time)} ${e.type.toUpperCase()}${withAgent ? ` [${name(e.agentId)}]` : ''}${e.source === 'telegram' && e.user ? ` (${e.user})` : ` (${e.source})`}: ${e.text.slice(0, 160)}`)
    .join('\n');
}
