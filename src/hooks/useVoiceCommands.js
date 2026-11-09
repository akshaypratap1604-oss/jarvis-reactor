/**
 * Voice COMMANDS (separate from CALL MODE chat): listens continuously and executes actions.
 *
 *   const cmd = useVoiceCommands({ onCommand, onUnmatched });
 *   cmd.toggle();  // mic on / off (the first click is also the user gesture + mic permission)
 *
 * - Web Speech API (Chrome / Edge), continuous, final results only. Language en-IN by default
 *   (Hinglish comes out in Roman letters); cmd.toggleLang() switches to hi-IN (Devanagari output,
 *   which commands.js folds to the same keywords).
 * - Recognition restarts on onend while the mic is on, and is paused while Jarvis speaks (any source:
 *   command replies, Gemini answers) so he never hears, and obeys, his own voice.
 * - Replies are Hindi in Devanagari, spoken with the project's neural TTS (lib/speech.ts), so the reactor
 *   reacts exactly like it does for chat answers.
 * - Links and apps open through the local server (/api/pc/action): no popup blocker, and installed
 *   Windows apps work. If the server is down it falls back to window.open / protocol links.
 * - Anything that is not a command is sent to onUnmatched (Gemini chat) when it was addressed to Jarvis
 *   ("Jarvis, ...") or follows a recent exchange, so ambient talk is not answered.
 * Commands live in src/voice/commands.js.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isNo, isYes, matchCommand, normalize, SAY } from '../voice/commands';
import { CALL_CONFIG } from '../config/callConfig';
import { pcAction } from '../lib/pc';
import { cancelSpeech, speakSentence } from '../lib/speech';
import { sfx } from '../lib/sfx';
import { useJarvisStore } from '../store/jarvis';
import { addressUser } from '../store/settings';
import { clearTask, friendlyPcTask, friendlyTask, isTaskRunning, setExecutingTask, taskDone, taskFailed } from '../store/task';

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : undefined;
const RESUME_AFTER_SPEECH_MS = 400; // let the speaker's echo die out before listening again
const APP_WAIT_MS = 1500; // desktop app protocol did nothing for this long -> open the web URL
const SPEECH_START_WAIT_MS = 4500; // a reply that never started speaking must not keep the mic deaf
const CONVERSATION_MS = 12000; // follow-up window: unmatched speech is still for Jarvis after he last spoke
const CONFIRM_MS = 20000; // how long "haan / nahi" is expected after a confirmation question
const LANG_KEY = 'jarvis-cmd-lang';
const JARVIS_NAME = /(?:\bjarvis\b|जार्विस|जारविस|जार्वस)[,.!?]?/gi;

function readLang() {
  try {
    return localStorage.getItem(LANG_KEY) === 'hi-IN' ? 'hi-IN' : 'en-IN';
  } catch {
    return 'en-IN';
  }
}

// Harmless or easily undone: run even when the recognizer was unsure.
const SAFE_COMMANDS = new Set(['time', 'date', 'stop', 'cancel-shutdown', 'volume', 'media']);

export function useVoiceCommands({ onCommand, onUnmatched } = {}) {
  const supported = Boolean(Recognition);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState(''); // last thing heard
  const [lastCommand, setLastCommand] = useState(''); // label of the last command, or "Command not recognized"
  const [error, setError] = useState(null);
  const [blocked, setBlocked] = useState(null); // { url, label } when the popup blocker stopped window.open
  const [lang, setLang] = useState(readLang);

  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const onUnmatchedRef = useRef(onUnmatched);
  onUnmatchedRef.current = onUnmatched;
  // Mutable loop state (callbacks never see stale values).
  const s = useRef({
    wanted: false,
    rec: null,
    speaking: false,
    sawSpeak: false,
    restartTimer: 0,
    speechTimer: 0,
    hardTimer: 0,
    appTimer: 0,
    lastActive: 0,
    pending: null, // { run, until }: a yes/no question is open
    lang: readLang(),
  }).current;
  const api = useRef({}).current;

  const startRecognition = useCallback(() => {
    if (!s.wanted || s.rec || s.speaking) return;
    const rec = new Recognition();
    rec.lang = s.lang;
    rec.continuous = true;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      if (rec !== s.rec || s.speaking) return; // anything heard while Jarvis talks is ignored
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) api.handle(event.results[i][0]?.transcript ?? '');
      }
    };
    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        s.wanted = false;
        setListening(false);
        taskFailed('mic permission denied');
        setError('Microphone permission denied. Allow the mic for this site (lock icon in the address bar), then click the mic again.');
      } else if (event.error === 'audio-capture') {
        s.wanted = false;
        setListening(false);
        taskFailed('no microphone found');
        setError('No microphone found.');
      } else if (event.error === 'network') {
        rec.retryDelay = 1000;
      }
      // no-speech / aborted: harmless, onend restarts it.
    };
    // Chrome ends continuous sessions on its own every so often: keep listening while the mic is on.
    rec.onend = () => {
      if (s.rec === rec) s.rec = null;
      if (!s.wanted || s.speaking) return;
      clearTimeout(s.restartTimer);
      s.restartTimer = setTimeout(startRecognition, rec.retryDelay ?? 150);
    };
    s.rec = rec;
    try {
      rec.start();
    } catch (err) {
      console.warn('[voice-cmd] could not start recognition:', err?.message ?? err);
      s.rec = null;
      s.restartTimer = setTimeout(startRecognition, 500);
    }
  }, [s, api]);

  const pauseRecognition = useCallback(() => {
    clearTimeout(s.restartTimer);
    const rec = s.rec;
    s.rec = null;
    try {
      rec?.abort();
    } catch {
      // already stopped
    }
  }, [s]);

  /** Jarvis stopped talking: listen again shortly (the echo needs a moment to die out). */
  api.finishSpeech = () => {
    clearTimeout(s.speechTimer);
    clearTimeout(s.hardTimer);
    if (!s.speaking) return;
    s.speaking = false;
    s.sawSpeak = false;
    s.lastActive = Date.now();
    if (s.wanted) {
      clearTimeout(s.restartTimer);
      s.restartTimer = setTimeout(startRecognition, RESUME_AFTER_SPEECH_MS);
    }
  };

  // Mic off while ANY source speaks (a command reply, a Gemini answer, a call), back on afterwards.
  useEffect(() => {
    let was = useJarvisStore.getState().speaking;
    return useJarvisStore.subscribe((state) => {
      const now = state.speaking;
      if (now === was) return;
      was = now;
      clearTimeout(s.storeTimer);
      if (now) {
        s.speaking = true;
        s.sawSpeak = true;
        pauseRecognition();
        // Safety net: a "speaking" flag that never clears (audio that did not play, a stream that hung) must
        // not leave the mic deaf. No reply is this long.
        s.storeTimer = setTimeout(() => {
          if (!s.speaking) return;
          console.warn('[voice-cmd] speaking flag stuck for 45 s; listening again');
          api.finishSpeech();
        }, 45000);
      } else if (s.speaking) {
        api.finishSpeech();
      }
    });
  }, [s, api, pauseRecognition]);

  /** Jarvis speaks (Hindi in Devanagari). The mic pauses right away: neural audio can take a second to start. */
  api.say = (text) => {
    if (!text) return;
    // A newer reply replaces an older one still queued, except right after an "on it" filler: that one finishes first.
    if (Date.now() - (s.ackAt || 0) > 2500) cancelSpeech();
    clearTimeout(s.speechTimer);
    clearTimeout(s.hardTimer);
    s.speaking = true;
    s.sawSpeak = false;
    pauseRecognition();
    s.speechTimer = setTimeout(() => {
      if (!s.sawSpeak) api.finishSpeech(); // never started (voice locked / TTS failed): do not stay deaf
    }, SPEECH_START_WAIT_MS);
    s.hardTimer = setTimeout(api.finishSpeech, 20000 + text.length * 120); // absolute safety net
    speakSentence(addressUser(text), { merge: false }); // "सर" -> the user's name (Personalization)
  };

  /**
   * Runs a slow job (a call to the local PC server). If it is still running after ACK_AFTER_MS, Jarvis says a
   * short "on it" line so there is never dead silence while a tool works.
   */
  const withAck = async (work) => {
    const timer = setTimeout(() => {
      const lines = CALL_CONFIG.ACK_LINES;
      s.ackAt = Date.now();
      api.say(lines[Math.floor(Math.random() * lines.length)]);
    }, CALL_CONFIG.ACK_AFTER_MS);
    try {
      return await work();
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Opens a link. The local server opens it in the default browser (no popup blocker, works even
   * though the speech result is not a user gesture). Without the server: window.open, and if the
   * popup blocker stops that, a "Click to open ..." button on the HUD.
   */
  api.openUrl = async (url, label, spoken) => {
    s.asyncTask = true;
    const res = await withAck(() => pcAction({ action: 'open_url', url }));
    console.log('[voice-cmd] open_url via server:', res.code);
    if (res.ok) {
      setBlocked(null);
      api.say(spoken ?? SAY.opening(label));
      taskDone();
      return;
    }
    // No 'noopener' feature: with it window.open() always returns null and we could not detect a block.
    const win = window.open(url, '_blank');
    if (win) {
      try {
        win.opener = null;
      } catch {
        // cross-origin already
      }
      setBlocked(null);
      api.say(spoken ?? SAY.opening(label));
      taskDone();
    } else {
      setBlocked({ url, label });
      api.say(SAY.blocked(label));
      taskFailed('popup blocked');
    }
  };

  /**
   * Installed Windows app first (built-in list, apps.json, Start Menu), through the local server.
   * Not installed / not found -> the website (`url`); server down -> protocol link or website.
   */
  api.openDesktopApp = async (name, { url, label, spoken, fallbackSpoken, appUrl, askFirst = false } = {}) => {
    const shown = label ?? name;
    s.asyncTask = true;
    const res = await withAck(() => pcAction({ action: 'open_app', name }));
    console.log('[voice-cmd] open_app', JSON.stringify(name), '->', res.code, res.message ?? '');
    if (res.ok) {
      setBlocked(null);
      api.say(spoken ?? SAY.opening(res.label ?? shown));
      taskDone();
      return;
    }
    if (res.code === 'offline' && appUrl && url) {
      api.openApp(appUrl, url, shown, spoken);
      return;
    }
    if (url) {
      const missing = res.code === 'not_found' || res.code === 'not_installed';
      // No such app, and the web link is only a guess (Google "I'm Feeling Lucky"), often of a misheard
      // name: ask first instead of opening a random site.
      if (askFirst && (missing || res.code === 'offline')) {
        clearTask();
        api.confirm(SAY.askWeb(shown), () => api.openUrl(url, shown, fallbackSpoken ?? spoken));
        return;
      }
      api.openUrl(url, shown, missing ? fallbackSpoken ?? spoken : spoken);
      return;
    }
    api.say(res.code === 'not_found' ? SAY.notFound(shown) : SAY.pcFail[res.code] ?? SAY.pcFail.failed);
    taskFailed(res.code === 'not_found' ? `${shown} not found` : res.message ?? res.code);
  };

  /**
   * Desktop app first via its URL protocol (spotify:search:...). If the app opens, the page loses
   * focus; if nothing happens within APP_WAIT_MS (app not installed / prompt ignored), open the web
   * URL instead.
   */
  api.openApp = (appUrl, webUrl, label, spoken) => {
    s.asyncTask = true;
    clearTimeout(s.appTimer);
    let left = false;
    const onLeave = () => {
      left = true;
    };
    window.addEventListener('blur', onLeave);
    document.addEventListener('visibilitychange', onLeave);
    try {
      window.location.href = appUrl; // unregistered protocol: the browser silently does nothing
    } catch {
      // blocked scheme: fall through to the web URL
    }
    s.appTimer = setTimeout(() => {
      window.removeEventListener('blur', onLeave);
      document.removeEventListener('visibilitychange', onLeave);
      if (left) {
        setBlocked(null);
        api.say(spoken ?? SAY.opening(label));
        taskDone();
      } else {
        api.openUrl(webUrl, label, spoken);
      }
    }, APP_WAIT_MS);
  };

  /** PC control through the local server; speaks `lines.ok` on success, a Hindi explanation on failure. */
  api.pc = async (payload, lines = {}) => {
    s.asyncTask = true;
    if (!isTaskRunning()) setExecutingTask(friendlyPcTask(payload));
    const res = await withAck(() => pcAction(payload, lines.timeoutMs ? { timeoutMs: lines.timeoutMs } : undefined));
    console.log('[voice-cmd] pc', payload.action, '->', res.code, res.message ?? '', res.path ?? '');
    if (res.ok) {
      const line = typeof lines.ok === 'function' ? lines.ok(res) : lines.ok;
      if (line) api.say(line);
      taskDone();
    } else {
      sfx.error();
      api.say(lines.fail?.[res.code] ?? SAY.pcFail[res.code] ?? SAY.pcFail.failed);
      lines.onFail?.(res);
      taskFailed(res.message ?? res.code);
    }
    return res;
  };

  /**
   * For call mode: runs `raw` as a command if one matches (or a yes/no answer is awaited) and returns
   * true; returns false for ordinary conversation so the caller can send it to Gemini instead.
   */
  api.tryCommand = (raw, { confidence = 0 } = {}) => {
    const text = String(raw ?? '').replace(JARVIS_NAME, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return false;
    const answering = s.pending && Date.now() <= s.pending.until;
    const match = answering ? null : matchCommand(text);
    if (!answering && !match) return false;
    // The recognizer was unsure and this command would DO something: ask instead of acting on a guess.
    if (match && confidence && confidence < CALL_CONFIG.COMMAND_CONFIDENCE && !SAFE_COMMANDS.has(match.command.name)) {
      console.info(`[voice-cmd] unsure (${confidence.toFixed(2)}): asking before "${match.command.name}"`);
      api.confirm(SAY.didYouSay(text), () => api.handle(text));
      return true;
    }
    api.handle(text);
    return true;
  };

  /** Asks a yes/no question aloud; the next "haan" runs `run`, "nahi" cancels it. */
  api.confirm = (question, run) => {
    s.pending = { run, until: Date.now() + CONFIRM_MS };
    api.say(question);
  };

  api.stopListening = () => {
    s.wanted = false;
    s.pending = null;
    pauseRecognition();
    setListening(false);
  };

  api.handle = (raw) => {
    const text = raw.trim();
    if (!text) return;
    setTranscript(text);
    const norm = normalize(text);

    // An open yes/no question gets the first word.
    if (s.pending) {
      const pending = s.pending;
      s.pending = null;
      if (Date.now() <= pending.until) {
        if (isYes(norm)) {
          console.log('[voice-cmd] transcript:', JSON.stringify(text), '| confirmed');
          setLastCommand('Confirmed');
          onCommandRef.current?.('Confirmed');
          pending.run();
          return;
        }
        if (isNo(norm)) {
          console.log('[voice-cmd] transcript:', JSON.stringify(text), '| declined');
          setLastCommand('Cancelled');
          api.say(SAY.cancelled);
          return;
        }
      }
    }

    const match = matchCommand(text);
    console.log('[voice-cmd] transcript:', JSON.stringify(text), '| rule:', match ? match.command.name : 'none', match?.args ?? '');
    if (!match) {
      // Not a command. If it was meant for Jarvis, let Gemini answer; otherwise ignore it (TV, other people).
      const addressed = /(?:\bjarvis\b|जार्विस|जारविस|जार्वस)/i.test(text) || Date.now() - s.lastActive < CONVERSATION_MS;
      if (addressed && onUnmatchedRef.current) {
        const question = text.replace(JARVIS_NAME, ' ').replace(/\s+/g, ' ').trim();
        s.lastActive = Date.now();
        if (!question) {
          setLastCommand('Listening');
          api.say('जी?');
          return;
        }
        setLastCommand('Asking Jarvis AI');
        onCommandRef.current?.('Asking Jarvis AI');
        onUnmatchedRef.current(question);
        return;
      }
      setLastCommand('Command not recognized');
      return;
    }
    s.lastActive = Date.now();
    s.asyncTask = false;
    const label = match.command.action(
      {
        openUrl: api.openUrl,
        openApp: api.openApp,
        openDesktopApp: api.openDesktopApp,
        say: api.say,
        pc: api.pc,
        confirm: api.confirm,
        stopListening: api.stopListening,
      },
      match.args,
      match.text,
      text,
    );
    setLastCommand(label);
    onCommandRef.current?.(label);
    // One-line task readout: async actions (open / pc) finish it themselves, instant ones finish here.
    if (/^Confirm /i.test(label)) clearTask();
    else {
      setExecutingTask(friendlyTask(label));
      if (!s.asyncTask) taskDone();
    }
  };

  const start = useCallback(() => {
    if (!supported) {
      setError('Voice commands need Chrome or Edge (speech recognition).');
      return;
    }
    if (s.wanted) return;
    s.wanted = true;
    setError(null);
    setListening(true);
    startRecognition();
  }, [s, supported, startRecognition]);

  const stop = useCallback(() => api.stopListening(), [api]);
  const toggle = useCallback(() => (s.wanted ? api.stopListening() : start()), [s, api, start]);

  /** en-IN <-> hi-IN. Takes effect at once: the recognizer restarts with the new language. */
  const toggleLang = useCallback(() => {
    const next = s.lang === 'hi-IN' ? 'en-IN' : 'hi-IN';
    s.lang = next;
    setLang(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      // storage blocked: the choice lasts for this session
    }
    if (s.wanted && !s.speaking) {
      pauseRecognition();
      s.restartTimer = setTimeout(startRecognition, 200);
    }
  }, [s, pauseRecognition, startRecognition]);

  /** The fallback button: a real click, so the popup blocker allows it. */
  const openBlocked = useCallback(() => {
    if (!blocked) return;
    window.open(blocked.url, '_blank', 'noopener');
    setBlocked(null);
  }, [blocked]);

  // Unmount: stop recognition, timers and any reply in progress.
  useEffect(
    () => () => {
      s.wanted = false;
      clearTimeout(s.restartTimer);
      clearTimeout(s.speechTimer);
      clearTimeout(s.hardTimer);
      clearTimeout(s.appTimer);
      try {
        s.rec?.abort();
      } catch {
        // already stopped
      }
      s.rec = null;
      if (s.speaking) {
        s.speaking = false;
        cancelSpeech();
      }
    },
    [s],
  );

  return {
    supported,
    listening,
    transcript,
    lastCommand,
    error,
    blocked,
    lang,
    toggleLang,
    openBlocked,
    dismissBlocked: () => setBlocked(null),
    tryCommand: (raw) => api.tryCommand(raw),
    start,
    stop,
    toggle,
  };
}
