/**
 * Cheap, deterministic helpers shared by every chat provider: which language the answer must be in,
 * whether a message is plain small talk (the local "fast lane"), and the current date line.
 */
import type { ChatTurn } from './types.js';
import { LANGUAGE_HINT, currentDateLine } from './persona.js';

export { currentDateLine };

/**
 * Words that only a Hinglish (Hindi in Roman letters) sentence contains. Deliberately limited to words
 * that are not English, so "What is the capital of France?" is never mistaken for Hinglish.
 */
const HINGLISH =
  /\b(kya|kaise|kaisa|kaisi|kaun|kab|kahan|kyun|kyu|kisne|kisko|kiska|kiski|hai|hain|tha|thi|hoga|hogi|mujhe|mera|meri|mere|tum|tumhe|aap|aapka|aapki|batao|bata|bolo|sunao|karo|kholo|khol|chalao|chala|dikhao|samjhao|nahi|nahin|haan|abhi|bahut|thoda|ek|ke|ki|ko|mein|baare|liye|wala|wali|kitna|kitni|kitne|hota|hoti|hote|banaya|banwaya|matlab|accha|achha|theek|shukriya|namaste|kar|karna|karun|kardo|bhej|bhejo|bhejna|usko|isko|unko|itna|bas|raha|rahi|rahe|chahiye|aaunga|jaldi|yaar|bhai|kuch|woh|lagao|dena|lena|chalu|band karo|kar do|ka|kal|subah|baje|raat|shaam|dopahar|parso|aaj|laga|lagana|yaad|dilana)\b/i;
const DEVANAGARI = /[ऀ-ॿ]/;

/** The language the answer must be in: Hindi (Devanagari) for Hindi / Hinglish questions, English otherwise. */
export function replyLanguage(userText: string): 'hi' | 'en' {
  return DEVANAGARI.test(userText) || HINGLISH.test(userText) ? 'hi' : 'en';
}

const HINT = LANGUAGE_HINT; // text lives in persona.ts

/**
 * Copy of the turns with a one-line language reminder on the LAST user turn (models obey the end of the
 * prompt best). Only sent to the model, never saved to the history.
 */
/** Messages that start with this carry their own language instructions (Telegram text chat), so no hint is appended. */
export const TEXT_CHAT_MARK = '[Ye Telegram text chat';

export function withLanguageHint(turns: ChatTurn[], { short = false }: { short?: boolean } = {}): ChatTurn[] {
  const last = turns.map((t) => t.role).lastIndexOf('user');
  if (last < 0) return turns;
  if (turns[last]!.content.startsWith(TEXT_CHAT_MARK)) return turns; // Telegram text chat: it carries its own language rule
  const hint = (short ? HINT.short : HINT.normal)[replyLanguage(turns[last].content)];
  return turns.map((t, i) => (i === last ? { ...t, content: `${t.content}${hint}` } : t));
}

/** Greetings, thanks, "kaise ho": nothing to look up, so the local model may answer it at once. */
const SMALL_TALK = [
  'hi', 'hii', 'hello', 'hey', 'hlo', 'namaste', 'namaskar', 'good morning', 'good afternoon', 'good evening', 'good night',
  'thanks', 'thank you', 'thankyou', 'thanks a lot', 'shukriya', 'dhanyavaad', 'dhanyavad', 'ok', 'okay', 'theek hai', 'thik hai',
  'accha', 'achha', 'nice', 'great', 'awesome', 'cool', 'wow', 'bye', 'goodbye', 'good bye', 'see you',
  'kaise ho', 'kaise ho aap', 'aap kaise ho', 'tum kaise ho', 'kya haal hai', 'kya haal chaal hai', 'how are you', 'how are you doing',
  'whats up', 'what is up', 'very good', 'well done', 'badhiya', 'bahut badhiya', 'mast',
  'नमस्ते', 'नमस्कार', 'हेलो', 'हैलो', 'धन्यवाद', 'शुक्रिया', 'ठीक है', 'अच्छा', 'बढ़िया', 'कैसे हो', 'आप कैसे हो', 'आप कैसे हैं', 'क्या हाल है', 'बाय',
].sort((a, b) => b.length - a.length);
const SMALL_TALK_FILLER = new Set(['jarvis', 'sir', 'bhai', 'yaar', 'ji', 'dost', 'buddy', 'aur', 'and', 'so', 'जार्विस', 'सर', 'जी']);

export function isSmallTalk(message: string): boolean {
  const words = message
    .toLowerCase()
    .replace(/[.,!?;:'"()।-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !SMALL_TALK_FILLER.has(w));
  if (!words.length || words.length > 8) return false;
  let rest = ` ${words.join(' ')} `;
  for (let changed = true; changed; ) {
    changed = false;
    for (const phrase of SMALL_TALK) {
      if (rest.includes(` ${phrase} `)) {
        rest = rest.replace(` ${phrase} `, ' ');
        changed = true;
      }
    }
  }
  return rest.trim() === '';
}

