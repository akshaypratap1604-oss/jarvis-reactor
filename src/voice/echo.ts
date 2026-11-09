/**
 * Self-hearing guard: Jarvis must never answer (or wake on) his own voice coming back through the mic.
 *
 * - speech.ts calls noteSpoken() for every line Jarvis says;
 * - isJarvisSpeaking() / msSinceJarvisSpoke() tell the listeners whether his voice may still be in the room;
 * - isSelfEcho(transcript) is true when most words of what the mic heard are words Jarvis just said.
 *   Devanagari is romanized first, so "जी सर, अभी" spoken and "ji sir abhi" heard still match.
 */
import { useJarvisStore } from '../store/jarvis';
import { romanize } from './contactMatch';

const RECENT_MS = 60_000; // lines kept this long (a long reply)
const ECHO_WINDOW_MS = 12_000; // a line can come back as echo this long after he stopped (room + recognizer delay)
const MAX_LINES = 12;

let spoken: { words: Set<string>; at: number }[] = [];
let lastSpeechEnd = 0;
let wasTalking = false;
let lastAskAt = 0; // Jarvis's last line that was a question ("पंखा चालू करूँ या बंद?")

/** One letter added, dropped or changed (speech recognition garbles echoes a little). */
function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 3 || b.length < 3 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const tokens = (text: string) =>
  romanize(text.toLowerCase())
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    // Sound key: long vowels folded, repeats collapsed, inner vowels dropped ("abhee" ~ "abhi", "sar" ~ "sir",
    // "hoon" ~ "hun"), so a Hindi line spoken in Devanagari matches the same words heard in Latin letters.
    // Aspirates folded too ("ठीक" thik ~ "तिख" tikh), so a garbled echo still matches.
    .map((w) => w.replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/([bcdgjkpstz])h/g, '$1').replace(/h/g, '').replace(/(.)\1+/g, '$1').replace(/(?<=.)[aeiou]/g, '').replace(/(.)\1+/g, '$1'))
    .filter((w) => w.length > 0);

/** Remember a line Jarvis is about to say. */
export function noteSpoken(text: string): void {
  const words = new Set(tokens(text));
  if (!words.size) return;
  const now = Date.now();
  spoken = [...spoken.filter((l) => now - l.at < RECENT_MS), { words, at: now }].slice(-MAX_LINES);
  if (/[?？]\s*$/.test(text.trim())) lastAskAt = now;
}

/** ms since Jarvis last asked a question (Infinity if never): a short "haan" may answer it. */
export function msSinceJarvisAsked(): number {
  return lastAskAt ? Date.now() - lastAskAt : Infinity;
}

useJarvisStore.subscribe((s) => {
  const talking = Boolean(s.speakingSources.tts);
  if (wasTalking && !talking) lastSpeechEnd = Date.now();
  wasTalking = talking;
});

export const isJarvisSpeaking = (): boolean => Boolean(useJarvisStore.getState().speakingSources.tts);

/** ms since Jarvis last stopped talking (Infinity if he never spoke). 0 while he is talking. */
export function msSinceJarvisSpoke(): number {
  if (isJarvisSpeaking()) return 0;
  return lastSpeechEnd ? Date.now() - lastSpeechEnd : Infinity;
}

/**
 * True when `transcript` is Jarvis's own recent words coming back:
 * - 3+ words, within 12 s after he stopped: at least 85% of them (one letter off still counts) were in a line of his reply (a real reply that repeats a few
 *   of his words, "haan YouTube pe gaana chalao", stays well below that);
 * - 1-2 words: all of them his, and heard while he talks or within 1.5 s after (so a short answer like
 *   "Rahul Sharma" to "Rahul Sharma ya Rahul Verma?" a moment later is NOT dropped).
 */
export function isSelfEcho(transcript: string): boolean {
  const heard = tokens(transcript);
  if (!heard.length) return false;
  // Echo is only possible while he talks or shortly after; the lines are those queued for that reply
  // (a long reply queues its sentences well before the last one is heard, hence RECENT_MS).
  if (msSinceJarvisSpoke() > ECHO_WINDOW_MS) return false;
  const now = Date.now();
  const recent = spoken.filter((l) => now - l.at < RECENT_MS + ECHO_WINDOW_MS);
  if (!recent.length) return false;
  const said = new Set<string>();
  recent.forEach((l) => l.words.forEach((w) => said.add(w)));
  const saidList = [...said];
  const hits = heard.filter((w) => said.has(w) || saidList.some((x) => near(w, x))).length;
  if (heard.length <= 2) return hits === heard.length && msSinceJarvisSpoke() < 1500;
  return hits / heard.length >= 0.85;
}

/** For tests. */
export function resetEcho(): void {
  spoken = [];
  lastSpeechEnd = 0;
  lastAskAt = 0;
}
