import { useEffect, useRef, useState } from 'react';
import { useNavigate, type Location } from 'react-router-dom';

export const FADE_MS = 250;

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

/** The API Key Manager is a page over the dashboard: same view, no fade between them. */
export const isDashboardPath = (p: string) => p.startsWith('/dashboard') || p === '/api-keys';
const viewOf = (p: string) => (isDashboardPath(p) ? 'dashboard' : p);

/** "D" toggles between the animation (/) and the dashboard. Ignored while typing or with modifiers. */
export function useViewHotkey(pathname: string) {
  const navigate = useNavigate();
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'd' || isTypingTarget(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.('[role="dialog"]')) return;
      e.preventDefault();
      navigate(isDashboardPath(pathRef.current) ? '/' : '/dashboard');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);
}

/**
 * Delays swapping routes until the old view has faded out.
 * Returns the location to render and the current fade stage.
 */
export function useFadeLocation(location: Location) {
  const [shown, setShown] = useState(location);
  const [stage, setStage] = useState<'in' | 'out'>('in');

  useEffect(() => {
    if (viewOf(location.pathname) === viewOf(shown.pathname)) {
      // Same view (query/hash change, or the key manager over the dashboard): update in place, no fade.
      if (location.key !== shown.key) setShown(location);
      return;
    }
    if (prefersReducedMotion()) {
      setShown(location);
      return;
    }
    setStage('out');
    const timer = window.setTimeout(() => {
      setShown(location);
      setStage('in');
    }, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [location, shown.pathname, shown.key]);

  return { shown, stage };
}
