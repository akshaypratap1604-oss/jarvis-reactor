/**
 * Reply cache: the same stand-alone question gets the earlier answer at once (no model call: ~20 ms, not 1-5 s).
 *
 * Only plain, self-contained chat questions are cached. Never cached: anything about "now" (time, date, weather,
 * news, prices, the PC), jobs and reminders, follow-ups ("and that one?"), personal questions ("my ..."),
 * requests that should differ every time (jokes, stories, ideas), and replies that ask something back or
 * apologise / report an error.
 * The key also holds the reply language, the persona names and a stamp of the saved memories, so a changed
 * memory or name never serves an old answer. Entries live 12 h (LRU, 300 max) and survive a server restart
 * (data/reply-cache.json). Deleting that file clears the cache.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface CacheEntry {
  text: string;
  /** The normalised question (for a person reading the file). */
  q: string;
  at: number;
  hits: number;
}

export const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 300;

const LETTERS = '\\p{L}\\p{M}\\p{N}';
/** Whole-word match that also works for Devanagari (\b does not). */
const words = (list: string[]): RegExp => new RegExp(`(?<![${LETTERS}])(?:${list.join('|')})(?![${LETTERS}])`, 'iu');

/** Answers that change with the moment or with the PC. */
const TIME_SENSITIVE = words([
  'time', 'date', 'day', 'days', 'today', 'tonight', 'tomorrow', 'yesterday', 'now', 'current', 'currently', 'latest', 'recent', 'recently',
  'news', 'weather', 'temperature', 'forecast', 'price', 'prices', 'rate', 'rates', 'stock', 'stocks', 'score', 'scores', 'live', 'trending',
  'battery', 'volume', 'brightness', 'system', 'cpu', 'ram', 'gpu', 'disk', 'storage', 'screen',
  'remind', 'reminder', 'alarm', 'timer', 'task', 'tasks', 'note', 'notes', 'calendar', 'schedule', 'memory', 'remember', 'forget',
  'aaj', 'aj', 'abhi', 'kal', 'parso', 'subah', 'shaam', 'raat', 'samay', 'waqt', 'vakt', 'baje', 'tarikh', 'tareekh', 'din', 'mausam', 'khabar',
  'khabrein', 'taaza', 'bhav', 'daam', 'kimat', 'yaad',
  'आज', 'अभी', 'कल', 'परसों', 'समय', 'वक्त', 'बजे', 'तारीख', 'दिन', 'मौसम', 'खबर', 'ख़बर', 'ताज़ा', 'ताजा', 'भाव', 'दाम', 'कीमत', 'याद',
  'रिमाइंडर', 'अलार्म', 'टाइमर', 'बैटरी', 'वॉल्यूम',
]);

/** Depends on what was said before. */
const FOLLOW_UP = words([
  'it', 'its', 'this', 'that', 'these', 'those', 'they', 'them', 'he', 'she', 'him', 'her', 'his', 'hers', 'again', 'more', 'also', 'too',
  'continue', 'previous', 'earlier', 'last', 'above', 'same', 'another', 'else', 'next', 'then', 'said', 'mean',
  'ye', 'yeh', 'yah', 'wo', 'woh', 'vo', 'isko', 'usko', 'isme', 'usme', 'iska', 'uska', 'inka', 'unka', 'aur', 'phir', 'fir', 'bhi', 'dobara',
  'pichla', 'wahi', 'isse', 'usse',
  'उसे', 'इसे', 'इसका', 'उसका', 'यह', 'ये', 'वह', 'वो', 'और', 'फिर', 'भी', 'दोबारा', 'पिछला', 'वही', 'इसमें', 'उसमें',
]);

/** About the user: the answer depends on who asks. */
const PERSONAL = words([
  'i', 'me', 'my', 'mine', 'we', 'our', 'ours', 'mera', 'meri', 'mere', 'mujhe', 'mujhko', 'main', 'mai', 'hum', 'hamara', 'humara',
  'मेरा', 'मेरी', 'मेरे', 'मुझे', 'मैं', 'हम', 'हमारा',
]);

/** Asked to be different every time. */
const VARIETY = words([
  'joke', 'jokes', 'story', 'stories', 'poem', 'poetry', 'song', 'sing', 'shayari', 'kahani', 'chutkula', 'kavita', 'gaana', 'gana', 'random',
  'surprise', 'suggest', 'suggestion', 'idea', 'ideas', 'recommend', 'quote', 'motivate', 'motivation', 'roast', 'riddle', 'paheli',
  'चुटकुला', 'कहानी', 'कविता', 'शायरी', 'गाना', 'गाने', 'सुझाव',
]);

/** Replies that must not be replayed: errors, apologies, "I don't know", and anything that asks the user back. */
const BAD_REPLY = /(?:didn'?t|did not|couldn'?t|could not|can'?t|cannot|unable|not sure|don'?t know|do not know|sorry|apolog|error|failed|नहीं पाया|समझ नहीं|पता नहीं|माफ|नहीं कर सक)/iu;

/** Lower case, no punctuation, no "hey jarvis" in front, no "please / yaar / sir" at the end. */
export function normalizeQuestion(message: string): string {
  return message
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey|hi|hello|ok|okay)\s+)?(?:jarvis|जार्विस|जारविस)\s+/u, '')
    .replace(/\s+(?:please|plz|pls|yaar|bhai|sir|ji)$/u, '')
    .trim();
}

/** `q` is the normalised question. */
export function isCacheableQuestion(q: string): boolean {
  const count = q.split(' ').filter(Boolean).length;
  if (count < 3 || q.length > 160) return false;
  return !TIME_SENSITIVE.test(q) && !FOLLOW_UP.test(q) && !PERSONAL.test(q) && !VARIETY.test(q);
}

export function isReplayableReply(text: string): boolean {
  const t = text.trim();
  return t.length >= 4 && t.length <= 1200 && !/[?？]\s*$/u.test(t) && !BAD_REPLY.test(t);
}

export interface CacheContext {
  lang: string;
  persona?: unknown;
  /** The saved long-term memories that go into the prompt: a change makes new keys. */
  memory?: readonly { content: string }[];
}

export class ReplyCache {
  private readonly map = new Map<string, CacheEntry>();
  private readonly ttl: number;
  private readonly max: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private dirty = false;

  constructor(
    private readonly file: string | null,
    opts: { ttlMs?: number; max?: number; now?: () => number } = {},
  ) {
    this.ttl = opts.ttlMs ?? CACHE_TTL_MS;
    this.max = opts.max ?? CACHE_MAX_ENTRIES;
    this.now = opts.now ?? Date.now;
    this.load();
  }

  /** null = this question is never cached. */
  keyFor(message: string, ctx: CacheContext): string | null {
    const q = normalizeQuestion(message);
    if (!isCacheableQuestion(q)) return null;
    const memory = (ctx.memory ?? []).map((m) => m.content).join('\u0001');
    return crypto
      .createHash('sha1')
      .update([q, ctx.lang, JSON.stringify(ctx.persona ?? null), memory].join('\u0000'))
      .digest('hex')
      .slice(0, 24);
  }

  get(key: string): CacheEntry | null {
    const e = this.map.get(key);
    if (!e) return null;
    if (this.now() - e.at > this.ttl) {
      this.map.delete(key);
      this.touch();
      return null;
    }
    e.hits++;
    this.map.delete(key); // most recently used goes last
    this.map.set(key, e);
    this.touch();
    return e;
  }

  /** false = the reply is not worth replaying (error, apology, a question back ...). */
  set(key: string, text: string, message: string): boolean {
    if (!isReplayableReply(text)) return false;
    this.map.delete(key);
    this.map.set(key, { text: text.trim(), q: normalizeQuestion(message).slice(0, 160), at: this.now(), hits: 0 });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    this.touch();
    return true;
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
    this.touch();
  }

  /** Writes the file now (tests, shutdown). */
  flush(): void {
    clearTimeout(this.timer);
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: [...this.map] }));
      fs.renameSync(tmp, this.file);
    } catch {
      // the cache is only a speed-up: a failed write is not an error
    }
  }

  private touch(): void {
    if (!this.file) return;
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 1500);
    this.timer.unref?.();
  }

  private load(): void {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { entries?: [string, CacheEntry][] };
      for (const [key, e] of raw.entries ?? []) {
        if (typeof key === 'string' && typeof e?.text === 'string' && typeof e.at === 'number' && this.now() - e.at <= this.ttl) {
          this.map.set(key, { text: e.text, q: String(e.q ?? ''), at: e.at, hits: Number(e.hits) || 0 });
        }
      }
    } catch {
      // no file yet, or unreadable: start empty
    }
  }
}