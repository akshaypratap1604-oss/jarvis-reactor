import { useEffect, useRef } from "react";
import { autoWake, getSettings } from "../store/settings";
import { matchesPhrase } from "../voice/phrases";
import { WAKE_CONFIG as W } from "../config/callConfig";
import { isJarvisSpeaking, isSelfEcho, msSinceJarvisSpoke } from "../voice/echo";
import { logVoice } from "../voice/diag";
import { disconnectNodes, sharedAudioContext } from "../lib/sharedAudio";

/** Jarvis's own voice may still be in the room: no wake from the mic now. */
const jarvisAudible = () => isJarvisSpeaking() || msSinceJarvisSpoke() < W.ECHO_GUARD_MS;

/**
 * The wake phrase comes from Personalization (store/settings.ts), read on every result so a saved
 * change applies at once. Matched loosely (voice/phrases.ts): "hey jarvis" also wakes on "hi jarvis",
 * "hay jervis", "हे जार्विस", "hey service"... With the default "hey <name>" phrase the greeting is
 * optional when the name opens the utterance, and "wake up <name>" works too.
 */
export function isWakePhrase(text) {
  const { wakeCommand, assistantName } = getSettings();
  const isDefault = wakeCommand === autoWake(assistantName);
  return matchesPhrase(text, wakeCommand, { optionalGreeting: isDefault, wakeUpName: isDefault ? assistantName : "" });
}

export function useWakeTrigger({ enabled, onWake }) {
  const cb = useRef(onWake);
  cb.current = onWake;

  useEffect(() => {
    if (!enabled) return;
    let stream, ctx, raf, rec, source, analyser;
    let stopped = false;
    let lastClap = 0, armed = true, lastWake = 0, clapCooldownUntil = 0;
    let recBlocked = false; // recognition refused until a user gesture

    const wake = (src, info = {}) => {
      const now = Date.now();
      if (now - lastWake < W.WAKE_REPEAT_MS) return;
      lastWake = now;
      logVoice({ kind: "wake", recognizer: src === "clap" ? "clap" : "chrome-wake", action: `wake-${src}`, ...info });
      cb.current(src);
    };

    // Armed automatically; if the browser wants a user gesture first (suspended AudioContext,
    // blocked recognition or mic prompt), the first click / key press arms it silently.
    const gestureEvents = ["pointerdown", "keydown"];
    const onGesture = () => {
      gestureEvents.forEach((ev) => window.removeEventListener(ev, onGesture, true));
      if (stopped) return;
      if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
      if (!stream) void openMic();
      if (rec && recBlocked) { recBlocked = false; try { rec.start(); } catch {} }
    };
    const needGesture = () => gestureEvents.forEach((ev) => window.addEventListener(ev, onGesture, true));

    const openMic = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          // Processed mic: Jarvis's own voice from the speakers is cancelled out, room noise reduced.
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (e) { console.warn("Mic permission denied", e); needGesture(); return; }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }

      // Shared app-wide context (lib/sharedAudio.js): a new one per wake froze the reactor for ~50 ms.
      ctx = sharedAudioContext();
      if (!ctx) return;
      if (ctx.state === "suspended") needGesture();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      let floor = 0.01;

      const loop = () => {
        analyser.getFloatTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
        floor = floor * 0.995 + peak * 0.005;
        const thr = Math.max(W.CLAP_MIN_PEAK, floor * W.CLAP_FLOOR_FACTOR);
        const now = performance.now();
        if (peak > thr && armed) {
          armed = false;
          if (now < clapCooldownUntil || jarvisAudible()) {
            lastClap = 0; // cooldown after a double clap, or Jarvis is talking: not a clap
          } else {
            const gap = now - lastClap;
            if (lastClap && gap >= W.CLAP_MIN_GAP_MS && gap <= W.CLAP_MAX_GAP_MS) {
              lastClap = 0;
              clapCooldownUntil = now + W.CLAP_COOLDOWN_MS;
              wake("clap", { reason: `double clap, gap ${Math.round(gap)} ms, peak ${peak.toFixed(2)} > ${thr.toFixed(2)}` });
            } else lastClap = now;
          }
        } else if (peak < thr * 0.5) {
          armed = true;
        }
        raf = requestAnimationFrame(loop);
      };
      loop();
    };
    void openMic();

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-IN";
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          // Only the finished transcript counts (a half-heard partial is not a wake phrase).
          if (!e.results[i].isFinal) continue;
          const alt = e.results[i][0];
          const text = alt.transcript;
          if (!isWakePhrase(text)) continue;
          if (jarvisAudible() || isSelfEcho(text)) {
            logVoice({ kind: "drop", recognizer: "chrome-wake", transcript: text, confidence: alt.confidence, language: rec.lang, action: "wake-ignored", reason: "Jarvis's own voice" });
            continue;
          }
          wake("voice", { transcript: text, confidence: alt.confidence, language: rec.lang, reason: "wake phrase in final transcript" });
        }
      };
      rec.onend = () => { if (!stopped && !recBlocked) { try { rec.start(); } catch {} } };
      rec.onerror = (e) => { if (e.error === "not-allowed") { recBlocked = true; needGesture(); } };
      try { rec.start(); } catch { recBlocked = true; needGesture(); }
    }

    return () => {
      stopped = true;
      gestureEvents.forEach((ev) => window.removeEventListener(ev, onGesture, true));
      cancelAnimationFrame(raf);
      // abort() (not stop()) frees the mic at once for the push-to-talk recognizer that follows a wake.
      try { rec && rec.abort(); } catch {}
      stream && stream.getTracks().forEach((t) => t.stop());
      disconnectNodes(source, analyser); // the shared context itself stays open
    };
  }, [enabled]);
}
