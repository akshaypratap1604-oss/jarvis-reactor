/**
 * Spoken-phrase matching for the wake and close commands (src/store/settings.ts).
 *
 * Speech recognition rarely spells a name the way the user typed it ("jarvis" comes back as
 * "jarvish", "jervis", "जार्विस", even "service"), so a phrase is matched loosely:
 * - any spacing / punctuation between words, case-insensitive;
 * - each word also matches its common mis-hearings (a small table for known names, plus generic
 *   v/w, ph/f, th/t, final y/i swaps for any other word);
 * - a leading "hey / hi / oi / hello / ok ..." matches any of those greetings;
 * - very loose mis-hearings ("service") count only after another word of the phrase, never alone.
 * User text is escaped before it goes into a RegExp.
 */

const BOUNDARY = '[\\s,.!?।]';
const SEP = "[\\s,.!?।'\"-]*";

const GREETINGS = ['hey', 'hay', 'hi', 'hello', 'hallo', 'ok', 'okay', 'are', 'arey', 'aye', 'oi', 'oye', 'oy', 'ओए', 'ओय', 'ओई', 'हे', 'हेय', 'हेलो', 'हाय', 'हाई', 'ओके', 'अरे'];

/** How recognizers (en-IN / hi-IN) commonly write these names. */
const KNOWN: Record<string, string[]> = {
  jarvis: ['jarvis', 'jarvish', 'jarwis', 'jervis', 'javis', 'jarvi', 'जार्विस', 'जारविस', 'जरविस', 'जार्वीस', 'जार्वेस', 'ज़ार्विस'],
  friday: ['friday', 'fri day', 'fryday', 'फ्राइडे', 'फ्रायडे'],
  edith: ['edith', 'edit', 'editha', 'एडिथ', 'एडिट'],
  karen: ['karen', 'karan', 'करेन'],
};
/** Mis-hearings too common in normal speech to accept on their own. */
const LOOSE: Record<string, string[]> = {
  jarvis: ['service', 'jarvice', 'jervice', 'sarvis', 'जर्विस'],
};

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Lower case, punctuation as spaces, single spaces. */
export const normalizePhrase = (s: string) =>
  s
    .toLowerCase()
    .replace(/[,.!?।'"“”‘’:;()-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** One word as a regex source: escaped, with small sound-alike swaps for Latin words. */
function fuzzyWord(word: string): string {
  const src = escapeRegExp(word);
  if (!/^[a-z]+$/.test(word) || word.length < 4) return src;
  return src
    .replace(/ph/g, '(?:ph|f)')
    .replace(/th/g, 't(?:h)?')
    .replace(/[vw]/g, '[vw]')
    .replace(/y$/, '(?:y|i|ie|ey)')
    .replace(/h$/, '(?:h)?');
}

const alternation = (forms: string[]) =>
  `(?:${[...new Set(forms)]
    .sort((a, b) => b.length - a.length) // longest first: "jarvish" before "jarvis"
    .map((f) => f.split(' ').map(fuzzyWord).join(SEP))
    .join('|')})`;

function wordSource(word: string, loose: boolean): string {
  return alternation([word, ...(KNOWN[word] ?? []), ...(loose ? LOOSE[word] ?? [] : [])]);
}

/** Regex source for a name and its mis-hearings (e.g. for "bye jarvis"). */
export function nameSource(name: string): string {
  const words = normalizePhrase(name).split(' ').filter(Boolean);
  return words.map((w) => wordSource(w, false)).join(SEP) || '(?!)';
}

const cache = new Map<string, RegExp>();

/**
 * A regex that finds `phrase` anywhere in a transcript.
 * optionalGreeting: the leading "hey" may be left out, but then the rest must open the utterance
 * ("Jarvis, ..." wakes; "... ask jarvis ..." in the middle of a sentence does not).
 * extraNames: also accept "wake up <name>" (the old built-in wake words).
 */
export function phraseRegex(phrase: string, { optionalGreeting = false, wakeUpName = '' } = {}): RegExp {
  const key = `${phrase}\u0000${optionalGreeting}\u0000${wakeUpName}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const words = normalizePhrase(phrase).split(' ').filter(Boolean);
  const alts: string[] = [];
  if (words.length) {
    const greeting = GREETINGS.includes(words[0]) && words.length > 1;
    const head = greeting ? alternation(GREETINGS) : wordSource(words[0], false);
    const rest = words.slice(1);
    // After the first word, loose mis-hearings are fine: "close service" is not said by accident.
    alts.push(`(?:^|${BOUNDARY})${[head, ...rest.map((w) => wordSource(w, true))].join(SEP)}`);
    if (greeting && optionalGreeting) alts.push(`^\\s*${rest.map((w) => wordSource(w, false)).join(SEP)}`);
  }
  if (wakeUpName) {
    alts.push(`(?:^|${BOUNDARY})(?:wake|wak|weak|wait)[\\s-]*up${SEP}(?:${nameSource(wakeUpName)}|buddy|buddie|buddi|body)`);
  }
  const re = new RegExp(alts.length ? `(?:${alts.join('|')})(?=$|${BOUNDARY})` : '(?!)', 'i');
  if (cache.size > 50) cache.clear();
  cache.set(key, re);
  return re;
}

/** True when `text` contains `phrase` (loose match, see phraseRegex). */
export const matchesPhrase = (text: string, phrase: string, options?: Parameters<typeof phraseRegex>[1]) =>
  phraseRegex(phrase, options).test(normalizePhrase(text));
