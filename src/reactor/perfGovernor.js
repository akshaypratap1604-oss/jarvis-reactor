/**
 * Perf governor: keeps the reactor smooth at the display's refresh rate (60 fps on this laptop's 60 Hz panel).
 *
 * - Measures every requestAnimationFrame interval and the JS time of each rendered frame.
 * - When frames are missed it steps the quality down, one level at a time (bloom at lower resolution first,
 *   then the render resolution, then fewer particles). Each step is locked for a while so it never flip-flops
 *   (fps low -> lower -> fps high -> higher -> fps low ...).
 * - With headroom for several seconds it steps back up; a level that failed again right after an upgrade is
 *   not retried for a minute.
 * - On a high-refresh display (>= 100 Hz) it renders every 2nd vsync (165 Hz -> 82 fps, 120 Hz -> 60 fps):
 *   steady pacing and about half the GPU load. Set localStorage 'jarvis.perf' = {"cap":0} to render every vsync.
 * - Background tab / hidden window / long stalls (sleep, GC, alt-tab) are ignored, so they never lower quality.
 *
 * Debug in the console: window.__jarvisPerf  ->  { fps, refreshHz, level, pixelScale, bloomScale, density, jsMs }
 * - Standby (Jarvis asleep, dim and frozen): half frame rate, so the GPU is free for Whisper / Ollama.
 * Settings (localStorage 'jarvis.perf', JSON):
 *   { cap: 60 | 0, auto: true | false, level: 0..4 (used when auto is false), idleHalf: true | false }
 */

/** Cheapest last. pixelScale multiplies the base pixel ratio; bloomScale the bloom buffers; density the particles. */
export const PERF_LEVELS = [
  { pixelScale: 1.0, bloomScale: 1.0, density: 1.0 },
  { pixelScale: 1.0, bloomScale: 0.5, density: 1.0 },
  { pixelScale: 0.85, bloomScale: 0.5, density: 1.0 },
  { pixelScale: 0.72, bloomScale: 0.5, density: 0.8 },
  { pixelScale: 0.64, bloomScale: 0.5, density: 0.6 },
];

const WINDOW_MS = 1000;
const STALL_MS = 300; // a gap longer than this is a stall (tab switch, sleep), not a slow frame
const DOWN_AFTER_BAD_WINDOWS = 2;
const UP_AFTER_GOOD_WINDOWS = 6;
const LOCK_AFTER_CHANGE_MS = 2500;
const NO_UP_AFTER_FAILED_PROBE_MS = 60_000;
const PROBE_MS = 4000;
const MIN_EFFECTIVE_PIXEL_RATIO = 0.8;
const WARMUP_MS = 3500; // first seconds after mount are not judged

function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem('jarvis.perf') || '{}');
    return {
      cap: raw.cap === 0 ? 0 : 60,
      auto: raw.auto !== false,
      level: Number.isInteger(raw.level) ? Math.min(PERF_LEVELS.length - 1, Math.max(0, raw.level)) : 0,
      idleHalf: raw.idleHalf !== false, // standby at half frame rate
    };
  } catch {
    return { cap: 60, auto: true, level: 0, idleHalf: true };
  }
}

/**
 * @param {{ basePixelRatio: number, apply: (level: {pixelScale:number, bloomScale:number, density:number}, index: number) => void }} options
 */
export function createPerfGovernor({ basePixelRatio, apply }) {
  const prefs = readPrefs();
  // Never go below an effective pixel ratio of 0.8 (thin rings get blurry under that).
  const minScale = Math.min(1, MIN_EFFECTIVE_PIXEL_RATIO / Math.max(0.5, basePixelRatio));
  const levelAt = (i) => {
    const l = PERF_LEVELS[i];
    return { ...l, pixelScale: Math.max(minScale, l.pixelScale) };
  };

  let level = prefs.auto ? 0 : prefs.level;
  const deltas = new Float32Array(120); // raw rAF intervals, for the refresh-rate estimate
  let deltaCount = 0;
  let deltaIdx = 0;
  let refreshHz = 60;
  let divisor = 1;
  let lastRaf = 0;
  let rafTick = 0;

  let windowStart = 0;
  let windowFrames = 0;
  let windowJs = 0;
  let badStreak = 0;
  let goodStreak = 0;
  let lockUntil = 0;
  let noUpUntil = 0;
  let probeUntil = 0;
  let frameStart = 0;
  let idle = false; // standby: half frame rate (calm, dim scene) so the GPU is free for Whisper / Ollama
  const bornAt = typeof performance !== 'undefined' ? performance.now() : 0;

  const state = { fps: 0, refreshHz, level, divisor, jsMs: 0, ...levelAt(level), auto: prefs.auto, cap: prefs.cap };
  if (typeof window !== 'undefined') window.__jarvisPerf = state;

  const setLevel = (next, now) => {
    if (next === level) return;
    level = next;
    lockUntil = now + LOCK_AFTER_CHANGE_MS;
    Object.assign(state, { level }, levelAt(level));
    apply(levelAt(level), level);
  };

  const estimateRefresh = () => {
    const n = Math.min(deltaCount, deltas.length);
    if (n < 30) return;
    const sorted = Array.from(deltas.subarray(0, n)).sort((a, b) => a - b);
    // The 30th percentile interval is the vsync period even when some frames were dropped.
    const vsync = sorted[Math.floor(n * 0.3)];
    if (!(vsync > 2)) return;
    refreshHz = Math.round(1000 / vsync);
    divisor = prefs.cap && refreshHz >= 100 ? Math.max(1, Math.floor(refreshHz / prefs.cap + 0.05)) : 1;
    state.refreshHz = refreshHz;
    state.divisor = divisor;
  };

  const closeWindow = (now) => {
    const elapsed = now - windowStart;
    const fps = (windowFrames * 1000) / elapsed;
    state.fps = Math.round(fps * 10) / 10;
    state.jsMs = windowFrames ? Math.round((windowJs / windowFrames) * 100) / 100 : 0;
    windowStart = now;
    windowFrames = 0;
    windowJs = 0;
    if (!prefs.auto || idle) return; // standby frames are not judged
    if (now - bornAt < WARMUP_MS) return; // shader compile + first uploads: slow frames that say nothing
    const expected = refreshHz / divisor;
    if (fps < expected * 0.9) {
      badStreak += 1;
      goodStreak = 0;
    } else if (fps >= expected * 0.97) {
      goodStreak += 1;
      badStreak = 0;
    } else {
      badStreak = 0;
      goodStreak = 0;
    }
    if (badStreak >= DOWN_AFTER_BAD_WINDOWS && now >= lockUntil && level < PERF_LEVELS.length - 1) {
      // An upgrade that failed straight away: stay down for a minute.
      if (now < probeUntil) noUpUntil = now + NO_UP_AFTER_FAILED_PROBE_MS;
      badStreak = 0;
      setLevel(level + 1, now);
    } else if (goodStreak >= UP_AFTER_GOOD_WINDOWS && now >= lockUntil && now >= noUpUntil && level > 0) {
      goodStreak = 0;
      probeUntil = now + PROBE_MS;
      setLevel(level - 1, now);
    }
  };

  return {
    state,
    /** The level to apply at start (also call apply yourself once with it). */
    current: () => levelAt(level),
    /**
     * Call first thing in every rAF callback. Returns false when this vsync is skipped (frame cap) or the
     * page is hidden; the caller then returns without rendering.
     */
    tick(now) {
      const hidden = typeof document !== 'undefined' && document.visibilityState !== 'visible';
      const gap = lastRaf ? now - lastRaf : 0;
      lastRaf = now;
      if (hidden || gap > STALL_MS) {
        // Do not judge the time around a stall: restart the measuring window.
        windowStart = now;
        windowFrames = 0;
        windowJs = 0;
        return !hidden;
      }
      if (gap > 0) {
        deltas[deltaIdx] = gap;
        deltaIdx = (deltaIdx + 1) % deltas.length;
        deltaCount += 1;
        if (deltaCount === 40 || deltaCount % 600 === 0) estimateRefresh();
      }
      rafTick += 1;
      const div = divisor * (idle ? 2 : 1);
      if (div > 1 && rafTick % div !== 0) return false;
      if (!windowStart) windowStart = now;
      if (now - windowStart >= WINDOW_MS) closeWindow(now);
      windowFrames += 1;
      frameStart = performance.now();
      return true;
    },
    /** Standby on/off: half frame rate while on. A change restarts the measuring window. */
    setIdle(on) {
      const next = Boolean(on) && prefs.idleHalf;
      if (next === idle) return;
      idle = next;
      state.idle = idle;
      windowStart = 0;
      windowFrames = 0;
      windowJs = 0;
      badStreak = 0;
      goodStreak = 0;
    },
    /** Call after the frame was rendered: records the JS time of the frame. */
    endFrame() {
      if (frameStart) windowJs += performance.now() - frameStart;
    },
  };
}
