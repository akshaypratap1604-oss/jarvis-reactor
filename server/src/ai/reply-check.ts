/**
 * Post-check of every user-facing reply before it is spoken (Stage 1 of the reliability plan):
 *  - script: a reply to a Hindi / Hinglish message must be >= 90% Devanagari (technical words such as
 *    WhatsApp, Wi-Fi and proper nouns may stay Latin); a reply to an English message must be English;
 *  - persona: Jarvis never calls himself anything else (IRIS, Boss, "a language model"...);
 *  - claims: a reply that was NOT produced by a tool must never say it opened / sent / switched something;
 *  - form: markdown, bullets and emoji are removed (deterministic, no rewrite needed);
 *  - address: the user's name / "sir" is stripped when it was used in one of the last replies (address.ts).
 * A reply that breaks script / persona / claim rules is rewritten ONCE by the same speaker (rewritePrompt).
 *
 * ReplyGuard does this on the stream: the first sentence is held and checked; if it is fine it is sent at once
 * and the rest streams sentence by sentence; if not, the whole reply is collected and rewritten.
 */
import { AddressFilter, stripAddress } from './address.js';
import { FOREIGN_PERSONAS, LATIN_OK } from './persona.js';

export type Lang = 'hi' | 'en';
export type ProblemCode = 'script_hi' | 'script_en' | 'persona' | 'claim' | 'refusal';
export type CheckResult = { ok: boolean; codes: ProblemCode[]; problems: string[]; devanagariPct: number };

const LATIN_OK_SET = new Set(LATIN_OK.map((w) => w.toLowerCase()));
const DEV = /[ऀ-ॿ]/g;

/**
 * Share of the reply's letters that are Devanagari, not counting allowed Latin words: technical / brand
 * words (LATIN_OK) and capitalised names in the middle of a sentence ("Canberra", "Arijit Singh").
 */
export function devanagariShare(text: string, userText = ''): number {
  const echoed = new Set((userText.toLowerCase().match(/[a-z][a-z0-9'-]*/g) ?? []).filter((w) => w.length > 1));
  let dev = 0;
  let latin = 0;
  const sentences = text.split(/(?<=[.!?।\n])\s*/);
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/).filter(Boolean);
    words.forEach((raw, i) => {
      const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (!word) return;
      const d = (word.match(DEV) ?? []).length;
      if (d) {
        dev += d;
        return;
      }
      const letters = (word.match(/[A-Za-z]/g) ?? []).length;
      if (!letters) return;
      const allowed =
        LATIN_OK_SET.has(word.toLowerCase()) ||
        echoed.has(word.toLowerCase()) || // the user's own word (a song, a name) echoed back
        word.split(/[-']/).every((part) => LATIN_OK_SET.has(part.toLowerCase())) ||
        (i > 0 && /^[A-Z]/.test(word)) || // a name inside the sentence
        /^[A-Z0-9]{2,}$/.test(word); // an acronym
      if (!allowed) latin += letters;
    });
  }
  return dev + latin ? dev / (dev + latin) : 1;
}

const PERSONA_ANYWHERE = /(?<![\p{L}\p{M}])(IRIS|Boss|TCG|बॉस|आइरिस)(?![\p{L}\p{M}])/iu;
const PERSONA_SELF = new RegExp(
  `(?:I am|I'm|my name is|this is|मैं|मेरा नाम)\\s+(?:an?\\s+|एक\\s+)?(?:${FOREIGN_PERSONAS.join('|')}|large language model|language model|AI language model|भाषा मॉडल|लैंग्वेज मॉडल)`,
  'iu',
);

/** Claims that something was done on the PC / in the room / to a person. */
const CLAIM_HI =
  /(खोल|चालू|बंद|चला|भेज|लगा|सेट|लॉक|बढ़ा|घटा|कम|तेज़|धीमा|ऑन|ऑफ़|ऑफ|बजा|शुरू|सेव|डिलीट|हटा)\s*(?:कर\s*)?(?:दिया|दी|दिए|दिये|दिया गया|दी गई|दिए गए|रहा हूँ|रहा हूं|रही हूँ)(?![\p{L}\p{M}])/u;
const CLAIM_EN =
  /\b(?:i(?:'ve| have)?\s+(?:opened|turned|switched|sent|set|locked|started|launched|played|closed|muted)|(?:opened|turned (?:on|off)|switched (?:on|off)|locked|launched|muted|sent)\b|(?:locking|opening|playing|sending|turning|switching|launching|setting)\b[^.!?]*\bnow\b|set for\b|\bdone\b)/i;

/** "I cannot control the fan" / "मैं पंखा नहीं चला सकता": Jarvis CAN do these through his agent. */
const REFUSAL =
  /\b(?:i\s+(?:can(?:no|')t|am not able to|am unable to|don't have (?:the )?(?:ability|access))|unable to|not able to)\b[^.!?]{0,40}\b(?:control|turn|switch|operate|open|access|do that)|(?:नियंत्रित|कंट्रोल|चालू|बंद|खोल|चला)\s*(?:नहीं)\s*(?:कर\s*)?(?:सकता|सकती|पाऊँगा)|नहीं\s*(?:(?:कर|चला|खोल|बदल|नियंत्रित\s*कर|कंट्रोल\s*कर)\s*)?(?:सकता|सकती|पाऊँगा)/iu;
export const hasRefusal = (text: string) => REFUSAL.test(text);

export function hasActionClaim(text: string): boolean {
  return CLAIM_HI.test(text) || CLAIM_EN.test(text);
}

/** First person ("मैंने", "I've") or "it has been done" ("भेज दिया गया है", "कर दिया है"): Jarvis says HE did it. */
const OWN_DEED = /(?:मैंने|मैने|हमने|मैं\s+ने)|(?:दिया|दी|दिए|दिये)\s+(?:गया|गई|गए|गयी)\s+है|(?:कर\s+)?(?:दिया|दी|दिए)\s+है|\bI(?:'ve| have| just)\b/iu;
export const claimsOwnDeed = (text: string) => OWN_DEED.test(text);

export function checkReply(text: string, { lang, actionAsked = false, toolRan = false, userText = '' }: { lang: Lang; actionAsked?: boolean; toolRan?: boolean; userText?: string }): CheckResult {
  const codes: ProblemCode[] = [];
  const problems: string[] = [];
  // A quoted draft ("माँ, मैं देर से आऊँगा।") is the message itself, in whatever language it should be: not judged.
  const unquoted = text.replace(/"[^"]*"|“[^”]*”/g, ' ');
  const pct = devanagariShare(/\p{L}/u.test(unquoted) ? unquoted : text, userText);
  const devLetters = ((/\p{L}/u.test(unquoted) ? unquoted : text).match(DEV) ?? []).length;
  if (lang === 'hi' && pct < 0.9) {
    codes.push('script_hi');
    problems.push(`Hindi sawal ka jawab Devanagari mein nahi hai (sirf ${Math.round(pct * 100)}% Devanagari)`);
  }
  if (lang === 'en' && devLetters > 3 && pct > 0.2) {
    codes.push('script_en');
    problems.push('English sawal ka jawab English mein nahi hai');
  }
  if (PERSONA_ANYWHERE.test(text) || PERSONA_SELF.test(text)) {
    codes.push('persona');
    problems.push('jawab mein Jarvis ke alawa koi aur naam ya "language model" hai');
  }
  if (actionAsked && !toolRan && hasRefusal(text)) {
    codes.push('refusal');
    problems.push('jawab kehta hai ki Jarvis ye kaam nahi kar sakta, jabki kar sakta hai; user se seedha poochho kya karna hai');
  }
  // Even when nothing was asked, a tool-less reply must not say Jarvis did something ("हां, अक्षय को WhatsApp
  // पर संदेश भेज दिया गया है" to a stray voice line, router-log 2026-11-08). Without a request only the "I did it" /
  // "it has been done" forms count, so a story's "उसने दरवाज़ा बंद कर दिया" is not flagged.
  if (!toolRan && hasActionClaim(text) && (actionAsked || claimsOwnDeed(text))) {
    codes.push('claim');
    problems.push('jawab kehta hai ki kaam ho gaya, par koi kaam nahi hua');
  }
  return { ok: codes.length === 0, codes, problems, devanagariPct: Math.round(pct * 100) };
}

/** Markdown, bullets, emoji and stray symbols out (the voice would read them out loud). */
export function cleanReply(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$|[.,!?।])/g, '$1$2')
    .replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\p{Extended_Pictographic}️?/gu, '')
    .replace(/[*#•]/g, '')
    .replace(/[ \t]{2,}/g, ' ');
}

const SENTENCE_END = /[.!?।\n]/;

export type GuardOutcome = { text: string; rewritten: boolean; check: CheckResult; firstCheck: CheckResult | null };

/**
 * Stream guard for one reply. push() deltas as they come; emit() receives the text to send to the client.
 * finish() completes the reply (and runs the one rewrite when the reply broke a rule).
 */
export class ReplyGuard {
  private buf = ''; // not yet sent
  private sent = '';
  private mode: 'hold' | 'stream' | 'collect' = 'hold';
  private firstCheck: CheckResult | null = null;
  private readonly address: AddressFilter;

  constructor(
    private readonly opts: {
      lang: Lang;
      actionAsked: boolean;
      /** The user's message: its own Latin words may be echoed back in a Hindi reply. */
      userText?: string;
      terms: string[];
      addressActive: boolean;
      emit: (text: string) => void;
      rewrite: (text: string, problems: string[], codes: ProblemCode[]) => Promise<string | null>;
    },
  ) {
    this.address = new AddressFilter(opts.terms, opts.addressActive);
  }

  private polish(text: string): string {
    const cleaned = cleanReply(text);
    return this.opts.addressActive ? stripAddress(cleaned, this.opts.terms) : cleaned;
  }

  private send(text: string): void {
    if (!text) return;
    this.sent += text;
    this.opts.emit(text);
  }

  push(delta: string): void {
    this.buf += delta;
    if (this.mode === 'collect') return;
    if (this.mode === 'hold') {
      const m = SENTENCE_END.exec(this.buf);
      if (!m) return;
      let end = m.index + 1;
      while (end < this.buf.length && /\s/.test(this.buf[end]!)) end++;
      const first = this.buf.slice(0, end);
      this.firstCheck = checkReply(first, { lang: this.opts.lang, actionAsked: this.opts.actionAsked, userText: this.opts.userText });
      if (!this.firstCheck.ok) {
        this.mode = 'collect'; // broken from the first sentence: wait for all of it, rewrite once
        return;
      }
      this.mode = 'stream';
      this.buf = this.buf.slice(end);
      this.send(keepEdges(first, this.address.push(cleanReply(first)) + this.address.flush()));
    }
    // Stream mode: whole sentences only (address words at a sentence end can only be judged then).
    const ready = this.address.push(cleanReply(this.buf));
    this.buf = '';
    this.send(ready);
  }

  async finish(): Promise<GuardOutcome> {
    if (this.mode === 'stream') {
      this.send(this.address.push(cleanReply(this.buf)) + this.address.flush());
      this.buf = '';
      return { text: this.sent, rewritten: false, check: checkReply(this.sent, { lang: this.opts.lang, actionAsked: this.opts.actionAsked, userText: this.opts.userText }), firstCheck: this.firstCheck };
    }
    // Held (one short sentence without an end mark) or collected (broken): check the whole reply.
    const original = this.buf;
    this.buf = '';
    const check = checkReply(original, { lang: this.opts.lang, actionAsked: this.opts.actionAsked, userText: this.opts.userText });
    if (check.ok || !original.trim()) {
      this.send(this.polish(original));
      return { text: this.sent, rewritten: false, check, firstCheck: this.firstCheck };
    }
    const rewritten = await this.opts.rewrite(original, check.problems, check.codes).catch(() => null);
    const recheck = rewritten ? checkReply(rewritten, { lang: this.opts.lang, actionAsked: this.opts.actionAsked, userText: this.opts.userText }) : null;
    // Use the rewrite when it fixed the problems (or at least did not get worse); a false claim never goes out.
    // Only a rewrite that really fixed something is used (same problems again = keep looking for a fallback).
    if (rewritten && recheck && (recheck.ok || recheck.codes.length < check.codes.length)) {
      this.send(this.polish(rewritten));
      return { text: this.sent, rewritten: true, check: recheck, firstCheck: this.firstCheck };
    }
    if (check.codes.includes('claim') || check.codes.includes('refusal')) {
      const honest = this.opts.lang === 'hi' ? 'ये मुझसे अभी नहीं हो पाया, दोबारा बोलिए।' : "I couldn't do that just now. Please say it again.";
      this.send(honest);
      return { text: this.sent, rewritten: true, check: checkReply(honest, { lang: this.opts.lang }), firstCheck: this.firstCheck };
    }
    this.send(this.polish(original));
    return { text: this.sent, rewritten: false, check, firstCheck: this.firstCheck };
  }
}

function keepEdges(original: string, cleaned: string): string {
  const trail = original.match(/\s*$/)?.[0] ?? '';
  return cleaned.trimEnd() + (cleaned.trim() ? trail : '');
}
