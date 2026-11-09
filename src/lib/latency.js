/**
 * Voice latency log. One console line per spoken reply (console.time style, timestamps only, never content):
 *   wait     last words heard -> utterance sent (the end-of-speech wait, CALL_CONFIG.END_SILENCE_MS)
 *   ai       utterance sent   -> first AI chunk (/api/chat first token)
 *   split    first AI chunk   -> first sentence handed to the voice
 *   voice    first sentence   -> first sound of the answer (TTS start), and which voice spoke
 *   ack      a short "ji" filler started this long after the last words (only when the AI was slow)
 *   total    last words heard -> first sound of the answer; target is under 1500 ms
 */
const TARGET_MS = 1500;
let tEnd = 0;
let tSent = 0;
let tChunk = 0;
let tSentence = 0;
let tAck = 0;

function clear() {
  tEnd = 0;
  tSent = 0;
  tChunk = 0;
  tSentence = 0;
  tAck = 0;
}

/** The user stopped speaking (or pressed send). `at` = performance.now() of the last words heard. */
export function markSpeechEnd(at = performance.now()) {
  clear();
  tEnd = at;
}

/** The utterance left the recognizer for the AI. */
export function markSent() {
  if (tEnd && !tSent) tSent = performance.now();
}

/** Typed messages have no "end of speech": measure from the send instead (only if not already marked). */
export function beginIfIdle() {
  if (!tEnd) markSpeechEnd();
}

export function markFirstChunk() {
  if (tEnd && !tChunk) tChunk = performance.now();
}

/** The first sentence of the reply was handed to the voice. */
export function markFirstSentence() {
  if (tEnd && !tSentence) tSentence = performance.now();
}

/** Called when audio starts. `filler` = the short "ji" line, not the answer itself. */
export function markFirstSpoken(voice = '', filler = false) {
  if (!tEnd) return;
  const now = performance.now();
  if (filler) {
    if (!tAck) tAck = now;
    return;
  }
  const r = (a, b) => Math.round(a - b);
  const sent = tSent || tEnd;
  const chunk = tChunk || now;
  const sentence = tSentence || chunk;
  const total = r(now, tEnd);
  const first = tAck ? r(tAck, tEnd) : total; // what the user hears first
  const line =
    `[jarvis-latency] wait ${r(sent, tEnd)} | ai ${r(chunk, sent)} | split ${r(sentence, chunk)} | ` +
    `voice ${r(now, sentence)}${voice ? ` (${voice})` : ''}${tAck ? ` | ack at ${r(tAck, tEnd)}` : ''} | total ${total} ms`;
  (first <= TARGET_MS ? console.info : console.warn)(`${line}${first <= TARGET_MS ? '' : ` (first sound over ${TARGET_MS} ms)`}`);
  report({ wait: r(sent, tEnd), ai: r(chunk, sent), split: r(sentence, chunk), voice: r(now, sentence), ack: tAck ? r(tAck, tEnd) : undefined, total, kind: voice.replace(/[^\w .:()+-]/g, '').slice(0, 60) });
  clear();
}

/** Sends the timings to the server log (POST /api/latency). Numbers and the voice kind only. */
function report(timings) {
  try {
    const body = JSON.stringify(timings, (_k, v) => (typeof v === 'number' ? Math.max(0, Math.min(120000, v)) : v));
    const blob = new Blob([body], { type: 'application/json' });
    if (!navigator.sendBeacon?.('/api/latency', blob)) void fetch('/api/latency', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
  } catch {
    // logging must never disturb the voice
  }
}

/** A reply that never got spoken (voice off, error, aborted): drop the measurement. */
export function resetLatency() {
  clear();
}
