/**
 * Does a spoken / typed question ask Jarvis to look at the screen?
 *
 *   'screen' : names the screen ("what's on my screen", "screen dekho"): needs SCREEN mode, and when
 *              sharing is off Jarvis says so instead of guessing.
 *   'this'   : points at something without naming the screen ("read this", "is error ko dekho",
 *              "explain this page"): only treated as a screen question while the screen is shared.
 *   null     : a normal question.
 */
export type ScreenIntent = 'screen' | 'this' | null;

const SCREEN_WORD = /\b(screen|desktop)\b|स्क्रीन|डेस्कटॉप/i;
// Things that mention the screen but are PC commands, not questions about what is on it.
const SCREEN_COMMAND = /screen ?shot|स्क्रीनशॉट|full ?screen|फ़ुल ?स्क्रीन|lock|लॉक|record|रिकॉर्ड|bright|ब्राइट|saver|share|शेयर|(turn|switch) (it )?off|band kar|बंद कर/i;
const LOOK_WORD =
  /\b(look|see|seeing|check|read|explain|describe|tell|what'?s?|whats|which|help|summari[sz]e|dekh\w*|kya|batao|bata|padh\w*|samjha\w*)\b|देख|क्या|बताओ|बता|पढ़|समझा/i;
const POINTING =
  /\b(read|explain|summari[sz]e|translate|check|look at|what does) (this|that|it)\b|\b(this|that|ye|yeh|is|iss) (page|error|message|code|window|tab|text|website|site|warning|popup|dialog)\b|\b(is|iss|ye|yeh|isko|isse) (\w+ )?(ko )?(dekh\w*|padh\w*|samjha\w*)\b|\bwhat is this\b|\bwhat'?s this\b|\bye kya hai\b|\byeh kya hai\b|(इस|ये|यह) (पेज|एरर|error|मैसेज|कोड)|(इसे|इसको|ये|यह) (देख|पढ़|समझा)|ये क्या है|यह क्या है/i;

export function screenIntent(text: string): ScreenIntent {
  const t = text.trim();
  if (!t) return null;
  if (SCREEN_WORD.test(t) && !SCREEN_COMMAND.test(t) && LOOK_WORD.test(t)) return 'screen';
  if (POINTING.test(t)) return 'this';
  return null;
}

export const SCREEN_OFF_LINE = 'Screen sharing is off, switch the camera panel to SCREEN first.';
/** Question sent by the "Ask Jarvis about this screen" button. */
export const SCREEN_DEFAULT_QUESTION = "What's on my screen? Describe it briefly.";
