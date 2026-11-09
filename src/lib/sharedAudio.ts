/**
 * ONE AudioContext for the whole app.
 *
 * Creating an AudioContext blocks the main thread for ~40-60 ms on this laptop, and every live context runs its
 * own real-time audio thread. Measured on 2026-11-09: each wake -> call -> standby cycle created 3-4 new contexts
 * (wake trigger, call meter, reactor analyser, clap-off), i.e. 150-250 ms of frozen reactor animation exactly
 * when Jarvis wakes up. Now every analyser / source attaches to this one context and, when done, disconnects
 * its OWN nodes. Nobody closes the shared context.
 *
 * Whisper's 16 kHz recorder (voice/whisperRecognition.js) keeps its own context: it needs that sample rate.
 */
let shared: AudioContext | null = null;

/** The app's AudioContext (created on first use). Resumes it when the browser had suspended it. */
export function sharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!shared || shared.state === 'closed') {
    const C = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return null;
    shared = new C({ latencyHint: 'interactive' });
  }
  if (shared.state === 'suspended') shared.resume().catch(() => {});
  return shared;
}

/** Disconnects audio nodes, ignoring "already disconnected" and empty slots. */
export function disconnectNodes(...nodes: Array<AudioNode | null | undefined>): void {
  for (const n of nodes) {
    if (!n) continue;
    try {
      n.disconnect();
    } catch {
      /* already disconnected */
    }
  }
}
