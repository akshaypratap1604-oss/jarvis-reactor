/**
 * Built-in answers to the questions every user asks ("what can you do", "who are you", "can you open apps",
 * "how do I talk to you", time/date, battery/system status, voice commands, reply mode, Telegram remote,
 * hello, thanks). They are answered here, before any model is called, so they:
 *   - come back at once (no 4-5 s model call), and
 *   - still work when the internet or every AI provider is down.
 *
 * Only plain, stand-alone questions match (short, no follow-up words). A real command ("open youtube",
 * "fan on", "chrome kholo") never matches: it starts with a verb or action word, and those are handled
 * elsewhere. Anything unknown returns null and goes to the normal chat flow.
 *
 * The texts only promise what the app really does (see src/voice/commands.js and server/src/pc/controller.ts).
 */
import os from 'node:os';
import type { SystemStats } from '../system.js';

export type FaqHit = { id: string; text: string; hindi: boolean };

export type FaqContext = {
  now?: Date;
  system?: SystemStats | null;
  userName?: string;
};

type Entry = {
  id: string;
  test: (q: string, w: Set<string>, n: number) => boolean;
  en: string | ((ctx: FaqContext, q: string, w: Set<string>) => string);
  hi: string | ((ctx: FaqContext, q: string, w: Set<string>) => string);
};

/** Lower-case, no punctuation, single spaces, without a leading "hey jarvis". */
export function normalizeFaq(message: string): string {
  return message
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey|hi|hello|ok|okay)\s+)?(?:jarvis|जार्विस|जारविस)\s+(?=\S)/u, '')
    .replace(/\s+(?:please|plz|pls|yaar|bhai|sir|ji|jarvis|जार्विस)$/u, '')
    .trim();
}

const ROMAN_HINDI = new Set([
  'kya', 'kaise', 'kese', 'kaisa', 'kaisi', 'kaun', 'kaunsa', 'kitna', 'kitni', 'kitne', 'tum', 'aap', 'tu', 'kar', 'kr', 'karo',
  'sakte', 'sakta', 'sakti', 'skte', 'skta', 'ho', 'hai', 'hain', 'hoon', 'hun', 'kholo', 'khol', 'khul', 'mujhe', 'mera', 'meri',
  'tumhara', 'aapka', 'naam', 'shukriya', 'dhanyavaad', 'dhanyawad', 'namaste', 'batao', 'bolo', 'madad', 'kaam', 'baat', 'bolu',
  'jagau', 'pankha', 'batti', 'chalu', 'band', 'haal', 'tumse', 'aapse', 'tumhe', 'abhi', 'aaj', 'samay', 'waqt', 'baje', 'tarikh',
  'tareekh', 'din', 'chal', 'raha', 'rahi', 'badle', 'badlo', 'chalaye', 'chalayen', 'main', 'mai',
]);
const isHindi = (text: string, w: Set<string>) => /\p{Script=Devanagari}/u.test(text) || [...w].some((x) => ROMAN_HINDI.has(x));

const any = (w: Set<string>, list: string[]) => list.some((x) => w.has(x));
const CAN = ['sakte', 'sakta', 'sakti', 'skte', 'skta', 'सकते', 'सकता', 'सकती'];
const HOW = ['how', 'kaise', 'kese', 'कैसे'];
const OPEN = ['open', 'kholo', 'khol', 'kholna', 'khul', 'खोलो', 'खोल', 'खोलना', 'खुल'];
const SELF = ['main', 'mai', 'hoon', 'hun', 'मैं', 'हूँ', 'हूं'];

/** Imperative / action words that must never be swallowed by the FAQ. */
const ACTION_BLOCK = [
  'kholo', 'khol', 'chalao', 'chala', 'bajao', 'laga', 'lagao', 'bhejo', 'bhej', 'play', 'send', 'set', 'add', 'create',
  'remind', 'reminder', 'alarm', 'timer', 'lock', 'mute', 'unmute', 'shutdown', 'restart', 'close',
  'खोलो', 'चलाओ', 'बजाओ', 'लगाओ', 'भेजो', 'भेज', 'रिमाइंडर', 'अलार्म', 'लॉक', 'बंद',
];

const HI_DAYS = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
const HI_MONTHS = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function formatTimeDateEn(now: Date): string {
  const h = now.getHours();
  const m = now.getMinutes();
  const h12 = h % 12 || 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  const minStr = String(m).padStart(2, '0');
  const day = EN_DAYS[now.getDay()]!;
  const month = EN_MONTHS[now.getMonth()]!;
  return `It is ${h12}:${minStr} ${ampm} on ${day}, ${now.getDate()} ${month} ${now.getFullYear()}.`;
}

function formatTimeDateHi(now: Date): string {
  const h = now.getHours();
  const m = now.getMinutes();
  const h12 = h % 12 || 12;
  const period = h < 4 ? 'रात' : h < 12 ? 'सुबह' : h < 17 ? 'दोपहर' : h < 20 ? 'शाम' : 'रात';
  const timePart = m === 0 ? `${period} के ${h12} बजे` : `${period} के ${h12} बजकर ${m} मिनट`;
  const day = HI_DAYS[now.getDay()]!;
  const month = HI_MONTHS[now.getMonth()]!;
  return `अभी ${timePart} हुए हैं, और आज ${day}, ${now.getDate()} ${month} ${now.getFullYear()} है।`;
}

function formatSystemEn(ctx: FaqContext): string {
  const s = ctx.system;
  if (s) {
    const cpu = Math.round(s.cpu.load);
    const ram = Math.round(s.memory.usedPercent);
    const disk = Math.round(s.disk.usedPercent);
    if (s.battery) {
      const bat = Math.round(s.battery.percent);
      return `Battery is at ${bat}%${s.battery.charging ? ' and charging' : ''}. CPU load is ${cpu}%, RAM is at ${ram}%, and disk is ${disk}% used.`;
    }
    return `CPU load is ${cpu}%, RAM is at ${ram}%, and disk is ${disk}% used.`;
  }
  const total = os.totalmem();
  const used = Math.max(0, total - os.freemem());
  const ram = total ? Math.round((used / total) * 100) : 0;
  const hours = Math.max(1, Math.round(os.uptime() / 3600));
  return `RAM usage is at ${ram}% and your laptop has been running for ${hours} hours. Check the Performance panel on the dashboard for live battery and CPU stats.`;
}

function formatSystemHi(ctx: FaqContext): string {
  const s = ctx.system;
  if (s) {
    const cpu = Math.round(s.cpu.load);
    const ram = Math.round(s.memory.usedPercent);
    const disk = Math.round(s.disk.usedPercent);
    if (s.battery) {
      const bat = Math.round(s.battery.percent);
      return `बैटरी ${bat} प्रतिशत है${s.battery.charging ? ' और चार्ज हो रही है' : ''}। सीपीयू लोड ${cpu} प्रतिशत, रैम ${ram} प्रतिशत और डिस्क ${disk} प्रतिशत इस्तेमाल हो रही है।`;
    }
    return `अभी सीपीयू लोड ${cpu} प्रतिशत है, रैम ${ram} प्रतिशत और डिस्क ${disk} प्रतिशत इस्तेमाल हो रही है।`;
  }
  const total = os.totalmem();
  const used = Math.max(0, total - os.freemem());
  const ram = total ? Math.round((used / total) * 100) : 0;
  const hours = Math.max(1, Math.round(os.uptime() / 3600));
  return `अभी रैम ${ram} प्रतिशत इस्तेमाल हो रही है और लैपटॉप ${hours} घंटे से चालू है। बैटरी और सीपीयू के लाइव आँकड़े डैशबोर्ड पर दिख रहे हैं।`;
}

function cleanOwnerName(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || /^(ankit|अंकित|user|owner|guest)$/i.test(trimmed)) return 'Akshay';
  return trimmed;
}

const isSystemStatsQuestion = (q: string, w: Set<string>, n: number): boolean => {
  if (n > 10) return false;
  if (any(w, ACTION_BLOCK)) return false;
  // Exclude general knowledge or phone/fan questions about batteries.
  if (any(w, ['phone', 'mobile', 'brightness', 'bachti', 'drain', 'kyun', 'why', 'pankha', 'fan', 'पंखा', 'पंका', 'मोबाइल', 'फोन', 'फ़ोन'])) return false;
  if (/\b(kya hoti|kya hota|what is a|how does a)\b/.test(q)) return false;

  const batteryAsk =
    /\b(what is|whats|what s|check|tell me|how much) (my |the |laptop )?battery\b/.test(q) ||
    /\bbattery (level|percent|percentage|status|left|remaining|kitni|kitna|kaisi)\b/.test(q) ||
    /(?:battery|बैटरी) (?:कैसी|कितनी|कितना|स्टेटस|कितने प्रतिशत)/.test(q) ||
    /(?:kitni|kitna|कितनी|कितना) (?:battery|बैटरी|charge|चार्ज)/.test(q) ||
    /\b(is|kya) (my |the )?(laptop|pc|battery) charging\b/.test(q) ||
    /^(battery|battery status|battery level|बैटरी|बैटरी कितनी है|बैटरी स्टेटस)$/.test(q);

  const systemAsk =
    /\b(check|show|tell me) (my |the )?(system|pc|laptop|computer|cpu|ram|memory|disk)( status| stats| health| usage| load)?\b/.test(q) ||
    /^(system status|system stats|pc status|cpu usage|ram usage|सिस्टम स्टेटस|सिस्टम का हाल)$/.test(q) ||
    /\b(how is|hows) (my |the )?(system|pc|laptop|computer)( doing| running)?\b/.test(q) ||
    /(?:system|pc|laptop|cpu|ram|सिस्टम|लैपटॉप) (?:kaisa|kaisi|kitna|kitni|कैसा|कैसी|कितना|कितनी) (?:chal raha|use ho raha|hai|चल रहा|है)/.test(q);

  return batteryAsk || systemAsk;
};

/** True when the message matches the built-in system/battery FAQ, so the route can fetch live SystemStats first. */
export function faqNeedsSystem(message: string): boolean {
  if (!message || message.length > 140) return false;
  const q = normalizeFaq(message);
  if (!q) return false;
  const words = q.split(' ').filter(Boolean);
  return isSystemStatsQuestion(q, new Set(words), words.length);
}

const ENTRIES: Entry[] = [
  {
    id: 'voice-commands',
    test: (q, w, n) =>
      n <= 12 &&
      !any(w, ['open', 'kholo', 'play', 'chalao', 'fan', 'light']) &&
      (/\b(what|which|list|show|tell)\b.*\b(voice|spoken) commands?\b/.test(q) ||
        /(?:voice|spoken|वॉइस) (?:commands?|कमांड|कमांड्स) (?:list|batao|kya|कौन|बताओ|लिस्ट|क्या)/.test(q) ||
        /\b(list of voice commands|voice command list|voice commands list)\b/.test(q) ||
        /^(voice commands|वॉइस कमांड|वॉइस कमांड्स|वॉइस कमांड बताओ)$/.test(q) ||
        /\bwhat can i say( to you| by voice| on mic)?\b/.test(q) ||
        (any(w, ['voice', 'awaaz', 'aawaz', 'bolkar', 'बोलकर', 'आवाज़', 'वॉइस']) &&
          any(w, ['command', 'commands', 'कमांड', 'कमांड्स']) &&
          any(w, ['kya', 'kaun', 'list', 'batao', 'क्या', 'कौन', 'लिस्ट', 'बताओ', 'दे', 'सकते']))),
    en:
      'You can say: "open YouTube", "open Chrome", "play a song on Spotify", "volume up", "volume down", "mute", ' +
      '"light on", "fan off", "take a screenshot", "lock my computer", or "add task study at 7 pm".',
    hi:
      'आप बोलकर कह सकते हैं: "open YouTube", "Chrome खोलो", "Spotify पर गाना चलाओ", "आवाज़ कम करो", "आवाज़ बंद करो", ' +
      '"लाइट ऑन", "पंखा बंद करो", "स्क्रीनशॉट लो", "पीसी लॉक करो" या "कल 7 बजे का रिमाइंडर लगा दो"।',
  },
  {
    id: 'capabilities',
    test: (q, w) =>
      /\bwhat (all )?(can|do) (you|u) (do|help)\b/.test(q) ||
      /\bwhat are (your|ur) (features|abilities|capabilities|skills)\b/.test(q) ||
      /\b(your|ur) (features|capabilities|abilities|commands)\b/.test(q) ||
      /\b(list of commands|command list|commands list)\b/.test(q) ||
      /\bhow can (you|u) help( me)?\b/.test(q) ||
      /\bhow many (tasks|things|jobs|commands)\b.*\b(you|u) can (perform|do|handle)\b/.test(q) ||
      /\bwhat (tasks|things|jobs|commands) can (you|u) (perform|do|handle)\b/.test(q) ||
      q === 'help' ||
      q === 'help me' ||
      (w.has('kya') && any(w, ['kar', 'kr']) && any(w, CAN) && !any(w, SELF)) ||
      (w.has('क्या') && w.has('कर') && any(w, CAN) && !any(w, SELF)) ||
      /(कमांड|command) (list|लिस्ट|बताओ|batao)/.test(q),
    en:
      'I can open apps and websites on your laptop, play songs on Spotify or YouTube, change the volume, control media, take a screenshot and lock the screen. ' +
      'With the Arduino board connected I can switch your light and fan. I also answer questions and chat. Try: open YouTube, volume down, light on.',
    hi:
      'मैं आपके लैपटॉप पर ऐप और वेबसाइट खोल सकता हूँ, Spotify या YouTube पर गाने चला सकता हूँ, वॉल्यूम और मीडिया कंट्रोल कर सकता हूँ, स्क्रीनशॉट ले सकता हूँ और स्क्रीन लॉक कर सकता हूँ। ' +
      'Arduino बोर्ड जुड़ा हो तो लाइट और पंखा भी चला सकता हूँ। सवालों के जवाब भी देता हूँ। बोलकर देखिए: open YouTube, volume कम करो, light on।',
  },
  {
    id: 'who',
    test: (q, w) =>
      /\bwho are (you|u)\b|\bwhat is your name\b|\bwhat s your name\b|\byour name\b|\bintroduce yourself\b/.test(q) ||
      (w.has('kaun') && any(w, ['tum', 'aap', 'tu']) && any(w, ['ho', 'hain', 'hai'])) ||
      /(tumhara|aapka|tera) naam/.test(q) ||
      /(तुम|आप) कौन|तुम्हारा नाम|आपका नाम|अपना परिचय/.test(q),
    en: "I'm Jarvis, your personal assistant. I run on your laptop and I can talk, answer questions, open apps and control your devices.",
    hi: 'मैं जार्विस हूँ, आपका पर्सनल असिस्टेंट। मैं आपके लैपटॉप पर चलता हूँ, बात करता हूँ, सवालों के जवाब देता हूँ, ऐप खोलता हूँ और आपके डिवाइस चलाता हूँ।',
  },
  {
    id: 'user-name',
    test: (q, w, n) =>
      n <= 8 &&
      !any(w, ['set', 'change', 'call', 'remember', 'yaad', 'rakh', 'बदलो', 'याद']) &&
      (/\bwhat (is|s) my name\b|\bwho am i\b|\bdo you know my name\b|\btell me my name\b/.test(q) ||
        /(?:mera|मेरा) (?:naam|नाम) (?:kya|क्या) (?:hai|है)/.test(q) ||
        /^(mera naam|मेरा नाम|main kaun hoon|मैं कौन हूँ|मैं कौन हूं)$/.test(q)),
    en: (ctx) => `Your name is ${cleanOwnerName(ctx.userName)}.`,
    hi: (ctx) => {
      const name = cleanOwnerName(ctx.userName);
      return name.toLowerCase() === 'akshay' ? 'आपका नाम अक्षय है।' : `आपका नाम ${name} है।`;
    },
  },
  {
    id: 'time-date',
    test: (q, w, n) => {
      if (n > 9) return false;
      if (any(w, [...ACTION_BLOCK, 'kal', 'tomorrow', 'parso', 'yesterday', 'कल', 'परसों', 'task', 'टास्क', 'study', 'meeting'])) return false;
      return (
        /\bwhat (is the |s the )?(time|date|day)( is it| today| right now| now)?\b/.test(q) ||
        /\bwhat (time|day|date) is (it|today)\b/.test(q) ||
        /\b(current|todays|today s) (time|date|day)\b/.test(q) ||
        /\b(tell me the )?(time|date) (now|right now)\b/.test(q) ||
        /^(time|date|samay|tarikh|tareekh|समय|तारीख|टाइम|समय बताओ|टाइम बताओ)$/.test(q) ||
        /(?:time|samay|waqt|टाइम|समय|वक़्त) (?:kya|kitna|batao|क्या|कितना|बताओ)/.test(q) ||
        /(?:kya|kitna|kitne|क्या|कितना|कितने) (?:time|samay|baje|टाइम|समय|बजे)/.test(q) ||
        /(?:kitne|कितने) (?:baje|बजे) (?:hain|hai|हैं|है)/.test(q) ||
        (any(w, ['aaj', 'आज']) &&
          any(w, ['kya', 'kaun', 'kaunsa', 'kitni', 'क्या', 'कौन', 'कौनसा', 'कितनी', 'batao', 'बताओ']) &&
          any(w, ['date', 'din', 'tarikh', 'tareekh', 'war', 'vaar', 'डेट', 'दिन', 'तारीख', 'वार']))
      );
    },
    en: (ctx) => formatTimeDateEn(ctx.now ?? new Date()),
    hi: (ctx) => formatTimeDateHi(ctx.now ?? new Date()),
  },
  {
    id: 'system-stats',
    test: isSystemStatsQuestion,
    en: (ctx) => formatSystemEn(ctx),
    hi: (ctx) => formatSystemHi(ctx),
  },
  {
    id: 'reply-mode',
    test: (q, w, n) =>
      n <= 14 &&
      (/\b(reply mode|voice reply mode|रिप्लाई मोड)\b/.test(q) ||
        /\b(always reply|reply only when addressed)\b/.test(q) ||
        (any(w, [...HOW, 'switch', 'change', 'badle', 'badlo', 'बदलें', 'बदलो']) &&
          (/\breply\b|रिप्लाई/.test(q)) &&
          any(w, ['mode', 'always', 'addressed', 'voice', 'मोड', 'वॉइस', 'आवाज़']))),
    en:
      'Open Settings on the dashboard, go to Personalization, and under Voice replies choose "Always reply" or "Reply only when addressed". ' +
      'To switch the AI routing mode, use the Agents page or send /model on Telegram.',
    hi:
      'डैशबोर्ड की सेटिंग्स में जाकर पर्सनलाइजेशन खोलिए, और वॉइस रिप्लाई में "हमेशा जवाब दें" या "सिर्फ नाम लेने पर जवाब दें" चुन लीजिए। ' +
      'एआई मॉडल मोड बदलने के लिए एजेंट्स पेज या टेलीग्राम पर /model का इस्तेमाल करें।',
  },
  {
    id: 'telegram-help',
    test: (q, w, n) => {
      if (n > 14) return false;
      const first = [...w][0] ?? '';
      if (OPEN.includes(first)) return false; // "open telegram" / "telegram kholo" is an app command
      if (any(w, ['bhejo', 'bhej', 'send', 'message', 'msg', 'bolo', 'keh', 'भेजो', 'भेज', 'मैसेज', 'बोलो', 'कह', 'kholo', 'khol', 'खोलो'])) return false;
      const hasTg = any(w, ['telegram', 'टेलीग्राम']);
      const ask = any(w, [...HOW, ...CAN, 'use', 'work', 'works', 'remote', 'bot', 'commands', 'command', 'control', 'link', 'connect', 'chalaye', 'chalayen', 'चलाएं', 'चलायें', 'रिमोट', 'बॉट', 'कमांड', 'इस्तेमाल', 'कनेक्ट']);
      return hasTg && ask && (any(w, [...HOW, 'remote', 'bot', 'use', 'commands', 'command', 'work', 'works', 'रिमोट', 'बॉट', 'कमांड', 'इस्तेमाल', 'चलाएं', 'चलायें']) || /\bhow (to|do|can|does)\b/.test(q));
    },
    en:
      'Open your linked Telegram bot and send /start or /ping. You can send text or voice notes to chat, /status to check your PC, ' +
      '/pc to control apps or volume, /model to switch AI mode, and /approve to confirm actions.',
    hi:
      'अपने जुड़े हुए टेलीग्राम बॉट में /start या /ping भेजें। वहाँ से आप टेक्स्ट या वॉइस नोट भेजकर बात कर सकते हैं, /status से पीसी का हाल देख सकते हैं, ' +
      '/pc से ऐप या आवाज़ चला सकते हैं और /approve से मंज़ूरी दे सकते हैं।',
  },
  {
    id: 'how-are-you',
    test: (q, w, n) =>
      n <= 5 &&
      (/\bhow are (you|u)\b|\bhow r u\b|\bhow do you do\b/.test(q) ||
        /\bkaise (ho|hain aap|ho aap|ho tum)\b|\bkya haal\b|\bkese ho\b/.test(q) ||
        /कैसे हो|कैसे हैं आप|क्या हाल|^कैसा है$|कैसे हैं$/.test(q)),
    en: "I'm doing great, thank you. How can I help you?",
    hi: 'मैं बिल्कुल ठीक हूँ, शुक्रिया। बताइए, मैं क्या कर सकता हूँ?',
  },
  {
    id: 'greeting',
    test: (_q, w, n) => {
      const GREET = ['hello', 'hi', 'hii', 'hey', 'hallo', 'namaste', 'namaskar', 'yo', 'हैलो', 'हेलो', 'हेल्लो', 'हाय', 'नमस्ते', 'नमस्कार'];
      return n <= 3 && any(w, GREET) && [...w].every((x) => GREET.includes(x) || ['jarvis', 'जार्विस', 'जारविस'].includes(x));
    },
    en: "Hello! I'm here. What can I do for you?",
    hi: 'नमस्ते! मैं यहीं हूँ। बताइए, क्या करूँ?',
  },
  {
    id: 'thanks',
    test: (q, _w, n) =>
      n <= 5 &&
      (/^(thanks|thank you|thankyou|thanks a lot|thank you so much|thx|ty)$/.test(q) ||
        /^(shukriya|dhanyavaad|dhanyawad|shukriya jarvis|bahut shukriya)$/.test(q) ||
        /^(शुक्रिया|धन्यवाद|बहुत शुक्रिया|थैंक यू|थैंक्स)$/.test(q)),
    en: "You're welcome. Tell me if you need anything else.",
    hi: 'कोई बात नहीं। और कुछ चाहिए तो बताइए।',
  },
  {
    id: 'open-apps',
    test: (_q, w, n) => {
      const first = [...w][0] ?? '';
      if (OPEN.includes(first)) return false; // "open youtube" is a command, not a question
      if (any(w, ['kholo', 'खोलो']) && !any(w, [...HOW, ...CAN, 'kya', 'क्या'])) return false; // "chrome kholo" is a command
      const target = any(w, ['app', 'apps', 'application', 'website', 'websites', 'site', 'youtube', 'chrome', 'spotify', 'ऐप', 'ऐप्स', 'यूट्यूब', 'क्रोम', 'वेबसाइट', 'साइट']);
      const ability = any(w, ['can', 'could', ...HOW, ...CAN]);
      return n <= 12 && target && ability && any(w, OPEN);
    },
    en: 'Yes. Say "open YouTube", "Chrome kholo" or "open Notepad" and I launch it on your laptop. If the app is not installed I offer to open its website. You can also say "play a song on Spotify".',
    hi: 'हाँ। बोलिए "open YouTube", "Chrome खोलो" या "Notepad open करो", मैं आपके लैपटॉप पर खोल दूँगा। ऐप न मिले तो वेबसाइट खोलने के लिए पूछूँगा। "Spotify पर गाना चलाओ" भी बोल सकते हैं।',
  },
  {
    id: 'voice-help',
    test: (q, w, n) =>
      n <= 14 &&
      ((any(w, HOW) && any(w, ['wake', 'talk', 'speak', 'voice', 'mic', 'activate', 'baat', 'bolu', 'bolun', 'jagau', 'jagaun', 'बात', 'बोलूं', 'बोलूँ', 'जगाऊं', 'जगाऊँ', 'वॉइस', 'माइक', 'आवाज़'])) ||
        /\bhow (do|can|to) i (talk|speak|wake|start|use|activate)\b/.test(q)),
    en: 'Click once anywhere on the page so voice is unlocked, then say "Hey Jarvis", clap twice, or press Space to wake me. After that just talk. Chrome must have the microphone allowed for this site.',
    hi: 'पेज पर एक बार क्लिक करिए ताकि आवाज़ चालू हो जाए, फिर "हे जार्विस" बोलिए, दो बार ताली बजाइए या Space दबाइए। उसके बाद सीधे बात करिए। Chrome में इस साइट के लिए माइक की इजाज़त होनी चाहिए।',
  },
  {
    id: 'device-help',
    test: (_q, w, n) => {
      const first = [...w][0] ?? '';
      if (['light', 'fan', 'lights', 'लाइट', 'पंखा'].includes(first) && !any(w, [...HOW, ...CAN, 'can'])) return false; // "light on" is a command
      const dev = any(w, ['light', 'lights', 'fan', 'led', 'bulb', 'lamp', 'pankha', 'batti', 'लाइट', 'पंखा', 'बत्ती']);
      const ask = any(w, [...HOW, ...CAN, 'can', 'could']);
      return n <= 12 && dev && ask;
    },
    en: 'Say "light on", "light off", "fan on" or "fan off". It works through the Arduino board, so the board must be plugged into a USB port of this laptop.',
    hi: 'बोलिए "लाइट ऑन", "लाइट ऑफ", "fan on" या "fan off"। ये Arduino बोर्ड से चलता है, इसलिए बोर्ड इस लैपटॉप के USB में लगा होना चाहिए।',
  },
];

/** A built-in answer for `message`, or null (then the normal chat flow answers). */
export function matchFaq(message: string, ctx: FaqContext = {}): FaqHit | null {
  if (!message || message.length > 140) return null;
  const q = normalizeFaq(message);
  if (!q) return null;
  const words = q.split(' ').filter(Boolean);
  if (words.length > 14) return null;
  const w = new Set(words);
  for (const e of ENTRIES) {
    if (e.test(q, w, words.length)) {
      const hindi = isHindi(q, w);
      const raw = hindi ? e.hi : e.en;
      const text = typeof raw === 'function' ? raw(ctx, q, w) : raw;
      return { id: e.id, text, hindi };
    }
  }
  return null;
}
