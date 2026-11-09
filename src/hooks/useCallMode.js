/**
 * CALL MODE: a hands-free voice call with Jarvis (Web Speech API, Chrome / Edge).
 *
 *   const call = useCallMode({ onUtterance: (text) => ask(text), onCallChange });
 *   call.toggle();   // START CALL / END CALL
 *
 * Loop: LISTENING -> (final result or END_SILENCE_MS of quiet) -> onUtterance(text) -> THINKING
 * -> JARVIS SPEAKING -> back to LISTENING. Recognition is stopped while Jarvis thinks or talks, so
 * he never hears (and answers) his own voice. Barge-in: a separate mic level meter cancels his
 * speech when the user talks over him (can be switched off if speaker echo trips it).
 * The call ends on END CALL, "bye jarvis" (Jarvis says goodbye first) or long silence.
 * Speech audio goes to the browser's speech service; only the final text reaches our backend.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CALL_CONFIG as CFG, STT_CONFIG } from '../config/callConfig';
import { cancelSpeech, speakSentence } from '../lib/speech';
import { markSent, markSpeechEnd } from '../lib/latency';
import { useChatStore } from '../store/chat';
import { useJarvisStore } from '../store/jarvis';
import { DEEPGRAM_SUPPORTED, DeepgramRecognition } from '../voice/deepgramRecognition';
import { addressUser, getSettings } from '../store/settings';
import { matchesPhrase, nameSource } from '../voice/phrases';
import { WHISPER_SUPPORTED, WhisperRecognition, whisperStatus } from '../voice/whisperRecognition';
import { isSelfEcho, msSinceJarvisSpoke } from '../voice/echo';
import { logVoice } from '../voice/diag';
import { disconnectNodes, sharedAudioContext } from '../lib/sharedAudio';

/**
 * 'chrome' (default) = always Chrome's own recognizer (hi-IN hears Hinglish well); no Whisper, no Deepgram.
 * 'auto' = local Whisper first (then Deepgram / browser). Switch in the browser console:
 *   localStorage.setItem('jarvis-stt-engine', 'auto')   (or 'chrome'), then reload.
 */
const sttEngine = () => {
  try {
    return localStorage.getItem(STT_CONFIG.ENGINE_KEY) === 'auto' ? 'auto' : 'chrome';
  } catch {
    return 'chrome';
  }
};

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : undefined;

const LANG_KEY = 'jarvis-voice-lang';
const LANGS = ['en-IN', 'hi-IN'];
const BARGE_KEY = 'jarvis-call-barge-in';

/**
 * Offline speech: Chrome can recognise on-device once the language pack is installed. While we are
 * online this asks the browser for that pack, so the same call keeps working later without internet.
 */
async function prepareLocalSpeech(lang) {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!Recognition || typeof Recognition.available !== 'function' || typeof Recognition.install !== 'function') return;
    const options = { langs: [lang], processLocally: true };
    const status = await Recognition.available(options);
    if (status === 'downloadable') await Recognition.install(options);
  } catch {
    // Unsupported browser or pack: the cloud recognizer still works online.
  }
}

const FATAL_ERRORS = {
  'not-allowed': 'Microphone permission denied. Allow the mic for this site (lock icon in the address bar), then start the call again.',
  'service-not-allowed': 'Speech recognition is blocked in this browser. Use Chrome or Edge.',
  'audio-capture': 'No microphone found. Plug one in or check the system sound settings.',
};

// "bye <name>", "bye bye <name>", "by jarvis", "बाय जार्विस", "alvida jarvis", "अलविदा जार्विस"...
// anywhere in the sentence, with the spellings speech recognition commonly produces. The name comes
// from Personalization (store/settings.ts), so "bye friday" works after a rename.
const BYE = '(?:bye|by|bai|buy|बाय|बाई)';
const byeRegex = (name) => new RegExp(`(?:${BYE}[\\s,.!-]*(?:${BYE}[\\s,.!-]*)?|(?:alvida|alwida|अलविदा)[\\s,.!-]*)${nameSource(name)}`, 'i');
let byeCache = { name: '', re: null };
export const isByePhrase = (text) => {
  const { assistantName } = getSettings();
  if (byeCache.name !== assistantName) byeCache = { name: assistantName, re: byeRegex(assistantName) };
  return byeCache.re.test(text);
};
/** The user's close command ("close jarvis", "go to sleep"...): back to standby at once. */
export const isClosePhrase = (text) => matchesPhrase(text, getSettings().closeCommand);

const readStored = (key, fallback, valid) => {
  try {
    const v = localStorage.getItem(key);
    return v !== null && valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
};
const store = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice still applies to this session.
  }
};

/** Jarvis is busy with a reply: waiting for Gemini, streaming it, or speaking it. */
const jarvisBusy = () => {
  const c = useChatStore.getState();
  return { busy: c.waiting || c.streaming || useJarvisStore.getState().speakingSources.tts, talking: useJarvisStore.getState().speakingSources.tts };
};

export function useCallMode({ onUtterance, onCallChange, onMicStream } = {}) {
  const supported = Boolean(Recognition);
  const [inCall, setInCall] = useState(false);
  const [phase, setPhaseState] = useState('idle'); // idle | listening | thinking | speaking
  const [elapsed, setElapsed] = useState(0); // seconds since START CALL
  const [interim, setInterim] = useState('');
  const [error, setError] = useState(null);
  const [lang, setLangState] = useState(() => readStored(LANG_KEY, 'hi-IN', (v) => LANGS.includes(v)));
  const [bargeIn, setBargeInState] = useState(() => readStored(BARGE_KEY, 'on', (v) => v === 'on' || v === 'off') === 'on');

  const cbRef = useRef({ onUtterance, onCallChange, onMicStream });
  cbRef.current = { onUtterance, onCallChange, onMicStream };
  const langRef = useRef(lang);
  langRef.current = lang;
  const bargeInRef = useRef(bargeIn);
  bargeInRef.current = bargeIn;

  // Everything the call loop needs lives in one mutable object (no stale closures in callbacks).
  const s = useRef({
    inCall: false,
    phase: 'idle',
    ending: false, // saying goodbye: never listen again
    rec: null,
    recWanted: false,
    restartTimer: 0,
    silenceTimer: 0,
    resumeTimer: 0,
    ticker: 0,
    farewellTimer: 0,
    startedAt: 0,
    lastHeard: 0,
    lastResultAt: 0,
    lastConfidence: 0,
    warmedAt: -Infinity, // last /api/chat/warm ping
    askedPresence: false,
    stream: null,
    meterNodes: null, // [source, analyser] on the shared AudioContext
    meterRaf: 0,
    loudSince: 0,
    unsubs: [],
    forceLocal: false, // the cloud recognizer failed with a network error: recognise on-device
    dgRetryAt: 0, // Deepgram hearing is skipped until this time after it failed (no key / no internet)
    whisperReady: false, // local Whisper (server /api/stt/status) is loaded
    whisperRetryAt: 0, // Whisper is skipped until this time after it failed
    whisperCheckedAt: 0,
    lastMeta: null, // recognizer / language / latency of the utterance being sent
    heldText: '', // a 1-2 word final held back for SHORT_EXTRA_MS (Whisper / Deepgram send sentences one by one)
  }).current;

  const setPhase = useCallback((p) => {
    s.phase = p;
    setPhaseState(p);
    useJarvisStore.getState().setListening(p === 'listening'); // header / AI BRAIN voice state
  }, [s]);
  useEffect(() => () => useJarvisStore.getState().setListening(false), []);

  const setLang = useCallback((next) => {
    if (!LANGS.includes(next)) return;
    store(LANG_KEY, next);
    setLangState(next);
  }, []);

  const setBargeIn = useCallback((on) => {
    store(BARGE_KEY, on ? 'on' : 'off');
    setBargeInState(on);
  }, []);

  // ---------- speech recognition ----------
  const stopRecognition = useCallback(() => {
    s.recWanted = false;
    s.heldText = '';
    clearTimeout(s.restartTimer);
    clearTimeout(s.silenceTimer);
    const rec = s.rec;
    s.rec = null;
    setInterim('');
    try {
      rec?.abort();
    } catch {
      // already stopped
    }
  }, [s]);

  const api = useRef({}).current; // late-bound functions used across callbacks

  const startRecognition = useCallback(() => {
    if (!s.inCall || s.ending || s.rec || s.phase !== 'listening') return;
    s.recWanted = true;
    // Local Whisper (this PC, Hindi+English) when it is loaded; then Deepgram; the browser recognizer otherwise.
    // No internet (or Chrome's cloud recognizer just failed): the local Whisper on this PC listens, whatever the
    // engine setting says. It needs no internet, and Chrome's own offline pack is usually not installed.
    const offlineNow = navigator.onLine === false || s.forceLocal;
    const auto = sttEngine() === 'auto' || offlineNow;
    // Always know whether Whisper is ready (a cheap local call), so the switch to it is instant when the net drops.
    if (WHISPER_SUPPORTED && !s.whisperReady && Date.now() - s.whisperCheckedAt > 15_000) {
      s.whisperCheckedAt = Date.now(); // still loading at call start: check again for the next turn
      void whisperStatus().then((st) => {
        s.whisperReady = Boolean(st?.local?.ready);
      });
    }
    const useWhisper = auto && WHISPER_SUPPORTED && s.whisperReady && Date.now() >= s.whisperRetryAt;
    const useDeepgram = auto && !useWhisper && DEEPGRAM_SUPPORTED && navigator.onLine !== false && !s.forceLocal && Date.now() >= s.dgRetryAt;
    const rec = useWhisper ? new WhisperRecognition() : useDeepgram ? new DeepgramRecognition() : new Recognition();
    const recognizer = useWhisper ? 'whisper' : useDeepgram ? 'deepgram' : 'chrome';
    rec.lang = langRef.current;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    // No internet: recognise on this computer (needs the speech pack the browser installed while online).
    if ((navigator.onLine === false || s.forceLocal) && 'processLocally' in rec) {
      try {
        rec.processLocally = true;
      } catch {
        // not supported: the cloud recognizer is all there is
      }
    }

    rec.onresult = (event) => {
      // Results that arrive after we paused (Jarvis thinking / talking) are ignored: no echo.
      if (rec !== s.rec || s.phase !== 'listening') {
        const last = event.results?.[event.results.length - 1];
        if (last?.isFinal && last[0]?.transcript?.trim()) {
          logVoice({ kind: 'drop', recognizer, transcript: last[0].transcript.trim(), confidence: last[0].confidence, language: event.language ?? rec.lang, action: 'ignored', reason: `call is ${s.phase}` });
        }
        return;
      }
      // Whisper: "…" = the user is talking (keeps the silence timers fed); the final result is the sentence.
      if (recognizer === 'whisper' && !event.results?.[0]?.isFinal) {
        clearTimeout(s.silenceTimer);
        const t = event.results?.[0]?.[0]?.transcript ?? '';
        if (t) {
          s.lastHeard = Date.now();
          s.askedPresence = false;
        } else if (event.empty) {
          logVoice({ kind: 'drop', recognizer, transcript: '', language: event.language, action: 'empty', reason: event.dropped ? 'whisper hallucination / noise' : 'no words', ms: event.ms, device: event.device });
        }
        setInterim(t);
        return;
      }
      let finalText = '';
      let partial = '';
      let confidence = 0; // lowest confidence of the final pieces; 0 = the recognizer gave none
      for (let i = 0; i < event.results.length; i++) {
        const alt = event.results[i][0];
        const piece = alt?.transcript ?? '';
        if (event.results[i].isFinal) {
          finalText += ` ${piece}`;
          if (alt?.confidence > 0) confidence = confidence ? Math.min(confidence, alt.confidence) : alt.confidence;
        } else partial += ` ${piece}`;
      }
      s.lastConfidence = confidence;
      // Whisper / Deepgram send each sentence on its own: a short piece held back ("Fan") is joined with the
      // rest ("on karo"). The browser recognizer already repeats every earlier piece in its results.
      const held = recognizer !== 'chrome' && s.heldText ? `${s.heldText} ` : '';
      const text = `${held}${finalText} ${partial}`.replace(/\s+/g, ' ').trim();
      if (!text) return;
      // Self-echo: Jarvis's own line came back through the speakers. Dropped, never answered.
      if (finalText.trim() && !partial.trim() && isSelfEcho(text)) {
        logVoice({ kind: 'drop', recognizer, transcript: text, confidence, language: event.language ?? rec.lang, action: 'echo', reason: `matches what Jarvis just said (${msSinceJarvisSpoke()} ms after)`, ms: event.ms, device: event.device });
        setInterim('');
        clearTimeout(s.silenceTimer);
        return;
      }
      s.lastMeta = { recognizer, language: event.language ?? rec.lang, ms: event.ms, device: event.device };
      s.lastHeard = Date.now();
      s.lastResultAt = performance.now(); // latency clock: the user's last words
      // The user is talking: let the server open its AI connections now (DNS + TLS done before the question).
      if (s.lastResultAt - s.warmedAt > 3000) {
        s.warmedAt = s.lastResultAt;
        void fetch('/api/chat/warm', { method: 'POST' }).catch(() => {});
      }
      s.askedPresence = false;
      setInterim(text);
      // Close command: never sent to Gemini; a short line, then standby (the wake trigger re-arms).
      if (isClosePhrase(text)) {
        api.sayGoodbye(`Going to standby, ${getSettings().userName}.`);
        return;
      }
      if (isByePhrase(text)) {
        api.sayGoodbye();
        return;
      }
      clearTimeout(s.silenceTimer);
      // End of speech: a final result with nothing still in progress, or END_SILENCE_MS (1.2 s) of quiet.
      // Only 1-2 words ("Fan.", "Ben.") is usually a sentence cut off: wait SHORT_EXTRA_MS more for the rest.
      const words = text.split(' ').filter(Boolean).length;
      const isFinal = Boolean(finalText.trim()) && !partial.trim();
      const short = words <= CFG.SHORT_WORDS;
      const wait = isFinal ? (short ? CFG.SHORT_EXTRA_MS : 0) : CFG.END_SILENCE_MS + (short ? CFG.SHORT_EXTRA_MS : 0);
      const send = () => {
        s.heldText = '';
        api.sendUtterance(text);
      };
      if (isFinal && short && recognizer !== 'chrome') s.heldText = text; // the next sentence continues it
      if (!wait) send();
      else s.silenceTimer = setTimeout(send, wait);
    };

    rec.onerror = (event) => {
      if (event.error === 'whisper-unavailable') {
        s.whisperRetryAt = Date.now() + STT_CONFIG.RETRY_AFTER_MS; // onend restarts with Deepgram / the browser recognizer
        s.whisperReady = false;
        s.whisperCheckedAt = Date.now() - 15_000 + STT_CONFIG.RETRY_AFTER_MS;
        console.info('[jarvis-call] local Whisper unavailable: using the browser recognizer for now');
        return;
      }
      if (event.error === 'dg-unavailable') {
        s.dgRetryAt = Date.now() + 60_000; // onend restarts listening with the browser recognizer
        console.info('[jarvis-call] Deepgram unavailable: using the browser recognizer for now');
        return;
      }
      if (event.error === 'language-not-supported' && (navigator.onLine === false || s.forceLocal)) {
        s.forceLocal = false;
        setError('Offline mein sunne ke liye Chrome ka speech pack chahiye. Ek baar internet par Jarvis ON karo, wo pack khud download kar lega.');
        api.endCall();
        return;
      }
      const fatal = FATAL_ERRORS[event.error];
      if (fatal) {
        console.warn(`[jarvis-call] recognition error: ${event.error} (ending the call)`);
        setError(fatal);
        api.endCall();
        return;
      }
      // no-speech / aborted / network: onend restarts it while the call is listening.
      if (event.error !== 'no-speech' && event.error !== 'aborted') console.info(`[jarvis-call] recognition error: ${event.error} (restarting)`);
      if (event.error === 'network') {
        rec.retryDelay = 1000;
        if ('processLocally' in rec) s.forceLocal = true; // offline: the next restart recognises on-device
      }
    };

    // Chrome ends a continuous session on its own after a while: restart while the call listens.
    rec.onend = () => {
      if (s.rec === rec) s.rec = null;
      if (!s.recWanted || !s.inCall || s.ending || s.phase !== 'listening') return;
      clearTimeout(s.restartTimer);
      s.restartTimer = setTimeout(startRecognition, rec.retryDelay ?? 150);
    };

    s.rec = rec;
    try {
      rec.start();
    } catch (err) {
      console.warn('[jarvis-call] could not start recognition:', err?.message ?? err);
      s.rec = null;
      s.restartTimer = setTimeout(startRecognition, 500);
    }
  }, [s, api]);

  const listen = useCallback(() => {
    if (!s.inCall || s.ending) return;
    clearTimeout(s.resumeTimer);
    s.lastHeard = Date.now(); // silence is counted from the end of Jarvis's reply
    setPhase('listening');
    startRecognition();
  }, [s, setPhase, startRecognition]);

  // ---------- turn handling ----------
  api.sendUtterance = (text) => {
    if (!s.inCall || s.ending || s.phase !== 'listening') return;
    stopRecognition();
    setPhase('thinking');
    markSpeechEnd(s.lastResultAt || undefined);
    markSent();
    // Saved to chat history like any other message (useChatStore.send).
    void cbRef.current.onUtterance?.(text, { confidence: s.lastConfidence, ...(s.lastMeta ?? {}) });
    s.lastConfidence = 0;
    s.lastMeta = null;
  };

  /**
   * The utterance was handled locally (a voice command), not sent to Gemini: go back to listening once
   * the command's spoken reply (if any) is over. The delay covers neural TTS that is slow to start.
   */
  api.resume = () => {
    if (!s.inCall || s.ending) return;
    clearTimeout(s.resumeTimer);
    s.resumeTimer = setTimeout(() => {
      s.resumeTimer = 0;
      api.sync();
    }, 1500);
  };

  api.sayGoodbye = (line = addressUser(CFG.FAREWELL)) => {
    if (s.ending) return;
    s.ending = true;
    stopRecognition();
    useChatStore.getState().stop(); // drop any reply still streaming
    setPhase('speaking');
    speakSentence(line, { merge: false });
    // Close once the goodbye has been spoken (or after FAREWELL_MAX_MS at the latest).
    const until = Date.now() + CFG.FAREWELL_MAX_MS;
    const wait = () => {
      if (!s.inCall) return;
      if (!useJarvisStore.getState().speakingSources.tts || Date.now() > until) api.endCall();
      else s.farewellTimer = setTimeout(wait, 150);
    };
    s.farewellTimer = setTimeout(wait, 300);
  };

  // Mirrors the chat / TTS state onto the call: THINKING or JARVIS SPEAKING pauses recognition;
  // once everything is quiet again it listens after RESUME_DELAY_MS (lets the echo tail die out).
  api.sync = () => {
    if (!s.inCall || s.ending) return;
    const { busy, talking } = jarvisBusy();
    if (busy) {
      clearTimeout(s.resumeTimer);
      s.resumeTimer = 0;
      if (s.phase === 'listening') stopRecognition();
      setPhase(talking ? 'speaking' : 'thinking');
      return;
    }
    if (s.phase === 'listening' || s.resumeTimer) return;
    s.resumeTimer = setTimeout(() => {
      s.resumeTimer = 0;
      if (!jarvisBusy().busy) listen();
    }, CFG.RESUME_DELAY_MS);
  };

  // ---------- mic level meter (barge-in) ----------
  const openMeter = useCallback(async () => {
    try {
      // Echo cancellation keeps most of Jarvis's own voice out of this signal.
      s.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
      setError(denied ? FATAL_ERRORS['not-allowed'] : FATAL_ERRORS['audio-capture']);
      api.endCall();
      return;
    }
    if (!s.inCall) {
      s.stream.getTracks().forEach((t) => t.stop());
      s.stream = null;
      return;
    }
    // Shared app-wide context (lib/sharedAudio.js): a new AudioContext per call froze the reactor ~50 ms.
    const ctx = sharedAudioContext();
    if (!ctx) return;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    const source = ctx.createMediaStreamSource(s.stream);
    source.connect(analyser);
    s.meterNodes = [source, analyser];
    cbRef.current.onMicStream?.(s.stream); // the reactor reacts to the user's voice during the call
    const buf = new Float32Array(analyser.fftSize);
    const tick = () => {
      s.meterRaf = requestAnimationFrame(tick);
      if (s.phase !== 'speaking' || s.ending || !bargeInRef.current) {
        s.loudSince = 0;
        return;
      }
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      if (rms < CFG.BARGE_IN_LEVEL) {
        s.loudSince = 0;
      } else if (!s.loudSince) {
        s.loudSince = now;
      } else if (now - s.loudSince > CFG.BARGE_IN_HOLD_MS) {
        // The user is talking over Jarvis: silence him at once and listen.
        console.info('[jarvis-call] barge-in');
        s.loudSince = 0;
        useChatStore.getState().stop();
        cancelSpeech();
        listen();
      }
    };
    tick();
  }, [s, api, listen]);

  // ---------- call lifecycle ----------
  api.endCall = () => {
    if (!s.inCall) return;
    s.inCall = false;
    s.ending = false;
    stopRecognition();
    [s.resumeTimer, s.farewellTimer, s.restartTimer, s.silenceTimer].forEach(clearTimeout);
    s.resumeTimer = 0;
    clearInterval(s.ticker);
    s.unsubs.forEach((u) => u());
    s.unsubs = [];
    cancelAnimationFrame(s.meterRaf);
    if (s.stream) cbRef.current.onMicStream?.(null);
    s.stream?.getTracks().forEach((t) => t.stop());
    s.stream = null;
    disconnectNodes(...(s.meterNodes || [])); // the shared context stays open
    s.meterNodes = null;
    // Stop any reply still streaming or being spoken.
    useChatStore.getState().stop();
    setPhase('idle');
    setInCall(false);
    setElapsed(0);
    cbRef.current.onCallChange?.(false);
  };

  const startCall = useCallback(() => {
    if (s.inCall) return;
    if (!supported) {
      setError('Voice calls need Chrome or Edge (speech recognition).');
      return;
    }
    s.inCall = true;
    s.ending = false;
    s.askedPresence = false;
    s.startedAt = Date.now();
    setError(null);
    setInCall(true);
    setElapsed(0);
    cbRef.current.onCallChange?.(true);

    s.unsubs = [useChatStore.subscribe(() => api.sync()), useJarvisStore.subscribe(() => api.sync())];
    // Timer display + the "are you there?" safety check.
    s.ticker = setInterval(() => {
      setElapsed(Math.floor((Date.now() - s.startedAt) / 1000));
      if (s.phase !== 'listening' || s.ending) return;
      const quiet = Date.now() - s.lastHeard;
      if (!s.askedPresence && quiet > CFG.SILENCE_PROMPT_MS) {
        s.askedPresence = true;
        stopRecognition();
        setPhase('speaking');
        speakSentence(addressUser(CFG.PRESENCE_CHECK), { merge: false }); // sync() resumes listening after it
      } else if (s.askedPresence && quiet > CFG.SILENCE_END_MS) {
        api.endCall();
      }
    }, 1000);

    void prepareLocalSpeech(langRef.current);
    void openMeter();
    // Is local Whisper loaded? (<= 2 s) Then: Jarvis may still be finishing a reply: sync() waits for it,
    // otherwise listen now.
    const begin = () => {
      if (!s.inCall || s.ending || s.phase !== 'idle') return;
      if (jarvisBusy().busy) api.sync();
      else listen();
    };
    s.whisperCheckedAt = Date.now();
    if (sttEngine() === 'auto' && WHISPER_SUPPORTED) {
      void whisperStatus()
        .then((st) => {
          s.whisperReady = Boolean(st?.local?.ready);
          s.whisperRetryAt = 0;
        })
        .finally(begin);
    } else begin();
  }, [s, api, supported, openMeter, listen]);

  const endCall = useCallback(() => api.endCall(), [api]);
  const toggle = useCallback(() => (s.inCall ? api.endCall() : startCall()), [s, api, startCall]);

  // Internet is back: use the cloud recognizer again.
  useEffect(() => {
    const onOnline = () => {
      s.forceLocal = false;
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [s]);

  // Leaving the view (unmount) releases the mic, recognition and timers.
  useEffect(() => () => api.endCall(), [api]);

  const resume = useCallback(() => api.resume(), [api]);

  return { supported, inCall, phase, elapsed, interim, error, lang, setLang, bargeIn, setBargeIn, start: startCall, end: endCall, toggle, resume };
}
