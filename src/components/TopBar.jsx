import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ViewToggle, { AgentsToggle } from './ViewToggle';
import { useGesture } from '../context/GestureContext';

const STORAGE_KEY = 'jarvis.headerControls';
const TOGGLE_KEY = 't'; // H (Spectrum panel) and C (colour preset) are already taken

function readOpen() {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'; // default: hidden
  } catch {
    return false;
  }
}

/**
 * Header button row with a slide handle: [‹] [EN-IN] [DASHBOARD [D]] [BARGE-IN] [GESTURE].
 * The row is always laid out in its open position; hiding only moves/fades the buttons with CSS
 * transform + opacity toward the handle (which itself slides to the centre), so nothing reflows.
 * The EN-IN / BARGE-IN / GESTURE buttons are portalled into the slot divs by Reactor / GesturePreview.
 */
export default function TopBar({ onDashboard, onAgents, style, setLeftSlot, setRightSlot, setGestureSlot, setCaptionsSlot, setInfoSlot, setSpectrumSlot }) {
  const [open, setOpen] = useState(readOpen);
  const [ready, setReady] = useState(false); // transitions off until the first layout is in place
  const barRef = useRef(null);
  const handleRef = useRef(null);
  const { gestureEnabled } = useGesture();

  const toggle = useCallback(() => {
    setOpen((v) => {
      try {
        localStorage.setItem(STORAGE_KEY, v ? '0' : '1');
      } catch {
        // storage blocked: the state just isn't remembered
      }
      return !v;
    });
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key.toLowerCase() !== TOGGLE_KEY || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  // Measure where every button sits (offsets ignore transforms) and how far it must travel to
  // collapse onto the handle; also keep hidden buttons inert (no click, no focus).
  const layout = useCallback(() => {
    const bar = barRef.current;
    const handle = handleRef.current;
    if (!bar || !handle) return;
    const center = bar.offsetWidth / 2;
    bar.style.setProperty('--tb-handle-x', `${center - (handle.offsetLeft + handle.offsetWidth / 2)}px`);
    bar.querySelectorAll('.view-toggle').forEach((el, i) => {
      el.style.setProperty('--tb-x', `${center - (el.offsetLeft + el.offsetWidth / 2)}px`);
      el.style.setProperty('--tb-i', String(i));
      el.inert = !open;
      if (open) el.removeAttribute('aria-hidden');
      else el.setAttribute('aria-hidden', 'true');
    });
  }, [open]);

  useLayoutEffect(() => {
    layout();
    const bar = barRef.current;
    if (!bar) return undefined;
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(layout);
    };
    // Buttons arrive later (portals), change label width (EN-IN <-> HI-IN) or wrap on resize.
    const mo = new MutationObserver(schedule);
    mo.observe(bar, { childList: true, subtree: true, characterData: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(bar);
    bar.querySelectorAll('.view-toggle').forEach((el) => ro.observe(el));
    window.addEventListener('resize', schedule);
    const readyTimer = setTimeout(() => setReady(true), 500);
    return () => {
      cancelAnimationFrame(raf);
      mo.disconnect();
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      clearTimeout(readyTimer);
    };
  }, [layout]);

  return (
    <div ref={barRef} className={`top-bar ${open ? 'is-open' : ''} ${ready ? 'is-ready' : ''}`} style={style}>
      <button
        ref={handleRef}
        type="button"
        className="top-bar__handle"
        onClick={toggle}
        aria-expanded={open}
        aria-keyshortcuts={TOGGLE_KEY.toUpperCase()}
        title={open ? `Hide controls [${TOGGLE_KEY.toUpperCase()}]` : `Show controls [${TOGGLE_KEY.toUpperCase()}]`}
        aria-label={open ? 'Hide controls' : 'Show controls'}
      >
        <span aria-hidden="true">{open ? '‹' : '›'}</span>
        {!open && gestureEnabled ? <i className="gesture-dot gesture-dot--live top-bar__handle-dot" aria-hidden="true" /> : null}
      </button>
      <div className="top-bar__side top-bar__side--left" ref={setLeftSlot} />
      <ViewToggle onToggle={onDashboard} />
      {onAgents ? <AgentsToggle onClick={onAgents} /> : null}
      <div className="top-bar__side top-bar__side--right" ref={setRightSlot} />
      <div className="top-bar__side top-bar__side--gesture" ref={setGestureSlot} />
      <div className="top-bar__side top-bar__side--captions" ref={setCaptionsSlot} />
      <div className="top-bar__side top-bar__side--info" ref={setInfoSlot} />
      <div className="top-bar__side top-bar__side--spectrum" ref={setSpectrumSlot} />
    </div>
  );
}
