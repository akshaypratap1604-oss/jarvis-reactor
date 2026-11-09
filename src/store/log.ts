import { create } from 'zustand';
import { api, type LogEvent } from '../lib/api';

const MAX = 200;
const SEEN_KEY = 'jarvis.log.seen';

const readSeen = () => {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
};

type LogState = {
  /** Newest first. */
  events: LogEvent[];
  loaded: boolean;
  /** Highest event id the user has looked at (notifications badge counts warnings after it). */
  seenId: number;
  load: () => Promise<void>;
  push: (event: LogEvent) => void;
  markSeen: () => void;
};

/** The system log: loaded once, then kept live by the /ws "log" events (lib/realtime.ts). */
export const useLogStore = create<LogState>((set, get) => ({
  events: [],
  loaded: false,
  seenId: readSeen(),
  async load() {
    try {
      const { events } = await api.events.list(MAX);
      set({ events, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },
  push(event) {
    if (get().events.some((e) => e.id === event.id)) return;
    set((s) => ({ events: [event, ...s.events].slice(0, MAX) }));
  },
  markSeen() {
    const top = get().events[0]?.id ?? 0;
    try {
      localStorage.setItem(SEEN_KEY, String(top));
    } catch {
      /* storage blocked: the badge just resets on reload */
    }
    set({ seenId: top });
  },
}));

/** Warnings and errors the user has not looked at yet. */
export const unseenAlerts = (s: LogState) => s.events.filter((e) => e.id > s.seenId && e.level !== 'info').length;

// The same message within a few seconds (e.g. a camera retry loop) is logged once.
const recent = new Map<string, number>();
const DEDUPE_MS = 5000;

/** Adds a dashboard event to the server log (shown to every open dashboard). Never throws. */
export function logEvent(level: LogEvent['level'], message: string) {
  const now = Date.now();
  if ((recent.get(message) ?? 0) > now - DEDUPE_MS) return;
  recent.set(message, now);
  void api.events.add(level, message).catch(() => {});
}
