/**
 * Spoken phone jobs that are more than one tap:
 *   "phone me youtube pe arijit singh play kar"      -> play it in the phone's YouTube app
 *   "instagram pa 3 reel dekh kar like kar comment ke sath" -> watch 3 reels, like and comment on each
 * Takes Roman Hinglish (see romanizeHindiCommand); returns null for anything else.
 */
import type { PhoneAction } from './adb.js';

/** Plain English only: the phone types them with `adb input text`. */
export const REEL_COMMENTS = ['Love this!', 'So good!', 'Amazing!', 'Great one!'];

const COUNTS: Record<string, number> = { ek: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, chaar: 4, four: 4, paanch: 5, panch: 5, five: 5 };
const PHONE = /\b(?:phone|mobile|mob|fone|mobail)\b/;
const PLAY = /\b(?:play|chala\w*|laga\w*|bajao|baja\w*|chalu)\b/;
const FILLER = new Set([
  'phone', 'mobile', 'mob', 'fone', 'mobail', 'youtube', 'yt', 'me', 'ma', 'mein', 'pe', 'pa', 'par', 'mere', 'mera', 'meri', 'ka', 'ki', 'ke', 'ko',
  'play', 'kar', 'kr', 'karo', 'do', 'de', 'dena', 'chala', 'chalao', 'chalana', 'chalu', 'laga', 'lagao', 'lagana', 'bajao', 'baja', 'ye', 'yeh', 'wali', 'wala', 'vali', 'vala',
  'video', 'song', 'gaana', 'gana', 'please', 'jarvis', 'aur', 'or', 'ek', 'na',
]);

export function parsePhoneMedia(roman: string): PhoneAction | null {
  const t = roman.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;

  if (/\b(?:instagram|insta)\b/.test(t) && /\breels?\b/.test(t) && /\b(?:dekh\w*|dek\w*|watch|scroll|like|comment|coment|play)\b/.test(t)) {
    const n = /\b(\d{1,2}|ek|one|do|two|teen|three|char|chaar|four|paanch|panch|five)\s+reels?\b/.exec(t)?.[1];
    const count = n ? (/^\d+$/.test(n) ? Number(n) : (COUNTS[n] ?? 1)) : 1;
    const like = /\blike\w*\b/.test(t);
    const comment = /\b(?:comment|coment|commnt)\w*\b/.test(t);
    return { action: 'instagram_reels', count: Math.min(count, 10), like, ...(comment ? { comment: REEL_COMMENTS } : {}) };
  }

  if (PHONE.test(t) && /\byoutube\b/.test(t) && PLAY.test(t)) {
    const query = t
      .split(' ')
      .filter((w) => !FILLER.has(w) && !/^(?:open|launch|search|khol\w*|khul\w*|chalu)$/.test(w))
      .join(' ')
      .trim();
    return query ? { action: 'youtube_play', query } : null;
  }
  return null;
}
