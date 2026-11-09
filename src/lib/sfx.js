/**
 * Small synthesized sound effects for the live app (no audio files): wake ping, command accepted,
 * error, mic on / off. Same mute switch as the boot intro's "SOUND: ON/OFF" button
 * (localStorage 'jarvis-boot-muted'). Browsers keep an AudioContext silent until the page got a click
 * or key press, so the context is unlocked on the first one (and every effect retries resume()).
 */
import { sharedAudioContext } from './sharedAudio';

const MUTE_KEY = 'jarvis-boot-muted';
const VOLUME = 0.5;

let ctx = null;
let out = null;

function muted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function audio() {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    ctx = sharedAudioContext(); // one app-wide AudioContext (lib/sharedAudio.ts)
    if (!ctx) return null;
    out = ctx.createGain();
    out.gain.value = VOLUME;
    const comp = ctx.createDynamicsCompressor();
    out.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

if (typeof window !== 'undefined') {
  const unlock = () => {
    audio();
    ['pointerdown', 'keydown', 'touchstart'].forEach((e) => window.removeEventListener(e, unlock, true));
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach((e) => window.addEventListener(e, unlock, true));
}

/** One sine/triangle note with a quick attack and exponential decay. */
function note(freq, start, dur, { type = 'sine', gain = 0.35, slideTo } = {}) {
  const t = ctx.currentTime + start;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  g.connect(out);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function play(fn) {
  if (muted() || !audio()) return;
  try {
    fn();
  } catch {
    // never let a sound break the app
  }
}

export const sfx = {
  /** "Hey Jarvis" / clap heard: rising two-tone ping. */
  wake: () => play(() => { note(660, 0, 0.18, { type: 'triangle' }); note(990, 0.1, 0.3, { type: 'triangle', gain: 0.4 }); note(1980, 0.1, 0.25, { gain: 0.08 }); }),
  /** Command understood: short confirming blip. */
  ack: () => play(() => { note(1200, 0, 0.07, { type: 'square', gain: 0.1 }); note(1800, 0.06, 0.1, { type: 'square', gain: 0.1 }); }),
  /** Command failed / not available: low double buzz. */
  error: () => play(() => { note(220, 0, 0.14, { type: 'sawtooth', gain: 0.18 }); note(165, 0.16, 0.22, { type: 'sawtooth', gain: 0.18 }); }),
  /** Mic / call started. */
  micOn: () => play(() => { note(520, 0, 0.1, { type: 'triangle' }); note(780, 0.09, 0.16, { type: 'triangle' }); }),
  /** Mic / call ended. */
  micOff: () => play(() => { note(780, 0, 0.1, { type: 'triangle' }); note(430, 0.09, 0.2, { type: 'triangle', slideTo: 300 }); }),
};
