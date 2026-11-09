/**
 * Phone commands typed or spoken in the dashboard chat: "phone se akshay ko instagram pa message bhej ki ...",
 * "9917793216 ko whatsapp pe call kr", "phone ka screenshot bhej", "call kaat do".
 *
 * They are handled here, without the chat model (which cannot touch the phone and would only say so).
 * The same parsers as the Telegram bot are used, and the same safety rule: a call or a message to another
 * person is only sent after the user says "haan" / "yes" to the question that was asked. Anything else
 * written in between cancels it. The reply is Hindi (Devanagari) when the user wrote Hindi/Hinglish.
 */
import { parseInstagram, parsePhone } from '../telegram/remote.js';
import { typeableText, type PhoneAction, type PhoneResult } from './adb.js';
import { contactKey, type ContactStore } from './contacts.js';
import { romanizeHindiCommand } from './devanagari.js';
import { parsePhoneMedia } from './phone-media.js';
import { cleanUsername, type InstagramHandles } from './instagram.js';

const CONFIRM_WINDOW_MS = 60_000;
const YES = /^(?:haan|haa|han|ha|hn|yes|y|ok|okay|okk|confirm|go ahead|kar do|kr do|bhej do|bhej de|send|हाँ|हां|हा|जी|ठीक है|ओके|कर दो|भेज दो)[.! ]*$/i;

export interface PhoneAssistantDeps {
  phone: { act: (action: PhoneAction) => Promise<PhoneResult> };
  contacts?: Pick<ContactStore, 'all'>;
  instagram?: Pick<InstagramHandles, 'get'>;
  /** Sends a picture file to the owner's Telegram chat; false when Telegram is not set up. */
  sendPhoto?: (filePath: string) => Promise<boolean>;
  now?: () => number;
}

/**
 * Hindi (Devanagari) or Hinglish written in Roman letters. "ko" is left out on purpose: the commands themselves
 * need it ("akshay ko message ..."), so it says nothing about the language.
 */
const HINGLISH = /\b(?:ka|ki|ke|kr|kar|karo|bhej|bhejo|khol|kholo|kaat|haan|nahi|hu|hai|mera|meri|mere|mujhe|muje|tum|kya|aur|pa|pe|par|se|ma|mein)\b/i;
const writesHindi = (message: string) => /[ऀ-ॿ]/.test(message) || HINGLISH.test(message);

const pick = (hi: boolean, hindi: string, english: string) => (hi ? hindi : english);

export class PhoneAssistant {
  private pending: { action: PhoneAction; hi: boolean; expires: number } | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: PhoneAssistantDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** The reply to show, or null when the message is not about the phone (it then goes to the chat model). */
  async handle(message: string): Promise<string | null> {
    const text = message.trim();
    const waiting = this.pending;
    this.pending = null; // whatever is written next, a waiting question is over (unless it is the answer)

    if (YES.test(text)) {
      if (!waiting) return null; // a plain "haan" with nothing asked is ordinary conversation
      if (waiting.expires < this.now()) return pick(waiting.hi, 'समय निकल गया। कृपया फिर से बोलिए।', 'That took too long. Please ask again.');
      return this.run({ ...waiting.action, confirm: true } as PhoneAction, waiting.hi);
    }

    const roman = romanizeHindiCommand(text).toLowerCase(); // Devanagari speech -> the Roman words the parsers know
    const hi = writesHindi(message);
    const media = parsePhoneMedia(roman);
    if (media) {
      if (media.action === 'instagram_reels') {
        // Likes and public comments on the owner's account: asked once, with what will be posted.
        this.pending = { action: media, hi, expires: this.now() + CONFIRM_WINDOW_MS };
        const many = media.count > 1;
        return pick(
          hi,
          `Instagram पर ${media.count} रील देखकर${media.like ? ' लाइक' : ''}${media.comment ? ' और कमेंट (जैसे "Love this!")' : ''} करूँ? फ़ोन अनलॉक रखना। "हाँ" बोलिए।`,
          `Watch ${media.count} Instagram reel${many ? 's' : ''}${media.like ? ', like' : ''}${media.comment ? ' and comment on each (public, e.g. "Love this!")' : ''}? Keep the phone unlocked. Say yes to confirm.`,
        );
      }
      return this.run(media, hi);
    }
    const parsed = parseInstagram(roman) ?? parsePhone(roman);
    if (!parsed) return null;

    switch (parsed.kind) {
      case 'say':
        // The parsers' own questions are in Hinglish; an English speaker gets one general English line.
        return hi
          ? parsed.text
          : 'I did not catch that fully. Try: instagram dm akshay ko "hello", or call 9917793216, or phone ka screenshot bhej.';
      case 'phone':
        return this.run(parsed.action, hi);
      case 'phone_call': {
        // A typed number is used as it is; a name must be a saved WhatsApp contact.
        const isNumber = /^\+?\d+$/.test(parsed.to);
        const saved = isNumber ? parsed.to : (this.deps.contacts?.all() ?? {})[contactKey(parsed.to)];
        if (!saved) {
          return pick(
            hi,
            `${parsed.to} का नंबर मेरे पास save नहीं है। सीधे नंबर बोलिए, या Telegram में /contact ${parsed.to} 98XXXXXXXX भेजकर save कर दीजिए।`,
            `I do not have a number saved for ${parsed.to}. Say the number itself, or send /contact ${parsed.to} 98XXXXXXXX to the Telegram bot once.`,
          );
        }
        const whatsapp = parsed.via === 'whatsapp';
        this.pending = { action: whatsapp ? { action: 'whatsapp_call', number: saved } : { action: 'call', number: saved }, hi, expires: this.now() + CONFIRM_WINDOW_MS };
        return pick(
          hi,
          `${parsed.to} को ${whatsapp ? 'WhatsApp पर call' : 'phone से call'} करूँ? पक्का है तो "हाँ" बोलिए।`,
          `Shall I ${whatsapp ? 'WhatsApp call' : 'call'} ${parsed.to}? Say yes to confirm.`,
        );
      }
      case 'insta_message': {
        const typed = typeableText(parsed.text);
        if (!typed.ok) {
          return pick(
            hi,
            'Instagram message में अभी सिर्फ English letters, numbers और simple punctuation चलते हैं। हिंदी अक्षर, emoji और apostrophe नहीं। Roman में लिखिए, जैसे: maine kam kr diya h',
            'Instagram messages can only contain plain English letters, numbers and simple punctuation (no Hindi letters, emoji or apostrophes). Please write it in Roman letters.',
          );
        }
        const token = parsed.to.replace(/^@/, '');
        const saved = this.deps.instagram?.get(token);
        // A saved name, else something that is clearly a username already (has _ . or a digit, or an @).
        const username = saved?.username ?? (parsed.to.startsWith('@') || /[_.\d]/.test(token) ? cleanUsername(token) : null);
        if (!username) {
          return pick(
            hi,
            `${parsed.to} का Instagram username मेरे पास save नहीं है। message में सीधे @username बोलिए, या Telegram में /insta ${parsed.to} username भेजकर save कर दीजिए।`,
            `I do not have an Instagram username saved for ${parsed.to}. Say the @username in the message, or send /insta ${parsed.to} username to the Telegram bot once.`,
          );
        }
        const body = parsed.text.replace(/\s+/g, ' ').trim();
        this.pending = { action: { action: 'instagram_message', username, text: body }, hi, expires: this.now() + CONFIRM_WINDOW_MS };
        return pick(hi, `@${username} को Instagram पर "${body}" भेजूँ? पक्का है तो "हाँ" बोलिए।`, `Send "${body}" to @${username} on Instagram? Say yes to confirm.`);
      }
      default:
        return null; // contact / PC kinds are not phone commands: the Telegram bot handles those, the chat answers the rest
    }
  }

  private async run(action: PhoneAction, hi: boolean): Promise<string> {
    let result: PhoneResult;
    try {
      result = await this.deps.phone.act(action);
    } catch (err) {
      return pick(hi, 'Phone से बात नहीं हो पाई।', `I could not reach the phone: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
    if (result.code === 'no_device') {
      return pick(hi, 'Phone connected नहीं है। Dashboard में Devices खोलकर phone जोड़िए।', 'No phone is connected. Open Devices in the dashboard and connect one.');
    }
    if (!result.ok) return pick(hi, `नहीं हो पाया: ${result.message}`, `That did not work: ${result.message}`);

    switch (action.action) {
      case 'instagram_message': {
        // The phone cannot confirm that Instagram accepted the message, so the screen goes to Telegram as proof.
        const sent = await this.sendScreenshot();
        return pick(
          hi,
          `Instagram पर @${action.username} को message भेज दिया।${sent ? ' Phone की screen का screenshot Telegram पर भेज दिया है, एक बार देख लीजिए।' : ''}`,
          `Instagram message sent to @${action.username}.${sent ? ' I sent a screenshot of the phone to your Telegram so you can check.' : ''}`,
        );
      }
      case 'screenshot':
        return (await this.sendPicture(result.path))
          ? pick(hi, 'Phone का screenshot Telegram पर भेज दिया।', 'I sent the phone screenshot to your Telegram.')
          : pick(hi, 'Screenshot ले लिया, पर Telegram पर नहीं भेज पाया।', 'I took the screenshot but could not send it to Telegram.');
      case 'call':
        return pick(hi, 'Call लगा दी है।', 'Calling now.');
      case 'whatsapp_call':
        return pick(hi, 'WhatsApp पर call लगा दी है।', 'WhatsApp call started.');
      case 'end_call':
        return pick(hi, 'Call काट दी।', 'Call ended.');
      case 'youtube_play':
        return pick(hi, `फ़ोन पर YouTube में "${action.query}" चल रहा है।`, `Playing "${action.query}" on the phone's YouTube.`);
      case 'instagram_reels':
        return pick(hi, `हो गया। ${result.message}`, `Done. ${result.message}.`);
      case 'open_app':
        return pick(hi, `Phone पर ${action.name} खोल दिया।`, `Opened ${action.name} on the phone.`);
      default:
        return pick(hi, 'हो गया।', 'Done.');
    }
  }

  private async sendScreenshot(): Promise<boolean> {
    const shot = await this.deps.phone.act({ action: 'screenshot' }).catch(() => null);
    return shot?.ok ? this.sendPicture(shot.path) : false;
  }

  private async sendPicture(filePath: string | undefined): Promise<boolean> {
    if (!filePath || !this.deps.sendPhoto) return false;
    return this.deps.sendPhoto(filePath).catch(() => false);
  }
}
