import { create } from 'zustand';
import type { Activity, TelegramStatus } from '../lib/api';

const MAX = 200;

type ActivityState = {
  /** Newest first. Telegram, dashboard and voice entries (numbers already masked by the server). */
  items: Activity[];
  loaded: boolean;
  telegram: TelegramStatus | null;
  /** The live stream to the server is open. */
  streaming: boolean;
  snapshot: (items: Activity[]) => void;
  upsert: (entry: Activity) => void;
  setTelegram: (s: TelegramStatus) => void;
  setStreaming: (on: boolean) => void;
};

/** Shared activity log, filled by GET /api/activity/stream (lib/activityStream.ts). */
export const useActivityStore = create<ActivityState>((set, get) => ({
  items: [],
  loaded: false,
  telegram: null,
  streaming: false,
  snapshot: (items) => {
    // Keep entries the snapshot does not cover (older ones), replace the rest.
    const ids = new Set(items.map((e) => e.id));
    const merged = [...items, ...get().items.filter((e) => !ids.has(e.id))].sort((a, b) => b.id - a.id).slice(0, MAX);
    set({ items: merged, loaded: true });
  },
  upsert: (entry) => {
    const rest = get().items.filter((e) => e.id !== entry.id);
    set({ items: [entry, ...rest].sort((a, b) => b.id - a.id).slice(0, MAX), loaded: true });
  },
  setTelegram: (telegram) => set({ telegram }),
  setStreaming: (streaming) => set({ streaming }),
}));
