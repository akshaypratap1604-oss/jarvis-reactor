import { create } from 'zustand';
import { AGENTS, type AgentId } from './catalog';

/**
 * Agent registry state + event bus: each agent's status and on/off switch, every step as an event
 * (last 500 kept in localStorage), and Safety's pending confirm requests (Allow / Deny).
 */
export type AgentStatus = 'idle' | 'thinking' | 'working' | 'waiting-confirm' | 'error';
export type EventType = 'input' | 'thought' | 'action' | 'result' | 'error';
export type EventSource = 'voice' | 'chat' | 'telegram' | 'manual' | 'health';
/** Can the agent work right now (separate from status = what it is doing). */
export type AgentHealth = { ok: boolean; reason: string; hint?: string; disabled?: boolean; checkedAt: string };
export type AgentHealthMap = Record<AgentId, AgentHealth>;
/** user: who sent it on Telegram (server events only). */
export type AgentEvent = { id: string; agentId: AgentId; time: string; type: EventType; text: string; source: EventSource; runId?: string; user?: string };
export type ServerAgentState = { id: AgentId; enabled: boolean; status: AgentStatus; lastAction: string; lastAt: string | null };
export type AgentRuntime = { status: AgentStatus; enabled: boolean; lastAction: string; lastAt: string | null };
export type ConfirmRequest = { id: string; agentId: AgentId; text: string; source: EventSource; createdAt: string; expiresAt: number };

const EVENTS_KEY = 'jarvis.agents.events.v1';
const ENABLED_KEY = 'jarvis.agents.enabled.v1';
export const MAX_EVENTS = 500;

const read = <T,>(key: string, fallback: T): T => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
let saveTimer: number | undefined;
const saveEvents = (events: AgentEvent[]) => {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(EVENTS_KEY, JSON.stringify(events.slice(-MAX_EVENTS)));
    } catch {
      /* storage blocked or full: the log lasts for this session */
    }
  }, 300);
};

/** Phone numbers and key-like strings never go into the log. */
export const maskSecrets = (s: string) =>
  s
    .replace(/\b(?:sk|pk|ghp|gho|github_pat|AIza|xox[abp])[-_A-Za-z0-9]{12,}\b/g, '[secret]')
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[secret]') // Telegram bot token
    .replace(/\+?\d[\d\s-]{8,16}\d/g, (m) => {
      const d = m.replace(/\D/g, '');
      if (d.length < 10 || d.length > 15) return m;
      const n = d.length === 10 ? `91${d}` : d;
      return `+${n.slice(0, n.length - 10)} ${n.slice(-10, -8)}xxxxx${n.slice(-3)}`;
    });

// ---------- server sync: one agent log for the dashboard, voice and Telegram (data/agent-logs.jsonl) ----------
let outbox: AgentEvent[] = [];
let flushTimer: number | undefined;
function queueForServer(e: AgentEvent) {
  if (e.source === 'telegram' || e.source === 'health') return; // those are written by the server itself
  outbox.push(e);
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    const batch = outbox.splice(0, 100);
    if (!batch.length) return;
    void fetch('/api/agents/logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch.map(({ id, agentId, time, type, text, source }) => ({ id, agentId, time, type, text, source })) }),
    }).catch(() => {
      outbox = [...batch, ...outbox].slice(-200); // server down: try again with the next event
    });
  }, 800);
}

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const initialRuntime = (): Record<AgentId, AgentRuntime> => {
  const enabled = read<Partial<Record<AgentId, boolean>>>(ENABLED_KEY, {});
  const events = read<AgentEvent[]>(EVENTS_KEY, []);
  return Object.fromEntries(
    AGENTS.map((a) => {
      const last = [...events].reverse().find((e) => e.agentId === a.id && e.type !== 'input');
      return [a.id, { status: 'idle', enabled: enabled[a.id] !== false, lastAction: last?.text ?? '', lastAt: last?.time ?? null }];
    }),
  ) as Record<AgentId, AgentRuntime>;
};

type AgentsState = {
  agents: Record<AgentId, AgentRuntime>;
  events: AgentEvent[];
  confirms: ConfirmRequest[];
  log: (e: Omit<AgentEvent, 'id' | 'time'>) => AgentEvent;
  setStatus: (id: AgentId, status: AgentStatus) => void;
  setEnabled: (id: AgentId, on: boolean) => void;
  clearLogs: () => void;
  addConfirm: (c: Omit<ConfirmRequest, 'id' | 'createdAt'>) => ConfirmRequest;
  dropConfirm: (id: string) => void;
  /** Events from the server (Telegram runs, other tabs); duplicates (same id) are skipped. */
  ingest: (events: AgentEvent[]) => void;
  /** On/off and live status from the server (the switch is shared with the Telegram bot). */
  syncStates: (states: ServerAgentState[]) => void;
  health: AgentHealthMap | null;
  healthChecking: boolean;
  healthError: string | null;
  setHealth: (h: AgentHealthMap) => void;
  setHealthChecking: (on: boolean) => void;
  setHealthError: (msg: string) => void;
};

export const useAgentsStore = create<AgentsState>((set, get) => ({
  agents: initialRuntime(),
  events: read<AgentEvent[]>(EVENTS_KEY, []).filter((e) => e && typeof e.text === 'string').slice(-MAX_EVENTS),
  confirms: [],
  health: null,
  healthChecking: false,
  healthError: null,
  setHealth: (health) => set({ health, healthError: null }),
  setHealthChecking: (healthChecking) => set({ healthChecking }),
  setHealthError: (healthError) => set({ healthError }),
  log: (e) => {
    const event: AgentEvent = { ...e, text: maskSecrets(e.text).slice(0, 1000), id: uid(), time: new Date().toISOString() };
    const events = [...get().events, event].slice(-MAX_EVENTS);
    const agents = { ...get().agents };
    if (event.type !== 'input') agents[event.agentId] = { ...agents[event.agentId], lastAction: event.text, lastAt: event.time };
    set({ events, agents });
    saveEvents(events);
    queueForServer(event);
    return event;
  },
  ingest: (incoming) => {
    const have = new Set(get().events.map((e) => e.id));
    const fresh = incoming.filter((e) => e && typeof e.text === 'string' && !have.has(e.id));
    if (!fresh.length) return;
    const events = [...get().events, ...fresh].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).slice(-MAX_EVENTS);
    const agents = { ...get().agents };
    for (const e of fresh) {
      const cur = agents[e.agentId];
      if (cur && e.type !== 'input' && (!cur.lastAt || e.time >= cur.lastAt)) agents[e.agentId] = { ...cur, lastAction: e.text, lastAt: e.time };
    }
    set({ events, agents });
    saveEvents(events);
  },
  syncStates: (states) => {
    const agents = { ...get().agents };
    for (const s of states) {
      const cur = agents[s.id];
      if (!cur) continue;
      // The server's status wins while it is busy (a Telegram run); otherwise this page's own status stays.
      agents[s.id] = { ...cur, enabled: s.enabled, status: s.status !== 'idle' ? s.status : cur.status };
    }
    set({ agents });
  },
  setStatus: (id, status) => set({ agents: { ...get().agents, [id]: { ...get().agents[id], status } } }),
  setEnabled: (id, on) => {
    const agents = { ...get().agents, [id]: { ...get().agents[id], enabled: on, status: 'idle' as const } };
    set({ agents });
    // The server keeps the switch too, so a disabled agent is also off for Telegram.
    void fetch(`/api/agents/${id}/enabled`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: on }) }).catch(() => {});
    try {
      localStorage.setItem(ENABLED_KEY, JSON.stringify(Object.fromEntries(Object.entries(agents).map(([k, v]) => [k, v.enabled]))));
    } catch {
      /* storage blocked */
    }
  },
  clearLogs: () => {
    set({ events: [] });
    saveEvents([]);
  },
  addConfirm: (c) => {
    const req = { ...c, text: maskSecrets(c.text), id: uid(), createdAt: new Date().toISOString() };
    set({ confirms: [...get().confirms, req] });
    return req;
  },
  dropConfirm: (id) => set({ confirms: get().confirms.filter((c) => c.id !== id) }),
}));

// Another tab changed the log or the switches: follow it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === EVENTS_KEY) useAgentsStore.setState({ events: read<AgentEvent[]>(EVENTS_KEY, []) });
    if (e.key === ENABLED_KEY) useAgentsStore.setState({ agents: initialRuntime() });
  });
}
