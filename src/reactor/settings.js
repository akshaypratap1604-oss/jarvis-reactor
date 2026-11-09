import { REACTOR_BASE_HUE } from '../ArcReactor.js';
import { MAX_DENSITY, MIN_DENSITY, SPEED_SCALE_MAX, SPEED_SCALE_MIN } from './OuterParticleLayer.js';
import { DUST_BEHAVIOURS } from './DustLayer.js';

/**
 * All REACTOR SPECTRUM panel settings, their ranges, defaults, presets and
 * persistence. Everything is stored under one versioned key; older per-section
 * keys are ignored (and cleaned up) once.
 */

export const SETTINGS_STORAGE_KEY = 'reactor-settings-v1';
const LEGACY_KEYS = [
  'reactor-spectrum-v1',
  'reactor-rings-v1',
  'reactor-outerlayer-v1',
  'reactor-outerlayer-v2',
  'reactor-outerlayer-v3',
];

export const COLOR_PRESETS = [
  { name: 'STARK', hue: REACTOR_BASE_HUE },
  { name: 'GOLD', hue: 45 },
  { name: 'ARC', hue: 195 },
  { name: 'PLASMA', hue: 275 },
  { name: 'CRIMSON', hue: 355 },
  { name: 'TOXIC', hue: 110 },
];

export const RANGES = {
  speed: [0, 3],
  voiceReact: [0, 2],
  brightness: [0.3, 2],
  ringSpeed: [0.2, 3],
  density: [MIN_DENSITY, MAX_DENSITY],
  layerSpeed: [SPEED_SCALE_MIN, SPEED_SCALE_MAX],
  size: [0.5, 2],
  amount: [0, 1],
  drift: [0, 3],
};

export const RINGS_BEHAVIOURS = ['STEADY', 'RANDOM', 'SYNC', 'STILL'];
export const RINGS_SPEAK_BEHAVIOURS = ['NONE', 'SPIN UP', 'PULSE', 'EXPAND', 'ALIGN', 'RANDOM'];
export const LAYER_BEHAVIOURS = ['STEADY', 'WAVE', 'RANDOM'];
export { DUST_BEHAVIOURS };
export const TABS = ['COLOR', 'RINGS', 'LAYER', 'DUST'];

export const DEFAULTS = Object.freeze({
  color: { hue: REACTOR_BASE_HUE, speed: 1, brightness: 1, voiceReact: 1 },
  rings: { ringsEnabled: true, ringVisible: [true, true, true], behaviour: 'STEADY', speakBehaviour: 'PULSE', ringSpeed: 1 },
  layer: { enabled: true, density: 1, speed: 1, behaviour: 'STEADY', size: 1 },
  dust: { enabled: true, amount: 0.6, size: 1, drift: 1, behaviour: 'FLOAT', reactToVoice: true },
  ui: { tab: 'COLOR', compact: false, open: true, hidden: false }, // open = expanded vs title bar; hidden = whole panel off (H / header SPECTRUM button)
});

export const cloneDefaults = () => JSON.parse(JSON.stringify(DEFAULTS));

/**
 * Presets set every value they care about (hue is left alone so a preset never
 * fights the colour choice). A preset is "active" when all its values match.
 */
export const PRESETS = {
  CALM: {
    color: { speed: 0.7, brightness: 0.9 },
    rings: { ringsEnabled: true, ringVisible: [true, true, true], behaviour: 'STEADY', speakBehaviour: 'PULSE', ringSpeed: 0.5 },
    layer: { enabled: true, density: 0.5, speed: 0.6, behaviour: 'STEADY', size: 1 },
    dust: { enabled: true, amount: 0.5, size: 1, drift: 0.5, behaviour: 'FLOAT', reactToVoice: true },
  },
  GALAXY: {
    color: { speed: 1, brightness: 1.1 },
    rings: { ringsEnabled: true, ringVisible: [true, true, true], behaviour: 'RANDOM', speakBehaviour: 'PULSE', ringSpeed: 1 },
    layer: { enabled: true, density: 1.5, speed: 1.2, behaviour: 'WAVE', size: 1 },
    dust: { enabled: true, amount: 1, size: 1.2, drift: 1.2, behaviour: 'SWIRL', reactToVoice: true },
  },
  ENERGY: {
    color: { speed: 1.6, brightness: 1.5 },
    rings: { ringsEnabled: true, ringVisible: [true, true, true], behaviour: 'STEADY', speakBehaviour: 'SPIN UP', ringSpeed: 2.2 },
    layer: { enabled: true, density: 1.2, speed: 2, behaviour: 'RANDOM', size: 1 },
    dust: { enabled: true, amount: 0.8, size: 1, drift: 2.2, behaviour: 'PULL', reactToVoice: true },
  },
  // Clean and quiet: core + rings only, slightly dimmer and slower, no reaction flourish.
  MINIMAL: {
    color: { speed: 0.8, brightness: 0.9 },
    rings: { ringsEnabled: true, ringVisible: [true, true, true], behaviour: 'STEADY', speakBehaviour: 'NONE', ringSpeed: 0.8 },
    layer: { enabled: false, density: 1, speed: 1, behaviour: 'STEADY', size: 1 },
    dust: { enabled: false, amount: 0.6, size: 1, drift: 1, behaviour: 'FLOAT', reactToVoice: true },
  },
};

const same = (a, b) => {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (typeof a === 'number') return typeof b === 'number' && Math.abs(a - b) < 0.011;
  return a === b;
};

/** Name of the preset whose values all match the current settings, or null. */
export function matchingPreset(settings) {
  for (const [name, preset] of Object.entries(PRESETS)) {
    const matches = Object.entries(preset).every(([group, values]) =>
      Object.entries(values).every(([key, value]) => same(value, settings[group]?.[key])),
    );
    if (matches) return name;
  }
  return null;
}

/** Applies a preset on top of the current settings (hue and UI state are kept). */
export function applyPreset(settings, name) {
  const preset = PRESETS[name];
  if (!preset) return settings;
  const next = { ...settings };
  for (const [group, values] of Object.entries(preset)) {
    next[group] = { ...settings[group], ...JSON.parse(JSON.stringify(values)) };
  }
  return next;
}

// ---- Load / save -----------------------------------------------------------

const num = (v, [lo, hi], fallback) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);

/** Coerces untrusted (stored) data into a valid settings object. */
export function sanitize(raw) {
  const d = cloneDefaults();
  const s = raw && typeof raw === 'object' ? raw : {};
  const c = s.color ?? {};
  const r = s.rings ?? {};
  const l = s.layer ?? {};
  const u = s.dust ?? {};
  const ui = s.ui ?? {};
  return {
    color: {
      hue: num(c.hue, [0, 360], d.color.hue),
      speed: num(c.speed, RANGES.speed, d.color.speed),
      brightness: num(c.brightness, RANGES.brightness, d.color.brightness),
      voiceReact: num(c.voiceReact, RANGES.voiceReact, d.color.voiceReact),
    },
    rings: {
      ringsEnabled: bool(r.ringsEnabled, d.rings.ringsEnabled),
      ringVisible: Array.isArray(r.ringVisible) ? [0, 1, 2].map((i) => r.ringVisible[i] !== false) : d.rings.ringVisible,
      behaviour: oneOf(r.behaviour, RINGS_BEHAVIOURS, d.rings.behaviour),
      speakBehaviour: oneOf(r.speakBehaviour, RINGS_SPEAK_BEHAVIOURS, d.rings.speakBehaviour),
      ringSpeed: num(r.ringSpeed, RANGES.ringSpeed, d.rings.ringSpeed),
    },
    layer: {
      enabled: bool(l.enabled, d.layer.enabled),
      density: num(l.density, RANGES.density, d.layer.density),
      speed: num(l.speed, RANGES.layerSpeed, d.layer.speed),
      behaviour: oneOf(l.behaviour, LAYER_BEHAVIOURS, d.layer.behaviour),
      size: num(l.size, RANGES.size, d.layer.size),
    },
    dust: {
      enabled: bool(u.enabled, d.dust.enabled),
      amount: num(u.amount, RANGES.amount, d.dust.amount),
      size: num(u.size, RANGES.size, d.dust.size),
      drift: num(u.drift, RANGES.drift, d.dust.drift),
      behaviour: oneOf(u.behaviour, DUST_BEHAVIOURS, d.dust.behaviour),
      reactToVoice: bool(u.reactToVoice, d.dust.reactToVoice),
    },
    ui: {
      tab: oneOf(ui.tab, TABS, d.ui.tab),
      compact: bool(ui.compact, d.ui.compact),
      open: bool(ui.open, d.ui.open),
      hidden: bool(ui.hidden, d.ui.hidden),
    },
  };
}

export function loadSettings() {
  try {
    // Values saved under older keys (e.g. a leftover 40% density) are dropped once.
    LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
    const saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || 'null');
    const settings = sanitize(saved);
    // First visit on a phone: start as the compact pill so the drawer doesn't cover the reactor.
    if (!saved && window.innerWidth <= 600) settings.ui.compact = true;
    return settings;
  } catch {
    return cloneDefaults();
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable (private mode, blocked site data): settings just won't persist.
  }
}
