/**
 * Push-to-talk speech-to-text with the browser Web Speech API (Chrome / Edge).
 *
 *   const voice = useSpeechInput();
 *   voice.start();                 // on press: starts listening (and silences Jarvis)
 *   const text = await voice.stop(); // on release: resolves with the final transcript
 *
 * `interim` is the live transcript while speaking. Language is en-IN by default with a
 * toggle for hi-IN (remembered in localStorage). Audio goes to the browser's own speech
 * service; nothing is sent to our backend except the final text.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useChatStore } from '../store/chat';
import { markSpeechEnd } from '../lib/latency.js';

const END_SILENCE_MS = 900; // this long after the last words = the user has finished speaking

const LANG_KEY = 'jarvis-voice-lang';
const LANGS = ['en-IN', 'hi-IN'];
const STOP_TIMEOUT_MS = 1500; // if the engine never reports "end" after stop(), use what we have

/** Shown in the UI (not only the console) for each recognition error. */
const ERROR_MESSAGES = {
  'not-allowed': 'Microphone permission denied. Allow the mic for this site (lock icon in the address bar) and try again.',
  'service-not-allowed': 'Speech recognition is blocked in this browser. Use Chrome or Edge, or type your message.',
  'audio-capture': 'No microphone found. Plug one in or check the system sound settings.',
  network: 'Speech service unreachable (are you offline?). You can type your message instead.',
  'no-speech': 'I did not hear anything. Hold SPACE and speak a little louder.',
  'language-not-supported': 'This speech language is not supported here. Switch EN-IN / HI-IN.',
};

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : undefined;

const readLang = () => {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return LANGS.includes(v) ? v : 'en-IN';
  } catch {
    return 'en-IN';
  }
};

/** options.onSpeechEnd: called once the user goes quiet after speaking (auto end-of-speech). */
export function useSpeechInput({ onSpeechEnd } = {}) {
  const onEndRef = useRef(onSpeechEnd);
  onEndRef.current = onSpeechEnd;
  const silenceTimer = useRef(null);
  const supported = Boolean(Recognition);
  const [lang, setLangState] = useState(readLang);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState(null);

  const recRef = useRef(null);
  const textRef = useRef(''); // final + interim text of the current session
  const finishRef = useRef(null); // resolves the pending stop() promise
  const langRef = useRef(lang);
  langRef.current = lang;

  const setLang = useCallback((next) => {
    if (!LANGS.includes(next)) return;
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      // Storage blocked: the choice still applies to this session.
    }
    setLangState(next);
  }, []);

  const finish = useCallback(() => {
    const done = finishRef.current;
    finishRef.current = null;
    recRef.current = null;
    setListening(false);
    done?.(textRef.current.trim());
  }, []);

  const start = useCallback(() => {
    if (!supported || recRef.current) return false;
    // Barge-in: talking over Jarvis silences him and drops the rest of his streaming reply.
    useChatStore.getState().stop();
    textRef.current = '';
    setInterim('');
    setError(null);

    const rec = new Recognition();
    rec.lang = langRef.current;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      let finalText = '';
      let partial = '';
      for (let i = 0; i < event.results.length; i++) {
        const piece = event.results[i][0]?.transcript ?? '';
        if (event.results[i].isFinal) finalText += piece;
        else partial += piece;
      }
      textRef.current = `${finalText} ${partial}`.replace(/\s+/g, ' ').trim();
      setInterim(textRef.current);
      // End of speech: no new words for END_SILENCE_MS -> hand over to the caller right away.
      clearTimeout(silenceTimer.current);
      if (textRef.current && onEndRef.current) {
        silenceTimer.current = setTimeout(() => onEndRef.current?.(), END_SILENCE_MS);
      }
    };
    rec.onerror = (event) => {
      console.warn(`[jarvis-mic] recognition error: ${event.error}`);
      const message = ERROR_MESSAGES[event.error];
      if (message) setError(message);
      else if (event.error !== 'aborted') setError(`Voice input error: ${event.error}. Try again or type your message.`);
    };
    rec.onend = finish;
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
      return true;
    } catch (err) {
      console.warn('[jarvis-mic] could not start recognition:', err?.message ?? err);
      setError('Could not start the microphone. Check that no other tab is using it, then try again.');
      recRef.current = null;
      return false;
    }
  }, [supported, finish]);

  /** Stops listening and resolves with the final transcript ('' if nothing was heard). */
  const stop = useCallback(() => {
    const rec = recRef.current;
    if (!rec) return Promise.resolve('');
    clearTimeout(silenceTimer.current);
    markSpeechEnd(); // latency clock starts when the user stops speaking
    return new Promise((resolve) => {
      finishRef.current = resolve;
      const timer = setTimeout(finish, STOP_TIMEOUT_MS);
      const prev = finishRef.current;
      finishRef.current = (text) => {
        clearTimeout(timer);
        prev(text);
      };
      try {
        rec.stop(); // delivers the last results, then fires onend
      } catch {
        finish();
      }
    });
  }, [finish]);

  // Abort a session if the component unmounts mid-sentence.
  useEffect(
    () => () => {
      clearTimeout(silenceTimer.current);
      finishRef.current = null;
      try {
        recRef.current?.abort();
      } catch {
        // already stopped
      }
      recRef.current = null;
    },
    [],
  );

  return { supported, lang, setLang, listening, interim, error, start, stop };
}
