import { useEffect, useRef } from "react";
import { disconnectNodes, sharedAudioContext } from "../lib/sharedAudio";

// Three quick claps while Jarvis is ON turn him OFF (ends the call). Runs only during a call, on its
// own mic stream with echo cancellation, so Jarvis's own voice is not heard as a clap. The threshold
// follows the room noise (and rises while someone talks) so normal speech does not count.
export const CLAP_COUNT = 3;
const MIN_GAP_MS = 110; // faster than this is one clap's echo, not a second clap
const MAX_GAP_MS = 800; // slower than this starts a new sequence

export function useClapOff({ enabled, onOff }) {
  const cb = useRef(onOff);
  cb.current = onOff;

  useEffect(() => {
    if (!enabled) return undefined;
    let stream, ctx, raf, source, analyser, stopped = false;
    let floor = 0.02, armed = true, last = 0, count = 0;

    const open = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
        });
      } catch { return; }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      ctx = sharedAudioContext(); // shared (lib/sharedAudio.js): no ~50 ms freeze per call
      if (!ctx) return;
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      const buf = new Float32Array(analyser.fftSize);

      const loop = () => {
        analyser.getFloatTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
        floor = floor * 0.99 + peak * 0.01;
        const thr = Math.max(0.3, floor * 10);
        const now = performance.now();
        if (peak > thr && armed) {
          armed = false;
          const gap = now - last;
          if (gap > MIN_GAP_MS && gap < MAX_GAP_MS) count += 1;
          else count = 1;
          last = now;
          if (count >= CLAP_COUNT) { count = 0; cb.current?.(); }
        } else if (peak < thr * 0.5) {
          armed = true;
        }
        raf = requestAnimationFrame(loop);
      };
      loop();
    };
    void open();

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream && stream.getTracks().forEach((t) => t.stop());
      disconnectNodes(source, analyser); // the shared context stays open
    };
  }, [enabled]);
}