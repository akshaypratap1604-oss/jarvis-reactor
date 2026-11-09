import { useEffect, useSyncExternalStore } from 'react';

/**
 * CAPTIONS ON/OFF: the on-screen text under the reactor (live "YOU: ..." line, JARVIS status/reply
 * text and the TaskPill). Only the display is hidden; voice, Gemini and task execution are untouched.
 * The state is remembered in localStorage and mirrored to <body data-captions="on|off"> so the
 * CSS (index.css) can fade the text out for every component at once.
 */
const STORAGE_KEY = 'jarvis.captions';
export const CAPTIONS_KEY = 'k'; // T (header controls), H, C, R, P, O, M, I, D, N are taken

const read = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) !== '0'; // default: ON
  } catch {
    return true;
  }
};

let on = typeof window === 'undefined' ? true : read();
const listeners = new Set();
const apply = () => {
  if (typeof document !== 'undefined') document.body.dataset.captions = on ? 'on' : 'off';
};
apply();

export function setCaptions(next) {
  if (next === on) return;
  on = next;
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch {
    // storage blocked: the choice only lasts for this session
  }
  apply();
  listeners.forEach((l) => l());
}

export function useCaptions() {
  const value = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => on,
    () => true,
  );
  return [value, setCaptions];
}

/** Keyboard shortcut K toggles captions (ignored while typing or with Ctrl/Alt/Meta). */
export function useCaptionsHotkey() {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key.toLowerCase() !== CAPTIONS_KEY || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      setCaptions(!on);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
