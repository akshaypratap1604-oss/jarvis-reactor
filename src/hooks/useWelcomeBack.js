/**
 * "Welcome back, <user name>." when the user returns (name from Personalization, store/settings.ts).
 *
 *   const welcome = useWelcomeBack({ audioTapRef });
 *   welcome.unlock();        // call from a click (INITIALIZE): audio is allowed from then on
 *   welcome.welcomeSignal    // bumps on every welcome: drive the reactor's visual reaction
 *
 * Triggers: the tab becomes visible after being hidden > AWAY_MS, or input arrives after
 * IDLE_MS without any. COOLDOWN_MS stops it from ever repeating back to back.
 * Voice: WELCOME_SRC (public/welcome.mp3) through the reactor's analyser (audioTapRef), falling
 * back to speechSynthesis (en-GB male voice) if the file is missing or cannot play.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelSpeech } from '../lib/speech';
import { useJarvisStore } from '../store/jarvis';
import { getSettings } from '../store/settings';

export const IDLE_MS = 5 * 60 * 1000; // input after this long without any = welcome back (10000 to test)
export const AWAY_MS = 30 * 1000; // tab hidden longer than this = welcome back
const COOLDOWN_MS = 10 * 1000; // never welcome twice within this window
const WELCOME_SRC = '/welcome.mp3'; // file lives at public/welcome.mp3
const welcomeText = () => `Welcome back, ${getSettings().userName}.`;
const VOICES_WAIT_MS = 1500; // how long to wait for onvoiceschanged before using the default voice

const ACTIVITY_EVENTS = ['mousemove', 'pointerdown', 'keydown', 'touchstart', 'wheel'];

/** Resolves with the voice list, waiting for onvoiceschanged when it is still empty. */
function loadVoices(timers) {
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      synth.removeEventListener('voiceschanged', done);
      clearTimeout(id);
      timers.delete(id);
      resolve(synth.getVoices());
    };
    const id = setTimeout(done, VOICES_WAIT_MS);
    timers.add(id);
    synth.addEventListener('voiceschanged', done);
  });
}

/** en-GB, preferring a male-sounding voice by name. */
function pickBritishMale(voices) {
  const gb = voices.filter((v) => v.lang.replace('_', '-').toLowerCase() === 'en-gb');
  return (
    gb.find((v) => /\b(male|george|daniel|ryan|arthur|oliver|thomas)\b/i.test(v.name) && !/female/i.test(v.name)) ??
    gb.find((v) => !/female|hazel|susan|libby|sonia|kate|serena/i.test(v.name)) ??
    gb[0] ??
    null
  );
}

export function useWelcomeBack({ audioTapRef } = {}) {
  const [unlocked, setUnlocked] = useState(false);
  const [welcomeSignal, setWelcomeSignal] = useState(0);
  const unlockedRef = useRef(false);
  const audioRef = useRef(null); // the welcome clip currently playing
  const timersRef = useRef(new Set());
  const aliveRef = useRef(true);

  const unlock = useCallback(() => {
    if (unlockedRef.current) return;
    unlockedRef.current = true;
    setUnlocked(true);
    // Touch speechSynthesis inside the click so later (non-gesture) speech is allowed too.
    try { window.speechSynthesis?.getVoices(); } catch { /* not supported */ }
  }, []);

  const speakFallback = useCallback(async () => {
    if (!('speechSynthesis' in window)) return;
    const voices = await loadVoices(timersRef.current);
    if (!aliveRef.current) return;
    const u = new SpeechSynthesisUtterance(welcomeText());
    const voice = pickBritishMale(voices);
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? 'en-GB';
    u.rate = 0.95;
    u.pitch = 0.8;
    // Same speaking flag the chat TTS uses: the reactor animates and wake detection pauses.
    const store = useJarvisStore.getState();
    u.onstart = () => store.setSpeaking('tts', true);
    u.onend = u.onerror = () => store.setSpeaking('tts', false);
    window.speechSynthesis.speak(u);
  }, []);

  const speak = useCallback(async () => {
    // Cancel whatever Jarvis is saying (chat TTS or an earlier welcome) first.
    cancelSpeech();
    audioRef.current?.pause();

    const store = useJarvisStore.getState();
    const audio = new Audio(WELCOME_SRC);
    audioRef.current = audio;
    try {
      // Route the clip through the reactor's analyser so it reacts to Jarvis's own voice.
      await audioTapRef?.current?.(audio);
      await audio.play();
      store.setSpeaking('tts', true);
      audio.onended = audio.onpause = () => store.setSpeaking('tts', false);
    } catch {
      // No welcome.mp3 (404) or playback refused: use the browser voice instead.
      if (audioRef.current === audio) audioRef.current = null;
      if (aliveRef.current) void speakFallback();
    }
  }, [audioTapRef, speakFallback]);

  const speakRef = useRef(speak);
  speakRef.current = speak;

  useEffect(() => {
    aliveRef.current = true;
    let lastActivity = Date.now();
    let hiddenAt = document.hidden ? Date.now() : 0;
    let lastWelcome = 0;

    const welcome = () => {
      const now = Date.now();
      if (now - lastWelcome < COOLDOWN_MS) return;
      lastWelcome = now;
      setWelcomeSignal((n) => n + 1); // visual reaction always plays
      if (unlockedRef.current) void speakRef.current(); // no sound before INITIALIZE
    };

    const onActivity = () => {
      const now = Date.now();
      if (now - lastActivity >= IDLE_MS) welcome();
      lastActivity = now;
    };

    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      lastActivity = Date.now(); // the returning mouse move must not count as a second wake
      if (away >= AWAY_MS) welcome();
    };

    ACTIVITY_EVENTS.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    document.addEventListener('visibilitychange', onVisibility);
    const timers = timersRef.current;
    return () => {
      aliveRef.current = false;
      ACTIVITY_EVENTS.forEach((ev) => window.removeEventListener(ev, onActivity));
      document.removeEventListener('visibilitychange', onVisibility);
      timers.forEach(clearTimeout);
      timers.clear();
      if (audioRef.current) {
        audioRef.current.onpause = audioRef.current.onended = null;
        audioRef.current.pause();
        audioRef.current = null;
        useJarvisStore.getState().setSpeaking('tts', false);
      }
    };
  }, []);

  return { unlocked, unlock, welcomeSignal };
}
