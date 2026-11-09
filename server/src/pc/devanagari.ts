/**
 * Chrome's recognizer often writes Hindi speech in Devanagari ("फोन में यूट्यूब खोलो"). The phone parsers only
 * know Roman Hinglish, so those words are mapped to their Roman form first. Only whole words are replaced.
 */
const WORDS: Record<string, string> = {
  'फोन': 'phone', // फोन
  'फ़ोन': 'phone', // फ़ोन
  'मोबाइल': 'phone', // मोबाइल
  'में': 'me', // में
  'मे': 'me', // मे
  'पर': 'par', // पर
  'पे': 'pe', // पे
  'मेरे': 'mere', // मेरे
  'का': 'ka', // का
  'कर': 'kar', // कर
  'करो': 'karo', // करो
  'खोल': 'khol', // खोल
  'खोलो': 'kholo', // खोलो
  'खोलिए': 'kholo', // खोलिए
  'खोलें': 'kholo', // खोलें
  'खोलना': 'kholo', // खोलना
  'भेज': 'bhej', // भेज
  'कॉल': 'call', // कॉल
  'स्क्रीनशॉट': 'screenshot', // स्क्रीनशॉट
  'यूट्यूब': 'youtube', // यूट्यूब
  'यूत्यूब': 'youtube',
  'इंस्टाग्राम': 'instagram', // इंस्टाग्राम
  'व्हाट्सएप': 'whatsapp', // व्हाट्सएप
  'व्हाट्सऐप': 'whatsapp', // व्हाट्सऐप
  'वॉट्सएप': 'whatsapp',
  'क्रोम': 'chrome', // क्रोम
  'जीमेल': 'gmail', // जीमेल
  'मैप्स': 'maps', // मैप्स
  'स्पॉटिफाई': 'spotify', // स्पॉटिफाई
  'टेलीग्राम': 'telegram', // टेलीग्राम
  'फेसबुक': 'facebook', // फेसबुक
  'फोटोज': 'photos', // फोटोज
  'सेटिंग्स': 'settings', // सेटिंग्स
  'रील': 'reel',
  'रिल': 'reel',
  'रील्स': 'reels',
  'रिल्स': 'reels',
  'देख': 'dekh',
  'देखो': 'dekh',
  'देखकर': 'dekh',
  'देखके': 'dekh',
  'लाइक': 'like',
  'कमेंट': 'comment',
  'कमेन्ट': 'comment',
  'कमेंट्स': 'comment',
  'इंस्टा': 'insta',
  'एक': 'ek',
  'दो': 'do',
  'तीन': 'teen',
  'चार': 'char',
  'पांच': 'paanch',
  'पाँच': 'paanch',
  'प्ले': 'play',
  'चला': 'chala',
  'चलाओ': 'chalao',
  'चलाना': 'chalao',
  'लगा': 'laga',
  'लगाओ': 'lagao',
  'के': 'ke',
  'साथ': 'sath',
  'यह': 'ye',
  'ये': 'ye',
  'वाली': 'wali',
  'वाला': 'wala',
  'को': 'ko',
  'मैसेज': 'message',
  'मेसेज': 'message',
  'मैसेजे': 'message',
  'मैं': 'main',
  'भेजो': 'bhejo',
  'कि': 'ki',
  'की': 'ki',
};

import { romanizeWord } from '../ai/address.js';

const DEVANAGARI = /[ऀ-ॿ]/;

export const hasDevanagari = (text: string) => DEVANAGARI.test(text);

/** "फोन में यूट्यूब खोलो" -> "phone me youtube kholo"; text without Devanagari is returned unchanged. */
export function romanizeHindiCommand(text: string): string {
  if (!DEVANAGARI.test(text)) return text;
  const roman = text
    .replace(/।/g, ' ') // danda
    .split(/\s+/)
    .map((word) => {
      const bare = word.replace(/[.,!?]+$/g, '');
      // Names and message text ("अक्षय", "घर पहुँच गया") have no dictionary entry: spell them out in Roman letters.
      return WORDS[bare] ?? (DEVANAGARI.test(bare) ? romanizeWord(bare) : bare);
    })
    .join(' ')
    .trim();
  // The recognizer often hears "khol" as "call" ("youtube call"): an app name followed by a bare "call" means open it.
  return roman.replace(/\b(youtube|instagram|chrome|gmail|maps|spotify|telegram|facebook|photos|settings)\s+call$/, '$1 kholo');
}
