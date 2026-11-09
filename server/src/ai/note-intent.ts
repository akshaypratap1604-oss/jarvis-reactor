/**
 * "note bana do ki kal 5 baje meeting", "notes mein likh do: doodh lana", "make a note: call the bank",
 * "kal 5 baje meeting note kar lo" -> a note for the NOTES card. Returns { text: '' } when a note was asked
 * for but nothing to write was given ("kuch notes bana do"), and null when the message is not about notes.
 */
export type NoteCommand = { title: string; text: string };

const VERB = String.raw`(?:bana(?:o|na|\s*do|\s*de|\s*lo)?|bna(?:o|\s*do|\s*de)?|likh(?:o|na|\s*do|\s*de|\s*lo)?|add\s*kar(?:o|\s*do|\s*de)?|save\s*kar(?:o|\s*do|\s*de)?|kar(?:o|\s*do|\s*de|\s*lo|\s*le)?|daal(?:o|\s*do|\s*de)?|bana\s*ke\s*rakh(?:o|\s*do)?)`;
const NOTE = String.raw`(?:notes?|नोट्स?)`;
const FILL = String.raw`(?:ek|ik|kuch|koi|ye|yeh|ek\s+chhota|a|an)`;

const FORMS: RegExp[] = [
  // "note bana do ki ...", "ek note likho: ...", "kuch notes bana do"
  new RegExp(String.raw`^(?:${FILL}\s+)?${NOTE}\s+${VERB}(?:\s*(?:ki|ke|that|:|-|,))?\s*([\s\S]*)$`, 'i'),
  // "notes mein likh do ki ...", "note me daal do ..."
  new RegExp(String.raw`^${NOTE}\s+(?:me|mein|mai|main|में|par|pe)\s+${VERB}(?:\s*(?:ki|ke|that|:|-|,))?\s*([\s\S]*)$`, 'i'),
  // "make / take / add / save a note: ...", "note: ...", "note down ..."
  new RegExp(String.raw`^(?:(?:please\s+)?(?:make|take|add|save|create|write)\s+(?:a\s+|an\s+)?${NOTE}|${NOTE}\s+down|${NOTE}\s*:)(?:\s*(?:that|:|-|,))?\s*([\s\S]*)$`, 'i'),
];
// "kal 5 baje meeting note kar lo", "doodh lana notes mein likh do"
const TRAILING = new RegExp(String.raw`^([\s\S]+?)\s+(?:(?:ka|ki|ke|ko)\s+)?(?:${NOTE})(?:\s+(?:me|mein|mai|में))?\s+${VERB}$`, 'i');

const tidy = (s: string) => s.replace(/^["“'‘]+|["”'’]+$/g, '').replace(/\s+/g, ' ').trim();

export function parseNoteCommand(message: string): NoteCommand | null {
  const t = message.trim();
  if (!t || t.length > 2000) return null;
  let body: string | null = null;
  for (const re of FORMS) {
    const m = t.match(re);
    if (m) {
      body = m[1] ?? '';
      break;
    }
  }
  if (body === null) {
    const m = t.match(TRAILING);
    if (m && !/^(?:kuch|koi|ek|ye|yeh)$/i.test(m[1]!.trim())) body = m[1]!;
    else if (m) body = '';
  }
  if (body === null) return null;
  const text = tidy(body);
  const words = text.split(' ');
  const title = words.slice(0, 6).join(' ').slice(0, 60) + (words.length > 6 ? '…' : '');
  return { title: text ? title : '', text };
}
