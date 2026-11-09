/**
 * "Did I really understand that?" for a voice turn that is about to go to the AI. Instead of letting Gemini
 * guess at a garbled sentence, Jarvis asks again when:
 *  - the recognizer's confidence is low (< CALL_CONFIG.UNCLEAR_CONFIDENCE, 0.6), or
 *  - it is only 1-2 words that are filler / noise ("the", "uh", "हम्म"), or
 *  - it is 1-2 words heard with middling confidence, unless it is a common short phrase ("thank you", "kaise ho").
 * Confidence 0 means the recognizer gave none (never blocks on its own).
 */
import { CALL_CONFIG, STT_CONFIG } from '../config/callConfig';
import { normalizePhrase } from './phrases';

const FILLER = new Set([
  'the', 'a', 'an', 'and', 'so', 'uh', 'um', 'umm', 'hmm', 'hm', 'mm', 'ah', 'oh', 'eh', 'huh', 'is', 'it', 'to', 'of', 'in', 'on',
  'i', 'you', 'he', 'she', 'that', 'this', 'what', 'but', 'or', 'ki', 'ka', 'ke', 'ko', 'hai', 'hain', 'to', 'aur', 'bhi', 'ye', 'wo',
  'है', 'हैं', 'तो', 'और', 'की', 'का', 'के', 'को', 'भी', 'ये', 'वो', 'हम्म', 'हूँ', 'आ', 'ओ', 'अ', 'उम्म', 'अच्छा',
]);

/** Short things people really say to Jarvis: passed on even with middling confidence. */
const SHORT_OK = new Set(
  [
    'hello', 'hi', 'hey', 'thanks', 'thank you', 'shukriya', 'dhanyavad', 'ok', 'okay', 'theek hai', 'thik hai', 'haan', 'han', 'ha', 'nahi',
    'na', 'yes', 'no', 'kaise ho', 'good morning', 'good night', 'kya haal', 'kya hua', 'stop', 'ruko', 'continue', 'aage', 'phir se',
    'हाँ', 'हां', 'नहीं', 'ठीक है', 'धन्यवाद', 'शुक्रिया', 'कैसे हो', 'क्या हाल', 'रुको', 'हेलो', 'हाय', 'ओके', 'क्या हुआ', 'फिर से',
  ].map(normalizePhrase),
);

export function unclearReason(text: string, confidence = 0): string | null {
  const norm = normalizePhrase(text);
  const words = norm.split(' ').filter(Boolean);
  if (!words.length) return 'empty';
  if (confidence > 0 && confidence < CALL_CONFIG.UNCLEAR_CONFIDENCE) return `low confidence ${confidence.toFixed(2)}`;
  if (words.length > STT_CONFIG.SHORT_WORDS) return null;
  if (SHORT_OK.has(norm)) return null;
  if (words.every((w) => FILLER.has(w) || w.length < 2)) return 'only filler words';
  if (confidence > 0 && confidence < STT_CONFIG.SHORT_MIN_CONFIDENCE) return `short + confidence ${confidence.toFixed(2)}`;
  return null;
}

export const isUnclear = (text: string, confidence = 0) => unclearReason(text, confidence) !== null;
