/**
 * Webcam hand tracking for the arc reactor (MediaPipe Tasks HandLandmarker, fully in-browser,
 * no API key). Detection runs in its own loop (requestVideoFrameCallback, only on new video
 * frames); the Three.js render loop just reads the latest targets from refs and eases toward
 * them every frame, so rendering is never blocked and React never re-renders per detection.
 *
 * States (a change needs the new condition to hold for GESTURE_CONFIG.stateDelayMs):
 *   IDLE  no hand seen yet: the reactor stays still.
 *   MOVE  one hand: the reactor follows the palm RELATIVELY (hand delta x sensitivity from where
 *         the hand appeared). A closed fist is a clutch: tracking pauses, opening resumes from
 *         the current position.
 *   ZOOM  two hands: scale = startScale * (distance / startDistance), the reactor follows the
 *         midpoint of both hands (relative as well).
 *   LOST  hand gone for longer than lostGraceMs: everything stays where it is.
 * Every state change re-captures the start values, so the reactor never jumps.
 *
 * Position comes from the palm center (landmarks 0, 5, 9, 13, 17), x is mirrored so moving your
 * right hand right moves the reactor right. One Euro filter on x, y and the two-hand distance
 * (in video pixels), plus a dead-zone. Hands with a handedness score under minScore are ignored.
 *
 * The HandLandmarker is created ONCE (module level) and reused; turning gesture off only stops
 * the camera and the loop. A generation counter makes a double start (React StrictMode,
 * quick toggling) harmless: only the latest start may attach a stream or a loop.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

/** Every tunable number lives here. */
export const GESTURE_CONFIG = {
  camera: { width: 640, height: 480, frameRate: 30 },
  minScore: 0.6, // handedness confidence below this = ignore the hand
  filter: { minCutoff: 1.0, beta: 0.02, dCutoff: 1.0 }, // One Euro, in video pixels
  deadZone: 0.004, // ignore palm movement smaller than this fraction of the frame
  sensitivity: 1.4, // reactor moves by (hand delta in -1..1 units) x this
  clamp: 1, // reactor position limit in -1..1 units (Reactor.jsx keeps the whole ring on screen)
  scale: { min: 0.4, max: 2.5, deadZone: 0.005 },
  stateDelayMs: 120, // a new state (MOVE / ZOOM / clutch) must hold this long
  lostGraceMs: 250, // hand missing for less than this keeps its last value
  slowDetectMs: 25, // average detection slower than this: detect on every other video frame
  // Fist = average fingertip distance to the wrist < fistRatio x palm length (wrist to middle knuckle).
  // 1.2 palm lengths = 0.55 x the full hand length (an open hand reaches ~2.2 palm lengths).
  clutch: { enabled: true, fistRatio: 1.2 },
  // Hold an open palm still to re-center + reset size. Off by default: it would also fire when you
  // simply hold the hand still, and a still hand should keep the reactor still.
  reset: { enabled: false, holdMs: 1500, cooldownMs: 2000, stillTol: 0.06, showAt: 0.15 },
  reportIntervalMs: 200, // React status mirror: max 5 updates per second
  wasmUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.0/wasm',
  modelUrl:
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
};
const CFG = GESTURE_CONFIG;

/**
 * Live numbers for the G-key debug overlay. Plain object, written from the loops, read by a timer
 * in the overlay only while it is open (never React state per frame).
 */
export const gesturePerf = {
  debug: false,
  renderFrames: 0, // incremented by the Three.js render loop
  detFrames: 0,
  detMs: 0,
  detMsAvg: 0,
  videoW: 0,
  videoH: 0,
  delegate: '-',
  hands: 0,
  handedness: '-',
  score: 0,
  state: 'IDLE',
  clutch: false,
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const PALM_IDS = [0, 5, 9, 13, 17];
const TIP_IDS = [4, 8, 12, 16, 20];
const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Palm center in normalized video coords (0..1, not mirrored). */
function palmCenter(lms) {
  let x = 0;
  let y = 0;
  for (const id of PALM_IDS) {
    x += lms[id].x;
    y += lms[id].y;
  }
  return { x: x / PALM_IDS.length, y: y / PALM_IDS.length };
}

/** Normalized video coords -> reactor coords: -1..1, x mirrored (selfie view), y up. */
const toReactor = (p) => ({ x: 1 - p.x * 2, y: 1 - p.y * 2 });

/** Open palm: all four fingertips clearly farther from the wrist than their middle knuckles. */
function isOpenPalm(lms) {
  const wrist = lms[0];
  return [
    [8, 6],
    [12, 10],
    [16, 14],
    [20, 18],
  ].every(([tip, pip]) => dist2(lms[tip], wrist) > dist2(lms[pip], wrist) * 1.15);
}

/** Closed fist: fingertips pulled in to the wrist relative to the palm size. */
function isFist(lms) {
  const palmSize = dist2(lms[0], lms[9]) || 1e-6;
  const avg = TIP_IDS.reduce((s, id) => s + dist2(lms[id], lms[0]), 0) / TIP_IDS.length;
  return avg / palmSize < CFG.clutch.fistRatio;
}

/** One Euro filter (Casiez et al.): adaptive low-pass, strong when still, light when moving. */
class OneEuro {
  constructor({ minCutoff, beta, dCutoff }) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }

  reset() {
    this.x = null;
    this.dx = 0;
    this.t = 0;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x, tMs) {
    if (this.x === null) {
      this.x = x;
      this.t = tMs;
      return x;
    }
    const dt = Math.max(0.001, (tMs - this.t) / 1000);
    this.t = tMs;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * ((x - this.x) / dt - this.dx);
    this.x += OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt) * (x - this.x);
    return this.x;
  }
}

/** The model is loaded once for the whole page and reused across gesture on/off and re-mounts. */
let landmarkerPromise = null;
function getLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(CFG.wasmUrl);
      const make = (delegate) =>
        HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: CFG.modelUrl, delegate },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      try {
        const lm = await make('GPU');
        gesturePerf.delegate = 'GPU';
        return lm;
      } catch (err) {
        console.warn('[gesture] GPU delegate unavailable, using CPU:', err?.message ?? err);
        const lm = await make('CPU');
        gesturePerf.delegate = 'CPU';
        return lm;
      }
    })().catch((err) => {
      landmarkerPromise = null; // allow a retry on the next toggle
      throw err;
    });
  }
  return landmarkerPromise;
}

const IDLE_VALUES = {
  palmX: 0,
  palmY: 0,
  scaleTarget: 1,
  active: false, // false = render loop eases back to center (only when gesture control is off)
  handDetected: false,
  hands: 0,
  mode: 'idle', // idle | moving | zoom | resetting
  resetProgress: 0,
};

function drawLandmarks(canvas, hands) {
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.lineWidth = 1;
  hands.forEach((hand, i) => {
    ctx.strokeStyle = ctx.fillStyle = i === 0 ? '#3dff9a' : '#19d3ff';
    for (const c of HandLandmarker.HAND_CONNECTIONS) {
      const a = hand.lms[c.start];
      const b = hand.lms[c.end];
      ctx.beginPath();
      ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
      ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
      ctx.stroke();
    }
    for (const p of hand.lms) ctx.fillRect(p.x * canvas.width - 1.5, p.y * canvas.height - 1.5, 3, 3);
  });
}

/**
 * Publishes drive values into `valuesRef.current` (and to `onValues`) on every detection:
 *   { palmX, palmY, scaleTarget, active, handDetected, hands, mode, resetProgress }
 * React state mirrors them at most 5x per second for the status text.
 */
export function useHandGesture({ enabled = false, onValues } = {}) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const landmarkerRef = useRef(null);
  const streamRef = useRef(null);
  const loopRef = useRef({ cancel: () => {} });
  const genRef = useRef(0); // bumped by every start() and stop(); a stale start bails out
  const mountedRef = useRef(true);
  const onValuesRef = useRef(onValues);
  onValuesRef.current = onValues;

  const valuesRef = useRef({ ...IDLE_VALUES });

  const [status, setStatus] = useState('off'); // off | starting | no-hand | tracking | error
  const [display, setDisplay] = useState({ ...IDLE_VALUES });
  const [error, setError] = useState(null);

  const publish = useCallback((patch) => {
    Object.assign(valuesRef.current, patch);
    onValuesRef.current?.(valuesRef.current);
  }, []);

  const stop = useCallback(() => {
    genRef.current += 1;
    loopRef.current.cancel();
    loopRef.current = { cancel: () => {} };
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    landmarkerRef.current = null; // the shared landmarker stays loaded for the next start
    if (videoRef.current) videoRef.current.srcObject = null;
    gesturePerf.hands = 0;
    gesturePerf.state = 'IDLE';
    gesturePerf.clutch = false;
    publish({ ...IDLE_VALUES });
    setDisplay({ ...IDLE_VALUES });
    setStatus('off');
  }, [publish]);

  const runLoop = useCallback(
    (gen) => {
      const video = videoRef.current;
      if (!video) return;
      const fx = new OneEuro(CFG.filter);
      const fy = new OneEuro(CFG.filter);
      const fd = new OneEuro(CFG.filter);

      let lastVideoTime = -1;
      let skipFlip = false;
      let lastReportAt = 0;
      let lastStatus = '';
      let lastSeenAt = 0;

      let state = 'idle'; // idle | move | zoom | lost
      let pending = 'idle';
      let pendingSince = 0;
      let cap = null; // start values captured on the first sample of a state / after a clutch
      let acc = null; // last palm position that passed the dead-zone (normalized video coords)
      let scaleNow = 1;
      let clutch = false;
      let fistPending = false;
      let fistSince = 0;

      let holdStart = 0;
      let holdAnchor = { x: 0, y: 0 };
      let armed = true;
      let resetAt = { x: 0, y: 0 };
      let cooldownUntil = 0;

      const resetFilters = () => {
        fx.reset();
        fy.reset();
        fd.reset();
        acc = null;
        cap = null;
      };

      const enter = (next) => {
        state = next;
        clutch = false;
        fistPending = false;
        holdStart = 0;
        resetFilters();
      };

      // Palm (normalized, unmirrored) -> filtered, dead-zoned point in reactor space (-1..1).
      const track = (p, now) => {
        const w = video.videoWidth || CFG.camera.width;
        const h = video.videoHeight || CFG.camera.height;
        const nx = fx.filter(p.x * w, now) / w;
        const ny = fy.filter(p.y * h, now) / h;
        if (!acc || Math.hypot(nx - acc.x, ny - acc.y) >= CFG.deadZone) acc = { x: nx, y: ny };
        return toReactor(acc);
      };

      const moveFrom = (r) => {
        if (!cap) {
          const v = valuesRef.current;
          cap = { hx: r.x, hy: r.y, rx: v.palmX, ry: v.palmY };
        }
        return {
          x: clamp(cap.rx + (r.x - cap.hx) * CFG.sensitivity, -CFG.clamp, CFG.clamp),
          y: clamp(cap.ry + (r.y - cap.hy) * CFG.sensitivity, -CFG.clamp, CFG.clamp),
        };
      };

      const process = (now) => {
        const landmarker = landmarkerRef.current;
        if (!landmarker || video.readyState < 2 || video.currentTime === lastVideoTime) return;
        lastVideoTime = video.currentTime;
        // Slow detection (average over the limit): detect on every other video frame only.
        if (gesturePerf.detMsAvg > CFG.slowDetectMs) {
          skipFlip = !skipFlip;
          if (skipFlip) return;
        }

        const t0 = performance.now();
        let result;
        try {
          result = landmarker.detectForVideo(video, now);
        } catch {
          return; // transient frame race: skip this frame
        }
        const ms = performance.now() - t0;
        gesturePerf.detMs = ms;
        gesturePerf.detMsAvg = gesturePerf.detMsAvg ? gesturePerf.detMsAvg * 0.9 + ms * 0.1 : ms;
        gesturePerf.detFrames += 1;
        gesturePerf.videoW = video.videoWidth;
        gesturePerf.videoH = video.videoHeight;

        // Keep confident hands only (handedness score), at most two.
        const handed = result.handedness ?? result.handednesses ?? [];
        const hands = [];
        (result.landmarks ?? []).forEach((lms, i) => {
          if (lms?.length !== 21) return;
          const cat = handed[i]?.[0];
          const score = cat?.score ?? 1;
          if (score >= CFG.minScore) hands.push({ lms, score, label: cat?.categoryName ?? '-' });
        });
        hands.length = Math.min(hands.length, 2);
        const raw = hands.length;
        if (raw > 0) lastSeenAt = now;

        if (gesturePerf.debug) drawLandmarks(canvasRef.current, hands);
        gesturePerf.hands = raw;
        gesturePerf.handedness = hands.map((h) => h.label).join(' + ') || '-';
        gesturePerf.score = hands[0]?.score ?? 0;

        // State machine with hysteresis: the wanted state must hold before it takes effect.
        const wanted = raw === 2 ? 'zoom' : raw === 1 ? 'move' : state === 'idle' ? 'idle' : 'lost';
        if (wanted !== state) {
          if (wanted !== pending) {
            pending = wanted;
            pendingSince = now;
          }
          const wait = wanted === 'lost' ? CFG.lostGraceMs : CFG.stateDelayMs;
          if (now - pendingSince >= wait) enter(wanted);
        } else {
          pending = state;
        }
        gesturePerf.state = state.toUpperCase();
        gesturePerf.clutch = clutch;

        let resetProgress = 0;
        if (state === 'zoom' && raw === 2) {
          const a = palmCenter(hands[0].lms);
          const b = palmCenter(hands[1].lms);
          const w = video.videoWidth || CFG.camera.width;
          const h = video.videoHeight || CFG.camera.height;
          const firstSample = fd.x === null;
          const dist = Math.max(1, fd.filter(Math.hypot((a.x - b.x) * w, (a.y - b.y) * h), now));
          const r = track({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, now);
          if (firstSample || !cap) {
            const v = valuesRef.current;
            cap = { hx: r.x, hy: r.y, rx: v.palmX, ry: v.palmY, dist, scale: scaleNow };
          }
          const s = clamp(cap.scale * (dist / cap.dist), CFG.scale.min, CFG.scale.max);
          if (Math.abs(s - scaleNow) >= CFG.scale.deadZone) scaleNow = s;
          const p = moveFrom(r);
          publish({ palmX: p.x, palmY: p.y, scaleTarget: scaleNow, active: true, handDetected: true, hands: 2, mode: 'zoom', resetProgress: 0 });
        } else if (state === 'move' && raw === 1) {
          const lms = hands[0].lms;

          // Clutch: a closed fist pauses tracking; opening the hand resumes from where the reactor is.
          if (CFG.clutch.enabled) {
            const fist = isFist(lms);
            if (fist !== clutch) {
              if (fist !== fistPending) {
                fistPending = fist;
                fistSince = now;
              }
              if (now - fistSince >= CFG.stateDelayMs) {
                clutch = fist;
                resetFilters(); // resuming (or pausing): next open sample re-captures the start
              }
            } else {
              fistPending = clutch;
            }
          }
          gesturePerf.clutch = clutch;

          if (clutch) {
            publish({ handDetected: true, hands: 1, mode: 'moving', resetProgress: 0 });
          } else {
            const r = track(palmCenter(lms), now);
            const p = moveFrom(r);

            if (CFG.reset.enabled) {
              const open = isOpenPalm(lms);
              if (!armed && (!open || Math.hypot(r.x - resetAt.x, r.y - resetAt.y) > CFG.reset.stillTol * 2)) armed = true;
              if (!(open && armed && now >= cooldownUntil)) {
                holdStart = 0;
              } else if (!holdStart || Math.hypot(r.x - holdAnchor.x, r.y - holdAnchor.y) > CFG.reset.stillTol) {
                holdStart = now;
                holdAnchor = r;
              }
              resetProgress = holdStart ? clamp((now - holdStart) / CFG.reset.holdMs, 0, 1) : 0;
              if (resetProgress >= 1) {
                p.x = 0;
                p.y = 0;
                scaleNow = 1;
                cooldownUntil = now + CFG.reset.cooldownMs;
                armed = false;
                resetAt = r;
                holdStart = 0;
                resetProgress = 0;
                cap = null;
              }
            }
            const resetting = resetProgress >= CFG.reset.showAt;
            publish({
              palmX: p.x,
              palmY: p.y,
              scaleTarget: scaleNow,
              active: true,
              handDetected: true,
              hands: 1,
              mode: resetting ? 'resetting' : 'moving',
              resetProgress: resetting ? resetProgress : 0,
            });
          }
        } else if (state === 'idle' || state === 'lost') {
          // No hands: hold position and scale where they are (active stays as it was).
          publish({ handDetected: false, hands: 0, mode: 'idle', resetProgress: 0 });
        }
        // Otherwise the hand count is mid-switch: keep the last published values (no jump).

        if (now - lastReportAt >= CFG.reportIntervalMs) {
          lastReportAt = now;
          setDisplay({ ...valuesRef.current });
          const next = valuesRef.current.handDetected || now - lastSeenAt < CFG.lostGraceMs ? 'tracking' : 'no-hand';
          if (next !== lastStatus) {
            lastStatus = next;
            setStatus(next);
          }
        }
      };

      // ONE detection loop, driven by new video frames (requestVideoFrameCallback; rAF fallback).
      let cancelled = false;
      let handle = 0;
      const useRvfc = typeof video.requestVideoFrameCallback === 'function';
      const schedule = () => {
        handle = useRvfc ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
      };
      function frame() {
        if (cancelled || gen !== genRef.current || !streamRef.current) return;
        process(performance.now());
        schedule();
      }
      loopRef.current.cancel(); // never two loops
      loopRef.current = {
        cancel: () => {
          cancelled = true;
          if (useRvfc) video.cancelVideoFrameCallback?.(handle);
          else cancelAnimationFrame(handle);
        },
      };
      schedule();
    },
    [publish],
  );

  const start = useCallback(async () => {
    const gen = ++genRef.current;
    const alive = () => gen === genRef.current && mountedRef.current;
    setStatus('starting');
    setError(null);
    let stream = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia unavailable');
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: CFG.camera.width },
          height: { ideal: CFG.camera.height },
          frameRate: { ideal: CFG.camera.frameRate, max: CFG.camera.frameRate },
          facingMode: 'user',
        },
      });
      if (!alive()) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      const landmarker = await getLandmarker();
      if (!alive()) {
        stream.getTracks().forEach((t) => t.stop()); // a newer start/stop owns the state now
        return;
      }
      landmarkerRef.current = landmarker;
      setStatus('no-hand');
      runLoop(gen);
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      if (!alive()) return;
      stop();
      let message = 'Hand tracking failed to start.';
      if (err?.name === 'NotAllowedError') message = 'Camera permission denied. Allow camera access and toggle again.';
      else if (err?.name === 'NotFoundError') message = 'No camera was found on this device.';
      else if (err?.name === 'NotReadableError') message = 'The camera is already in use by another app.';
      else if (String(err?.message).includes('getUserMedia')) message = 'This browser does not support camera access.\nUse Chrome or Edge over https/localhost.';
      else if (String(err?.message).includes('wasm')) message = 'Could not load the hand-tracking model (offline?).';
      setError(message);
      setStatus('error');
    }
  }, [runLoop, stop]);

  useEffect(() => {
    mountedRef.current = true;
    if (enabled) void start();
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [enabled, start, stop]);

  return {
    videoRef,
    canvasRef,
    valuesRef,
    status,
    error,
    handDetected: display.handDetected,
    hands: display.hands,
    mode: display.mode,
    resetProgress: display.resetProgress,
    scale: display.scaleTarget,
    start,
    stop,
  };
}
