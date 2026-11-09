/**
 * Voice gate: is this transcript really the user talking TO Jarvis? Every voice turn passes through here
 * before anything can answer it. A turn that fails is ignored SILENTLY: no reply, no "सुन नहीं पाया",
 * the call simply keeps listening.
 *
 * A turn passes when:
 *   (a) it has at least MIN_WORDS real words, or it is a known command ("fan on", "stop", "bye jarvis"),
 *       or it is a short answer (haan / nahi / ok) to a question Jarvis just asked;
 *   (b) it is not Jarvis's own line coming back through the speakers (echo.ts, fuzzy word overlap);
 *   (c) Jarvis is not talking, and stopped at least SPEAKING_GUARD_MS ago;
 *   (d) the recognizer, when it gives a confidence at all, is not near-certain it was noise;
 *   (e) in "Reply only when addressed" mode: the turn says "Jarvis", or it is a follow-up within
 *       FOLLOW_UP_MS of Jarvis speaking in a call.
 *   (f) in "Smart" mode: the turn says "Jarvis", or is a known command ("open youtube", "fan on"), or comes
 *       while a conversation is going on (within CONVERSATION_MS of Jarvis speaking or of the call starting).
 *       Room talk and TV after a quiet half minute are ignored: in 'always' mode 98 of 1500 replies
 *       (router-log 2026-11-03..08) were "समझ नहीं आया" answers to people talking near the mic.
 *
 * The "मैं सही से सुन नहीं पाया" line is rationed too (unclearAllowed): only for a 3+ word turn that
 * still made no sense, and never twice within UNCLEAR_GAP_MS.
 */
import { isJarvisSpeaking, isSelfEcho, msSinceJarvisAsked, msSinceJarvisSpoke } from './echo';

export const GATE_CONFIG = {
  MIN_WORDS: 2, // a real request has at least this many real words (or is a known command)
  SPEAKING_GUARD_MS: 600, // after Jarvis stops talking, his voice may still be in the room
  NOISE_CONFIDENCE: 0.5, // a recognizer confidence (when given) below this = noise, not speech
  SURE_CONFIDENCE: 0.85, // at or above this a 1-word turn or a plain greeting still counts as a request
  ANSWER_WINDOW_MS: 20_000, // "haan" / "ok" count as an answer this long after Jarvis asked something
  FOLLOW_UP_MS: 8000, // addressed mode: a follow-up without "Jarvis" is fine this long after he spoke
  CONVERSATION_MS: 30_000, // smart mode: without the name a turn counts this long after Jarvis spoke / the call began
  UNCLEAR_GAP_MS: 20_000, // "सुन नहीं पाया" at most once in this long
  UNCLEAR_MIN_WORDS: 3, // ...and only for a turn this long (shorter ones are just ignored)
};

/** Sounds, fillers and one-word noises that are never a request on their own. */
const FILLER = new Set([
  'hmm', 'hm', 'hmmm', 'mm', 'mmm', 'uh', 'um', 'umm', 'uhh', 'ah', 'aah', 'oh', 'ooh', 'eh', 'huh', 'ha', 'haa', 'han', 'haan', 'ji',
  'ok', 'okay', 'okk', 'achha', 'accha', 'acha', 'theek', 'thik', 'hai', 'yes', 'yeah', 'yep', 'no', 'nahi', 'na', 'so', 'and', 'the', 'a',
  'right', 'hello', 'hey', 'hi', 'jarvis', 'bas', 'arey', 'are', 'arre', 'yaar', 'bhai', 'to', 'toh', 'wo', 'ye', 'is', 'it', 'what',
  'हम्म', 'हम', 'हाँ', 'हां', 'जी', 'ओके', 'अच्छा', 'ठीक', 'है', 'नहीं', 'ना', 'अरे', 'हेलो', 'जार्विस', 'आ', 'ओ', 'उह', 'बस', 'तो', 'वो', 'ये',
]);
/** Greetings: filler as a bare word from a noisy mic, but a real turn when the recognizer is sure. */
const GREETINGS = new Set(['hello', 'hi', 'hey', 'namaste', 'namaskar', 'hallo', 'हैलो', 'हेलो', 'हेल्लो', 'हाय', 'नमस्ते']);
/** Short answers that are real when Jarvis just asked a question. */
const ANSWERS = new Set(['haan', 'han', 'ha', 'ji', 'yes', 'yeah', 'ok', 'okay', 'nahi', 'na', 'no', 'theek', 'thik', 'हाँ', 'हां', 'जी', 'नहीं', 'ना', 'ठीक', 'ओके', 'on', 'off']);

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

export type GateInput = {
  text: string;
  /** 0 / undefined = the recognizer gave none (unknown, never counted as low). */
  confidence?: number;
  /** A known command matched it ("fan on", "stop", "bye jarvis", a contact call...). */
  knownCommand?: boolean;
  /** Call mode is on (the follow-up window applies). */
  inCall?: boolean;
  mode?: 'always' | 'addressed' | 'smart';
  assistantName?: string;
};

let conversationAt = 0;
/** Smart mode: a call started or Jarvis was woken, so the conversation window (re)opens now. */
export function noteConversation(now = Date.now()): void {
  conversationAt = now;
}

export type GateResult = { pass: boolean; reason: string; realWords: number };

export function gateTurn(input: GateInput): GateResult {
  const ws = words(input.text);
  const real = ws.filter((w) => !FILLER.has(w) && w.length > 1);
  const result = (pass: boolean, reason: string): GateResult => ({ pass, reason, realWords: real.length });
  if (!ws.length) return result(false, 'empty');
  // (c) Jarvis is talking, or just stopped: whatever the mic heard is most likely him.
  if (isJarvisSpeaking()) return result(false, 'Jarvis was speaking');
  const since = msSinceJarvisSpoke();
  if (since < GATE_CONFIG.SPEAKING_GUARD_MS) return result(false, `Jarvis stopped only ${since} ms ago`);
  // (b) His own words coming back through the speakers.
  if (isSelfEcho(input.text)) return result(false, 'echo of what Jarvis just said');
  // (d) The recognizer itself says it was noise (only when it gives a confidence at all).
  const c = input.confidence;
  if (typeof c === 'number' && c > 0 && c < GATE_CONFIG.NOISE_CONFIDENCE && !input.knownCommand) return result(false, `noise (confidence ${c.toFixed(2)})`);
  // (e) Addressed mode: "Jarvis ..." or a follow-up right after he spoke in a call.
  if (input.mode === 'addressed' || input.mode === 'smart') {
    const name = (input.assistantName || 'jarvis').toLowerCase();
    const named = ws.some((w) => w === name || w === 'jarvis' || w === 'जार्विस' || w.startsWith(name.slice(0, 5)));
    if (input.mode === 'addressed') {
      const followUp = Boolean(input.inCall) && since < GATE_CONFIG.FOLLOW_UP_MS;
      if (!named && !followUp) return result(false, 'not addressed to Jarvis');
    } else {
      // (f) Smart: commands always count; other talk only with the name or while a conversation is on.
      const talking = Math.min(since, Date.now() - conversationAt) < GATE_CONFIG.CONVERSATION_MS;
      if (!named && !input.knownCommand && !talking) return result(false, 'side talk (no "Jarvis", no conversation going on)');
    }
  }
  // (a) A known command always counts ("stop", "fan on").
  if (input.knownCommand) return result(true, 'known command');
  // A short answer to a question Jarvis just asked ("haan", "nahi", "on").
  const answered = msSinceJarvisAsked() < GATE_CONFIG.ANSWER_WINDOW_MS;
  if (answered && ws.length <= 3 && ws.some((w) => ANSWERS.has(w))) return result(true, 'answer to Jarvis\'s question');
  // The recognizer is sure it heard speech (Chrome gives 1.00 for clear speech): a short turn is a real one
  // ("kaisa hai?", "hello"), not noise. Without a confidence the strict word rule below still applies.
  if (typeof c === 'number' && c >= GATE_CONFIG.SURE_CONFIDENCE && (real.length >= 1 || ws.some((w) => GREETINGS.has(w)))) {
    return result(true, 'short turn, recognizer sure');
  }
  if (real.length < GATE_CONFIG.MIN_WORDS) return result(false, real.length ? `only ${real.length} real word` : 'only filler words');
  return result(true, `${real.length} real words`);
}

// ---- "मैं सही से सुन नहीं पाया": rationed ----------------------------------------------------------------

/** Any of Jarvis's "I did not hear / understand you" lines, from the app or from the model. */
export const UNCLEAR_RE = /सुन नहीं पाया|समझ नहीं पाया|सुन नहीं सका|समझ नहीं सका|समझ नहीं आया|समझ नहीं पा रह[ाी]|ठीक से समझ नहीं|say that again|didn.?t catch|could you repeat|did not catch|didn.?t understand/i;

let lastUnclearAt = 0;

/** May Jarvis say an "I did not hear you" line now? (never twice within UNCLEAR_GAP_MS) */
export function unclearAllowed(now = Date.now()): boolean {
  return now - lastUnclearAt >= GATE_CONFIG.UNCLEAR_GAP_MS;
}

export function noteUnclear(now = Date.now()): void {
  lastUnclearAt = now;
}

/** For tests. */
export function resetGate(): void {
  lastUnclearAt = 0;
  conversationAt = 0;
}

/**
 * Should the app itself ask "सुन नहीं पाया" for this turn (instead of sending it to the AI)?
 * Only for a 3+ word turn the recognizer was really unsure of (a real, low confidence), and not if said lately.
 */
export function wantsUnclearLine(text: string, confidence?: number): boolean {
  const n = words(text).length;
  if (n < GATE_CONFIG.UNCLEAR_MIN_WORDS) return false;
  if (!(typeof confidence === 'number' && confidence > 0 && confidence < 0.6)) return false;
  return unclearAllowed();
}
