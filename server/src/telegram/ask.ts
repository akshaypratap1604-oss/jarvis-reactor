/**
 * Plain (non-command) Telegram messages: a real conversation with Jarvis. Unlike the voice chat it remembers the
 * last few turns, uses saved memories and live web results, and may explain at more length because it is read, not spoken.
 */
import type { ChatOutcome } from '../ai/router.js';
import type { ChatTurn } from '../ai/types.js';
import { withMemoryContext } from '../ai/memory-intent.js';
import { TEXT_CHAT_MARK } from '../ai/language.js';
import { needsWebSearch, withWebContext } from '../ai/websearch.js';

const MAX_TURNS = 10;
const HINT =
  TEXT_CHAT_MARK +
  ' hai, voice nahi, isliye pichli saari bhasha/lipi ki instructions is message ke liye ignore karo. ' +
  'Jawab HINGLISH mein do: Hindi ko Roman letters (English alphabet) mein likho, jaise "Main theek hu, tum batao kya haal hai?". ' +
  'Devanagari bilkul use mat karo. Agar user poori English mein likhe to English mein jawab do. ' +
  'Dost ki tarah baat karo. Agar samjhane ko kaha ho to saaf aur thoda detail mein samjhao (6-8 line tak). ' +
  'Sirf plain text, koi markdown table ya heading nahi. ' +
  'APNI ASLI TAAKAT (Telegram se, Akshay ke PC aur uske USB/Wi-Fi se jude phone par). Ye kaam tum khud nahi chalate, user ko chhota seedha command likhna hota hai.\n' +
  'PC (laptop) par, command ke aage /pc lagta hai: app ya website kholna/band karna ("/pc open chrome"), YouTube par gaana chalana (speed aur quality ke saath bhi: ' +
  '"/pc youtube faded 1.5x 1080p" ya "play faded alan walker 2x 720p"; speed 0.25x se 2x, quality 144p se 2160p), Spotify, volume (exact % bhi), play/pause/next, PC ka screenshot ("/pc screenshot"), ' +
  'PC lock, shutdown/restart (confirm ke baad), kuch type karna, light/fan on-off, Google search, aur PC ke WhatsApp Desktop se saved contact ko text ya screenshot ("/pc mummy screenshot", "/pc mummy main late aaunga", phir "haan" se confirm).\n' +
  'Phone par, command ke aage /phone lagta hai: call ("/phone mummy call", "/phone 9917793216 call"), WhatsApp call ("/phone whatsapp call mummy"), call kaatna ("/phone end"), ' +
  'app kholna ("/phone open instagram"), phone ka screenshot ("/phone screenshot"), Instagram DM ("/phone insta akshay hello" ya "instagram pa akshay ko message kr hello").\n' +
  'Number/naam ek baar save karna hota hai: "/contact mummy 9876543210" (Instagram ke liye "/insta akshay _akshay1604"). Uske baad sirf naam se kaam hota hai.\n' +
  'Jab user phone ka kaam pooche, kabhi mat bolo ki phone par kaam nahi kar sakte: seedha sahi "/phone ..." command bata do. Phone me jo list me nahi hai: ' +
  'Instagram reels dekhna/like/comment, SMS, email, phone ki files padhna, phone se WhatsApp message: ye abhi nahi hota, saaf bolo (WhatsApp message "/pc" se ho jata hai).\n' +
  'Jab pucha jaaye "tu kya kar sakta hai", sirf yahi list batao aur 2-3 example command do, kuch aur claim mat karo. ' +
  'Jo kaam list me HAI, uske liye kabhi mat bolo ki nahi kar sakte: bas exact command bata do.]\n';
/** Questions where a wrong answer costs money, health or reputation: these get a second opinion from another model. */
const HIGH_STAKES =
  /\b(trade|trading|stocks?|share market|nifty|sensex|crypto|bitcoin|invest\w*|loan|emi|tax|itr|insurance|dose|dosage|medicine|medication|dawai|lawyer|legal|court|contract|refund|payment|transfer)\b/i;
export const isHighStakes = (text: string): boolean => HIGH_STAKES.test(text);

export interface AskDeps {
  /** Second opinion on a high-stakes answer: null = nobody could check. */
  verify?: (question: string, answer: string) => Promise<{ ok: boolean; issues: string[] } | null>;
  chat: (turns: ChatTurn[], message: string) => Promise<Pick<ChatOutcome, 'text'>>;
  memories?: () => { content: string }[];
  search?: (query: string) => Promise<string | null>;
}

export function createAsk(deps: AskDeps): (text: string) => Promise<string> {
  const history: ChatTurn[] = [];
  return async (text) => {
    let content = text;
    const mem = deps.memories?.() ?? [];
    if (mem.length) content = withMemoryContext(content, mem);
    if (deps.search && needsWebSearch(text)) {
      const web = await deps.search(text).catch(() => null);
      if (web) content = withWebContext(content, web);
    }
    const turns: ChatTurn[] = [...history, { role: 'user', content: HINT + content }];
    const outcome = await deps.chat(turns, text);
    const reply = outcome.text.trim();
    if (reply) {
      history.push({ role: 'user', content: text }, { role: 'assistant', content: reply });
      if (history.length > MAX_TURNS) history.splice(0, history.length - MAX_TURNS);
    }
    if (reply && deps.verify && isHighStakes(text)) {
      const verdict = await deps.verify(text, reply).catch(() => null);
      if (verdict && !verdict.ok && verdict.issues.length) return `${reply}\n\n⚠️ Double-check kar lo: ${verdict.issues.join('; ')}`;
    }
    return reply;
  };
}
