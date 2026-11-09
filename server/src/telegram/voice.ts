/**
 * Telegram voice notes -> the same Roman Hinglish a typed command would be. Deepgram writes Hindi in
 * Devanagari ("मम्मी को मैसेज कर दो"), but the command parser reads Roman text ("mummy ko message kar do"),
 * so Devanagari is rewritten letter-for-letter by the chat model (never translated).
 */
import type { ChatTurn } from '../ai/types.js';
import { TEXT_CHAT_MARK } from '../ai/language.js';

export interface TranscriberDeps {
  stt: (audio: Buffer, mime: string) => Promise<string>;
  chat: (turns: ChatTurn[]) => Promise<{ text: string }>;
}

const DEVANAGARI = /[ऀ-ॿ]/;

export function romanPrompt(heard: string): string {
  return (
    `${TEXT_CHAT_MARK} hai.] Neeche ki line ko sirf Roman letters (Hinglish) me dobara likho. Translate mat karo, ` +
    'matlab aur shabd wahi rakho. English shabd (WhatsApp, message, screenshot, volume, YouTube, Spotify, light, fan, ' +
    'open, close, play, send, chrome) English spelling me likho. Rishton ke naam aise: mummy, papa, bhai, didi, nani. ' +
    'Sirf wahi ek line likho, koi quote, note ya explanation nahi.\n' +
    heard
  );
}

/** Commas and the Hindi full stop would trip the command patterns; a trailing full stop too. */
export function tidy(text: string): string {
  return text
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/[,।]/g, ' ')
    .replace(/[.!?]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createTranscriber(deps: TranscriberDeps): (audio: Buffer, mime: string) => Promise<string> {
  return async (audio, mime) => {
    const heard = (await deps.stt(audio, mime)).trim();
    if (!DEVANAGARI.test(heard)) return tidy(heard);
    try {
      const roman = (await deps.chat([{ role: 'user', content: romanPrompt(heard) }])).text.split('\n')[0]!.trim();
      // A model that answered instead of rewriting (or kept Devanagari) is ignored.
      if (roman && !DEVANAGARI.test(roman) && roman.length < heard.length * 3 + 20) return tidy(roman);
    } catch {
      /* fall back to what Deepgram heard */
    }
    return tidy(heard);
  };
}
