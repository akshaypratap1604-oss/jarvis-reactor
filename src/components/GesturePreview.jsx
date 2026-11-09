/**
 * Corner webcam preview + "Gesture Control" toggle for the arc reactor view.
 * Runs the useHandGesture detection loop and mirrors its targets into the shared
 * GestureContext so the Three.js render loop in Reactor.jsx can read them cheaply.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { Hand } from 'lucide-react';
import { useGesture } from '../context/GestureContext';
import { GESTURE_CONFIG, gesturePerf, useHandGesture } from '../hooks/useHandGesture';

const STATUS_LABELS = {
  off: 'OFF',
  starting: 'STARTING…',
  tracking: 'TRACKING',
  'no-hand': 'NO HAND',
  error: 'ERROR',
};

/** G-key overlay: render / detection FPS, detection time, camera, hands, confidence and state. */
function GestureDebug() {
  const [snap, setSnap] = React.useState(null);
  React.useEffect(() => {
    let lastT = performance.now();
    let lastR = gesturePerf.renderFrames;
    let lastD = gesturePerf.detFrames;
    const id = setInterval(() => {
      const now = performance.now();
      const secs = (now - lastT) / 1000;
      setSnap({
        renderFps: (gesturePerf.renderFrames - lastR) / secs,
        detFps: (gesturePerf.detFrames - lastD) / secs,
        ...gesturePerf,
      });
      lastT = now;
      lastR = gesturePerf.renderFrames;
      lastD = gesturePerf.detFrames;
    }, 500);
    return () => clearInterval(id);
  }, []);
  if (!snap) return null;
  const rows = [
    ['RENDER FPS', snap.renderFps.toFixed(0)],
    ['DETECT FPS', snap.detFps.toFixed(1)],
    ['DETECT MS', `${snap.detMs.toFixed(1)} (avg ${snap.detMsAvg.toFixed(1)})`],
    ['CAMERA', snap.videoW ? `${snap.videoW}x${snap.videoH}` : '-'],
    ['DELEGATE', snap.delegate],
    ['HANDS', `${snap.hands}  ${snap.handedness}`],
    ['SCORE', snap.score ? snap.score.toFixed(2) : '-'],
    ['STATE', snap.state + (snap.clutch ? ' (CLUTCH)' : '')],
  ];
  return (
    <div className="gesture-debug" role="status" aria-label="Gesture debug">
      {rows.map(([k, v]) => (
        <div key={k}>
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}

export default function GesturePreview({ buttonSlot }) {
  const [debugOn, setDebugOn] = React.useState(false);

  // G toggles the debug overlay (and the landmark drawing on the webcam preview).
  React.useEffect(() => {
    const onKey = (e) => {
      if (e.key.toLowerCase() !== 'g' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      setDebugOn((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const { gestureEnabled, setGestureEnabled, setGestureState, gestureValuesRef } = useGesture();

  // Mirror the render-loop targets into the gesture context (cheap, ref-based).
  const onValues = (v) => {
    const shared = gestureValuesRef.current;
    shared.palmX = v.palmX;
    shared.palmY = v.palmY;
    shared.scaleTarget = v.scaleTarget;
    shared.active = v.active;
    shared.handDetected = v.handDetected;
    shared.hands = v.hands;
    shared.mode = v.mode;
  };

  const { videoRef, canvasRef, status, error, handDetected, mode, resetProgress, scale } = useHandGesture({
    enabled: gestureEnabled,
    onValues,
  });

  React.useEffect(() => {
    gesturePerf.debug = debugOn;
    if (!debugOn) {
      const c = canvasRef.current;
      c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    }
  }, [debugOn, canvasRef]);

  React.useEffect(() => {
    setGestureState(status === 'tracking' ? (handDetected ? 'tracking' : 'no hand') : status);
  }, [status, handDetected, setGestureState]);

  // Hand modes (refreshed at most 5x per second by the hook): two hands zoom, one hand moves.
  let label = error ? 'CAMERA BLOCKED' : (STATUS_LABELS[status] ?? status.toUpperCase());
  if (!error && (status === 'tracking' || status === 'no-hand')) {
    if (mode === 'zoom') label = `TWO HANDS · ZOOM ${scale.toFixed(2)}x`;
    else if (mode === 'moving') label = 'TRACKING · MOVING';
    else if (mode === 'resetting') label = 'TRACKING · RESETTING';
    else label = 'NO HAND';
  }

  // Header button: dot = tracking state, tooltip = the detailed status (the hook refreshes it at most 5x/s).
  const tracking = status === 'tracking' || status === 'no-hand';
  const zooming = tracking && mode === 'zoom';
  const dot = !gestureEnabled ? null : tracking && handDetected ? 'live' : 'idle';
  const detail = error ? `${label}: ${error}` : tracking && handDetected ? `${label} · DEPTH ${scale.toFixed(2)}` : label;
  const button = (
    <button
      type="button"
      className={`view-toggle view-toggle--chip gesture-btn ${gestureEnabled ? 'is-on' : ''}`}
      aria-pressed={gestureEnabled}
      aria-label={`Gesture control ${gestureEnabled ? 'on' : 'off'}`}
      onClick={() => setGestureEnabled(!gestureEnabled)}
      title={`${gestureEnabled ? detail : 'GESTURE OFF'}
One hand moves (fist = pause), two hands apart/together zoom${GESTURE_CONFIG.reset.enabled ? ', hold an open palm still 1.5s to re-center' : ''}`}
    >
      {dot ? <span className={`gesture-dot gesture-dot--${dot}`} aria-hidden="true" /> : null}
      <Hand size={13} aria-hidden="true" />
      <span className="chip-full">{!gestureEnabled ? 'GESTURE OFF' : zooming ? 'GESTURE · ZOOM' : 'GESTURE ON'}</span>
    </button>
  );

  return (
    <>
    {buttonSlot ? createPortal(button, buttonSlot) : null}
    {debugOn ? <GestureDebug /> : null}
    <div className="hud-gesture" data-on={gestureEnabled ? 'true' : 'false'}>
      {handDetected && mode === 'resetting' ? (
        <div
          role="progressbar"
          aria-label="Reset hold"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(resetProgress * 100)}
          style={{
            position: 'relative',
            marginTop: '4px',
            width: '160px',
            height: '4px',
            background: 'rgba(255,138,43,0.2)',
            borderRadius: '2px',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${Math.round(resetProgress * 100)}%`,
              height: '100%',
              background: '#ff8a2b',
              transition: 'width 100ms linear',
            }}
          />
        </div>
      ) : null}
      {error ? (
        <div style={{ marginTop: '4px', maxWidth: '180px', fontSize: '10px', color: '#ff6a6a' }}>⚠ {error}</div>
      ) : null}

      {gestureEnabled ? (
        <div
          style={{
            position: 'relative',
            marginTop: '8px',
            width: '160px',
            height: '120px',
            border: '1px solid #ff8a2b',
            background: '#000',
            borderRadius: '4px',
            overflow: 'hidden',
          }}
        >
          <video ref={videoRef} style={{ width: '100%', height: '100%', transform: 'scaleX(-1)' }} muted playsInline />
          <canvas
            ref={canvasRef}
            width="160"
            height="120"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', transform: 'scaleX(-1)' }}
          />
        </div>
      ) : null}
    </div>
    </>
  );
}
