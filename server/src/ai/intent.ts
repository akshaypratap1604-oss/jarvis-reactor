/**
 * What does the user want? (Stage 3) Every chat / voice message is classified BEFORE any model writes a reply:
 *   chat     - talk, questions, facts, jokes, stories            -> the speaker model answers
 *   action   - PC / room device (light, fan, app, volume, lock)  -> agent with tools
 *   message  - send / tell / scold someone (WhatsApp, Telegram)  -> agent, draft + approval
 *   research - web search, news, weather, prices                 -> speaker model with live web results
 *   multi    - two or more actions in one sentence               -> agent, steps in order
 * Rules first (instant, deterministic, testable). The local model only breaks a tie for imperative-looking
 * sentences the rules cannot place (tagWithLocalModel), with a short timeout.
 */
import { TAGGER_PROMPT } from './persona.js';
import type { ChatTurn } from './types.js';

export type Intent = 'chat' | 'action' | 'message' | 'research' | 'multi';
export type IntentResult = { intent: Intent; by: 'rules' | 'local-model' | 'default'; why: string };

const norm = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[,.!?।;:"'()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;

// --- vocabulary ---------------------------------------------------------------------------------------------
const DEVICE = /\b(light|lights|lite|bulb|lamp|batti|fan|pankha|pankhe|tubelight|led)\b|लाइट|बत्ती|बल्ब|पंखा|पंखे|फैन/;
const SWITCH = /\b(on|off|chalu|chaalu|chalao|chala|band|bandh|jala|jalao|bujha|bujhao|start|stop|switch|turn)\b|चालू|चला|बंद|जला|बुझा|ऑन|ऑफ/;
const APP_VERB = /\b(kholo|khol|open|launch|start karo|chalu karo|band karo|close|bund karo)\b|खोलो|खोल दो|बंद करो/;
const APP_NAMES =
  /\b(chrome|youtube|spotify|whatsapp|telegram|instagram|notepad|calculator|calc|vs ?code|vscode|explorer|settings|word|excel|powerpoint|edge|firefox|camera|paint|terminal|cmd|task manager|file explorer|google|gmail|netflix|browser)\b|क्रोम|यूट्यूब|स्पॉटिफाई|नोटपैड/;
/** "... kholo" / "open ..." with any object (an unknown app is asked about, never guessed). */
const OPEN_ANY = /\b\p{L}+\s+(kholo|khol do)\b|\bopen\s+\p{L}+|\p{L}+\s+खोलो/u;
const PC_CMD =
  /\b(volume|awaaz|awaz|aawaz|sound|mute|unmute|brightness|roshni|lock|screenshot|screen ?shot|minimize|shutdown|shut down|restart|reboot)\b|वॉल्यूम|आवाज़|आवाज|ब्राइटनेस|लॉक|स्क्रीनशॉट|शटडाउन|रीस्टार्ट/;
const PLAY = /\b(play|bajao|bajaa|chalao|chala do|laga do|sunao)\b|बजाओ|चलाओ|लगाओ|सुनाओ/;
const MUSIC = /\b(gaana|gana|gaane|gane|song|songs|music|bhajan|playlist|track|video)\b|गाना|गाने|संगीत|वीडियो/;
const MEDIA = /\b(next song|agla gaana|pause|resume|ruk(o)? gaana|previous song)\b/;
const NOT_PLAY = /\b(kahani|kahaani|story|joke|jokes|chutkula|quote|quotes|kavita|poem|shayari|fact|facts|baat|news|khabar)\b|कहानी|चुटकुला|कविता|शायरी/;
const REMINDER = /\b(reminder|remind|yaad dila|yaad dilana|alarm|timer)\b|रिमाइंडर|याद दिला|अलार्म/;

const MSG_VERB =
  /\b(message|msg|massage|bhejo|bhej do|bhej de|send|text|whatsapp karo|whatsapp kar|mail|email|sms|daant|daanto|dant|daat|bol do|bol de|bolo|keh do|kehdo|keh de|kaho|bata do|bata de|samjha do|samjha de|inform)\b|मैसेज|भेजो|भेज दो|डाँट|डांट|बोल दो|कह दो|बता दो|बोलो/;
const MSG_TARGET =
  /\b(\p{L}+)\s+(ko|se)\b|को\b|\b(usko|isko|unko|inko|use|ise|unhe|usse)\b|उसको|उसे|उन्हें|\bto\s+\p{L}+|\b(whatsapp|telegram)\s+(pe|par|per|on)\b/u;
/** "message bhejna hai" / "send a message": a message without a recipient yet (the agent asks who). */
const MSG_ALONE = /\b(message|msg|whatsapp|mail|email)\b.*\b(bhejna|bhejo|bhej do|send|karna)\b|\bsend (a |an )?(message|msg|text|mail|email)\b|मैसेज भेजना/;
const CALL = /\b(call|phone karo|phone lagao|call karo|call lagao)\b|कॉल/;

const RESEARCH =
  /\b(search|google karo|google pe|dhundo|dhoondo|dhund|khojo|news|khabar|headlines|mausam|weather|temperature|score|match|price|rate|bhav|stock|share price|latest|aaj ki|abhi ki|live)\b|मौसम|खबर|समाचार|स्कोर|भाव|कीमत|ढूँढो|ढूंढो|खोजो/;
const QUESTION_ONLY = /\b(kya hai|kya hota|kaun hai|kaise|kyun|why|what is|who is|how|explain|matlab|batao ki)\b/;

const JOIN = /\s(aur phir|phir|then|and then|uske baad|aur saath mein|and also|aur|and)\s/;

/** Action-like parts of a sentence (used to spot "light on karo aur gaana chalao"). */
function actionKinds(t: string): string[] {
  const kinds: string[] = [];
  if (DEVICE.test(t) && SWITCH.test(t)) kinds.push('device');
  // "Fan." / "light" alone (a cut-off voice command): the agent asks on or off, the chat model never answers it.
  else if (DEVICE.test(t) && t.trim().split(' ').length <= 3) kinds.push('device');
  if (APP_NAMES.test(t) && APP_VERB.test(t)) kinds.push('app');
  if (PC_CMD.test(t)) kinds.push('pc');
  if (PLAY.test(t) && MUSIC.test(t) && !NOT_PLAY.test(t)) kinds.push('play');
  if (MEDIA.test(t)) kinds.push('media');
  if (REMINDER.test(t)) kinds.push('reminder');
  if ((MSG_VERB.test(t) && (MSG_TARGET.test(t) || /\b(dost|friend|bhai|papa|mummy|mom|dad)\b/.test(t))) || MSG_ALONE.test(t)) kinds.push('message');
  if (CALL.test(t) && MSG_TARGET.test(t)) kinds.push('call');
  if (!kinds.length && OPEN_ANY.test(t)) kinds.push('app');
  return kinds;
}

export function classifyIntent(message: string): IntentResult {
  const t = norm(message);
  if (!t.trim()) return { intent: 'chat', by: 'default', why: 'empty' };
  const kinds = actionKinds(t);
  // Two actions joined by "aur / phir / then": a multi-step job.
  const parts = t.split(JOIN).filter((p) => p.trim().length > 2);
  if (parts.length >= 2) {
    const partKinds = parts.map((p) => actionKinds(` ${p} `)).filter((k) => k.length);
    if (partKinds.length >= 2) return { intent: 'multi', by: 'rules', why: `steps: ${partKinds.map((k) => k[0]).join(' + ')}` };
  }
  if (kinds.includes('message') || kinds.includes('call')) return { intent: 'message', by: 'rules', why: kinds.join('+') };
  if (kinds.length) return { intent: 'action', by: 'rules', why: kinds.join('+') };
  if (RESEARCH.test(t) && !QUESTION_ONLY.test(t.replace(RESEARCH, ''))) return { intent: 'research', by: 'rules', why: 'live info' };
  if (RESEARCH.test(t)) return { intent: 'research', by: 'rules', why: 'live info' };
  return { intent: 'chat', by: 'rules', why: 'no action words' };
}

/** The message names a room device or an app (a reply to it must never say "I cannot control it"). */
export const mentionsDevice = (message: string) => DEVICE.test(norm(message)) || APP_NAMES.test(norm(message));

/** "...karo / kar do / do / de / bhejo" at the end: sounds like an order the rules could not place. */
export function looksImperative(message: string): boolean {
  const t = norm(message);
  return /\b(karo|kar do|kar de|kardo|krdo|kro|do|de|dena|bhejo|lagao|chalao|kholo|band karo|please)\s$/.test(t) || /(करो|कर दो|दो|दे|भेजो|लगाओ|चलाओ|खोलो)\s$/.test(t);
}

export type LocalTagger = { chat: (turns: ChatTurn[], o: { signal?: AbortSignal; system?: string; noLanguageHint?: boolean }) => Promise<{ text: string }> };

/**
 * The local model (gemma3:4b) tags an imperative-looking message the rules called "chat". Never more than
 * timeoutMs; any problem keeps the rules' answer. The local model never writes the reply itself.
 */
export async function tagWithLocalModel(message: string, rules: IntentResult, tagger: LocalTagger | null | undefined, timeoutMs = 900): Promise<IntentResult> {
  if (!tagger || rules.intent !== 'chat' || !looksImperative(message)) return rules;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const out = await tagger.chat([{ role: 'user', content: message }], { signal: ac.signal, system: TAGGER_PROMPT, noLanguageHint: true });
    const word = out.text.trim().toLowerCase().match(/\b(chat|action|message|research|multi)\b/)?.[1] as Intent | undefined;
    return word && word !== 'chat' ? { intent: word, by: 'local-model', why: `rules unsure; local model said ${word}` } : rules;
  } catch {
    return rules;
  } finally {
    clearTimeout(timer);
  }
}

const YES = /^(haan|han|haa|ha|ji|ji haan|haan ji|yes|yeah|yep|ok|okay|theek hai|thik hai|bhej do|bhejo|kar do|karo|send|send it|confirm|pakka|bilkul|zaroor|हाँ|हां|जी|जी हाँ|ठीक है|भेज दो|भेजो|कर दो|पक्का|बिल्कुल|ज़रूर)( (ji|haan|bhej do|kar do|please|bhai|yaar|जी))*$/i;
const NO = /^(nahi|nahin|na|no|nope|mat|mat bhejo|rehne do|cancel|ruko|stop|नहीं|ना|मत|मत भेजो|रहने दो|कैंसल|रुको)( (bhai|yaar|ji|please|जी))*$/i;

/** A short yes / no answer to a pending confirmation. */
export function yesNo(message: string): 'yes' | 'no' | null {
  const t = norm(message).trim();
  if (YES.test(t)) return 'yes';
  if (NO.test(t)) return 'no';
  return null;
}
