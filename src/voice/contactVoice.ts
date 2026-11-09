/**
 * Voice (and chat) commands for saved CONTACTS, handled entirely in the browser:
 *   "Papa ko call karo", "Rahul ko WhatsApp bhejo ki main late hoon", "Rahul ko WhatsApp call karo",
 *   "Rahul ko Instagram par message karo ki ...", "call papa", "send a WhatsApp message to Rahul saying hi".
 *
 * Flow: parse -> find the contact (store/contacts.ts, name + aliases, fuzzy) ->
 *   none:  "not saved, add it in the dashboard" (nothing is ever sent to an unknown number);
 *   many:  "Rahul Sharma ya Rahul Verma?" and wait for the answer;
 *   one:   ask once with the name (and the message text) -> only "haan" / "yes" runs it on the phone.
 * The AI never sees numbers: the phone action goes from here straight to the local backend (adb).
 */
import { api, type PhoneAction, type PhoneResult } from '../lib/api';
import { getContacts, type Contact } from '../store/contacts';
import { getSettings } from '../store/settings';
import { normalizePhrase } from './phrases';
import { findContacts, pickCandidate } from './contactMatch';

export type Say = (line: string) => void;
type Kind = 'call' | 'wa_call' | 'wa_msg' | 'ig_msg';
export type Intent = { kind: Kind; spoken: string; text: string; hi: boolean };
type Pending =
  | { stage: 'choose'; intent: Intent; candidates: Contact[]; tries: number; expires: number }
  | { stage: 'text'; intent: Intent; contact: Contact; expires: number }
  | { stage: 'confirm'; intent: Intent; contact: Contact; expires: number };

const WAIT_MS = 60_000;
let pending: Pending | null = null;

/** Devanagari command words -> Latin, so one parser handles both scripts. Names / message text are kept. */
const WORDS: Record<string, string> = {
  को: 'ko', कॉल: 'call', काल: 'call', कोल: 'call', फोन: 'phone', फ़ोन: 'phone', करो: 'karo', कर: 'kar', करना: 'karna', करें: 'karo', कीजिए: 'karo',
  लगाओ: 'lagao', लगा: 'laga', मिलाओ: 'milao', मिला: 'mila', दो: 'do', दे: 'de', दीजिए: 'do',
  व्हाट्सएप: 'whatsapp', व्हाट्सऐप: 'whatsapp', वॉट्सऐप: 'whatsapp', वाट्सएप: 'whatsapp', व्हाट्सप: 'whatsapp', वॉट्सएप: 'whatsapp', व्हाट्सअप: 'whatsapp',
  इंस्टाग्राम: 'instagram', इन्स्टाग्राम: 'instagram', इंस्टा: 'insta', डीएम: 'dm',
  मैसेज: 'message', मेसेज: 'message', मैसेज़: 'message', भेजो: 'bhejo', भेज: 'bhej', भेजना: 'bhejna', भेजिए: 'bhejo', बोलो: 'bolo', बोल: 'bol', बता: 'bata', बताओ: 'batao', लिखो: 'likho',
  कि: 'ki', की: 'ki', पर: 'par', पे: 'pe', पै: 'pe', में: 'mein', से: 'se', वीडियो: 'video', मेरे: 'mere', मेरी: 'meri', जी: 'ji',
};
const norm = (w: string) => {
  const bare = w.replace(/^[\s"'“”‘’,.!?।:;()]+|[\s"'“”‘’,.!?।:;()]+$/g, '');
  return WORDS[bare] ?? bare.toLowerCase();
};

const CALL = new Set(['call', 'phone', 'fon', 'ring', 'dial']);
const CALL_VERB = new Set(['karo', 'kar', 'kro', 'karna', 'lagao', 'laga', 'lga', 'lagado', 'milao', 'mila', 'do', 'de', 'kardo', 'krdo']);
const MSG = new Set(['message', 'msg', 'messege', 'massage', 'sms', 'text', 'bhejo', 'bhej', 'bhejna', 'bhejdo', 'bolo', 'bol', 'bata', 'batao', 'likho', 'dm']);
const WA = new Set(['whatsapp', 'whatsap', 'watsapp', 'watsap', 'whatsaap', 'wa']);
const IG = new Set(['instagram', 'insta', 'ig']);
const TEXT_START = new Set(['ki', 'that', 'saying', 'ke']);
const NOT_NAMES = new Set(['mujhe', 'muje', 'mujhko', 'mereko', 'usko', 'unko', 'isko', 'inko', 'sabko', 'kisi', 'kisiko', 'me', 'main', 'hum', 'humko', 'tum', 'tumko', 'aap', 'aapko', 'phone', 'mobile', 'pc', 'computer', 'laptop', 'telegram', 'whatsapp', 'instagram', 'volume', 'screen']);

const HINDI_HINT = /[ऀ-ॿ]|\b(?:ko|karo|kar|bhejo|bhej|lagao|ki|pe|par)\b/i;

/** Leading "hey jarvis", "<assistant name>," and polite words are not part of the command. */
function stripLead(tokens: string[]): number {
  const name = normalizePhrase(getSettings().assistantName).split(' ');
  let i = 0;
  const skip = new Set(['hey', 'hi', 'hello', 'ok', 'okay', 'please', 'zara', 'jara', 'jarvis', 'हे', ...name]);
  while (i < tokens.length - 1 && skip.has(norm(tokens[i]!))) i++;
  return i;
}

/** Message text after "ki" / "that" / "saying", or in quotes. */
function messageText(raw: string[], n: string[], from: number): string {
  const quoted = raw.slice(from).join(' ').match(/["“'‘]([^"”'’]{1,300})["”'’]/);
  if (quoted) return quoted[1]!.trim();
  const k = n.findIndex((w, i) => i >= from && TEXT_START.has(w));
  return k >= 0 ? raw.slice(k + 1).join(' ').replace(/^[\s:,-]+/, '').replace(/[।.]+$/, '').trim() : '';
}

function kindOf(rest: string[]): Kind | null {
  const has = (set: Set<string>) => rest.some((w) => set.has(w));
  if (has(IG)) return 'ig_msg';
  const call = has(CALL) || rest.includes('video');
  if (has(WA)) return call && !rest.some((w) => w === 'message' || w === 'msg' || w === 'bhejo' || w === 'bhej') ? 'wa_call' : 'wa_msg';
  if (call && has(CALL_VERB)) return 'call';
  if (has(MSG)) return 'wa_msg';
  return null;
}

/** Parses a contact command, or null when the sentence is something else. */
export function parseContactIntent(text: string): Intent | null {
  const raw = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (raw.length < 2 || raw.length > 60) return null;
  const n = raw.map(norm);
  const start = stripLead(raw);
  const hi = HINDI_HINT.test(text);

  // Hinglish / Hindi: "<name> ko <whatsapp|instagram|call|message ...>"
  const ko = n.indexOf('ko', start + 1);
  if (ko > start && ko - start <= 3) {
    const nameTokens = raw.slice(start, ko).filter((w) => !['mere', 'meri', 'my'].includes(norm(w)));
    const spoken = nameTokens.join(' ').replace(/[,.!?।]/g, '').trim();
    const head = norm(nameTokens[0] ?? '');
    if (spoken && !NOT_NAMES.has(head)) {
      const rest = n.slice(ko + 1);
      const kind = kindOf(rest.slice(0, Math.max(rest.indexOf('ki') >= 0 ? rest.indexOf('ki') : rest.length, 1)));
      if (kind) return { kind, spoken, text: kind === 'call' || kind === 'wa_call' ? '' : messageText(raw, n, ko + 1), hi: true };
    }
  }

  // English: "call papa (on whatsapp)", "whatsapp call rahul", "send a whatsapp message to rahul saying hi",
  // "message rahul on instagram that ...", "dm rahul on instagram ...", "text rahul ..."
  const w = n.slice(start);
  const r = raw.slice(start);
  let kind: Kind | null = null;
  let nameAt = -1;
  if (w[0] === 'whatsapp' && (w[1] === 'call' || w[1] === 'video')) [kind, nameAt] = ['wa_call', w[2] === 'to' ? 3 : 2];
  else if (CALL.has(w[0]!) && w[0] !== 'phone') [kind, nameAt] = ['call', 1];
  else if (w[0] === 'send') {
    const to = w.indexOf('to');
    if (to > 0 && to <= 4) [kind, nameAt] = [w.slice(1, to).some((x) => IG.has(x)) ? 'ig_msg' : 'wa_msg', to + 1];
  } else if (['message', 'text', 'dm', 'whatsapp', 'msg'].includes(w[0]!)) [kind, nameAt] = [w[0] === 'dm' ? 'ig_msg' : 'wa_msg', w[1] === 'to' ? 2 : 1];
  if (!kind || nameAt < 1 || nameAt >= w.length) return null;
  const stop = w.findIndex((x, i) => i >= nameAt && ['on', 'via', 'using', 'over', 'saying', 'that', 'and'].includes(x));
  // Without a stop word the name is the longest run of words (3 at most) that matches a saved contact.
  let end = stop > nameAt ? stop : -1;
  if (end < 0) {
    for (let len = Math.min(3, w.length - nameAt); len >= 1 && end < 0; len--) {
      if (findContacts(r.slice(nameAt, nameAt + len).join(' '), getContacts()).length) end = nameAt + len;
    }
    // "whatsapp kholo", "message me later": not addressed to a saved contact, so not a contact command.
    // Only "call <name>" goes on (to say the contact is not saved).
    if (end < 0 && kind !== 'call') return null;
    if (end < 0) end = Math.min(nameAt + 1, w.length);
  }
  const tail = w.slice(end);
  if (tail.some((x) => IG.has(x))) kind = kind === 'call' ? kind : 'ig_msg';
  else if (tail.some((x) => WA.has(x)) && kind === 'call') kind = 'wa_call';
  const spoken = r.slice(nameAt, end).join(' ').replace(/[,.!?]/g, '').trim();
  const head = r.slice(nameAt, end).map(norm).find((x) => !['my', 'mere', 'meri'].includes(x)) ?? '';
  if (!spoken || NOT_NAMES.has(head)) return null; // "send a message to my phone ..." is the Telegram command
  // A plain "send a message to X" without WhatsApp / Instagram named is only ours when X is a saved contact.
  const named = w.some((x) => WA.has(x) || IG.has(x) || x === 'dm');
  if (kind !== 'call' && !named && !findContacts(spoken, getContacts()).length) return null;
  let msg = kind === 'call' || kind === 'wa_call' ? '' : messageText(r, w, end);
  if (!msg && (kind === 'wa_msg' || kind === 'ig_msg')) {
    // "text rahul I am late": everything after the name (and "on whatsapp") is the message.
    let k = end;
    while (k < w.length && ['on', 'via', 'whatsapp', 'instagram', 'insta', 'over'].includes(w[k]!)) k++;
    msg = r.slice(k).join(' ').trim();
  }
  return { kind, spoken, text: msg, hi: hi && /[ऀ-ॿ]/.test(text) };
}

// ---------- spoken lines ----------
const L = (hi: boolean, hindi: string, english: string) => (hi ? hindi : english);
const channel = (k: Kind, hi: boolean) =>
  ({ call: L(hi, 'phone से call', 'call'), wa_call: L(hi, 'WhatsApp पर call', 'WhatsApp call'), wa_msg: 'WhatsApp', ig_msg: 'Instagram' })[k];
const listNames = (cs: Contact[], hi: boolean) => {
  const names = cs.slice(0, 3).map((c) => c.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${L(hi, 'या', 'or')} ${names[names.length - 1]}` : names[0] ?? '';
};
const INSTAGRAM_TYPEABLE = /^[A-Za-z0-9 .,!?@:;()\-_+=/]+$/;

function question(intent: Intent, c: Contact): string {
  const { hi, text } = intent;
  switch (intent.kind) {
    case 'call':
      return L(hi, `${c.name} को call करूँ?`, `Call ${c.name}?`);
    case 'wa_call':
      return L(hi, `${c.name} को WhatsApp पर call करूँ?`, `Start a WhatsApp call with ${c.name}?`);
    case 'wa_msg':
      return L(hi, `${c.name} को WhatsApp पर "${text}" भेजूँ?`, `Send "${text}" to ${c.name} on WhatsApp?`);
    case 'ig_msg':
      return L(hi, `${c.name} को Instagram पर "${text}" भेजूँ?`, `Send "${text}" to ${c.name} on Instagram?`);
  }
}

/** The number / username this action needs, or a line saying what is missing. */
function target(intent: Intent, c: Contact): { ok: true } | { ok: false; line: string } {
  const { hi } = intent;
  const user = getSettings().userName;
  if (intent.kind === 'call' && !c.phone) return { ok: false, line: L(hi, `${c.name} का phone number save नहीं है, ${user}। Dashboard के Contacts में जोड़ दीजिए।`, `${c.name} has no phone number saved, ${user}. Add it under Contacts in the dashboard.`) };
  if ((intent.kind === 'wa_call' || intent.kind === 'wa_msg') && !c.whatsapp) return { ok: false, line: L(hi, `${c.name} का WhatsApp number save नहीं है, ${user}। Dashboard के Contacts में जोड़ दीजिए।`, `${c.name} has no WhatsApp number saved, ${user}. Add it under Contacts in the dashboard.`) };
  if (intent.kind === 'ig_msg' && !c.instagram) return { ok: false, line: L(hi, `${c.name} का Instagram username save नहीं है, ${user}। Dashboard के Contacts में जोड़ दीजिए।`, `${c.name} has no Instagram username saved, ${user}. Add it under Contacts in the dashboard.`) };
  return { ok: true };
}

export function actionFor(intent: Intent, c: Contact): PhoneAction {
  switch (intent.kind) {
    case 'call':
      return { action: 'call', number: c.phone, confirm: true };
    case 'wa_call':
      return { action: 'whatsapp_call', number: c.whatsapp, confirm: true };
    case 'wa_msg':
      return { action: 'whatsapp_message', number: c.whatsapp, text: intent.text, confirm: true };
    case 'ig_msg':
      return { action: 'instagram_message', username: c.instagram, text: intent.text, confirm: true };
  }
}

/** One contact found: check what is missing, then ask before anything is sent. */
function proceed(intent: Intent, c: Contact, say: Say) {
  const t = target(intent, c);
  if (!t.ok) {
    pending = null;
    say(t.line);
    return;
  }
  const isMsg = intent.kind === 'wa_msg' || intent.kind === 'ig_msg';
  if (isMsg && !intent.text) {
    pending = { stage: 'text', intent, contact: c, expires: Date.now() + WAIT_MS };
    say(L(intent.hi, `${c.name} को क्या भेजना है?`, `What should I send to ${c.name}?`));
    return;
  }
  if (intent.kind === 'ig_msg' && !INSTAGRAM_TYPEABLE.test(intent.text)) {
    pending = null;
    say(L(intent.hi, 'Instagram message में अभी सिर्फ English letters और numbers चलते हैं। Roman में बोलिए, जैसे "main late hoon"।', 'Instagram messages can only have plain English letters and numbers. Please say it that way.'));
    return;
  }
  pending = { stage: 'confirm', intent, contact: c, expires: Date.now() + WAIT_MS };
  say(question(intent, c));
}

async function execute(intent: Intent, c: Contact, say: Say) {
  pending = null;
  const { hi } = intent;
  const started = {
    call: L(hi, `${c.name} को call लगा रहा हूँ।`, `Calling ${c.name}.`),
    wa_call: L(hi, `${c.name} को WhatsApp call लगा रहा हूँ।`, `WhatsApp calling ${c.name}.`),
    wa_msg: L(hi, `${c.name} को भेज रहा हूँ।`, `Sending it to ${c.name}.`),
    ig_msg: L(hi, `${c.name} को Instagram पर भेज रहा हूँ।`, `Sending it to ${c.name} on Instagram.`),
  }[intent.kind];
  say(started);
  let res: PhoneResult;
  try {
    res = await api.devices.act(actionFor(intent, c), 'voice');
  } catch {
    say(L(hi, 'Phone से बात नहीं हो पाई।', 'I could not reach the phone.'));
    return;
  }
  if (res.code === 'no_device') say(L(hi, 'Phone connected नहीं है। Dashboard में Devices खोलकर phone जोड़िए।', 'No phone is connected. Connect one under Devices in the dashboard.'));
  else if (!res.ok) say(L(hi, `नहीं हो पाया: ${res.message}`, `That did not work: ${res.message}`));
  else if (intent.kind === 'wa_msg' || intent.kind === 'ig_msg') say(L(hi, `${c.name} को भेज दिया, ${getSettings().userName}।`, `Sent to ${c.name}, ${getSettings().userName}.`));
}

const YES = /^(?:haan|haa|han|ha|hn|haan ji|ji haan|ji|yes|yeah|yep|yup|ok|okay|sure|confirm|go ahead|kar do|kardo|karo|bhej do|bhejdo|bhejo|send|send it|theek hai|thik hai|bilkul|pakka|हाँ|हां|हा|जी|जी हाँ|हाँ जी|ठीक है|ओके|कर दो|भेज दो|भेजो|बिल्कुल|पक्का)(?:\s+(?:ji|जी|please|bhej do|kar do|भेज दो|कर दो))?$/i;
const NO = /^(?:no|nope|nahi|nahin|na|mat|cancel|ruko|rehne do|chhodo|don'?t|नहीं|ना|मत|रहने दो|छोड़ो|कैंसल|रुको)\b/i;
const clean = (s: string) => s.toLowerCase().replace(/[,.!?।]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Handles a contact command or the answer to a question it asked. Returns true when the text was used
 * here (it must then not go to the AI); `say` speaks / shows each line (later lines arrive async).
 */
export function handleContactUtterance(text: string, say: Say): boolean {
  const answer = clean(text);
  const wait = pending && pending.expires > Date.now() ? pending : null;
  pending = null;

  if (wait) {
    const hi = wait.intent.hi;
    if (NO.test(answer)) {
      say(L(hi, 'ठीक है, रहने दिया।', 'Okay, cancelled.'));
      return true;
    }
    if (wait.stage === 'confirm') {
      if (YES.test(answer)) {
        void execute(wait.intent, wait.contact, say);
        return true;
      }
      // Anything else: nothing is sent. A new command is handled below, other talk goes on as usual.
    } else if (wait.stage === 'text') {
      if (answer) {
        proceed({ ...wait.intent, text: text.trim().replace(/[।.]+$/, '') }, wait.contact, say);
        return true;
      }
    } else if (wait.stage === 'choose') {
      const picked = pickCandidate(text, wait.candidates);
      if (picked) {
        proceed(wait.intent, picked, say);
        return true;
      }
      if (!parseContactIntent(text) && wait.tries < 1) {
        pending = { ...wait, tries: wait.tries + 1, expires: Date.now() + WAIT_MS };
        say(L(hi, `माफ़ कीजिए, ${listNames(wait.candidates, true)}?`, `Sorry, ${listNames(wait.candidates, false)}?`));
        return true;
      }
    }
  }

  const intent = parseContactIntent(text);
  if (!intent) return false;
  const found = findContacts(intent.spoken, getContacts());
  if (!found.length) {
    const user = getSettings().userName;
    say(
      L(
        intent.hi,
        `${intent.spoken} आपके contacts में save नहीं है, ${user}। Dashboard के Contacts में add कर दीजिए, फिर मैं ${channel(intent.kind, true)} कर दूँगा।`,
        `${intent.spoken} is not in your saved contacts, ${user}. Add them under Contacts in the dashboard first.`,
      ),
    );
    return true;
  }
  if (found.length > 1) {
    pending = { stage: 'choose', intent, candidates: found.slice(0, 3), tries: 0, expires: Date.now() + WAIT_MS };
    say(`${listNames(found, intent.hi)}?`);
    return true;
  }
  proceed(intent, found[0]!, say);
  return true;
}

/** For tests / a fresh start. */
export const resetContactVoice = () => {
  pending = null;
};
