/**
 * Finds saved contacts by a spoken name: name and aliases, case-insensitive, a little fuzzy.
 * hi-IN speech comes back in Devanagari ("पापा", "राहुल"), so Devanagari is first turned into rough
 * Latin letters, then both sides are reduced to a sound key ("Rahul" ~ "raahul" ~ "राहुल" -> "rahul").
 */
import type { Contact } from '../store/contacts';

const CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l',
};
const VOWELS: Record<string, string> = { अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऋ: 'ri', ऑ: 'o', ऍ: 'e' };
const MATRAS: Record<string, string> = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri', 'ॉ': 'o', 'ॅ': 'e' };
const VIRAMA = '्';

/** Rough Devanagari -> Latin ("राहुल" -> "raahul", "पापा" -> "paapaa"); other text is returned as is. */
export function romanize(text: string): string {
  const s = text.normalize('NFD').replace(/़/g, ''); // nukta: ज़ -> ज
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const next = s[i + 1] ?? '';
    if (CONSONANTS[ch]) {
      out += CONSONANTS[ch];
      if (MATRAS[next]) {
        out += MATRAS[next];
        i++;
      } else if (next === VIRAMA) {
        i++;
      } else if (/[ऀ-ॿ]/.test(next) && !/[ँ-ः]/.test(next)) {
        out += 'a'; // inherent vowel inside a word (none at the end: "राहुल" -> "rahul", not "rahula")
      } else if (/[ँ-ः]/.test(next)) {
        out += 'a';
      }
    } else if (VOWELS[ch]) out += VOWELS[ch];
    else if (ch === 'ं' || ch === 'ँ') out += 'n';
    else if (ch === 'ः') out += 'h';
    else if (/[ऀ-ॿ]/.test(ch)) continue;
    else out += ch;
  }
  return out;
}

/** Sound key: "Raahul" / "rahul" -> "rahul", "Papaa" -> "papa", "Mummy" -> "mumi", "Vikas" ~ "Wikas". */
export function soundKey(text: string): string {
  return romanize(text.toLowerCase())
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/ch/g, 'C')
    .replace(/ck/g, 'k')
    .replace(/c/g, 'k')
    .replace(/([kgjtdbp])h/g, '$1')
    .replace(/sh/g, 's')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/y\b/g, 'i')
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function distance(a: string, b: string): number {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

const close = (a: string, b: string) => {
  if (a === b) return true;
  const len = Math.min(a.length, b.length);
  const allowed = len <= 3 ? 0 : len <= 6 ? 1 : 2;
  return allowed > 0 && distance(a, b) <= allowed;
};

/** Words that are not part of a name: "mere papa ji" -> "papa". */
const FILLERS = new Set(['mere', 'meri', 'mera', 'my', 'the', 'ji', 'jee', 'sahab', 'saab', 'please', 'plz', 'zara', 'jara', 'ko', 'to']);
const cleanSpoken = (spoken: string) =>
  soundKey(spoken)
    .split(' ')
    .filter((w) => w && !FILLERS.has(w))
    .join(' ');

/**
 * Contacts matching a spoken name. Best tier only: exact full name/alias > fuzzy full name/alias >
 * one word of a longer name ("Rahul" -> "Rahul Sharma" and "Rahul Verma"). A spoken number matches
 * the saved phone / WhatsApp number.
 */
export function findContacts(spoken: string, contacts: Contact[]): Contact[] {
  const digits = spoken.replace(/[\s\-()+]/g, '');
  if (/^\d{7,15}$/.test(digits)) {
    const tail = digits.slice(-10);
    return contacts.filter((c) => [c.phone, c.whatsapp].some((n) => n && n.replace(/\D/g, '').endsWith(tail)));
  }
  const want = cleanSpoken(spoken);
  if (!want) return [];
  const wantWords = want.split(' ');
  let best = 0;
  const scored = new Map<Contact, number>();
  for (const c of contacts) {
    let score = 0;
    for (const n of [c.name, ...c.aliases]) {
      const k = cleanSpoken(n);
      if (!k) continue;
      if (k === want) score = Math.max(score, 3);
      else if (close(k, want)) score = Math.max(score, 2);
      else if (wantWords.length === 1 && k.split(' ').some((w) => close(w, want))) score = Math.max(score, 1);
    }
    if (score) scored.set(c, score);
    best = Math.max(best, score);
  }
  return [...scored].filter(([, s]) => s === best).map(([c]) => c);
}

const ORDINALS: [RegExp, number][] = [
  [/\b(?:pehla|pehle|pahla|pahle|first|1|ek|पहला|पहले|पहली)\b/i, 0],
  [/\b(?:dusra|doosra|dusre|doosre|second|2|दूसरा|दूसरे|दूसरी)\b/i, 1],
  [/\b(?:teesra|tisra|teesre|third|3|तीसरा|तीसरे)\b/i, 2],
];

/** The user's answer to "A or B?": a name / surname, or "pehla" / "second". */
export function pickCandidate(answer: string, candidates: Contact[]): Contact | null {
  for (const [re, i] of ORDINALS) if (re.test(answer) && candidates[i]) return candidates[i]!;
  const said = cleanSpoken(answer);
  const words = said.split(' ').filter(Boolean);
  if (!words.length) return null;
  const wordsOf = (c: Contact) => [c.name, ...c.aliases].map(cleanSpoken);
  // Words every candidate has ("rahul" in "Rahul Sharma" / "Rahul Verma") cannot tell them apart.
  const shared = (w: string) => candidates.every((c) => wordsOf(c).some((n) => n.split(' ').includes(w)));
  const hits = candidates.filter((c) =>
    wordsOf(c).some((n) => n === said || n.split(' ').some((nw) => nw.length > 2 && !shared(nw) && words.some((w) => close(w, nw)))),
  );
  return hits.length === 1 ? hits[0]! : null;
}
