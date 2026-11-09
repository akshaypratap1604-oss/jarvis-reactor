/**
 * Telegram remote control: message the bot from your phone and Jarvis runs it on the PC.
 *
 * Safety rules (all enforced here, none are optional):
 *  - Only the owner is obeyed: TELEGRAM_OWNER_ID from .env (checked on EVERY message), else the ONE private chat
 *    pinned in data/telegram.json. Everybody else is ignored silently (only a note without content goes to the log).
 *  - Only the whitelisted PcController actions can run. Text is never turned into a shell command.
 *  - shutdown / restart need a second message (/confirm) within 30 s.
 *  - Messages that were waiting while the server was off are skipped on start (old commands never replay).
 *  - TELEGRAM_REMOTE=off disables the whole thing.
 * Anything that is not a command is answered by Jarvis the AI.
 */
import type { TelegramProvider, IncomingMessage } from '../ai/providers/telegram.js';
import type { PcAction, PcController, PcResult } from '../pc/controller.js';
import { contactKey, maskNumber, type ContactStore } from '../pc/contacts.js';
import { APP_PACKAGES, TYPEABLE_HINT, typeableText, type PhoneAction, type PhoneResult } from '../pc/adb.js';
import { parsePhoneMedia } from '../pc/phone-media.js';
import { cleanUsername, type InstagramHandles } from '../pc/instagram.js';
import type { ActivityType } from '../activity.js';
import type { Permission, TelegramAccess } from './access.js';
import { AGENT_LINES, AGENTS, agentById, classify, parseAgentCommand, resolveAgent, type AgentId, type AgentParse } from '../agents/shared.js';
import { formatEvents, type AgentLog } from '../agents/log.js';
import { AGENT_PERMISSION, type AgentRunner } from '../agents/runner.js';
import { healthLine, type AgentHealth } from '../agents/health.js';

const CONFIRM_WINDOW_MS = 30_000;
const IDLE_RETRY_MS = 15_000;
const ERROR_RETRY_MS = 5_000;
const POLL_SECONDS = 25;

export type Parsed =
  | { kind: 'help' }
  | { kind: 'ping' }
  | { kind: 'confirm'; soft?: boolean }
  | { kind: 'pc'; action: PcAction; dangerous?: boolean; then?: PcAction[] }
  | { kind: 'say'; text: string }
  /** `then`: text that came after the number in the same message; it is run as its own command once the contact is saved. */
  | { kind: 'contact_save'; name: string; number: string; then?: string }
  | { kind: 'contacts' }
  /** An action on the connected phone that needs no go-ahead (open an app, end a call). */
  | { kind: 'phone'; action: PhoneAction }
  /** A call to a person from the connected phone: asks "pakka?" first. `to` is a number or a saved contact name. */
  | { kind: 'phone_call'; via: 'phone' | 'whatsapp'; to: string }
  /** An Instagram DM from the connected phone: asks "pakka?" first. `to` is a saved name or an @username. */
  | { kind: 'insta_message'; to: string; text: string }
  | { kind: 'insta_save'; name: string; username: string }
  | { kind: 'status' }
  | { kind: 'myaccess' }
  | { kind: 'agents' }
  | { kind: 'agentlog'; agent: string }
  | { kind: 'last' }
  | { kind: 'errors' }
  | { kind: 'health' }
  | { kind: 'router'; cmd: 'model' | 'why' | 'models' | 'usage' | 'report'; arg: string }
  | { kind: 'stop' }
  | { kind: 'resume' }
  | { kind: 'approvals'; cmd: 'list' | 'approve' | 'reject'; arg: string }
  | { kind: 'agent'; parse: AgentParse }
  | { kind: 'ask'; text: string };

export const HELP_TEXT = [
  'Jarvis remote ✅',
  '',
  '📇 Contact (sirf ek baar number):',
  '/contact mummy 9876543210   (ya: /contact 9876543210 mummy)',
  '/contacts  -> saved naam dekho (dashboard ke Contacts wale hi)',
  '/status  -> last 5 kaam (Telegram + dashboard)',
  '/myaccess  -> aapki permissions',
  '',
  '🤖 Agents:',
  '/agents  -> saare agents aur unka status',
  '/agent <naam> <kaam>  -> jaise: /agent media Kesariya chalao, /agent comms papa ko call karo, /agent home light on',
  '/log <agent>  -> us agent ke last 10 events (jaise /log media)',
  '/last  -> sab agents ke last 10 events',
  '/errors  -> last 10 errors',
  '/models  -> kaun sa model kis kaam me, Claude connected hai ya nahi',
  '/model <auto|local|fast|strong|top>  -> model ka mode (sirf owner)',
  '/why  -> last jawab kis model se aaya aur kyun',
  '/usage  -> is mahine ka use aur Claude ka kharcha',
  '/report  -> Jarvis ka chhota status report',
  '',
  '🛑 /stop  -> sab kaam turant roko (kill switch, sirf owner)   /resume -> wapas chalu',
  '📝 /approvals  -> pending approvals   /approve A1   /reject A1  (sirf owner)',
  '/health  -> kaun se agents abhi kaam nahi kar sakte, aur kyun',
  '',
  '💻 PC se kuch bhi: /pc <kaam>',
  '/pc screenshot   /pc mummy screenshot   /pc mummy main late aaunga',
  '/pc open chrome   /pc volup   /pc lock   /pc spotify <gaana>',
  '/pc youtube faded 1.5x 1080p   (speed 0.25x-2x, quality 144p-2160p, dono optional)',
  '',
  '📱 Phone se kuch bhi: /phone <kaam>',
  '/phone mummy call   /phone whatsapp call mummy   /phone 9917793216 call',
  '/phone open instagram   /phone screenshot   /phone end',
  '/phone insta akshay hello   (pehle /insta akshay _akshay1604)',
  '',
  'Naam ek baar save ho gaya to number dobara nahi dena. Risky kaam (WhatsApp bhejna, call, shutdown) pe pehle "haan" / /confirm puchta hu.',
  'Purane short commands bhi chalte hain: /lock /mute /volup /voldown /play /next /prev /minimize /open /close /url /type /light /fan /shutdown /restart /cancel',
  'Ya seedha likho: "chrome kholo", "mummy ko whatsapp pe screenshot bhej do". Baaki sab Jarvis AI se baat.',
].join('\n');

const PC_HINT = 'PC ke liye aise likho:\n/pc screenshot\n/pc mummy screenshot  (WhatsApp pe bhejna)\n/pc mummy main late aaunga\n/pc open chrome\n/pc volup';
/** Everything the PC side can do, for "/pc help" or "/pc ki sari command bata". */
const PC_HELP = [
  '💻 PC ke saare commands (/pc ke baad likho):',
  'Screen: /pc screenshot   /pc lock   /pc minimize',
  'Apps/website: /pc open chrome   /pc close notepad   /pc open youtube.com   /pc url https://...',
  'Google search: /pc search ipl score',
  'YouTube: /pc youtube faded 1.5x 1080p   (speed 0.25x-2x, quality 144p-2160p, dono optional)',
  'Spotify: /pc spotify kesariya',
  'Music: /pc play   /pc next   /pc prev',
  'Volume: /pc volup   /pc voldown   /pc mute   /pc volume 40',
  'Brightness: /pc brightness 40   /pc brightness up   /pc brightness down',
  'Type karna: /pc type hello world',
  'Light/Fan (Arduino): /pc light on   /pc fan off',
  'WhatsApp (PC se): /pc mummy screenshot   /pc mummy main late aaunga',
  'Band/Restart: /pc shutdown   /pc restart   (phir /confirm)   /pc cancel',
].join('\n');
/** "help", "commands", "sari command bata", "kya kya kar sakta hai": the person wants the list. */
const WANTS_LIST = /^(?:help|commands?|list|menu|\?)$|\b(?:sari|saari|sare|saare|sab|sabhi|all)\b.*\bcommands?\b|\bcommands?\b.*\b(?:bata\w*|baata\w*|btao|bta|dikha\w*|list|kya)\b|\bkya kya\b/i;

const PHONE_HINT = 'Phone ke liye aise likho:\n/phone mummy call\n/phone whatsapp call mummy\n/phone 9917793216 call\n/phone open instagram\n/phone screenshot\n/phone end\n/phone insta akshay hello';

const WA_WORD = /\b(?:whatsapp|whats app|watsapp|whatsap|watsap|whtsapp|wtsp|wp)\b/;
/** "<someone> ko message/msg kar ..." (a person, then "ko", then a message word). */
const MSG_TO = /\b[a-z]+(?: ji)? (?:ko|k|ku) (?:ek )?(?:message|msg|mesage|massage|messege|msj|text)\b/;
/** Words that come right before "ko" but are not a person. */
const NOT_A_NAME = /^(?:is|us|isko|usko|screenshot|ss|whatsapp|message|msg|text|photo|pic|image|isse|ise|ye|yeh|wo|woh|mujhe|mujh|muje|mere|mereko|meko|hum|humko|sab|kis|kisi|telegram)$/;
/** "screenshot lekar mummy ko bhej de": a screenshot sent to a person (not to "mujhe") goes over WhatsApp. */
const SHOT_TO =
  /\b(?:screenshot|screen shot|ss)\b.*\b(?!(?:is|us|isko|usko|mujhe|mujh|muje|mere|mereko|meko|hum|humko|telegram)\b)[a-z]+(?: ji)? (?:ko|k|ku)\b.*\b(?:bhej\w*|send|de ?do|de de|dedo)\b|\b(?!(?:is|us|isko|usko|mujhe|mujh|muje|mere|mereko|meko|hum|humko|telegram)\b)[a-z]+(?: ji)? (?:ko|k|ku) (?:ek )?(?:screenshot|screen shot|ss)\b/;

/**
 * "screenshot le kar whatsapp ma mummy ko send kar de", "mummy ko whatsapp pe bol do ki main late aaunga",
 * "send screenshot to papa on whatsapp". Only messages that name WhatsApp are taken, so normal chat stays chat.
 */
export function parseWhatsapp(raw: string): Parsed | null {
  const t = raw.toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  // "mummy ko message kar ..." also means WhatsApp, even without the word.
  if (!WA_WORD.test(t) && !MSG_TO.test(t) && !SHOT_TO.test(t)) return null;
  // The message text: a quoted part, else whatever follows "ki"/"bol do ki"/"that", else what follows "message kar do".
  const textMatch =
    raw.match(/["“”]\s*([^"“”]+?)\s*["“”]?\s*$/) ??
    raw.match(/^.*?\b(?:bol (?:do|de) ki|bolo ki|keh (?:do|de) ki|likh (?:do|de) ki|ki|that|bol (?:do|de)|likh (?:do|de)|bolo|saying)\s+(.+)$/i) ??
    raw.match(/\b(?:message|msg|mesage|massage|messege|msj|text)\s+(?:kar|kr|bhej|send)\s*(?:do|de|o|dena)?\s+(.+)$/i);
  const text = textMatch?.[1]?.trim().replace(/^["“']|["”']$/g, '') ?? '';
  const headRaw = textMatch ? raw.slice(0, raw.length - textMatch[1]!.length) : raw;
  const head = headRaw.toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const wantsShot = /\b(?:screenshot|screen shot|ss|screen ki photo)\b/.test(head);
  let name: string | null = null;
  const re = /\b([a-z]+(?: ji)?) (?:ko|k|ku)\b/g;
  for (let m = re.exec(head); m; m = re.exec(head)) {
    if (!NOT_A_NAME.test(m[1]!)) {
      name = m[1]!;
      break;
    }
  }
  name ??= head.match(/\bto ([a-z]+)\b/)?.[1] ?? null;
  if (name && NOT_A_NAME.test(name)) name = null;
  const wantsSend = wantsShot || Boolean(text) || /\b(?:bhej\w*|send|msg|message|kar (?:do|de)|kr (?:do|de))\b/.test(head);
  if (!wantsSend) return null; // "whatsapp kya hota hai" is a question for the AI, not a command
  if (!name) return { kind: 'say', text: 'Kisko bhejna hai? Aise likho: "mummy ko whatsapp pe screenshot bhej do" ya "papa ko whatsapp kar do ki main aa raha hu".' };
  if (!wantsShot && !text) return { kind: 'say', text: `${name} ko kya bhejna hai? Aise likho: "${name} ko whatsapp kar do ki ..." ya "${name} ko whatsapp pe screenshot bhej do".` };
  return { kind: 'pc', action: { action: 'whatsapp_send', to: name, ...(text ? { text } : {}), ...(wantsShot ? { screenshot: true } : {}) }, dangerous: true };
}

/** "mummy ka number 9876543210 save kar do", "save contact papa +91 98765 43210". */
function parseContactSave(raw: string): Parsed | null {
  const t = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  const num = '(\\+?\\d[\\d -]{8,16}\\d)';
  const m =
    t.match(new RegExp(`^(?:save contact|contact save|add contact)\\s+([a-z ]{2,30}?)\\s+${num}$`)) ??
    t.match(new RegExp(`^([a-z ]{2,30}?) (?:ka|ki|ke) (?:number|no|num|whatsapp number|whatsapp)\\s+${num}(?:\\s+(?:save|add)(?: kar(?:o|do| do| de)| kr(?: do| de)?)?)?$`));
  return m ? { kind: 'contact_save', name: m[1]!.trim(), number: m[2]! } : null;
}

const CALL_WORD = /\b(?:call|cal|dial)\b/;
const PHONE_WORD = /\b(?:phone|mobile|mob|fone|mobail)\b/;
const END_WORD = /\b(?:kaat\w*|kat|cut|end|disconnect|hang ?up|rakh\w*|band)\b/;
const OPEN_WORD = /\b(?:khol\w*|open|launch|chalu|start|chala\w*)\b/;
/** "kr", "kar do", "lagao": the sentence is an order, not a remark like "phone par call aa raha hai". */
const CALL_DO = /\b(?:kr|kar\w*|karo|lagao|laga\w*|dial)\b/;
const PHONE_SHOT = /\b(?:screenshot|screen shot|ss|screen)\b/;
/** Other jobs in the same sentence as "open an app on the phone": the bot cannot do those, so it must not pretend. */
const EXTRA_TASK = /\b(?:message|msg|bhej\w*|send|screenshot|screen shot|like|comment|follow|post|reels?|video|gaana|song|call)\b/;
const ONE_TASK =
  'Ek message me ek hi kaam ho sakta hai. Phone par app kholne ke liye likho "phone me instagram khol", Instagram message ke liye: instagram pa akshay ko message kr "hello", aur phone ki screen dekhne ke liye "phone ka screenshot bhej".';
const PHONE_NUMBER = /(\+?\d[\d -]{8,16}\d)/;
/** "mummy ko call kr", "whatsapp se mummy ko call kr", "papa ji ko whatsapp pe call lagao". */
const CALL_NAME = /\b([a-z]{2,20}(?: ji)?) (?:ko|k|ku) (?:(?:whatsapp|whats app|watsapp|whatsap|watsap|whtsapp|wtsp|wp) (?:(?:pe|pa|par|se|ma|me|mein) )?)?(?:ek )?(?:call|cal|dial)\b/;
const PHONE_APPS: [string, RegExp][] = [
  ['whatsapp', WA_WORD],
  ...Object.keys(APP_PACKAGES)
    .filter((name) => name !== 'whatsapp')
    .map((name): [string, RegExp] => [name, new RegExp(`\\b${name}\\b`)]),
];

const INSTA_WORD = /\b(?:instagram|insta|instagarm|instgram)\b/;
/** "message", "msg", "dm", and the usual misspellings (messeage, mesage, messege, massage). */
const DM_WORD = /\b(?:m[ea]s{1,2}[ea]{0,3}ges?|msgs?|dm|text|msj)\b/;
/** Words that can sit right before "ko" in these sentences without being the person. */
const NOT_A_PERSON = /^(?:instagram|insta|phone|pa|pe|par|me|ma|mein|kr|kar|karke|ke|ki|aur|or|and|bhej|de|do)$/;

/**
 * "instagram pa akshay ko message kr \"hello\"", "akshay ko message bhej de instagram pa \"ma Jarvis hu\"",
 * "mere phone pa instagram open kar ke message kr akshay ko ki maine kam kr diya h aur muje screenshot bhej".
 * Needs the word Instagram and a message word (WhatsApp stays the default for "<name> ko message ..."), a person
 * (a saved name or an @username) and the text: a quoted part, else whatever follows "ki".
 */
export function parseInstagram(raw: string): Parsed | null {
  const t = raw.replace(/\s+/g, ' ').trim();
  const low = t.toLowerCase();
  if (!INSTA_WORD.test(low) || WA_WORD.test(low) || !DM_WORD.test(low)) return null;
  let to: string | null = null;
  for (const m of low.matchAll(/(?:^| )(@?[a-z0-9._]{2,30})(?: ji)? (?:ko|k|ku)(?= |$)/g)) {
    const name = m[1]!;
    if (!NOT_A_NAME.test(name) && !NOT_A_PERSON.test(name)) {
      to = name;
      break;
    }
  }
  if (!to) return { kind: 'say', text: 'Kisko message bhejna hai? Aise likho: instagram pa akshay ko message kr "hello"' };
  // Double quotes wrap the text. Single quotes do too, but only when they stand apart from the words ('ma ghar pa hu'),
  // so an apostrophe inside a word ("it's") belongs to the text and is refused later, never cut off.
  const quoted = (t.match(/["“”]([^"“”]{1,300})["“”]/) ?? t.match(/(?:^|[\s:(])['‘]([^'‘’]{1,300})['’](?=$|[\s.,!?)])/))?.[1]?.trim();
  let text = quoted;
  if (!text) {
    const after = t.match(/\bki\s+(.+)$/i)?.[1] ?? '';
    // "... ki maine kam kr diya h aur muje screenshot bhej": the screenshot part is not message text (the bot sends proof anyway).
    text = after
      .replace(/\s+(?:aur|or|and|phir|fir)\s+.*(?:screenshot|screen shot|\bss\b).*$/i, '')
      .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
      .trim();
  }
  if (!text) {
    // Spoken form with no "ki": "akshay ko instagram pe message kar main ghar pahunch gaya hun" -> the words after the verb.
    const spoken = t.match(/\b(?:message|msg|dm)\s+(?:kr|kar|karo|kardo|bhej|bhejo|de|do)(?:\s+(?:do|de))?\s+(.+)$/i)?.[1]?.trim();
    if (spoken && !/^\S+\s+(?:ko|k|ku)\b/i.test(spoken) && !/^(?:aur|or|and)\b/i.test(spoken)) text = spoken.replace(/^(?:me|ma|mai)\s/i, 'main ');
  }
  if (!text) return { kind: 'say', text: `${to} ko kya bhejna hai? Aise likho: instagram pa ${to} ko message kr "hello"` };
  return { kind: 'insta_message', to, text };
}

/**
 * Things to do on the connected phone (adb): "9917793216 ko call kr", "whatsapp se mummy ko call kr",
 * "phone ma whatsapp open kr 9917793216 pa call kr", "call kaat do", "phone me youtube khol".
 * A call needs a number or a saved contact, and is confirmed before it is placed.
 */
export function parsePhone(raw: string): Parsed | null {
  const t = raw.toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (CALL_WORD.test(t)) {
    const number = t.match(PHONE_NUMBER);
    if (!number && END_WORD.test(t)) return { kind: 'phone', action: { action: 'end_call' } };
    const via = WA_WORD.test(t) ? 'whatsapp' : 'phone';
    if (number) {
      const digits = number[1]!.replace(/[ -]/g, '');
      if (!/^\+?\d{10,13}$/.test(digits)) return { kind: 'say', text: 'Number samajh nahi aaya. 10 digit wala mobile number likho, jaise: 9917793216 ko call kr' };
      return { kind: 'phone_call', via, to: digits };
    }
    const name = t.match(CALL_NAME)?.[1];
    if (name && !NOT_A_NAME.test(name) && !PHONE_WORD.test(name)) return { kind: 'phone_call', via, to: name };
    if ((WA_WORD.test(t) || PHONE_WORD.test(t)) && CALL_DO.test(t)) {
      return { kind: 'say', text: 'Kisko call karna hai? Aise likho: "9917793216 ko call kr" ya "whatsapp se mummy ko call kr".' };
    }
    return null; // "call me later" is just chat
  }
  const app = PHONE_APPS.find(([, re]) => re.test(t));
  if (PHONE_WORD.test(t) && PHONE_SHOT.test(t)) {
    // "phone ka screenshot bhej" is one job; "phone me instagram khol ... aur screenshot bhej" is two.
    if (OPEN_WORD.test(t) && app) return { kind: 'say', text: ONE_TASK };
    return { kind: 'phone', action: { action: 'screenshot' } };
  }
  if (PHONE_WORD.test(t) && OPEN_WORD.test(t) && app) {
    if (EXTRA_TASK.test(t)) return { kind: 'say', text: ONE_TASK };
    return { kind: 'phone', action: { action: 'open_app', name: app[0] } };
  }
  return null;
}

const NUM_RE = '(\\+?\\d[\\d -]{8,16}\\d)';
const say = (text: string): Parsed => ({ kind: 'say', text });

/**
 * The part after "/contact": name then number, number then name, and even a command stuck on behind
 * ("mummy 9917793216 mummy ko whatsapp pe screenshot bhej do"): the contact is saved and the rest runs afterwards.
 */
function contactArg(arg: string): Parsed | null {
  const a = arg.replace(/\s+/g, ' ').trim();
  const numFirst = a.match(new RegExp(`^${NUM_RE}\\s+([^\\d+][^\\d]*?)$`));
  if (numFirst) return { kind: 'contact_save', name: numFirst[2]!.trim(), number: numFirst[1]! };
  const nameFirst = a.match(new RegExp(`^([^\\d+]+?)\\s+${NUM_RE}(?:\\s+([\\s\\S]+))?$`));
  if (!nameFirst) return null;
  let then = nameFirst[3]?.trim();
  // A stray, unpaired quote left over from copying: drop it.
  if (then && (then.match(/["“”]/g)?.length ?? 0) % 2 === 1) then = then.replace(/["“”]\s*$/, '').trim();
  return { kind: 'contact_save', name: nameFirst[1]!.trim(), number: nameFirst[2]!, ...(then ? { then } : {}) };
}

/**
 * Small Hinglish words that are also contact nicknames ("ma" = mummy, "di" = didi): in "/pc ma youtube ma ..." the "ma"
 * means "in". They only count as a person when that exact word was saved as the name.
 */
const SHORT_WORDS = new Set(['ma', 'me', 'mein', 'di', 'pe', 'pa', 'par', 'se', 'ko', 'ka', 'ki', 'ke', 'ek', 'bro']);
function isContactWord(word: string, names: string[]): boolean {
  const w = word.toLowerCase();
  if (names.includes(w)) return true; // saved under exactly this name
  return !SHORT_WORDS.has(w) && names.includes(contactKey(w));
}

/** YouTube words in a loose sentence: "ma youtube ma video play kr de alan walker ki" -> play "alan walker". */
const YT_FILLER = new Set([
  'youtube', 'yt', 'ma', 'me', 'mein', 'mai', 'pe', 'pa', 'par', 'on', 'in', 'se', 'video', 'videos', 'vdo', 'play', 'kr', 'kro', 'kar', 'karo',
  'kardo', 'krdo', 'de', 'do', 'dena', 'dijiye', 'chalao', 'chala', 'chalado', 'lagao', 'laga', 'lagado', 'bajao', 'baja', 'dekhna', 'dikhao',
  'ki', 'ka', 'ke', 'ko', 'ek', 'koi', 'mera', 'mere', 'meri', 'mujhe', 'please', 'plz', 'pls', 'gaana', 'gana', 'song', 'songs', 'music', 'wala', 'wali',
  'open', 'khol', 'kholo', 'aur', 'or', 'and', 'the', 'a', 'pc', 'laptop', 'computer',
]);
export function youtubeIntent(raw: string): Parsed | null {
  const t = raw.toLowerCase().replace(/[!?,"“”]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\b(?:youtube|yt)\b/.test(t) || !/\b(?:play|chala\w*|laga\w*|baja\w*|dikhao|dekhna)\b/.test(t)) return null;
  // Speed/quality words ("1.5x", "1080p") stay for youtubeOptions; the filler around the song name goes.
  const words = t
    .split(' ')
    .map((w) => w.replace(/\.+$/, ''))
    .filter((w) => w && !YT_FILLER.has(w));
  if (!words.length) return say('YouTube pe kya chalana hai? Aise likho: /pc youtube alan walker faded  (ya: /pc youtube faded 1.5x 1080p)');
  return { kind: 'pc', action: ytAction(words.join(' ')) };
}

/** Commands that must not be re-read as "/pc <command>" (no loops). */
const ROUTERS = new Set(['pc', 'phone', 'mobile', 'contact', 'contacts', 'start', 'help']);

/**
 * "/pc <anything>": the job runs on the PC. The first word may be a saved contact (then it is a WhatsApp from the PC),
 * or the name of any normal command ("/pc screenshot", "/pc open chrome"), or a whole sentence.
 */
function forcedPc(arg: string, names: string[]): Parsed {
  const a = arg.replace(/\s+/g, ' ').trim();
  if (!a || WANTS_LIST.test(a)) return say(PC_HELP);
  const [first = '', ...words] = a.split(' ');
  const rest = words.join(' ');
  // "/pc mummy screenshot", "/pc mummy ko whatsapp pe screenshot bhej do", "/pc mummy main late aaunga"
  if (isContactWord(first, names)) {
    const msg = rest
      .replace(/^(?:ko|k|ku)\s+/i, '')
      .replace(/^(?:whatsapp|whats app|watsapp|wp)\s+(?:(?:pe|pa|par|me|ma|mein|se)\s+)?/i, '')
      .trim();
    if (!msg) return say(`${first} ko kya bhejna hai? Aise likho: /pc ${first} screenshot  ya  /pc ${first} main late aaunga`);
    const wa = parseWhatsapp(`${first} ko whatsapp ${msg}`);
    if (wa?.kind === 'pc') return wa;
    const text = msg.replace(/^(?:ki|ke|that)\s+/i, '').replace(/^["“”']|["“”']$/g, '').trim();
    return { kind: 'pc', action: { action: 'whatsapp_send', to: first, text }, dangerous: true };
  }
  const key = first.toLowerCase().replace(/^\//, '');
  if (/^[a-z_]+$/.test(key) && !ROUTERS.has(key)) {
    const direct = slash(key, rest, names);
    if (direct && direct.kind !== 'help') return direct;
  }
  return parseWhatsapp(a) ?? brightnessAction(a) ?? withVolume(a) ?? natural(a) ?? youtubeIntent(a) ?? say(PC_HINT);
}

/**
 * "/phone <anything>": the job runs on the connected phone (adb): calls, apps, screenshot, Instagram DM.
 * "/phone mummy call", "/phone whatsapp call mummy", "/phone 9917793216 call", "/phone open instagram", "/phone end".
 */
/** "instagram pa 3 reel dekh kar like kar", "phone me youtube pe <song> play kar": see pc/phone-media.ts. */
function mediaParsed(text: string): Parsed | null {
  const action = parsePhoneMedia(text);
  return action ? { kind: 'phone', action } : null;
}

function forcedPhone(arg: string): Parsed {
  const a = arg.replace(/\s+/g, ' ').trim();
  if (!a || WANTS_LIST.test(a)) return say(PHONE_HINT);
  const low = a.toLowerCase();
  const media = mediaParsed(`phone ${low}`);
  if (media) return media;
  if (/^(?:screenshot|screen shot|ss|screen)$/.test(low)) return { kind: 'phone', action: { action: 'screenshot' } };
  if (/^(?:call\s+)?(?:end|cut|hang ?up|kaat\w*|band)(?:\s+(?:kr|kar\w*|karo|do|de))*$/.test(low)) return { kind: 'phone', action: { action: 'end_call' } };
  // Open an app: "open instagram", "instagram khol".
  const open = low.match(/^(?:open|khol\w*|launch)\s+(.+)$/) ?? low.match(/^(.+?)\s+(?:khol\w*|open|chalu)$/);
  if (open?.[1]) {
    const app = PHONE_APPS.find(([, re]) => re.test(open[1]!));
    if (app) return { kind: 'phone', action: { action: 'open_app', name: app[0] } };
    return say(`"${open[1]}" app mujhe nahi mila. Ye apps khol sakta hu: ${Object.keys(APP_PACKAGES).join(', ')}`);
  }
  // Instagram DM: "/phone insta akshay hello" or the longer sentence forms.
  const dm = a.match(/^(?:insta|instagram)\s+@?(\S+)\s+([\s\S]+)$/i);
  if (dm && !OPEN_WORD.test(dm[2]!.toLowerCase())) {
    return { kind: 'insta_message', to: dm[1]!, text: dm[2]!.trim().replace(/^["“”'‘]|["“”'’]$/g, '') };
  }
  if (INSTA_WORD.test(low) && DM_WORD.test(low)) {
    const insta = parseInstagram(a);
    if (insta) return insta;
  }
  // A call: a number or a saved name, "call" can come before or after, "whatsapp" picks the WhatsApp call.
  if (CALL_WORD.test(low)) {
    const via = WA_WORD.test(low) ? 'whatsapp' : 'phone';
    const number = low.match(PHONE_NUMBER);
    if (number) {
      const digits = number[1]!.replace(/[ -]/g, '');
      if (!/^\+?\d{10,13}$/.test(digits)) return say('Number samajh nahi aaya. 10 digit wala mobile number likho, jaise: /phone 9917793216 call');
      return { kind: 'phone_call', via, to: digits };
    }
    const who = low
      .replace(WA_WORD, ' ')
      .replace(/\b(?:call|cal|dial|kr|kar\w*|karo|lagao|laga\w*|ko|se|pe|pa|par|me|ma|mein|phone|mobile|fone)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (/^[a-z]{2,20}(?: ji)?$/.test(who) && !NOT_A_NAME.test(who)) return { kind: 'phone_call', via, to: who };
    return say('Kisko call karna hai? Aise likho: /phone mummy call  ya  /phone 9917793216 call');
  }
  if (/\b(?:message|msg|text|bhej\w*|send)\b/.test(low)) {
    return say('Phone se WhatsApp message abhi nahi hota (phone se sirf call, app kholna, screenshot, Instagram DM). WhatsApp message PC se bhejne ke liye: /pc mummy main late aaunga');
  }
  return parsePhone(`phone ${a}`) ?? say(PHONE_HINT);
}

/**
 * "faded alan walker 1.5x 1080p" -> the song plus the player settings. The quality needs a "p" (or 4k / 2k / full hd / hd)
 * so numbers inside a song title stay in the title; the speed is "1.5x", "speed 1.5", "1.5 speed" or "double speed".
 */
export function youtubeOptions(raw: string): { query: string; speed?: number; quality?: number } {
  let q = ` ${raw.replace(/\s+/g, ' ').trim()} `;
  let quality: number | undefined;
  let speed: number | undefined;
  const qm = q.match(/\s(?:(144|240|360|480|720|1080|1440|2160)\s?p|(4k)|(2k)|(full ?hd|fhd)|(hd))(?=\s)/i);
  if (qm) {
    quality = qm[1] ? Number(qm[1]) : qm[2] ? 2160 : qm[3] ? 1440 : qm[4] ? 1080 : 720;
    q = q.replace(qm[0], ' ');
  }
  const sm = q.match(/\s(\d*\.?\d{1,2})\s?x(?=\s)/i) ?? q.match(/\sspeed\s+(\d*\.?\d{1,2})(?=\s)/i) ?? q.match(/\s(\d*\.?\d{1,2})\s+speed(?=\s)/i);
  if (sm) {
    const n = Number(sm[1]);
    if (n >= 0.25 && n <= 2) {
      speed = n;
      q = q.replace(sm[0], ' ');
    }
  } else if (/\sdouble speed(?=\s)/i.test(q)) {
    speed = 2;
    q = q.replace(/\sdouble speed(?=\s)/i, ' ');
  }
  const query = q.replace(/\s+/g, ' ').trim();
  return { query: query || raw.trim(), ...(speed !== undefined ? { speed } : {}), ...(quality !== undefined ? { quality } : {}) };
}

function ytAction(raw: string): PcAction {
  const { query, speed, quality } = youtubeOptions(raw);
  return { action: 'youtube_play', query, ...(speed !== undefined ? { speed } : {}), ...(quality !== undefined ? { quality } : {}) };
}

/** A short line about the phone that matched no command ("phone ma kr"): tell how to write it instead of letting the chat AI guess. */
function phoneNudge(raw: string): Parsed | null {
  const low = raw.toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!PHONE_WORD.test(low) || low.split(' ').length > 6 || /\b(?:kya|kaise|kyu|kyon|how|what|why|which)\b/.test(low)) return null;
  if (!/\b(?:kr|kro|kar\w*|karo|chala\w*|lagao|laga\w*|khol\w*|bhej\w*)\b/.test(low)) return null; // only when it sounds like an order
  return say(`Phone par kya karna hai? /phone ke saath likho, jaise:\n/phone mummy call\n/phone open instagram\n/phone screenshot\n/phone insta akshay hello`);
}

/** Instagram reels / like / comment: not something the phone control can do. Said plainly, with what does work. */
function instaUnsupported(raw: string): Parsed | null {
  const low = raw.toLowerCase();
  if (!INSTA_WORD.test(low) || !/\b(?:reels?|rils?|like|comment|follow|scroll|story|stories|post)\b/.test(low) || DM_WORD.test(low)) return null;
  return say('Instagram par reels dekhna, like ya comment karna abhi nahi hota. Ye ho sakta hai:\n/phone open instagram  (app khulega)\n/phone insta akshay hello  (DM)\n/phone screenshot  (phone ki screen)');
}

/**
 * Screen brightness: "brightness set 40%", "brightness 40 kar do", "40% brightness", "brightness badhao", "brightness full".
 * A question about brightness ("kya brightness kam karne se battery bachti hai?") stays a question for the AI.
 */
export function brightnessAction(raw: string): Parsed | null {
  const t = raw.toLowerCase().replace(/[.!,]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!/\b(?:brightness|brighness|brightnes|britness|roshni)\b/.test(t)) return null;
  if (/\?|\b(?:kya|kaise|kyu|kyon|how|what|why|kitni hai)\b/.test(t)) return null;
  const n = t.match(/\b(\d{1,3})\s*(?:%|percent|prasant)?/);
  if (n) return { kind: 'pc', action: { action: 'brightness', level: Math.min(Number(n[1]), 100) } };
  if (/\b(?:full|max|maximum|poori|puri)\b/.test(t)) return { kind: 'pc', action: { action: 'brightness', level: 100 } };
  if (/\b(?:up|badha\w*|zyada|jyada|tez|increase|high)\b/.test(t)) return { kind: 'pc', action: { action: 'brightness', direction: 'up' } };
  if (/\b(?:down|kam|ghata\w*|dheere|decrease|low|min)\b/.test(t)) return { kind: 'pc', action: { action: 'brightness', direction: 'down' } };
  return say('Brightness kitni karni hai? Aise likho: /pc brightness 40  ya  /pc brightness up  ya  /pc brightness down');
}

const onOff = (v: string): 'on' | 'off' | null => (/^(on|chalu|jala\w*|start)$/.test(v) ? 'on' : /^(off|band|bujha\w*|stop)$/.test(v) ? 'off' : null);

function slash(cmd: string, arg: string, names: string[] = []): Parsed | null {
  const n = Number.parseInt(arg, 10);
  const steps = Number.isFinite(n) && n > 0 ? Math.min(n, 20) : undefined;
  switch (cmd) {
    case 'start':
    case 'help':
      return { kind: 'help' };
    case 'ping':
      return { kind: 'ping' };
    case 'confirm':
      return { kind: 'confirm' };
    case 'screenshot':
    case 'ss':
      return { kind: 'pc', action: { action: 'screenshot' } };
    case 'lock':
      return { kind: 'pc', action: { action: 'lock' } };
    case 'mute':
      return { kind: 'pc', action: { action: 'volume', direction: 'mute' } };
    case 'volup':
      return { kind: 'pc', action: { action: 'volume', direction: 'up', ...(steps ? { steps } : {}) } };
    case 'voldown':
      return { kind: 'pc', action: { action: 'volume', direction: 'down', ...(steps ? { steps } : {}) } };
    case 'play':
    case 'pause':
      return { kind: 'pc', action: { action: 'media', command: 'play_pause' } };
    case 'next':
      return { kind: 'pc', action: { action: 'media', command: 'next' } };
    case 'prev':
      return { kind: 'pc', action: { action: 'media', command: 'prev' } };
    case 'minimize':
      return { kind: 'pc', action: { action: 'minimize_all' } };
    case 'shutdown':
      return { kind: 'pc', action: { action: 'shutdown' }, dangerous: true };
    case 'restart':
      return { kind: 'pc', action: { action: 'restart' }, dangerous: true };
    case 'cancel':
      return { kind: 'pc', action: { action: 'cancel_shutdown' } };
    case 'open':
      return arg ? { kind: 'pc', action: openTarget(arg) } : null;
    case 'close':
      return arg ? { kind: 'pc', action: closeTarget(arg) } : null;
    case 'url':
      return /^https?:\/\//i.test(arg) ? { kind: 'pc', action: { action: 'open_url', url: arg } } : null;
    case 'spotify':
      return arg ? { kind: 'pc', action: { action: 'spotify_play', query: arg } } : null;
    case 'youtube':
      return arg ? { kind: 'pc', action: ytAction(arg) } : null;
    case 'type':
      return arg ? { kind: 'pc', action: { action: 'type_text', text: arg.slice(0, 500) } } : null;
    case 'insta': {
      const m = arg.match(/^(.+?)\s+@?([A-Za-z0-9._]{1,30})$/);
      return m ? { kind: 'insta_save', name: m[1]!.trim(), username: m[2]! } : { kind: 'say', text: 'Aise likho: /insta akshay _akshay1604' };
    }
    case 'contact':
      return contactArg(arg) ?? say('Aise likho: /contact mummy 9876543210  (ya /contact 9876543210 mummy)');
    case 'pc':
      return forcedPc(arg, names);
    case 'phone':
    case 'mobile':
      return forcedPhone(arg);
    case 'contacts':
      return { kind: 'contacts' };
    case 'status':
      return { kind: 'status' };
    case 'myaccess':
      return { kind: 'myaccess' };
    case 'agents':
      return { kind: 'agents' };
    case 'log':
      return { kind: 'agentlog', agent: arg };
    case 'last':
      return { kind: 'last' };
    case 'errors':
      return { kind: 'errors' };
    case 'health':
      return { kind: 'health' };
    case 'model':
    case 'why':
    case 'models':
    case 'usage':
    case 'report':
      return { kind: 'router', cmd: cmd as 'model' | 'why' | 'models' | 'usage' | 'report', arg };
    case 'stop':
      return { kind: 'stop' };
    case 'resume':
      return { kind: 'resume' };
    case 'approvals':
      return { kind: 'approvals', cmd: 'list', arg };
    case 'approve':
    case 'reject':
      return { kind: 'approvals', cmd: cmd as 'approve' | 'reject', arg };
    case 'agent':
      return { kind: 'agent', parse: parseAgentCommand(`/agent ${arg}`) ?? { kind: 'list' } };
    case 'whatsapp':
    case 'wa': {
      // /whatsapp mummy screenshot   |   /whatsapp papa main aa raha hu
      const m = arg.match(/^(\S+)\s+([\s\S]+)$/);
      if (!m) return { kind: 'say', text: 'Aise likho: /whatsapp mummy screenshot  ya  /whatsapp papa main aa raha hu' };
      const shot = /^(?:screenshot|ss)$/i.test(m[2]!.trim());
      return { kind: 'pc', action: { action: 'whatsapp_send', to: m[1]!, ...(shot ? { screenshot: true } : { text: m[2]!.trim() }) }, dangerous: true };
    }
    case 'brightness':
      return brightnessAction(`brightness ${arg}`);
    case 'light':
    case 'fan': {
      const state = onOff(arg.toLowerCase());
      return state ? { kind: 'pc', action: { action: 'device', target: cmd, state } } : null;
    }
    default:
      return null;
  }
}

/** Websites people say like apps ("open youtube"): opened as a link, not looked up as an installed app. */
const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  google: 'https://www.google.com',
  gmail: 'https://mail.google.com',
  maps: 'https://maps.google.com',
  drive: 'https://drive.google.com',
  'google drive': 'https://drive.google.com',
  instagram: 'https://www.instagram.com',
  facebook: 'https://www.facebook.com',
  twitter: 'https://x.com',
  x: 'https://x.com',
  github: 'https://github.com',
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai',
  netflix: 'https://www.netflix.com',
  'whatsapp web': 'https://web.whatsapp.com',
  linkedin: 'https://www.linkedin.com',
  amazon: 'https://www.amazon.in',
  flipkart: 'https://www.flipkart.com',
};

/** "youtube", "youtube.com" or "youtube web" -> a link; anything else is an app name. */
function openTarget(name: string): PcAction {
  const n = name.trim().toLowerCase().replace(/[\s.]+(?:web|website|site|pe|par)$/, '').replace(/^www\./, '');
  const known = SITES[n] ?? SITES[n.replace(/\.(?:com|in|org|net|io)$/, '')];
  if (known) return { action: 'open_url', url: known };
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|org|net|io|ai|co)$/.test(n)) return { action: 'open_url', url: `https://${n}` };
  return { action: 'open_app', name: name.trim() };
}
/** "close youtube" closes the browser tab (a website is no process); "close notepad" closes the app. */
function closeTarget(name: string): PcAction {
  const n = name.trim().toLowerCase().replace(/[\s.]+(?:web|website|site|tab)$/, '').replace(/^www\./, '').replace(/\.(?:com|in|org|net|io)$/, '');
  if (SITES[n] || n === 'tab' || n === 'ye tab' || n === 'this tab') return { action: 'key', key: 'close_tab' };
  return { action: 'close_app', name: name.trim() };
}
/** Whole-message Hinglish/English phrases only (anchored), so ordinary conversation still reaches the AI. */
function natural(raw: string): Parsed | null {
  const t = raw.toLowerCase().replace(/[.!?,]+$/g, '').replace(/\s+/g, ' ').trim();
  if (/^(?:(?:pc|computer|laptop)\s+)?(?:ko\s+)?(?:shutdown|shut down|band kar(?:o|do| do)|off kar(?:o|do| do))$/.test(t)) return { kind: 'pc', action: { action: 'shutdown' }, dangerous: true };
  if (/^(?:(?:pc|computer|laptop)\s+)?(?:ko\s+)?(?:restart|reboot)(?: kar(?:o|do| do))?$/.test(t)) return { kind: 'pc', action: { action: 'restart' }, dangerous: true };
  if (/^(?:(?:pc|computer|laptop) )?lock(?: kar(?:o|do| do))?$/.test(t)) return { kind: 'pc', action: { action: 'lock' } };
  if (/^(?:screenshot|screen shot)(?: le(?:lo| lo| do|na)?| lo| kheencho)?$/.test(t)) return { kind: 'pc', action: { action: 'screenshot' } };
  // Any short line about a screenshot with nobody else named ("screenshot bhej na", "ss chahiye", "mujhe screenshot de"):
  // send it here. (A person's name + "ko" was already taken by the WhatsApp parser.)
  if (/\b(?:screenshot|screen shot|ss)\b/.test(t) && t.split(' ').length <= 8 && !/\b(?:kya|kaise|kyu|kyon|how|what|why)\b/.test(t)) {
    return { kind: 'pc', action: { action: 'screenshot' } };
  }
  if (/^(?:(?:volume|awaaz|awaz) )?mute(?: kar(?:o|do| do))?$/.test(t)) return { kind: 'pc', action: { action: 'volume', direction: 'mute' } };
  if (/^(?:volume|awaaz|awaz|sound)\s+(?:up|badha\w*|zyada|tez|increase)(?: kar(?:o|do| do))?$/.test(t)) return { kind: 'pc', action: { action: 'volume', direction: 'up' } };
  if (/^(?:volume|awaaz|awaz|sound)\s+(?:down|kam|ghata\w*|dheere|decrease)(?: kar(?:o|do| do))?$/.test(t)) return { kind: 'pc', action: { action: 'volume', direction: 'down' } };
  if (/^(?:next|agla)(?: gana| song| track)?(?: chalao| lagao)?$/.test(t)) return { kind: 'pc', action: { action: 'media', command: 'next' } };
  if (/^(?:previous|prev|pichla)(?: gana| song| track)?(?: chalao| lagao)?$/.test(t)) return { kind: 'pc', action: { action: 'media', command: 'prev' } };
  if (/^(?:play|pause|play pause|gana roko|gana chalao|music roko|music chalao)$/.test(t)) return { kind: 'pc', action: { action: 'media', command: 'play_pause' } };
  // Home devices on the Arduino: "light on", "fan band karo", "pankha chalu kar do", "sab off".
  const dev = t.match(/^(?:(?:mere )?(?:room ki |ghar ki )?)(light|lights|batti|bulb|fan|pankha|sab|sabhi|all|everything)(?: ko)?\s+(on|off|chalu|band|jala\w*|bujha\w*|start|stop)(?: kar(?:o|do| do| de)| kr(?: do| de))?$/);
  if (dev) {
    const target = /^(?:light|lights|batti|bulb)$/.test(dev[1]!) ? 'light' : /^(?:fan|pankha)$/.test(dev[1]!) ? 'fan' : 'all';
    const state = /^(?:on|chalu|jala\w*|start)$/.test(dev[2]!) ? 'on' : 'off';
    return { kind: 'pc', action: { action: 'device', target, state } };
  }  let m: RegExpMatchArray | null = null;
  const V = '(?:play(?: kar(?:o|do| do| de)| kr(?: do| de))?|chalao|chala ?do|chalado|lagao|laga ?do|bajao|baja ?do|dikhao|kar(?:o|do| do| de)|kr(?: do| de))';
  const P = '(?:pe|par|pa|ma|me|mein|on)';
  const re = (s: string) => new RegExp(s);
  const music = (svc: 'youtube' | 'spotify'): RegExpMatchArray | null =>
    t.match(re(`^${svc} ${P} (.+?)(?: ${V})?$`)) ?? t.match(re(`^(.+?) ${svc} ${P} ${V}$`)) ?? t.match(re(`^play (.+?) (?:on|in) ${svc}$`));
  m = music('youtube');
  if (m?.[1]) return { kind: 'pc', action: ytAction(m[1]) };
  m = music('spotify');
  if (m?.[1]) return { kind: 'pc', action: { action: 'spotify_play', query: m[1].trim() } };
  if (/^(?:play|pause|play pause|play music|music play|play song|music chalao|music roko|gana roko|gana chalao)$/.test(t)) return { kind: 'pc', action: { action: 'media', command: 'play_pause' } };
  m = t.match(/^play (.+?)(?: (?:song|gana|gaana|music|video))?$/) ?? t.match(re(`^(.+?) (?:song|gana|gaana) ${V}$`));
  if (m?.[1]) return { kind: 'pc', action: ytAction(m[1]) };
  m =
    t.match(/^open google and search (?:for )?(.+)$/) ??
    t.match(/^(?:search|google|dhundo)(?: for)? (.+)$/) ??
    t.match(/^(.+?) (?:search kar(?:o|do| do| de)|search kr(?: do| de)?|dhundo|google kar(?:o|do| do| de))$/);
  if (m?.[1]) return { kind: 'pc', action: { action: 'open_url', url: `https://www.google.com/search?q=${encodeURIComponent(m[1].trim())}` } };
  m = t.match(/^(?:open|kholo|khol do|khol)\s+(.+)$/) ?? t.match(/^(.+?)\s+(?:kholo|khol do|open kar(?:o|do)|chalu kar(?:o|do))$/);
  if (m?.[1]) return { kind: 'pc', action: openTarget(m[1]) };
  m = t.match(/^(?:close|band kar(?:o|do)?)\s+(.+)$/) ?? t.match(/^(.+?)\s+(?:band kar(?:o|do)|close kar(?:o|do))$/);
  if (m?.[1]) return { kind: 'pc', action: closeTarget(m[1]) };
  return null;
}

/** "50 ki volume pa", "volume 30 kar do": an exact level, plus whatever else the sentence asks for. */
function withVolume(raw: string): Parsed | null {
  const re =
    /\b(?:volume|awaaz|awaz|sound)\s*(?:ko\s*)?(?:set\s*)?(?:to\s*)?(\d{1,3})\s*(?:%|percent|prasant)?(?:\s*(?:pe|pa|par|per|tak))?(?:\s*(?:kar(?:o|do| do| de)|kr(?: do| de)|rakho|rakh(?: do| de)))?|\b(\d{1,3})\s*(?:%|percent)?\s*(?:ki|ka|ke|k)?\s*(?:volume|awaaz|awaz|sound)(?:\s*(?:pe|pa|par|per|tak))?(?:\s*(?:kar(?:o|do| do| de)|kr(?: do| de)|rakho|rakh(?: do| de)))?/i;
  const m = raw.match(re);
  if (!m) return null;
  const level = Math.min(Number.parseInt(m[1] ?? m[2] ?? '', 10), 100);
  if (!Number.isFinite(level)) return null;
  const rest = raw
    .replace(re, ' ')
    .replace(/\b(?:mere|meri|mera)?\s*(?:laptop|pc|computer)\s*(?:ma|me|mein|pe|par|pa)\b/gi, ' ')
    .replace(/\b(?:aur|and|or|or phir|phir|saath me)\b/gi, ' ')
    .replace(/[,;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const volume: PcAction = { action: 'volume', direction: 'up', level };
  const other = rest ? natural(rest) : null;
  if (other?.kind === 'pc' && !other.dangerous) return { kind: 'pc', action: volume, then: [other.action] };
  return { kind: 'pc', action: volume };
}
/** Turns one phone message into what Jarvis should do with it. Pure: no side effects. */
export function parseRemoteMessage(text: string, contactNames: string[] = []): Parsed {
  const trimmed = text.trim();
  if (trimmed.startsWith('/')) {
    const m = trimmed.match(/^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    if (m) {
      const parsed = slash(m[1]!.toLowerCase(), (m[2] ?? '').trim(), contactNames);
      if (parsed) return parsed;
      return { kind: 'help' }; // unknown or incomplete command: show what exists
    }
  }
  if (/^(?:haan|haa|han|ha|hn|yes|y|ok|okay|okk|confirm|bhej do|bhej de|send|send kar do|kar do|ho jaye|haan bhej do)[.! ]*$/i.test(trimmed)) return { kind: 'confirm', soft: true };
  return mediaParsed(trimmed) ?? parseContactSave(trimmed) ?? parseInstagram(trimmed) ?? parsePhone(trimmed) ?? parseWhatsapp(trimmed) ?? brightnessAction(trimmed) ?? withVolume(trimmed) ?? natural(trimmed) ?? youtubeIntent(trimmed) ?? instaUnsupported(trimmed) ?? phoneNudge(trimmed) ?? { kind: 'ask', text: trimmed };
}

export interface RemoteDeps {
  telegram: Pick<TelegramProvider, 'hasToken' | 'pinnedChat' | 'poll' | 'replyTo' | 'sendPhotoTo'> & Partial<Pick<TelegramProvider, 'downloadFile' | 'sendButtons' | 'answerCallback'>>;
  /** Voice note -> Roman Hinglish text (Deepgram + romanising). Absent = voice notes are not understood. */
  transcribe?: (audio: Buffer, mime: string) => Promise<string>;
  pc: Pick<PcController, 'execute'>;
  /** The phone connected through adb (dashboard -> Devices). Absent = phone commands are not set up. */
  phone?: { act: (action: PhoneAction) => Promise<PhoneResult> };
  /** Answers a plain message with Jarvis's AI. */
  ask: (text: string) => Promise<string>;
  /** WhatsApp contacts saved on this PC (name -> number). */
  contacts?: Pick<ContactStore, 'set' | 'all'>;
  /** Instagram usernames saved on this PC (name -> @username). */
  instagram?: Pick<InstagramHandles, 'get' | 'set'>;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** TELEGRAM_OWNER_ID: when set, only this Telegram account (and its private chat) is obeyed. */
  ownerId?: number;
  /** The shared contact book (dashboard Contacts): names, aliases, phone / WhatsApp / Instagram. */
  book?: { findOne: (name: string) => { name: string; phone: string; whatsapp: string; instagram: string } | null };
  /** Shared activity log: every message becomes one entry that the dashboard shows live. */
  activity?: ActivitySink;
  /** Things the PC does without the AI (tasks, notes): the reply, or null when the text is not one of them. */
  local?: (text: string) => { reply: string; type: ActivityType } | null;
  /** Model router commands (/model, /why, /models, /usage). Absent = they answer that the router is not set up. */
  routerCtl?: (cmd: 'model' | 'why' | 'models' | 'usage' | 'report', arg: string) => Promise<string>;
  /** The kill switch (/stop, /resume). Absent = those commands say it is not set up. */
  killSwitch?: { engage(reason: string): void; release(): void; isEngaged(): boolean };
  /** Approval queue text (/approvals, /approve, /reject). */
  approvalCtl?: (cmd: 'list' | 'approve' | 'reject', arg: string) => string;
  /** Users, roles and permissions (data/telegram-users.json). Absent = only the owner chat is obeyed (old behaviour). */
  access?: TelegramAccess;
  /** Agents on the server: their log (data/agent-logs.jsonl) and the runner for /agent. */
  agents?: { log: AgentLog; runner: AgentRunner; health?: Pick<AgentHealth, 'check' | 'latest'> };
}

/** Who sent the message being handled. */
type Caller = { id: number; chat: number; name: string; owner: boolean };

export const NO_PERMISSION = 'Is kaam ki permission nahi hai.';
export const REQUEST_SENT = 'Access request bhej di gayi hai.';
const SEARCH_WORDS = /\b(?:weather|mausam|news|khabar|score|price|bhav|rate|latest|search|google|aaj\s+kya\s+hua)\b|मौसम|खबर/i;
const TASK_WORDS = /\b(?:task|tasks|todo|note|notes|reminder|remind|alarm)\b|टास्क|नोट/i;

/** The permission(s) a command needs. [] = anyone with access (help, ping, /myaccess). */
export function permissionsFor(parsed: Parsed): Permission[] {
  switch (parsed.kind) {
    case 'help':
    case 'ping':
    case 'say':
    case 'myaccess':
    case 'stop': // owner-only, checked where it runs
    case 'resume':
    case 'approvals':
      return [];
    case 'status':
    case 'agents':
    case 'agentlog':
    case 'last':
    case 'errors':
    case 'health':
    case 'router':
      return ['agents-view'];
    case 'agent': {
      if (parsed.parse.kind === 'help' && parsed.parse.agentId === 'safety') return ['agents-view'];
      if (parsed.parse.kind !== 'run') return [];
      const id = parsed.parse.agentId;
      // The Router picks an agent first: the user needs that agent's permission.
      const target = id === 'router' ? classify(parsed.parse.task).agentId : id;
      return [target === 'chat' ? 'chat' : AGENT_PERMISSION[target]];
    }
    case 'ask':
      return [TASK_WORDS.test(parsed.text) ? 'reminder' : SEARCH_WORDS.test(parsed.text) ? 'search' : 'chat'];
    case 'pc': {
      const all = [parsed.action, ...(parsed.then ?? [])];
      const need = new Set<Permission>();
      for (const a of all) {
        if (a.action === 'spotify_play' || a.action === 'youtube_play' || a.action === 'media') need.add('media');
        else if (a.action === 'device') need.add('home');
        else if (a.action === 'whatsapp_send') {
          need.add('comms');
          need.add('pc');
        } else need.add('pc');
      }
      return [...need];
    }
    case 'phone':
      return ['phone'];
    case 'phone_call':
    case 'insta_message':
      return ['phone', 'comms'];
    case 'contact_save':
    case 'contacts':
    case 'insta_save':
      return ['comms'];
    case 'confirm':
      return []; // checked separately: only the owner confirms
  }
}

/** Short command name for the access log (never the message text). */
export function commandName(parsed: Parsed): string {
  if (parsed.kind === 'pc') return `pc:${parsed.action.action}`;
  if (parsed.kind === 'phone') return `phone:${parsed.action.action}`;
  if (parsed.kind === 'agent') return parsed.parse.kind === 'run' ? `agent:${parsed.parse.agentId}` : 'agent';
  return parsed.kind;
}

/** One message's entry in the shared activity log. */
export interface ActivityTrack {
  setText(text: string): void;
  setType(type: ActivityType): void;
  /** Every reply sent back (the last one is shown as the result; a reply starting with the warning sign marks it failed). */
  reply(text: string): void;
  image(filePath: string): void;
  finish(status: 'pending' | 'done' | 'failed'): void;
}
export interface ActivitySink {
  start(text: string): ActivityTrack;
  /** The /status answer: the last 5 activities from Telegram, the dashboard and voice. */
  summary(): string;
}

/** Live bot state for the dashboard's "TELEGRAM: connected / offline" light. Never includes the token. */
export type TelegramStatus = { configured: boolean; linked: boolean; ownerLocked: boolean; connected: boolean; lastOkAt: string | null };

const TYPE_OF: Partial<Record<Parsed['kind'], ActivityType>> = {
  phone_call: 'call',
  insta_message: 'message',
  ask: 'message',
  help: 'status',
  ping: 'status',
  status: 'status',
  contacts: 'status',
  confirm: 'command',
  contact_save: 'command',
  insta_save: 'command',
};

const describe = (r: PcResult) => (r.ok ? `✅ ${r.message}` : `⚠️ ${r.message}`);
const PHONE_OFF = '⚠️ Phone control abhi set up nahi hai.';

export class TelegramRemote {
  private pending: { action: PcAction; expires: number } | null = null;
  /** A phone call waiting for "haan" / /confirm. */
  private pendingPhone: { action: PhoneAction; expires: number } | null = null;
  private stopped = false;
  private running: Promise<void> | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** The activity entry of the message being handled (replies and pictures are added to it). */
  private track: ActivityTrack | null = null;
  /** Sender of the message being handled (the owner when no access list is set up). */
  private caller: Caller | null = null;
  /** Owner confirmed a request someone else made: results also go to that person. */
  private forwardTo: number | null = null;
  /** Replies held back from a non-owner while their message runs (a risky request is redirected to the owner). */
  private held: string[] | null = null;
  /** Who asked for the action waiting in pending / pendingPhone (non-owner requests are confirmed by the owner). */
  private pendingBy: Caller | null = null;
  /** Replies of a task an agent handed to the bot (logged as that agent's result). */
  private agentReplies: string[] | null = null;
  private lastOkAt = 0;
  private wasConnected = false;
  private statusListeners = new Set<(s: TelegramStatus) => void>();

  constructor(private readonly deps: RemoteDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref()));
    this.now = deps.now ?? Date.now;
  }

  /** Starts the long-poll loop in the background (call once the server is listening). */
  start(): void {
    if (this.running) return;
    this.stopped = false;
    this.running = this.loop().finally(() => {
      this.running = null;
    });
  }

  stop(): void {
    this.stopped = true;
    this.markPoll(false);
  }

  /** Connected = the long-poll answered within the last 90 s. */
  status(): TelegramStatus {
    const configured = this.deps.telegram.hasToken();
    return {
      configured,
      linked: Boolean(this.deps.ownerId ?? this.deps.telegram.pinnedChat()),
      ownerLocked: Boolean(this.deps.ownerId),
      connected: configured && !this.stopped && this.lastOkAt > 0 && this.now() - this.lastOkAt < 90_000,
      lastOkAt: this.lastOkAt ? new Date(this.lastOkAt).toISOString() : null,
    };
  }

  onStatus(listener: (s: TelegramStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private markPoll(ok: boolean) {
    if (ok) this.lastOkAt = this.now();
    const st = this.status();
    if (st.connected !== this.wasConnected) {
      this.wasConnected = st.connected;
      for (const l of this.statusListeners) l(st);
    }
  }

  private async loop(): Promise<void> {
    let offset: number | null = null;
    while (!this.stopped) {
      const chat = this.deps.ownerId ?? this.deps.telegram.pinnedChat();
      if (!chat || !this.deps.telegram.hasToken()) {
        offset = null; // when it links later, skip whatever piled up meanwhile
        this.markPoll(false);
        await this.sleep(IDLE_RETRY_MS);
        continue;
      }
      try {
        if (offset === null) {
          const skip = await this.deps.telegram.poll(-1, 0); // only to learn where the backlog ends
          offset = skip.next;
          this.markPoll(true);
          continue;
        }
        const batch = await this.deps.telegram.poll(offset, POLL_SECONDS);
        offset = batch.next;
        this.markPoll(true);
        for (const msg of batch.messages) await this.handle(msg, chat);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.deps.log.warn({ event: 'telegram_poll_failed', message }, 'telegram poll failed');
        this.markPoll(false);
        await this.sleep(/409|Conflict/i.test(message) ? 30_000 : ERROR_RETRY_MS);
      }
    }
  }

  /** Only the owner: TELEGRAM_OWNER_ID (sender AND chat) when set, else the pinned private chat. */
  private authorized(msg: IncomingMessage, ownerChat: number): boolean {
    if (msg.fromBot || msg.chatType !== 'private') return false;
    const owner = this.deps.ownerId;
    if (owner) return msg.fromId === owner && msg.chatId === owner;
    return msg.chatId === ownerChat;
  }

  /** Handles one incoming message. Exposed for tests. Every message passes the access gate first. */
  async handle(msg: IncomingMessage, ownerChat: number): Promise<void> {
    const access = this.deps.access;
    let caller: Caller;
    if (!access) {
      // No access list: only the owner chat (old behaviour). Strangers get no answer at all.
      if (!this.authorized(msg, ownerChat)) {
        this.deps.log.warn({ event: 'telegram_unauthorized', chatType: msg.chatType, fromBot: msg.fromBot }, 'telegram message from someone else ignored');
        return;
      }
      caller = { id: msg.fromId ?? ownerChat, chat: ownerChat, name: 'Owner', owner: true };
    } else {
      const uid = msg.fromId ?? msg.chatId;
      // Private chats only, and the chat must be the sender's own.
      if (msg.fromBot || msg.chatType !== 'private' || msg.chatId !== uid) {
        this.deps.log.warn({ event: 'telegram_unauthorized', id: uid }, 'unauthorized attempt');
        return;
      }
      if (msg.callback) return this.onButton(msg, uid);
      const who = access.identify(uid);
      if (who.kind === 'unknown') {
        this.deps.log.warn({ event: 'telegram_unauthorized', id: uid }, 'unauthorized attempt');
        const r = access.request({ id: uid, name: msg.fromName, username: msg.fromUsername }, msg.voice ? '(voice note)' : msg.text);
        if (r === 'new') {
          await this.deps.telegram.replyTo(msg.chatId, REQUEST_SENT).catch(() => {});
          await this.notifyOwnerOfRequest(uid, msg);
        }
        return; // 'repeat' and 'blocked': silent (rate limit)
      }
      if (who.kind === 'blocked') {
        access.record(uid, 'unauthorized attempt', false, 'blocked');
        return;
      }
      if (who.kind === 'expired') {
        access.record(uid, 'unauthorized attempt', false, 'expired');
        await this.deps.telegram.replyTo(msg.chatId, 'Aapka access khatam ho gaya hai.').catch(() => {});
        return;
      }
      access.touch({ id: uid, name: msg.fromName, username: msg.fromUsername });
      caller = { id: uid, chat: msg.chatId, name: who.user.name, owner: who.kind === 'owner' };
    }

    const outerCaller = this.caller;
    const outerHeld = this.held;
    this.caller = caller;
    this.held = caller.owner ? null : [];
    const outer = this.track;
    const label = msg.voice ? 'Voice note' : msg.text;
    const track = this.deps.activity?.start(caller.owner ? label : `[${caller.name}] ${label}`) ?? null;
    this.track = track;
    const before = { pending: this.pending, phone: this.pendingPhone };
    let threw = false;
    try {
      await this.process(msg, caller.chat);
    } catch (err) {
      threw = true;
      throw err;
    } finally {
      const newRisky = (this.pending && this.pending !== before.pending) || (this.pendingPhone && this.pendingPhone !== before.phone);
      if (newRisky) this.pendingBy = caller;
      await this.flushHeld(caller, Boolean(newRisky));
      track?.finish(threw ? 'failed' : this.pending || this.pendingPhone ? 'pending' : 'done');
      this.track = outer;
      this.caller = outerCaller;
      this.held = outerHeld;
    }
  }

  /**
   * A non-owner's replies were held: send them now. When their message created a risky action (call, message,
   * shutdown...), the confirm question goes to the OWNER instead, and they are told it is waiting for the owner.
   */
  private async flushHeld(caller: Caller, risky: boolean) {
    const held = this.held;
    if (!held || caller.owner) return;
    const toUser = risky ? held.slice(0, -1) : held;
    for (const t of toUser) await this.deps.telegram.replyTo(caller.chat, t).catch(() => {});
    if (!risky) return;
    const owner = this.deps.access?.owner();
    if (!owner) {
      this.pending = null;
      this.pendingPhone = null;
      this.pendingBy = null;
      await this.deps.telegram.replyTo(caller.chat, NO_PERMISSION).catch(() => {});
      return;
    }
    await this.deps.telegram.replyTo(caller.chat, 'Ye risky kaam hai. Owner se confirm maanga gaya hai.').catch(() => {});
    await this.deps.telegram.replyTo(owner, `🔐 ${caller.name} (ID ${caller.id}) ne ye maanga hai:\n${held.at(-1) ?? ''}`).catch(() => {});
  }

  /** The agent that really handled a delegated task (the Router passes it on to the agent it picked). */
  private lastRouted(agentId: AgentId, task: string): AgentId {
    if (agentId !== 'router') return agentId;
    const c = classify(task).agentId;
    return c === 'chat' ? 'router' : c;
  }

  /** What is waiting for a confirm (for "/agent safety"), without numbers. */
  pendingSummary(): string | null {
    const ph = this.pendingPhone?.action;
    if (ph) return `phone: ${ph.action}${'username' in ph ? ` @${ph.username}` : ''}`;
    const p = this.pending?.action;
    if (p) return `pc: ${p.action}${'to' in p && p.to ? ` (${p.to})` : ''}`;
    return null;
  }

  /** Owner gets every new access request with Approve / Deny / Block buttons. */
  private async notifyOwnerOfRequest(uid: number, msg: IncomingMessage) {
    const owner = this.deps.access?.owner();
    if (!owner) return;
    const req = this.deps.access!.snapshot().requests.find((r) => r.id === uid);
    const text = `🔔 Access request\n${req?.name ?? uid}${req?.username ? ` (@${req.username})` : ''}\nID: ${uid}\nMessage: ${req?.firstMessage ?? ''}`;
    const buttons = [
      [
        { text: '✅ Guest', data: `acc:a:${uid}:guest` },
        { text: '✅ Trusted', data: `acc:a:${uid}:trusted` },
      ],
      [
        { text: '❌ Deny', data: `acc:d:${uid}` },
        { text: '⛔ Block', data: `acc:b:${uid}` },
      ],
    ];
    if (this.deps.telegram.sendButtons) await this.deps.telegram.sendButtons(owner, text, buttons).catch(() => {});
    else await this.deps.telegram.replyTo(owner, `${text}\nDashboard -> Telegram Access me approve karo.`).catch(() => {});
    void msg;
  }

  /** Approve / Deny / Block buttons: only the owner's presses count. */
  private async onButton(msg: IncomingMessage, uid: number) {
    const access = this.deps.access!;
    const cb = msg.callback!;
    const answer = (t: string) => this.deps.telegram.answerCallback?.(cb.id, t).catch(() => {});
    if (access.identify(uid).kind !== 'owner') {
      access.record(uid, 'unauthorized attempt', false, 'button');
      await answer(NO_PERMISSION);
      return;
    }
    const m = cb.data.match(/^acc:([adb]):(\d{1,15})(?::(guest|trusted))?$/);
    if (!m) return void (await answer('?'));
    const target = Number(m[2]);
    try {
      if (m[1] === 'a') {
        const u = access.approve(target, (m[3] as 'guest' | 'trusted') ?? 'guest');
        await answer(u ? 'Approved' : 'Request nahi mili');
        if (u) {
          await this.deps.telegram.replyTo(msg.chatId, `✅ ${u.name} ko ${u.role} access de diya.`).catch(() => {});
          await this.deps.telegram.replyTo(target, `✅ Aapko access mil gaya (${u.role}). /myaccess se permissions dekho.`).catch(() => {});
        }
      } else if (m[1] === 'd') {
        await answer(access.deny(target) ? 'Denied' : 'Request nahi mili');
      } else {
        access.block(target);
        await answer('Blocked');
      }
    } catch (err) {
      await answer(err instanceof Error ? err.message : 'failed');
    }
  }

  /** Sends a picture to the owner and keeps a copy with the activity entry (dashboard thumbnail). */
  private async sendPhoto(chat: number, filePath: string): Promise<void> {
    await this.deps.telegram.sendPhotoTo(chat, filePath);
    this.track?.image(filePath);
  }

  private async process(msg: IncomingMessage, ownerChat: number): Promise<void> {
    const reply = (text: string) => {
      this.track?.reply(text);
      this.agentReplies?.push(text);
      if (this.forwardTo && this.forwardTo !== ownerChat) void this.deps.telegram.replyTo(this.forwardTo, text).catch(() => {});
      if (this.held) {
        this.held.push(text); // a non-owner: sent after the message is handled (see flushHeld)
        return Promise.resolve();
      }
      return this.deps.telegram.replyTo(ownerChat, text).catch(() => {});
    };
    const caller = this.caller;
    const access = this.deps.access;
    // Voice notes cost a transcription: only for people allowed to chat.
    if (msg.voice && access && caller && !caller.owner && !access.can(caller.id, 'chat')) {
      access.record(caller.id, 'voice', false, 'no chat permission');
      return reply(NO_PERMISSION);
    }
    if (msg.voice) {
      // A voice note: turn it into text, show what was heard, then treat it exactly like a typed message.
      const { transcribe } = this.deps;
      const download = this.deps.telegram.downloadFile?.bind(this.deps.telegram);
      if (!transcribe || !download) return reply('Voice note samajhne ke liye Deepgram key chahiye (dashboard me daalo). Tab tak likh ke bhejo.');
      if (msg.voice.duration > 120) return reply('Voice note 2 minute se chhota bhejo.');
      let heard = '';
      try {
        heard = (await transcribe(await download(msg.voice.fileId), msg.voice.mime)).trim();
      } catch (err) {
        this.deps.log.warn({ event: 'telegram_voice_failed', message: err instanceof Error ? err.message : String(err) }, 'voice note failed');
        const code = (err as { code?: string }).code;
        if (code === 'MISSING_KEY' || code === 'INVALID_KEY') return reply('Voice note samajhne ke liye Deepgram key chahiye (dashboard me daalo). Tab tak likh ke bhejo.');
        return reply('Voice note samajh nahi aaya. Thoda saaf bolke dobara bhejo, ya likh do.');
      }
      if (!heard) return reply('Voice note me kuch sunai nahi diya. Dobara bhejo.');
      await reply(`🎤 Suna: "${heard}"`);
      this.track?.setText(`Voice: ${heard}`);
      msg = { ...msg, text: heard, voice: undefined };
    }
    let parsed = parseRemoteMessage(msg.text, Object.keys(this.deps.contacts?.all() ?? {}).map(contactKey));
    // Only the owner confirms risky actions (also ones other people asked for). Someone else's "haan" is just chat.
    const triedToConfirm = parsed.kind === 'confirm' && Boolean(caller && !caller.owner);
    if (parsed.kind === 'confirm' && caller && !caller.owner) {
      if (!parsed.soft) {
        access?.record(caller.id, 'confirm', false, 'owner only');
        return reply('Confirm sirf owner kar sakta hai.');
      }
      parsed = { kind: 'ask', text: msg.text.trim() };
    }
    // The access gate: every command needs its permission (the owner has all of them).
    if (access && caller) {
      const need = permissionsFor(parsed);
      const missing = caller.owner ? [] : need.filter((p) => !access.can(caller.id, p));
      access.record(caller.id, commandName(parsed), missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : undefined);
      if (missing.length) return reply(NO_PERMISSION);
    }
    // Kill switch: while stopped only looking around, /resume and approvals work.
    const STOP_SAFE = ['help', 'ping', 'say', 'status', 'myaccess', 'agents', 'agentlog', 'last', 'errors', 'health', 'router', 'stop', 'resume', 'approvals'];
    if (this.deps.killSwitch?.isEngaged() && !STOP_SAFE.includes(parsed.kind)) return reply('🛑 Jarvis abhi roka hua hai (kill switch). Chalu karne ke liye /resume.');
    // "haan"/"ok" only confirms a waiting WhatsApp message or phone call; shutdown/restart still need the explicit /confirm.
    if (parsed.kind === 'confirm' && parsed.soft) {
      const p = this.pending;
      if ((!p || p.action.action !== 'whatsapp_send') && !this.pendingPhone) parsed = { kind: 'ask', text: msg.text.trim() };
    }
    // Looking at things (/agents, /log, /status, /agent safety...) never cancels a waiting confirm.
    const readOnly = ['status', 'myaccess', 'agents', 'agentlog', 'last', 'errors', 'health', 'router', 'stop', 'resume', 'approvals'].includes(parsed.kind) || (parsed.kind === 'agent' && (parsed.parse.kind !== 'run' || parsed.parse.agentId === 'safety'));
    if (parsed.kind !== 'confirm' && !triedToConfirm && !readOnly && (!caller || caller.owner || this.pendingBy?.id === caller.id || !this.pendingBy)) {
      // any other message (from whoever is waited on) cancels a waiting shutdown/restart/phone call
      this.pending = null;
      this.pendingPhone = null;
      this.pendingBy = null;
    }
    this.deps.log.info({ event: 'telegram_command', kind: parsed.kind, action: parsed.kind === 'pc' ? parsed.action.action : undefined }, 'telegram command');
    this.track?.setType(TYPE_OF[parsed.kind] ?? (parsed.kind === 'pc' && parsed.action.action === 'whatsapp_send' ? 'message' : 'command'));

    switch (parsed.kind) {
      case 'help':
        return reply(HELP_TEXT);
      case 'ping':
        return reply('Online ✅');
      case 'status':
        return reply(this.deps.activity?.summary() ?? 'Activity log abhi set up nahi hai.');
      case 'agents': {
        const a = this.deps.agents;
        if (!a) return reply('Agents abhi set up nahi hain.');
        // Health first (can it work?), then status (what it is doing now).
        const h = (a.health?.latest() ?? (a.health ? await a.health.check() : null)) as Record<string, import('../agents/health.js').Health> | null;
        const lines = a.log.states().map((st) => {
          const hl = h?.[st.id];
          const dot = { idle: '⚪', thinking: '🟠', working: '🟠', 'waiting-confirm': '🟡', error: '🔴' } as const;
          const mark = !st.enabled || hl?.disabled ? '⚫' : !hl ? dot[st.status] : hl.ok ? '✅' : '❌';
          return `${mark} ${st.name}: ${st.enabled ? st.status : 'off'}${hl && !hl.ok && !hl.disabled ? ` · ${hl.reason}` : ''}`;
        });
        const okCount = h ? Object.values(h).filter((x) => x.ok).length : 0;
        return reply([h ? `Agents (${okCount}/${lines.length} OK):` : 'Agents:', ...lines].join('\n'));
      }
      case 'stop': {
        const ks = this.deps.killSwitch;
        if (!ks) return reply('Kill switch abhi set up nahi hai.');
        if (caller && !caller.owner) return reply('Sirf owner /stop kar sakta hai.');
        ks.engage('telegram');
        this.pending = null;
        this.pendingPhone = null;
        this.pendingBy = null;
        return reply('🛑 Sab rok diya: AI jawab, PC aur agent kaam band (PC lock chalta rahega). Chalu karne ke liye /resume.');
      }
      case 'resume': {
        const ks = this.deps.killSwitch;
        if (!ks) return reply('Kill switch abhi set up nahi hai.');
        if (caller && !caller.owner) return reply('Sirf owner /resume kar sakta hai.');
        if (!ks.isEngaged()) return reply('Jarvis pehle se chal raha hai. ✅');
        ks.release();
        return reply('✅ Jarvis wapas chalu.');
      }
      case 'approvals': {
        const ctl = this.deps.approvalCtl;
        if (!ctl) return reply('Approval queue abhi set up nahi hai.');
        if (parsed.cmd !== 'list' && caller && !caller.owner) return reply('Approve/reject sirf owner kar sakta hai.');
        return reply(ctl(parsed.cmd, parsed.arg));
      }
      case 'router': {
        const ctl = this.deps.routerCtl;
        if (!ctl) return reply('Model router abhi set up nahi hai.');
        // Changing the mode affects every chat, so only the owner may do it (looking is open to /agents-view).
        if (parsed.cmd === 'model' && parsed.arg.trim() && caller && !caller.owner) return reply('Model sirf owner badal sakta hai.');
        return reply(await ctl(parsed.cmd, parsed.arg));
      }
      case 'health': {
        const a = this.deps.agents;
        if (!a?.health) return reply('Health check abhi set up nahi hai.');
        const h = await a.health.check();
        const red = AGENTS.filter((x) => !h[x.id].ok && !h[x.id].disabled);
        if (!red.length) return reply(`✅ Saare agents OK${AGENTS.some((x) => h[x.id].disabled) ? ' (band wale chhod kar)' : ''}.`);
        return reply([`❌ ${red.length} agent kaam nahi kar sakte:`, ...red.map((x) => `${healthLine(x.name, h[x.id])}${h[x.id].hint ? `\n   Fix: ${h[x.id].hint}` : ''}`)].join('\n'));
      }
      case 'agentlog': {
        const a = this.deps.agents;
        if (!a) return reply('Agents abhi set up nahi hain.');
        if (!parsed.agent.trim()) return reply(`Kaunsa agent? Jaise: /log media\nAgents: ${AGENTS.map((x) => x.id).join(', ')}`);
        const hit = resolveAgent(parsed.agent);
        if (!hit) return reply(AGENT_LINES.unknown(parsed.agent.split(/\s+/)[0]!, []));
        return reply(`${hit.agent.name} (last 10):\n${formatEvents(a.log.recent({ agent: hit.agent.id, limit: 10 }))}`);
      }
      case 'last': {
        const a = this.deps.agents;
        if (!a) return reply('Agents abhi set up nahi hain.');
        return reply(`Last 10:\n${formatEvents(a.log.recent({ limit: 10 }), true)}`);
      }
      case 'errors': {
        const a = this.deps.agents;
        if (!a) return reply('Agents abhi set up nahi hain.');
        const errs = a.log.recent({ errorsOnly: true, limit: 10 });
        return reply(errs.length ? `Last errors:\n${formatEvents(errs, true)}` : 'Koi error nahi. ✅');
      }
      case 'agent': {
        const a = this.deps.agents;
        if (!a) return reply('Agents abhi set up nahi hain.');
        const p = parsed.parse;
        if (p.kind === 'list') return reply(AGENT_LINES.list());
        if (p.kind === 'unknown') return reply(AGENT_LINES.unknown(p.name, p.suggestions));
        const def = agentById(p.agentId)!;
        // "/agent safety" alone = show what is waiting; any other agent alone = its help.
        if (p.kind === 'help' && def.id !== 'safety') return reply(a.log.state_(def.id).enabled ? AGENT_LINES.help(def) : AGENT_LINES.disabled(def.name));
        const task = p.kind === 'run' ? p.task : 'pending';
        const who = { user: caller?.name ?? 'Owner' };
        const out = await a.runner.run(def.id, task, who);
        if ('reply' in out) return reply(out.reply);
        // Handed back to the bot as a normal command: permission gate + confirm flow apply again.
        const agentId: AgentId = this.lastRouted(def.id, task);
        const outerReplies = this.agentReplies;
        this.agentReplies = [];
        try {
          await this.process({ ...msg, text: out.delegate, voice: undefined }, ownerChat);
          const waiting = Boolean(this.pending || this.pendingPhone);
          if (waiting) {
            a.log.add({ agentId: 'safety', type: 'thought', text: `Owner confirm ka intezaar: ${task}`, source: 'telegram', user: who.user });
            a.log.setStatus(agentId, 'waiting-confirm');
          } else a.runner.finish(agentId, who, this.agentReplies.at(-1) ?? 'Ho gaya.');
        } finally {
          this.agentReplies = outerReplies;
        }
        return;
      }
      case 'myaccess': {
        if (!access || !caller) return reply('Aap owner hain: sab permissions.');
        const who = access.identify(caller.id);
        if (who.kind === 'owner') return reply('Aap owner (admin) hain: sab permissions.');
        if (who.kind !== 'user') return reply(NO_PERMISSION);
        const u = who.user;
        return reply(
          [`Role: ${u.role}`, `Permissions: ${u.permissions.length ? u.permissions.join(', ') : 'koi nahi'}`, `Expiry: ${u.expiresAt ? new Date(u.expiresAt).toLocaleString('en-IN') : 'hamesha'}`].join('\n'),
        );
      }
      case 'confirm': {
        const by = this.pendingBy;
        this.pendingBy = null;
        if (by && !by.owner) this.forwardTo = by.chat;
        try {
        const ph = this.pendingPhone;
        this.pendingPhone = null;
        if (ph && !this.pending) {
          if (ph.expires < this.now()) return reply('Kuch confirm karne ko nahi hai (ya 30 sec nikal gaye).');
          return await this.runPhone({ ...ph.action, confirm: true } as PhoneAction, ownerChat, reply);
        }
        const p = this.pending;
        this.pending = null;
        if (!p || p.expires < this.now()) return reply('Kuch confirm karne ko nahi hai (ya 30 sec nikal gaye).');
        if (p.action.action === 'whatsapp_send') await reply('Bhej raha hu... (10-15 sec)');
        return await this.run({ ...p.action, confirm: true } as PcAction, ownerChat, reply);
        } finally {
          this.forwardTo = null;
        }
      }
      case 'say':
        return reply(parsed.text);
      case 'phone':
        if (parsed.action.action === 'instagram_reels' && !parsed.action.confirm) {
          // Likes and public comments on the owner's account: ask once, then the same "haan" / /confirm flow as calls.
          const a = parsed.action;
          this.pendingPhone = { action: a, expires: this.now() + CONFIRM_WINDOW_MS };
          return reply(`Instagram pe ${a.count} reel dekhu${a.like ? ', like karu' : ''}${a.comment ? ' aur har reel pe comment (public, jaise "Love this!")' : ''}?\nPhone unlock rakho. 30 sec me "haan" ya /confirm bhejo.`);
        }
        return this.runPhone(parsed.action, ownerChat, reply);
      case 'phone_call': {
        if (!this.deps.phone) return reply(PHONE_OFF);
        // A name must be a saved contact; a typed number is used as it is.
        const isNumber = /^\+?\d+$/.test(parsed.to);
        // The shared contact book first (phone number for a call, WhatsApp number for a WhatsApp call).
        const person = isNumber ? null : this.deps.book?.findOne(parsed.to);
        const fromBook = person ? (parsed.via === 'whatsapp' ? person.whatsapp || person.phone : person.phone || person.whatsapp).replace(/\D/g, '') : '';
        const saved = isNumber ? null : fromBook || (this.deps.contacts?.all() ?? {})[contactKey(parsed.to)];
        if (!isNumber && !saved) {
          return reply(`${parsed.to} ka number mere paas save nahi hai. Dashboard ke Contacts me add karo, ya ek baar aise bhejo:\n/contact ${parsed.to} 98XXXXXXXX\nPhir dobara bolo.`);
        }
        const number = isNumber ? parsed.to : saved!;
        const who = isNumber ? number : `${parsed.to} (${maskNumber(number)})`;
        this.pendingPhone = { action: parsed.via === 'whatsapp' ? { action: 'whatsapp_call', number } : { action: 'call', number }, expires: this.now() + CONFIRM_WINDOW_MS };
        return reply(`${who} ko ${parsed.via === 'whatsapp' ? 'WhatsApp pe call' : 'phone se call'} karu?\n30 sec me "haan" ya /confirm bhejo. Nahi karna to kuch aur likh do.`);
      }
      case 'insta_save': {
        if (!this.deps.instagram) return reply('Instagram usernames abhi set up nahi hain.');
        const saved = this.deps.instagram.set(parsed.name, parsed.username);
        if (!saved) return reply('Username samajh nahi aaya. Aise likho: /insta akshay _akshay1604');
        return reply(`✅ ${saved.name} ka Instagram username save ho gaya: @${saved.username}\nAb likho: instagram pa ${saved.name} ko message kr "hello"`);
      }
      case 'insta_message': {
        if (!this.deps.phone) return reply(PHONE_OFF);
        const typed = typeableText(parsed.text);
        if (!typed.ok) {
          return reply(typed.message === TYPEABLE_HINT ? '⚠️ Instagram message me abhi sirf English letters, numbers aur simple punctuation (. , ! ? @ : ; ( ) - _ + = /) ja sakte hain. Hindi akshar, emoji aur quotes nahi. Roman me likho, jaise: maine kam kr diya h' : `⚠️ ${typed.message}`);
        }
        const token = parsed.to.replace(/^@/, '');
        // The shared contact book first; the old /insta list only when that contact has no username.
        const person = this.deps.book?.findOne(token);
        const saved = person?.instagram ? { name: person.name, username: person.instagram } : this.deps.instagram?.get(token);
        // A saved name, else something that is clearly a username already (has _ . or a digit, or an @).
        const username = saved?.username ?? (parsed.to.startsWith('@') || /[_.\d]/.test(token) ? cleanUsername(token) : null);
        if (!username) {
          return reply(`${parsed.to} ka Instagram username mere paas save nahi hai. Ek baar aise bhejo:\n/insta ${parsed.to} username\nPhir dobara bolo.`);
        }
        this.pendingPhone = { action: { action: 'instagram_message', username, text: parsed.text.replace(/\s+/g, ' ').trim() }, expires: this.now() + CONFIRM_WINDOW_MS };
        return reply(`@${username} ko Instagram pe "${parsed.text.replace(/\s+/g, ' ').trim()}" bhejun?\n30 sec me "haan" ya /confirm bhejo. Nahi bhejna to kuch aur likh do.`);
      }
      case 'contact_save': {
        if (!this.deps.contacts) return reply('Contacts abhi set up nahi hain.');
        const saved = this.deps.contacts.set(parsed.name, parsed.number);
        if (!saved) return reply('Number samajh nahi aaya. 10 digit wala mobile number likho, jaise: /contact mummy 9876543210');
        if (parsed.then) {
          await reply(`✅ ${saved.name} ka number save ho gaya: ${maskNumber(saved.number)}`);
          return this.handle({ ...msg, text: parsed.then }, ownerChat);
        }
        return reply(
          `✅ ${saved.name} ka number save ho gaya: ${maskNumber(saved.number)}\nAb number dobara dene ki zarurat nahi:\n💻 PC se: /pc ${saved.name} screenshot\n📱 Phone se: /phone ${saved.name} call`,
        );
      }
      case 'contacts': {
        const all = Object.entries(this.deps.contacts?.all() ?? {});
        if (!all.length) return reply('Abhi koi contact save nahi hai. Aise save karo: /contact mummy 9876543210');
        return reply(['Saved WhatsApp contacts:', ...all.map(([n, num]) => `• ${n}: ${maskNumber(num)}`)].join('\n'));
      }
      case 'pc':
        if (parsed.action.action === 'whatsapp_send') {
          // Ask the controller first: it says whether the contact exists before we ask "pakka?".
          const check = await this.deps.pc.execute(parsed.action).catch(() => null);
          const who = parsed.action.to;
          if (!check) return reply('⚠️ WhatsApp check nahi ho paya.');
          if (check.code === 'no_contact') {
            return reply(`${who} ka WhatsApp number mere paas save nahi hai. Ek baar aise bhejo:\n/contact ${who} 98XXXXXXXX\nPhir dobara bolo.`);
          }
          if (check.code !== 'needs_confirm') return reply(describe(check));
          this.pending = { action: parsed.action, expires: this.now() + CONFIRM_WINDOW_MS };
          const what = [parsed.action.screenshot ? 'PC ka screenshot' : '', parsed.action.text ? `"${parsed.action.text}"` : ''].filter(Boolean).join(' + ');
          return reply(`${check.label} ko WhatsApp pe ${what} bhejun?\n30 sec me "haan" ya /confirm bhejo. Nahi bhejna to kuch aur likh do.`);
        }
        if (parsed.dangerous) {
          this.pending = { action: parsed.action, expires: this.now() + CONFIRM_WINDOW_MS };
          return reply(`Pakka ${parsed.action.action} karna hai? 30 second ke andar /confirm bhejo. Cancel karna ho to kuch mat bhejo.`);
        }
        this.pending = null;
        // YouTube with a chosen speed/quality may have to start a browser first: say so, it takes 10-15 seconds.
        if (parsed.action.action === 'youtube_play' && (parsed.action.speed !== undefined || parsed.action.quality !== undefined)) {
          await reply('YouTube me speed/quality set kar raha hu... (5-15 sec; sabse pehli baar 1 min tak lag sakta hai)');
        }
        await this.run(parsed.action, ownerChat, reply);
        for (const next of parsed.then ?? []) await this.run(next, ownerChat, reply);
        return;
      case 'ask': {
        this.pending = null;
        // Tasks and notes ("task add karo ...", "note bana do ki ...") are saved on the PC, not sent to the AI.
        const local = this.deps.local?.(parsed.text);
        if (local) {
          this.track?.setType(local.type);
          return reply(local.reply);
        }
        try {
          return reply((await this.deps.ask(parsed.text)) || '…');
        } catch {
          return reply('⚠️ Abhi AI se jawab nahi mil paya. Thodi der baad try karo.');
        }
      }
    }
  }

  /** Runs one action on the connected phone and says how it went. */
  private async runPhone(action: PhoneAction, chat: number, reply: (t: string) => Promise<void> | void): Promise<void> {
    if (!this.deps.phone) return reply(PHONE_OFF);
    let result: PhoneResult;
    try {
      result = await this.deps.phone.act(action);
    } catch (err) {
      return reply(`⚠️ ${err instanceof Error ? err.message : 'phone action failed'}`);
    }
    if (result.code === 'no_device') {
      return reply('⚠️ Phone connected nahi hai. Dashboard → Devices me phone connect karo (USB ya Wi-Fi), phir dobara bolo.');
    }
    if (action.action === 'screenshot' && result.ok && result.path) {
      try {
        await this.sendPhoto(chat, result.path);
        return;
      } catch {
        return reply('⚠️ Phone ka screenshot le liya, par Telegram par bhej nahi paya. Dobara try karo.');
      }
    }
    if (action.action === 'instagram_message' && result.ok) {
      // The phone cannot confirm that Instagram accepted the message, so the screen goes along as proof.
      await reply(`✅ ${result.message}. Ye rahi phone ki screen (check kar lo):`);
      const shot = await this.deps.phone.act({ action: 'screenshot' }).catch(() => null);
      if (shot?.ok && shot.path) await this.sendPhoto(chat, shot.path).catch(() => undefined);
      return;
    }
    return reply(result.ok ? `✅ ${result.message}` : `⚠️ ${result.message}`);
  }

  private async run(action: PcAction, chat: number, reply: (t: string) => Promise<void> | void): Promise<void> {
    let result: PcResult;
    try {
      result = await this.deps.pc.execute(action);
    } catch (err) {
      return reply(`⚠️ ${err instanceof Error ? err.message : 'failed'}`);
    }
    if (action.action === 'screenshot' && result.ok && result.path) {
      try {
        await this.sendPhoto(chat, result.path);
        return;
      } catch {
        // fall through to the text reply
      }
    }
    if (action.action === 'whatsapp_send') {
      if (!result.ok) {
        const why: Record<string, string> = {
          locked: '⚠️ PC lock hai, isliye WhatsApp nahi chala paya. Pehle PC unlock karo.',
          not_installed: '⚠️ PC pe WhatsApp Desktop nahi mila.',
          focus_failed: '⚠️ WhatsApp ki window aage nahi aa payi, isliye Enter nahi dabaya. Message PC pe type hua pada ho sakta hai; dobara try karo.',
        };
        return reply(why[result.code] ?? describe(result));
      }
      await reply(`✅ ${result.label} ko WhatsApp pe bhej diya. Ye rahi PC ki screen (check kar lo):`);
      if (result.path) await this.sendPhoto(chat, result.path).catch(() => undefined);
      return;
    }
    return reply(describe(result));
  }
}
