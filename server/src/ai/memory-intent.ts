/**
 * Spoken memory commands ("yaad rakh ...", "bhool jao ...", "tumhe mere baare me kya yaad hai").
 * Only an explicit "remember" request saves anything, and sensitive facts are never saved.
 */
export type MemoryCommand =
  | { kind: 'remember'; fact: string }
  | { kind: 'forget'; target: string }
  | { kind: 'forget_all' }
  | { kind: 'recall' };

const REMEMBER_LEAD = /^(?:jarvis[, ]+)?(?:yaad rakh(?:na|o|iye)?|yad rakh(?:na|o)?|remember(?: that)?|please remember|याद रख(?:ना|ो|िए)?)[\s,:-]+(.{3,})$/i;
const REMEMBER_TAIL = /^(.{3,}?)[\s,]+(?:yaad rakh(?:na|o|iyo|iye)?|yaad kar lo|याद रखना|याद रखो)$/i;
const FORGET_ALL = /\b(forget everything|clear (?:my |all )?memory|(?:sab|saari|sabhi|poori) (?:yaaddasht|memory|yaadein|yaadon) (?:bhool|delete|hata|saaf))\b|(सब(?: कुछ)? भूल जाओ|सारी याद(?:ें|ों)? (?:हटा|मिटा))/i;
const FORGET_LEAD = /^(?:jarvis[, ]+)?(?:bhool ja(?:o|na)?|bhul ja(?:o|na)?|forget(?: that| about)?|yaad mat rakh(?:o|na)?|हटा दो|भूल जाओ)[\s,:-]+(.{2,})$/i;
const RECALL = /\b(mere (?:baare|bare) (?:mein|me)[^?]*(?:yaad|pata|jaante|jante)|kya (?:kya )?yaad hai|what do you (?:know|remember) about me|what (?:have|did) you remember)\b|(मेरे बारे में.*(?:याद|पता)|क्या क्या याद है)/i;

export function parseMemoryCommand(message: string): MemoryCommand | null {
  const text = message.trim().replace(/[.!?।]+$/u, '').trim();
  if (text.length < 4 || text.length > 400) return null;
  if (FORGET_ALL.test(text)) return { kind: 'forget_all' };
  const forget = FORGET_LEAD.exec(text);
  if (forget) return { kind: 'forget', target: forget[1]!.trim() };
  const remember = REMEMBER_LEAD.exec(text) ?? REMEMBER_TAIL.exec(text);
  if (remember) return { kind: 'remember', fact: remember[1]!.trim() };
  if (RECALL.test(text)) return { kind: 'recall' };
  return null;
}

// Never stored, even when asked: secrets and the sensitive categories.
const SENSITIVE = new RegExp(
  [
    'password|passcode|\\bpin\\b|\\botp\\b|cvv|api[ _-]?key|secret|token',
    'card number|credit card|debit card|bank account|account number|\\bifsc\\b|aadhaar|aadhar|\\bpan card\\b|passport|\\bssn\\b',
    'salary|income|loan|debt|\\bcibil\\b',
    'diagnos|disease|cancer|diabetes|depress|anxiety|therapy|medicine|medication|\\bhiv\\b|pregnan',
    'religion|caste|sexual|\\bgay\\b|\\blesbian\\b|political party|vote for',
    'suicide|self[- ]?harm|abuse|arrested|\\bjail\\b|criminal',
    '\\b\\d{12,19}\\b',
    'पासवर्ड|ओटीपी|आधार|पैन कार्ड|बैंक खाता|सैलरी|बीमारी|दवाई|दवा|धर्म|जाति',
  ].join('|'),
  'i',
);

export const isSensitiveFact = (fact: string): boolean => SENSITIVE.test(fact);

/** Hindi (Devanagari) for Hindi / Hinglish messages, English otherwise. */
export function memoryReplyIsHindi(message: string): boolean {
  return /[ऀ-ॿ]/.test(message) || /\b(yaad|yad|rakh|bhool|bhul|mujhe|mera|meri|mere|hai|kya|tum|tumhe|baare|bare)\b/i.test(message);
}

export const MEMORY_LINES = {
  saved: { hi: 'ठीक है, याद रख लिया।', en: 'Got it, I will remember that.' },
  sensitive: { hi: 'ये बात मैं सेव नहीं करूँगा, ये निजी या संवेदनशील है।', en: 'I will not save that, it is private or sensitive.' },
  forgot: { hi: 'ठीक है, भूल गया।', en: 'Done, I have forgotten it.' },
  nothingToForget: { hi: 'ऐसी कोई बात मुझे याद नहीं थी।', en: 'I did not have anything like that saved.' },
  forgotAll: { hi: 'ठीक है, सब कुछ भुला दिया।', en: 'Done, I have cleared everything I remembered.' },
  empty: { hi: 'अभी मुझे आपके बारे में कुछ खास याद नहीं है।', en: 'I do not have anything saved about you yet.' },
  notConnected: { hi: 'लंबी याददाश्त के लिए Supabase अभी जुड़ा नहीं है।', en: 'Long-term memory is not connected yet. Supabase still needs to be set up.' },
  failed: { hi: 'अभी याददाश्त तक नहीं पहुँच पाया, थोड़ी देर बाद कोशिश करता हूँ।', en: 'I could not reach my memory just now. Please try again in a moment.' },
} as const;

/** The user's question with their saved memories in front of it, for every chat model. */
export function withMemoryContext(message: string, memories: { content: string }[]): string {
  if (!memories.length) return message;
  const lines = memories.slice(0, 20).map((m) => `- ${m.content}`).join('\n').slice(0, 900);
  return `[What you already know about the user (saved by them). Use it only when it helps; never recite it.]\n${lines}\n\n${message}`;
}
