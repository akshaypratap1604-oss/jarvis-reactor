/**
 * Agent HEALTH for the AGENTS tab: can each agent do its job right now? ({ ok, reason, hint, disabled })
 *
 * The real checks run on the server (server/src/agents/health.ts: AI keys, internet, Ollama, phone, Telegram,
 * Arduino COM port, data folder), every 30 s, and are pushed live ("agent-health"). This file asks for a fresh
 * run (Re-check) and adds the one thing only the browser knows: camera permission (Vision).
 * Light only: never an AI call. A failure here never throws; it becomes { ok: false, reason }.
 */
import { useAgentsStore } from './store';

const RECHECK_MS = 30_000;

/** Camera permission as the browser sees it: 'granted' | 'prompt' | 'denied' | 'unknown'. */
async function cameraPermission() {
  try {
    if (!navigator.permissions?.query) return 'unknown';
    const st = await navigator.permissions.query({ name: 'camera' });
    return st.state;
  } catch {
    return 'unknown'; // Firefox / Safari: no camera permission query
  }
}

/** Server health + the browser's camera check folded into Vision. */
async function withBrowserChecks(health) {
  if (!health?.vision || health.vision.disabled) return health;
  const cam = await cameraPermission();
  const v = health.vision;
  if (cam === 'denied') {
    // Screenshot (server) may still work: green only if it does, with the camera problem named.
    return {
      ...health,
      vision: v.ok
        ? { ...v, reason: `${v.reason} · Camera permission blocked hai` }
        : { ...v, ok: false, reason: 'Camera permission blocked aur screenshot bhi nahi', hint: 'Address bar ke lock icon > Camera > Allow; aur Jarvis server Windows par chalao.' },
    };
  }
  return { ...health, vision: { ...v, reason: `${v.reason}${cam === 'granted' ? ' · camera allowed' : ''}` } };
}

/** Puts a health map into the store (from the live stream or a re-check). */
export async function applyHealth(health) {
  if (!health) return;
  useAgentsStore.getState().setHealth(await withBrowserChecks(health));
}

/** "Re-check": runs every check on the server now. */
export async function recheckHealth() {
  useAgentsStore.getState().setHealthChecking(true);
  try {
    const res = await fetch('/api/agents/health?refresh=1');
    const data = await res.json().catch(() => null);
    if (data?.health) await applyHealth(data.health);
    else useAgentsStore.getState().setHealthError('Health check nahi mila (server band hai?)');
  } catch {
    useAgentsStore.getState().setHealthError('Jarvis server se baat nahi ho paayi');
  } finally {
    useAgentsStore.getState().setHealthChecking(false);
  }
}

/** While the AGENTS tab is open: a check now and every 30 s (the server also pushes its own runs). */
export function startHealthLoop() {
  void recheckHealth();
  const id = window.setInterval(() => void recheckHealth(), RECHECK_MS);
  return () => window.clearInterval(id);
}
