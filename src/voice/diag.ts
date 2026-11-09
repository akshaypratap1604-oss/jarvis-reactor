/**
 * Voice diagnostics: one console line per heard turn / wake, so wrong answers can be traced to what the
 * recognizer actually heard. Open DevTools -> Console and filter on "[jarvis-voice]".
 * The last 100 entries are also kept in window.__jarvisVoice (copy(window.__jarvisVoice) to share them).
 * Transcripts stay in this browser; nothing here is sent anywhere. No keys are ever part of an entry.
 */
import { isJarvisSpeaking, msSinceJarvisSpoke } from './echo';

export type VoiceTurn = {
  kind: 'turn' | 'wake' | 'drop';
  recognizer: 'whisper' | 'deepgram' | 'chrome' | 'chrome-wake' | 'clap';
  transcript?: string;
  confidence?: number | null;
  language?: string | null;
  /** what happened: sent | command | unclear | echo | ignored-speaking | wake-voice | wake-clap ... */
  action: string;
  reason?: string;
  ms?: number; // recognizer latency (Whisper round trip)
  device?: string;
};

type Entry = VoiceTurn & { at: string; jarvisSpeaking: boolean; msSinceJarvisSpoke: number | null };

const MAX = 100;

export function logVoice(turn: VoiceTurn): void {
  const since = msSinceJarvisSpoke();
  const entry: Entry = {
    ...turn,
    at: new Date().toISOString(),
    jarvisSpeaking: isJarvisSpeaking(),
    msSinceJarvisSpoke: Number.isFinite(since) ? since : null,
  };
  if (typeof window !== 'undefined') {
    const w = window as unknown as { __jarvisVoice?: Entry[] };
    w.__jarvisVoice = [...(w.__jarvisVoice ?? []), entry].slice(-MAX);
  }
  const conf = typeof turn.confidence === 'number' && turn.confidence > 0 ? turn.confidence.toFixed(2) : 'n/a';
  const echo = entry.jarvisSpeaking ? 'JARVIS SPEAKING' : entry.msSinceJarvisSpoke !== null ? `jarvis quiet ${entry.msSinceJarvisSpoke} ms` : 'jarvis quiet';
  console.info(
    `[jarvis-voice] ${turn.kind}/${turn.action} via ${turn.recognizer} | conf ${conf} | lang ${turn.language ?? '?'} | ${echo}` +
      `${turn.ms !== undefined ? ` | ${turn.ms} ms` : ''}${turn.device ? ` (${turn.device})` : ''}${turn.reason ? ` | ${turn.reason}` : ''}` +
      `${turn.transcript !== undefined ? ` | "${turn.transcript}"` : ''}`,
  );
}
