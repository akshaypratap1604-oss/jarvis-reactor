/**
 * Address words ("sir", "सर", the user's name): Jarvis should use them rarely, like a person would.
 * Shared by the server (filters the streamed reply) and the browser (speech.ts guards every spoken line).
 *
 * stripAddress() removes an address word only where it is *addressing* the user, never words inside a sentence:
 *   "ठीक है सर, अभी खोलता हूँ।"   -> "ठीक है, अभी खोलता हूँ।"
 *   "Sir, it is 5 pm."            -> "It is 5 pm."
 *   "Paris hai, Akshay."          -> "Paris hai."
 *   "Akshay ke liye reminder ..." -> unchanged (part of the sentence)
 *   "Sir Isaac Newton ..."        -> unchanged (not followed by a comma)
 */

const SIR = ['sir', 'सर', 'सरजी'];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const L = '\\p{L}\\p{M}\\p{N}'; // word characters (Latin + Devanagari with its vowel signs)

/** Interjections an address word often follows: "जी सर", "ठीक है सर", "Yes sir", "Sure, Akshay". */
const LEAD = [
  'जी', 'जी हाँ', 'जी हां', 'हाँ', 'हां', 'ठीक है', 'अच्छा', 'ज़रूर', 'जरूर', 'बिल्कुल', 'हो गया', 'नमस्ते', 'माफ़ कीजिए', 'माफ कीजिए', 'सॉरी',
  'ji', 'ji haan', 'haan', 'han', 'theek hai', 'thik hai', 'accha', 'achha', 'zaroor', 'bilkul', 'ho gaya', 'namaste',
  'yes', 'yeah', 'ok', 'okay', 'sure', 'right', 'certainly', 'of course', 'done', 'hello', 'hi', 'sorry', 'good morning', 'good evening', 'good night', 'welcome back',
];

/** The address words for a user: sir / सर plus the name (and each word of it). */
export function addressTerms(userName = '', extra: string[] = []): string[] {
  const names = [userName, ...extra]
    .map((n) => n.trim())
    .filter((n) => n.length >= 2)
    .flatMap((n) => [n, ...n.split(/\s+/).filter((w) => w.length >= 3)]);
  return [...new Set([...SIR, ...names])].sort((a, b) => b.length - a.length);
}

// ---- Devanagari spellings of a Latin name ("अक्षय" for "Akshay"): matched by a rough sound key ----
const CONS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th',
  द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'f', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h',
};
const VOW: Record<string, string> = { अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au' };
const MAT: Record<string, string> = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au' };

export function romanizeWord(w: string): string {
  const s = w.normalize('NFD').replace(/़/g, '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const next = s[i + 1] ?? '';
    if (CONS[ch]) {
      out += CONS[ch];
      if (MAT[next]) {
        out += MAT[next];
        i++;
      } else if (next === '्') i++;
      else if (/[ऀ-ॿ]/.test(next)) out += 'a';
    } else if (VOW[ch]) out += VOW[ch];
    else if (ch === 'ं' || ch === 'ँ') out += 'n';
    else if (!/[ऀ-ॿ]/.test(ch)) out += ch;
  }
  return out;
}

/** Sound key: "Akshay" ~ "akshay" ~ "अक्षय" -> "akshy" (inner vowels dropped, repeats collapsed). */
const soundKey = (w: string) =>
  romanizeWord(w.toLowerCase())
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/(.)+/g, '$1')
    .replace(/(?<=.)[aeiou]/g, '');

/** The terms plus any Devanagari word in `text` that sounds like one of the Latin names in them. */
function expandTerms(text: string, terms: string[]): string[] {
  const keys = new Set(terms.filter((t) => /^[a-z .'-]+$/i.test(t) && t.length >= 3 && !SIR.includes(t.toLowerCase())).map(soundKey));
  if (!keys.size) return terms;
  const extra = (text.match(/(?:(?![।॥])[ऀ-ॿ])+/g) ?? []).filter((w) => w.length >= 2 && keys.has(soundKey(w)));
  return extra.length ? [...new Set([...terms, ...extra])].sort((a, b) => b.length - a.length) : terms;
}

const termSource = (terms: string[]) => `(?:${terms.map(escape).join('|')})`;

/** True when `text` contains an address word as a word of its own. */
export function mentionsAddress(text: string, baseTerms: string[]): boolean {
  if (!baseTerms.length) return false;
  const terms = expandTerms(text, baseTerms);
  return new RegExp(`(?<![${L}])${termSource(terms)}(?![${L}])`, 'iu').test(text);
}

/** Removes address words at the start or end of each sentence / clause, then tidies punctuation and spaces. */
export function stripAddress(text: string, baseTerms: string[]): string {
  if (!baseTerms.length || !mentionsAddress(text, baseTerms)) return text;
  const terms = expandTerms(text, baseTerms);
  const T = termSource(terms);
  const lead = `(?:${LEAD.map(escape).join('|')})`;
  const START = `(^|[.!?।]\\s+|\\n)`; // a sentence start (keeps the boundary)
  let out = text;
  // "ठीक है सर, ..." / "Yes sir." / "जी सर।" -> drop the word right after a leading interjection.
  out = out.replace(new RegExp(`${START}(\\s*${lead})[\\s,]+${T}(?![${L}])`, 'giu'), '$1$2');
  // "Sir, ..." / "अक्षय, ..." at a sentence start (only when a comma / ! follows: "Sir Isaac" stays).
  out = out.replace(new RegExp(`${START}\\s*${T}\\s*[,!]\\s*`, 'giu'), '$1');
  // "..., sir." / "... सर।" / "... sir?" at a sentence end.
  out = out.replace(new RegExp(`[\\s,]+${T}(?=\\s*(?:[.!?।]|$))`, 'giu'), '');
  // "..., sir, ..." between two clauses.
  out = out.replace(new RegExp(`,\\s*${T}\\s*,`, 'giu'), ',');
  return tidy(out);
}

function tidy(s: string): string {
  let t = s
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.!?।])/g, '$1') // no space before punctuation
    .replace(/,\s*([.!?।])/g, '$1') // ", ." -> "."
    .replace(/,{2,}/g, ',')
    .replace(/(^|\n)\s*[,]\s*/g, '$1') // leading comma
    .replace(/([.!?।])\1+/g, '$1');
  // A sentence that now starts with a lower-case Latin letter: capitalise it ("sir, it is" -> "It is").
  t = t.replace(/(^|[.!?।]\s+)([a-z])/g, (_m, b: string, c: string) => b + c.toUpperCase());
  return t.trim() ? t : s;
}

/** "mera naam Rohit hai" / "my name is Rohit" / "मेरा नाम रोहित है" -> ["Rohit"] (names the user said himself). */
export function namesSaidByUser(messages: string[]): string[] {
  const out = new Set<string>();
  const re = /(?:mera naam|mera name|my name is|i am called|call me|मेरा नाम|मुझे)\s+([\p{L}\p{M}]{2,20})(?:\s+(?:hai|है|बुलाओ|bulao|kaho|कहो))?/giu;
  for (const m of messages) for (const hit of m.matchAll(re)) if (hit[1] && !/^(kya|क्या|what|nahi|नहीं)$/iu.test(hit[1])) out.add(hit[1]);
  return [...out];
}

const SENTENCE_END = /[.!?।\n]/;

/**
 * Streaming filter for a reply: when the user was addressed in one of the last replies, every finished sentence
 * is passed through stripAddress() before it is sent. Text is held back only until its sentence ends (the
 * browser speaks sentence by sentence anyway). With `active` false it passes everything through untouched.
 */
export class AddressFilter {
  private buf = '';
  constructor(
    private readonly terms: string[],
    readonly active: boolean,
  ) {}

  push(delta: string): string {
    if (!this.active) return delta;
    this.buf += delta;
    let cut = -1;
    for (let i = this.buf.length - 1; i >= 0; i--) {
      if (SENTENCE_END.test(this.buf[i]!)) {
        cut = i;
        break;
      }
    }
    if (cut < 0) return '';
    // Keep the whitespace after the boundary with the emitted part so words never glue together.
    let end = cut + 1;
    while (end < this.buf.length && /\s/.test(this.buf[end]!)) end++;
    const ready = this.buf.slice(0, end);
    this.buf = this.buf.slice(end);
    return keepEdges(ready, stripAddress(ready, this.terms));
  }

  flush(): string {
    if (!this.active) return '';
    const rest = this.buf;
    this.buf = '';
    return rest ? keepEdges(rest, stripAddress(rest, this.terms)) : '';
  }
}

/** stripAddress trims; put back the original leading / trailing whitespace (sentences are joined by it). */
function keepEdges(original: string, cleaned: string): string {
  const lead = original.match(/^\s*/)?.[0] ?? '';
  const trail = original.match(/\s*$/)?.[0] ?? '';
  return `${lead}${cleaned.trim()}${trail}`;
}

/** Should this reply be filtered? Yes when any of the last `n` assistant replies already used an address word. */
export function addressedRecently(assistantReplies: string[], terms: string[], n = 3): boolean {
  return assistantReplies.slice(-n).some((r) => mentionsAddress(r, terms));
}
