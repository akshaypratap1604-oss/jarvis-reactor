import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { useChatStore } from '../store/chat';
import { useJarvisStore } from '../store/jarvis';

export type Resource<T> = {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  setData: (update: (prev: T | null) => T | null) => void;
};

/**
 * Loads data with loading/error state. Re-fetches when the backend connection changes
 * (so offline mock data is replaced by live data when it comes back), and optionally on
 * an interval. Aborts on unmount.
 */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, refreshMs?: number): Resource<T> {
  const [data, setDataState] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const online = useJarvisStore((s) => s.connection === 'online');
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    loadRef
      .current(controller.signal)
      .then((value) => {
        setDataState(value);
        setError(null);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(errorText(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [nonce, online]);

  useEffect(() => {
    if (!refreshMs) return;
    const timer = window.setInterval(() => setNonce((n) => n + 1), refreshMs);
    return () => window.clearInterval(timer);
  }, [refreshMs]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const setData = useCallback((update: (prev: T | null) => T | null) => setDataState(update), []);
  return { data, loading, error, reload, setData };
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useReducedMotion() {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** Keeps Tab focus inside `container` and closes on Escape while `active`. Restores focus on close. */
export function useDialogFocus(active: boolean, container: React.RefObject<HTMLElement>, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = container.current;
    // Prefer an explicit [data-autofocus]; a combined selector would pick whichever comes
    // first in the DOM (usually the close button).
    (panel?.querySelector<HTMLElement>('[data-autofocus]') ?? panel?.querySelector<HTMLElement>('input, textarea, button'))?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>('button, input, textarea, select, [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => !el.hasAttribute('disabled'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // Restore focus, unless nothing meaningful had it (the caller may focus a trigger itself).
      if (previous && previous !== document.body && previous.isConnected) previous.focus();
    };
  }, [active, container]);
}

export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong');

/** "Today", "Yesterday" or "26 Oct". */
export function dayLabel(iso: string, now = new Date()) {
  const d = new Date(iso);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export const pad2 = (n: number) => String(n).padStart(2, '0');

/** "28 OCT 2026" */
export const headerDate = (d: Date) =>
  `${pad2(d.getDate())} ${d.toLocaleString('en-GB', { month: 'short' }).toUpperCase()} ${d.getFullYear()}`;

export type VoiceState = 'idle' | 'listening' | 'thinking' | 'speaking';
/** The real voice / AI state: Jarvis talking > waiting for the reply > a mic is open > idle. */
export function useVoiceState(): VoiceState {
  const speaking = useJarvisStore((s) => s.speakingSources.tts);
  const listening = useJarvisStore((s) => s.listening);
  const thinking = useChatStore((s) => s.waiting || s.streaming);
  return speaking ? 'speaking' : thinking ? 'thinking' : listening ? 'listening' : 'idle';
}
export const VOICE_LABEL: Record<VoiceState, string> = { idle: 'Idle', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' };
