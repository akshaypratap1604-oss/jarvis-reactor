/**
 * Jarvis text-to-speech.
 *
 * Neural voice: every sentence is synthesised by OUR server (POST /api/tts, Gemini TTS; the API
 * key never reaches the browser) and played through the Web Audio API. Fallback: if the server
 * call fails or takes longer than 3 s, that sentence is spoken with the browser speechSynthesis
 * (hi-IN voice for Devanagari text; on Edge the "Microsoft Swara / Madhur Online (Natural)" voices
 * are preferred).
 *
 * - Smoothness: audio for upcoming sentences is fetched in parallel (prefetch) while the current
 *   one plays, so there is no gap between sentences. Fragments under 3 words are merged with the
 *   next sentence.
 * - Cache: audio is cached in memory (and on the server); common lines such as the boot greeting
 *   are also kept in the browser Cache Storage, so they play instantly the next time.
 * - Reactor: while audio plays the shared store's 'tts' flag is on (speaking state) and the volume
 *   from an AnalyserNode drives `audioLevel`, so the particles follow the voice.
 * - Barge-in: cancelSpeech() stops the audio and every pending request immediately.
 * - Autoplay policy: nothing plays until the page has had a user gesture (a click or a key press;
 *   Escape does not count). Until then sentences wait in the queue and `useVoiceUnlocked()` is false.
 * - Console: "[jarvis-tts] neural ..." lines show request -> first byte -> play start in ms.
 */
import { noteSpoken } from '../voice/echo';
import { UNCLEAR_RE, noteUnclear, unclearAllowed } from '../voice/gate';
import { addressTerms, mentionsAddress, stripAddress } from '../../server/src/ai/address';
import { useSyncExternalStore } from 'react';
import { sharedAudioContext } from './sharedAudio';
import { useJarvisStore } from '../store/jarvis';
import { getSettings } from '../store/settings';
import { markFirstSpoken } from './latency.js';

const DEVANAGARI = /[ऀ-ॿ]/;
const LABEL_PREFIX = /\[(?:MOCK REPLY|OFFLINE MOCK)[^\]]*\]\s*/g;
const MALE = /\bmale\b|ravi|prabhat|hemant|david|mark|guy|davis|james|daniel|george|madhur|christopher|eric|roger|steffan|ryan|brian|prabhas|rishi|aarav/i;
// Known female voices: Jarvis is one male character, so these only speak when no male voice is installed.
const FEMALE = /swara|heera|kalpana|zira|hazel|susan|neerja|priya|veena|aditi|raveena|jenny|aria|sonia|libby|natasha|clara|female|\bwoman\b/i;
const VOICES_WAIT_MS = 2000;
const MAX_WAITING = 8; // sentences kept while voice is still locked
const TTS_WAIT_MS = 1500; // neural audio later than this -> browser voice for that sentence
const NEURAL_LATER_WAIT_MS = 4000; // later sentences of a neural reply wait longer instead of switching voice mid-reply
const BROWSER_CHUNK_MAX = 220; // browser voice: queued sentences are spoken as ONE utterance up to this many chars
const IDLE_GRACE_MS = 250; // queue ran dry: stay "talking" this long in case the next sentence is still streaming
const TTS_ABORT_MS = 12000; // hard stop for a request nobody is waiting for any more
const MIN_WORDS = 3; // shorter fragments are merged into the next sentence
const MERGE_RELEASE_MS = 400; // ...unless nothing follows
const SERVER_DOWN_MS = 20000; // after a failed call, skip the server for a while (instant fallback)
const SERVER_REFUSED_MS = 5 * 60_000; // quota / no key / too slow: the neural voice will not fix itself soon

const MEM_CACHE_MAX = 60;
const COMMON_LINES = ['All systems nominal. Awaiting your command.', 'Yes?'];
/** Common lines plus the ones that carry the user's name (Personalization): wake reply and close-command reply. */
const commonLines = () => {
  const { userName } = getSettings();
  return [...COMMON_LINES, `Yes, ${userName}?`, `Going to standby, ${userName}.`];
};
const CACHE_NAME = 'jarvis-tts-v1';

export const ttsSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

// ---- "voice unlocked" (the page has had a user gesture) as a tiny external store ----
const hasActivation = () =>
  typeof navigator !== 'undefined' && 'userActivation' in navigator ? navigator.userActivation.hasBeenActive : false;
let unlocked = hasActivation();
const listeners = new Set<() => void>();
const setUnlocked = (v: boolean) => {
  if (unlocked === v) return;
  unlocked = v;
  listeners.forEach((l) => l());
  if (v) {
    console.info('[jarvis-tts] voice enabled by a user gesture');
    void audioCtx()?.resume().catch(() => {});
    kick();
    preloadCommonLines();
  }
};
if (typeof window !== 'undefined') {
  const onGesture = (e: Event) => {
    // Escape is not a user activation for the browser; let the real check decide when available.
    if (e instanceof KeyboardEvent && e.key === 'Escape') return;
    if (!('userActivation' in navigator) || navigator.userActivation.hasBeenActive) setUnlocked(true);
  };
  for (const type of ['pointerdown', 'keydown', 'touchend'] as const) window.addEventListener(type, onGesture, { capture: true });
}

/** React hook: true once speech is allowed (after the first click / key press on the page). */
export function useVoiceUnlocked(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => unlocked,
    () => true,
  );
}

// ---- Web Audio graph (shared): source -> analyser -> speakers ----
let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let analyserBuf: Float32Array<ArrayBuffer> | null = null;
function audioCtx(): AudioContext | null {
  if (ctx) return ctx;
  // The app-wide context (lib/sharedAudio.js): one audio thread for the whole app, no extra ~50 ms freeze.
  ctx = sharedAudioContext();
  if (!ctx) return null;
  analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.5;
  analyserBuf = new Float32Array(analyser.fftSize);
  analyser.connect(ctx.destination);
  return ctx;
}

/** 0..1 loudness of what is playing right now (drives the reactor particles). */
function analyserLevel(): number {
  if (!analyser || !analyserBuf) return 0;
  analyser.getFloatTimeDomainData(analyserBuf);
  let sum = 0;
  for (let i = 0; i < analyserBuf.length; i++) sum += analyserBuf[i] * analyserBuf[i];
  const rms = Math.sqrt(sum / analyserBuf.length);
  return Math.min(1, 0.15 + rms * 5);
}

// ---- browser voices (fallback) ----
let voicesReady: Promise<void> | null = null;
function waitForVoices(): Promise<void> {
  if (!voicesReady) {
    voicesReady = new Promise<void>((resolve) => {
      const synth = window.speechSynthesis;
      if (synth.getVoices().length) return resolve();
      const done = () => {
        synth.removeEventListener?.('voiceschanged', done);
        console.info(`[jarvis-tts] ${synth.getVoices().length} browser voices available`);
        resolve();
      };
      synth.addEventListener?.('voiceschanged', done);
      setTimeout(done, VOICES_WAIT_MS); // some browsers never fire voiceschanged
    });
  }
  return voicesReady;
}

/**
 * Best browser voice: the right language first (hi-IN for Devanagari, en-IN for English), then
 * the natural engines (Edge "Microsoft Swara / Madhur Online (Natural)", "Google"), then male voices.
 */
function pickVoice(hindi: boolean, localOnly = false): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const score = (v: SpeechSynthesisVoice) => {
    const lang = v.lang.replace('_', '-');
    if (localOnly && v.localService === false) return -1; // restart after a cut: an on-device voice cannot drop out
    let s = 0;
    if (hindi) {
      if (/^hi-IN/i.test(lang)) s += 100;
      else if (/^hi/i.test(lang)) s += 80;
      else return -1;
      if (/madhur/i.test(v.name)) s += 40; // Edge's male Hindi neural voice (Swara is female and is not preferred)
    } else if (/^en-IN/i.test(lang)) s += 100;
    else if (/^en-(US|GB)/i.test(lang)) s += 60;
    else if (/^en/i.test(lang)) s += 40;
    else return -1;
    if (/natural|online/i.test(v.name)) s += 30;
    if (/google/i.test(v.name)) s += 25;
    // ONE voice for Jarvis: the neural voice (Gemini "Charon") is male, so the browser fallback must be male too.
    if (MALE.test(v.name)) s += 80;
    else if (FEMALE.test(v.name)) s -= 60;
    if (v.localService === false) s += 2; // cloud voices usually sound better
    return s;
  };
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = 0;
  for (const v of voices) {
    const s = score(v);
    if (s > bestScore) {
      best = v;
      bestScore = s;
    }
  }
  return best;
}

// ---- neural audio from the server ----
type Fetched = { buffer: AudioBuffer; model: string; voice: string; cache: string; tReq: number; tByte: number; tDecoded: number };
type Item = { text: string; audio: Promise<Fetched | null>; filler?: boolean }; // filler = a short "ji" line, not the answer

const memCache = new Map<string, Fetched>();
const inflight = new Set<AbortController>();
// A lasting refusal (quota / no key / too slow) is remembered across page loads, so the first reply after a
// reload does not wait for a /api/tts call that is known to fail.
const REFUSED_KEY = 'jarvis.ttsRefusedUntil';
let serverDownUntil = (() => {
  try {
    return Number(localStorage.getItem(REFUSED_KEY)) || 0;
  } catch {
    return 0;
  }
})();
function refuseNeural() {
  serverDownUntil = Date.now() + SERVER_REFUSED_MS;
  try {
    localStorage.setItem(REFUSED_KEY, String(serverDownUntil));
  } catch {
    // storage blocked: remembered for this page only
  }
}

function remember(text: string, f: Fetched) {
  memCache.delete(text);
  memCache.set(text, f);
  if (memCache.size > MEM_CACHE_MAX) memCache.delete(memCache.keys().next().value as string);
}

const cacheKey = (text: string) => `/tts-cache/${encodeURIComponent(text)}`;

async function readPersisted(text: string): Promise<Fetched | null> {
  if (!commonLines().includes(text) || typeof caches === 'undefined') return null;
  try {
    const c = await caches.open(CACHE_NAME);
    const res = await c.match(cacheKey(text));
    const context = audioCtx();
    if (!res || !context) return null;
    const t0 = performance.now();
    const buffer = await context.decodeAudioData(await res.arrayBuffer());
    const t1 = performance.now();
    return {
      buffer,
      model: res.headers.get('X-Tts-Model') ?? '',
      voice: res.headers.get('X-Tts-Voice') ?? '',
      cache: 'browser',
      tReq: t0,
      tByte: t0,
      tDecoded: t1,
    };
  } catch {
    return null;
  }
}

async function persist(text: string, bytes: ArrayBuffer, model: string, voice: string) {
  if (!commonLines().includes(text) || typeof caches === 'undefined') return;
  try {
    const c = await caches.open(CACHE_NAME);
    await c.put(cacheKey(text), new Response(bytes, { headers: { 'Content-Type': 'audio/wav', 'X-Tts-Model': model, 'X-Tts-Voice': voice } }));
  } catch {
    // Cache Storage unavailable (private mode): the server cache still helps.
  }
}

async function fetchNeural(text: string): Promise<Fetched | null> {
  const mem = memCache.get(text);
  if (mem) return { ...mem, cache: 'memory', tReq: performance.now(), tByte: performance.now(), tDecoded: performance.now() };
  const stored = await readPersisted(text);
  if (stored) {
    remember(text, stored);
    return stored;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null; // offline: the browser voice speaks at once
  if (Date.now() < serverDownUntil) return null;
  const context = audioCtx();
  if (!context) return null;

  const ac = new AbortController();
  inflight.add(ac);
  const killer = setTimeout(() => ac.abort(), TTS_ABORT_MS);
  const tReq = performance.now();
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: ac.signal,
    });
    const tByte = performance.now(); // response headers = first byte back from the server
    if (!res.ok) {
      // 429 (quota), 409 (no key), 401/403 (bad key) will not fix themselves in seconds: stop asking for minutes.
      const lasting = [401, 403, 409, 429].includes(res.status);
      console.warn(`[jarvis-tts] neural TTS unavailable (HTTP ${res.status}); using the browser voice for ${lasting ? '5 minutes' : 'a moment'}`);
      if (lasting) refuseNeural();
      else serverDownUntil = Date.now() + SERVER_DOWN_MS;
      return null;
    }
    const bytes = await res.arrayBuffer();
    const buffer = await context.decodeAudioData(bytes.slice(0));
    const fetched: Fetched = {
      buffer,
      model: res.headers.get('X-Tts-Model') ?? '',
      voice: res.headers.get('X-Tts-Voice') ?? '',
      cache: res.headers.get('X-Tts-Cache') ?? '',
      tReq,
      tByte,
      tDecoded: performance.now(),
    };
    remember(text, fetched);
    void persist(text, bytes, fetched.model, fetched.voice);
    // Slower than the player is willing to wait: every sentence would sit in silence for TTS_WAIT_MS and
    // then be spoken by the browser voice anyway. Go straight to the browser voice for a while.
    if (fetched.cache !== 'hit' && fetched.tDecoded - tReq > TTS_WAIT_MS) {
      console.warn(`[jarvis-tts] neural audio needs ${Math.round(fetched.tDecoded - tReq)} ms (> ${TTS_WAIT_MS} ms); browser voice for 5 minutes`);
      refuseNeural();
    }
    return fetched;
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'AbortError')) {
      console.warn('[jarvis-tts] neural TTS request failed:', err instanceof Error ? err.message : err);
      serverDownUntil = Date.now() + SERVER_DOWN_MS;
    }
    return null;
  } finally {
    clearTimeout(killer);
    inflight.delete(ac);
  }
}

/** Generates (once) the audio of the common lines so they play instantly later. */
export function preloadCommonLines() {
  if (typeof window === 'undefined') return;
  for (const line of commonLines()) void fetchNeural(line);
}

// ---- queue + player ----
let generation = 0; // bumped on cancel so callbacks of dropped sentences are ignored
const queue: Item[] = [];
let playing = false;
let held = ''; // a short fragment waiting to be merged with the next sentence
let heldTimer: number | undefined;
let stopCurrent: (() => void) | null = null;
// One voice per reply: once a reply started in the browser (or neural) voice, the rest of it stays there,
// so the voice never flips mid-answer. Reset when Jarvis falls silent or is cancelled.
let burstVoice: 'neural' | 'browser' | null = null;
let idleTimer: number | undefined;
let liveUtterance: SpeechSynthesisUtterance | null = null; // held so Chrome never garbage-collects it (lost onend)

let level = 0; // synth fallback pulse
let audioPlaying = false;
let pulseTimer: number | undefined;

function setTalking(on: boolean) {
  const store = useJarvisStore.getState();
  if (on) {
    store.setSpeaking('tts', true);
    if (pulseTimer === undefined) {
      level = 0.6;
      pulseTimer = window.setInterval(() => {
        // Neural audio: the analyser. Browser voice (no analyser): a smooth speech-like level, two sines
        // plus a little noise, with a kick on every word boundary (onboundary sets `level`).
        level *= 0.86;
        let out = 0;
        if (audioPlaying) out = analyserLevel();
        else if (ttsSupported() && window.speechSynthesis.speaking) {
          const s = performance.now() / 1000;
          out = Math.min(1, 0.38 + 0.16 * Math.sin(s * 7.3) + 0.1 * Math.sin(s * 13.1 + 1.3) + Math.random() * 0.06 + 0.35 * level);
        }
        useJarvisStore.getState().setAudioLevel(out);
      }, 45);
    }
  } else {
    window.clearInterval(pulseTimer);
    pulseTimer = undefined;
    audioPlaying = false;
    store.setAudioLevel(0); // silence: the reactor relaxes back to idle
    store.setSpeaking('tts', false);
  }
}

const sleep = (ms: number) => new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms));

/** Resolves true when the audio really played, false when the browser would not play it (suspended audio). */
function playBuffer(f: Fetched, text: string, gen: number, filler = false): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const context = audioCtx();
    if (!context || !analyser) return resolve(false);
    let guard: number | undefined;
    const src = context.createBufferSource();
    src.buffer = f.buffer;
    src.connect(analyser);
    let done = false;
    let ok = true;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      stopCurrent = null;
      audioPlaying = false;
      try {
        src.disconnect();
      } catch {
        // already disconnected
      }
      resolve(ok);
    };
    // A suspended AudioContext never plays and never fires onended: Jarvis would stay "speaking" (and the mic
    // deaf) forever. Try to resume; if it will not run, give up and let the browser voice say the sentence.
    const startPlayback = () => {
      if (done) return;
      if (context.state !== 'running') {
        console.warn(`[jarvis-tts] audio engine is ${context.state}; using the browser voice for this sentence`);
        ok = false;
        finish();
        return;
      }
      audioPlaying = true;
      src.start();
      // Safety net: the sound can never last longer than its length (plus a margin).
      guard = window.setTimeout(() => {
        if (done) return;
        console.warn('[jarvis-tts] neural audio did not end on time; stopping it');
        stopCurrent?.();
      }, f.buffer.duration * 1000 + 1500);
      const tPlay = performance.now();
      if (gen === generation) setTalking(true);
      markFirstSpoken('neural', filler);
      console.info(
        `[jarvis-tts] neural | voice ${f.voice || '?'} (${f.model || '?'}) | cache ${f.cache || 'n/a'} | ` +
          `request -> first byte ${Math.round(f.tByte - f.tReq)} ms | first byte -> decoded ${Math.round(f.tDecoded - f.tByte)} ms | ` +
          `request -> play ${Math.round(tPlay - f.tReq)} ms | ${text.length} chars, ${f.buffer.duration.toFixed(1)} s of audio`,
      );
    };
    stopCurrent = () => {
      try {
        src.stop();
      } catch {
        // not started
      }
      finish();
    };
    src.onended = finish;
    if (context.state === 'running') startPlayback();
    else {
      let waited = false;
      const resumed = context.resume().catch(() => {});
      void Promise.race([resumed, sleep(600)]).then(() => {
        if (waited) return;
        waited = true;
        startPlayback();
      });
    }
  });
}

async function speakBrowser(text: string, gen: number, restart = false, filler = false): Promise<void> {
  if (!ttsSupported()) return;
  const synth = window.speechSynthesis;
  await waitForVoices();
  if (gen !== generation) return;
  let spokenTo = 0; // char index of the last word boundary reached
  let cut = false; // the engine failed mid-utterance (not a normal cancel)
  await new Promise<void>((resolve) => {
    const hindi = DEVANAGARI.test(text);
    const u = new SpeechSynthesisUtterance(text);
    liveUtterance = u;
    // Offline: only voices installed on this PC can speak (the "Online / Natural" ones need the internet).
    const voice = pickVoice(hindi, restart || (typeof navigator !== 'undefined' && navigator.onLine === false));
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? (hindi ? 'hi-IN' : 'en-IN');
    u.rate = 1.03;
    u.pitch = 0.9;
    let done = false;
    let watchdog: number | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(watchdog);
      stopCurrent = null;
      if (liveUtterance === u) liveUtterance = null;
      resolve();
    };
    stopCurrent = () => {
      synth.cancel();
      finish();
    };
    u.onstart = () => {
      console.info(`[jarvis-tts] browser voice | ${voice?.name ?? 'default'} (${u.lang}) | ${text.length} chars`);
      audioPlaying = false;
      if (gen === generation) setTalking(true);
      markFirstSpoken(`browser: ${voice?.name ?? 'default'}`, filler);
    };
    u.onboundary = (e) => {
      level = 0.7 + Math.random() * 0.3;
      if (typeof e.charIndex === 'number') spokenTo = e.charIndex;
    };
    u.onend = finish;
    u.onerror = (e) => {
      // 'interrupted' / 'canceled' are normal when Jarvis is cut off; anything else is a real problem.
      const normal = e.error === 'interrupted' || e.error === 'canceled';
      (normal ? console.info : console.warn)(`[jarvis-tts] onerror: ${e.error}`);
      if (e.error === 'not-allowed') setUnlocked(false); // autoplay policy: wait for a click
      else if (!normal) cut = true;
      finish();
    };
    // Chrome can drop onend for a long utterance: never stall the queue on it.
    watchdog = window.setTimeout(finish, 2500 + text.length * 120);
    if (synth.paused) synth.resume(); // a paused engine silently swallows new utterances
    synth.speak(u);
  });
  // The voice dropped out mid-sentence (online voice network blip, engine error): continue from the last
  // word it reached, once, with an on-device voice, instead of skipping the rest of the answer.
  if (cut && !restart && gen === generation) {
    const rest = text.slice(spokenTo).trim();
    if (rest) {
      console.warn(`[jarvis-tts] voice cut off at char ${spokenTo}/${text.length}; continuing with an on-device voice`);
      await speakBrowser(rest, gen, true);
    }
  }
}

async function playItem(item: Item, gen: number) {
  if (burstVoice === 'browser') {
    await speakBrowser(item.text, gen, false, item.filler); // this reply already speaks in the browser voice: no switching
    return;
  }
  // Neural audio gets TTS_WAIT_MS from the moment it is needed (prefetch usually has it ready); later
  // sentences of a neural reply wait longer rather than flip to another voice mid-answer.
  // A cancel (generation change) ends the wait at once so the player is free for the next reply.
  const wait = burstVoice === 'neural' ? NEURAL_LATER_WAIT_MS : TTS_WAIT_MS;
  let watcher: number | undefined;
  const cancelled = new Promise<'cancelled'>((r) => {
    watcher = window.setInterval(() => gen !== generation && r('cancelled'), 40);
  });
  const result = await Promise.race([item.audio, sleep(wait), cancelled]).finally(() => clearInterval(watcher));
  if (gen !== generation || result === 'cancelled') return;
  if (result && result !== 'timeout') {
    burstVoice = 'neural';
    const played = await playBuffer(result, item.text, gen, item.filler);
    if (!played && gen === generation) {
      burstVoice = 'browser'; // audio engine would not run: the rest of this reply uses the browser voice
      await speakBrowser(item.text, gen, false, item.filler);
    }
  } else {
    if (result === 'timeout') console.warn(`[jarvis-tts] neural audio took over ${wait} ms; this reply continues in the browser voice`);
    burstVoice = 'browser';
    await speakBrowser(item.text, gen, false, item.filler);
  }
}

async function pump() {
  if (playing || !unlocked) return;
  playing = true;
  clearTimeout(idleTimer);
  const gen = generation;
  try {
    while (queue.length && gen === generation && unlocked) {
      const item = queue.shift() as Item;
      if (burstVoice === null && Date.now() < serverDownUntil) burstVoice = 'browser'; // neural is off: no waiting at all
      if (burstVoice === 'browser') {
        // Browser voice: everything already queued becomes ONE utterance, so there is no gap between sentences.
        while (queue.length && item.text.length + queue[0].text.length < BROWSER_CHUNK_MAX) {
          item.text += ` ${(queue.shift() as Item).text}`;
          item.filler = false; // now it carries the answer too
        }
      }
      await playItem(item, gen);
    }
  } finally {
    playing = false;
    if (gen !== generation) {
      if (queue.length) void pump(); // sentences queued after a cancel
    } else if (held) {
      // A short fragment was waiting for company; nothing else is playing, so say it now instead of pausing.
      const t = held;
      held = '';
      clearTimeout(heldTimer);
      enqueue(t);
    } else if (!queue.length) {
      // Do not flip the "speaking" state off between two sentences of one reply (that restarted the mic).
      idleTimer = window.setTimeout(() => {
        if (playing || queue.length || held) return;
        setTalking(false);
        burstVoice = null;
      }, IDLE_GRACE_MS);
    }
  }
}

function kick() {
  if (queue.length) void pump();
}

function enqueue(text: string, filler = false) {
  clearTimeout(idleTimer);
  queue.push({ text, audio: fetchNeural(text), filler }); // fetching starts now = prefetch
  if (!unlocked && queue.length > MAX_WAITING) queue.shift();
  if (!unlocked) {
    console.info('[jarvis-tts] waiting for a click/key press before speaking (browser autoplay policy)');
    return;
  }
  setTalking(true);
  void pump();
}

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Queues one sentence. Safe to call many times in a row; sentences are spoken in order.
 * `merge: false` speaks a short stand-alone line (like the wake "Yes?") right away.
 */
export function speakSentence(raw: string, { merge = true, filler = false }: { merge?: boolean; filler?: boolean } = {}) {
  if (typeof window === 'undefined') return;
  let text = raw.replace(LABEL_PREFIX, '').trim();
  if (!text) return;
  if (!filler) text = rationAddress(text);
  if (!text) return;
  // "मैं सही से सुन नहीं पाया" (from the app or the AI): at most once in 20 s, never twice in one turn (voice/gate.ts).
  if (UNCLEAR_RE.test(text)) {
    if (!unclearAllowed()) return;
    noteUnclear();
  }
  noteSpoken(text); // the mic may hear this line back: voice/echo.ts drops it
  clearTimeout(heldTimer);
  if (held) {
    text = `${held} ${text}`;
    held = '';
  }
  if (merge && wordCount(text) < MIN_WORDS && (playing || queue.length)) {
    // Too short to sound good on its own ("Haan." / "Ji.") and Jarvis is still talking anyway:
    // join it to the next sentence. When the player is idle it is spoken at once (no silent wait).
    held = text;
    heldTimer = window.setTimeout(() => {
      const t = held;
      held = '';
      if (t) enqueue(t);
    }, MERGE_RELEASE_MS);
    return;
  }
  enqueue(text, filler);
}

/**
 * The user's name / "sir" at most once in a while, like a person talks: if it was said in the last
 * ADDRESS_GAP_LINES spoken lines or ADDRESS_GAP_MS, it is taken out of this line ("ठीक है सर, ..." -> "ठीक है, ...").
 * Only address words at a sentence start / end are removed (server/src/ai/address.ts).
 */
const ADDRESS_GAP_LINES = 4;
const ADDRESS_GAP_MS = 45_000;
let linesSinceAddress = Infinity;
let lastAddressAt = 0;
function rationAddress(line: string): string {
  const terms = addressTerms(getSettings().userName);
  if (!mentionsAddress(line, terms)) {
    linesSinceAddress++;
    return line;
  }
  if (linesSinceAddress < ADDRESS_GAP_LINES || Date.now() - lastAddressAt < ADDRESS_GAP_MS) {
    linesSinceAddress++;
    return stripAddress(line, terms);
  }
  linesSinceAddress = 0;
  lastAddressAt = Date.now();
  return line;
}

/** Stops Jarvis immediately (used when the user starts talking, or stops the reply). */
export function cancelSpeech() {
  generation++;
  clearTimeout(heldTimer);
  clearTimeout(idleTimer);
  burstVoice = null;
  liveUtterance = null;
  held = '';
  queue.length = 0;
  inflight.forEach((ac) => ac.abort());
  inflight.clear();
  const stop = stopCurrent;
  stopCurrent = null;
  stop?.();
  if (ttsSupported()) window.speechSynthesis.cancel();
  setTalking(false);
}

/**
 * Splits streamed text into sentences: push() each chunk, flush() at the end. A sentence ends
 * at . ! ? or the Hindi danda followed by whitespace (so "3.5" or "server/.env" never split),
 * or at a line break.
 */
export function createSentenceStream(onSentence: (sentence: string) => void) {
  let buffer = '';
  let first = true; // nothing emitted yet
  const BOUNDARY = /[.!?।]+["')\]]*\s+|\n+/g;
  // The FIRST chunk of a reply may also end at a comma after 3+ words ("Ji, abhi, ..."): the voice
  // starts one clause earlier instead of waiting for the whole first sentence.
  const FIRST_CLAUSE = /[,;:]\s+/;
  return {
    push(chunk: string) {
      buffer += chunk;
      if (first) {
        const c = FIRST_CLAUSE.exec(buffer);
        const b = BOUNDARY.exec(buffer);
        BOUNDARY.lastIndex = 0;
        if (c && (!b || c.index < b.index)) {
          const head = buffer.slice(0, c.index + c[0].length).trim();
          if (wordCount(head) >= 3) {
            first = false;
            onSentence(head);
            buffer = buffer.slice(c.index + c[0].length);
          }
        }
      }
      let cut = 0;
      BOUNDARY.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = BOUNDARY.exec(buffer))) {
        const end = m.index + m[0].length;
        const sentence = buffer.slice(cut, end).trim();
        if (sentence) {
          first = false;
          onSentence(sentence);
        }
        cut = end;
      }
      buffer = buffer.slice(cut);
    },
    flush() {
      const rest = buffer.trim();
      buffer = '';
      if (rest) onSentence(rest);
    },
  };
}

if (unlocked) preloadCommonLines();
// Load the browser voice list now, not on the first reply (it can take up to VOICES_WAIT_MS).
if (ttsSupported()) void waitForVoices();
