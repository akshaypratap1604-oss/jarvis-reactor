import { create } from 'zustand';

/** Neon look of the dashboard: line brightness, glow size and an optional moving pattern. */
export type NeonPattern = 'static' | 'running' | 'pulse' | 'flow' | 'scan' | 'drift';

export const NEON_PATTERNS: { id: NeonPattern; label: string }[] = [
  { id: 'static', label: 'Static' },
  { id: 'running', label: 'Running' },
  { id: 'pulse', label: 'Pulse' },
  { id: 'flow', label: 'Data Flow' },
  { id: 'scan', label: 'Scan' },
  { id: 'drift', label: 'Grid Drift' },
];

export type NeonSettings = {
  /** 0 … 1.5 (shown as 0–150 %). */
  brightness: number;
  /** Glow size in px, 0 … 24. */
  glow: number;
  pattern: NeonPattern;
  /** Animation speed multiplier, 0.5 … 2. */
  speed: number;
};

export const NEON_DEFAULTS: NeonSettings = { brightness: 1, glow: 10, pattern: 'static', speed: 1 };
const KEY = 'jarvis.neon.v1';

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

function read(): NeonSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<NeonSettings> | null;
    if (!raw) return NEON_DEFAULTS;
    return {
      brightness: clamp(raw.brightness, 0, 1.5, NEON_DEFAULTS.brightness),
      glow: clamp(raw.glow, 0, 24, NEON_DEFAULTS.glow),
      pattern: NEON_PATTERNS.some((p) => p.id === raw.pattern) ? (raw.pattern as NeonPattern) : NEON_DEFAULTS.pattern,
      speed: clamp(raw.speed, 0.5, 2, NEON_DEFAULTS.speed),
    };
  } catch {
    return NEON_DEFAULTS;
  }
}

let saveTimer: number | undefined;
function save(s: NeonSettings) {
  // Sliders fire many times a second: write once dragging settles.
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* storage blocked: applies to this tab only */
    }
  }, 250);
}

type NeonState = NeonSettings & {
  set: (patch: Partial<NeonSettings>) => void;
  reset: () => void;
};

export const useNeonStore = create<NeonState>((set, get) => ({
  ...read(),
  set(patch) {
    set(patch);
    const { brightness, glow, pattern, speed } = get();
    save({ brightness, glow, pattern, speed });
  },
  reset() {
    set(NEON_DEFAULTS);
    save(NEON_DEFAULTS);
  },
}));
