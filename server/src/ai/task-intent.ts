/**
 * Spoken / typed task commands, handled by the server without the chat model:
 *   "add task study at 7 pm", "create a task call mom tomorrow at 10:30", "new task pay bills, high priority",
 *   "task add karo gym sham 6 baje", "kal 9 baje meeting ka task bana do"
 * Times are this computer's local time. A time already past today means tomorrow.
 */
export type TaskCommand = { title: string; due: Date | null; priority: 'high' | 'medium' | 'low' };

const LEAD = /^(?:jarvis[, ]+)?(?:please |plz )?(?:add|create|make|set|new)(?: a| an| new| one)? (?:task|todo|to-do|reminder task)\b[\s:,-]*(.+)$/i;
const LEAD_HI = /^(?:jarvis[, ]+)?(?:ek )?(?:task|टास्क) (?:add|ऐड|bana|बना)(?:o|ो|ao|ाओ| karo| करो| kar do| कर दो| do| दो)?[\s:,-]+(.+)$/i;
const TAIL_HI = /^(?:jarvis[, ]+)?(.+?)\s+(?:ka |का |ki |की |ko |को )?(?:task|टास्क) (?:add karo|add kar do|bana do|banao|बना दो|बनाओ|ऐड करो|जोड़ दो)$/i;

const HIGH = /[,\s]*\b(?:high priority|priority high|urgent|important|zaroori|ज़रूरी|जरूरी)\b/i;
const LOW = /[,\s]*\b(?:low priority|priority low|not urgent)\b/i;
const TOMORROW = /[,\s]*\b(?:tomorrow|kal|कल)\b/i;
const TODAY = /[,\s]*\b(?:today|aaj|आज)\b/i;
// "at 7 pm", "7:30pm", "at 19:00", "sham 6 baje", "subah 9 baje", "शाम 6 बजे"
const TIME =
  /[,\s]*(?:\bat\s+|\bby\s+)?(?:(subah|morning|सुबह|dopahar|दोपहर|sham|shaam|evening|शाम|raat|night|रात)\s+)?\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|baje|बजे)?\b/i;

function parseTime(text: string): { rest: string; hour: number; minute: number; ambiguous: boolean } | null {
  const m = TIME.exec(text);
  if (!m) return null;
  const [, part, h, min, suffix] = m;
  // A bare number is only a time when something marks it as one ("at 7", "7 pm", "7 baje", "sham 7").
  if (!suffix && !part && !/\b(at|by)\s/i.test(m[0])) return null;
  let hour = Number(h);
  const minute = min ? Number(min) : 0;
  if (hour > 23 || minute > 59) return null;
  const s = (suffix ?? '').toLowerCase().replace(/\./g, '');
  const p = (part ?? '').toLowerCase();
  const afternoon = s === 'pm' || /dopahar|दोपहर|sham|shaam|evening|शाम|raat|night|रात/.test(p);
  if (afternoon && hour < 12) hour += 12;
  if (s === 'am' && hour === 12) hour = 0;
  // "at 7" with no am/pm or part of day: the caller picks the next 7 o'clock (7 am or 7 pm).
  const ambiguous = !s && !p && hour >= 1 && hour <= 11;
  return { rest: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim(), hour, minute, ambiguous };
}

export function parseTaskCommand(message: string, now = new Date()): TaskCommand | null {
  const text = message.trim().replace(/[.!?।]+$/u, '').trim();
  if (text.length < 6 || text.length > 300) return null;
  const m = LEAD.exec(text) ?? LEAD_HI.exec(text) ?? TAIL_HI.exec(text);
  if (!m) return null;
  let rest = m[1]!.trim();

  let priority: TaskCommand['priority'] = 'medium';
  if (HIGH.test(rest)) {
    priority = 'high';
    rest = rest.replace(HIGH, ' ');
  } else if (LOW.test(rest)) {
    priority = 'low';
    rest = rest.replace(LOW, ' ');
  }

  let dayOffset: number | null = null;
  if (TOMORROW.test(rest)) {
    dayOffset = 1;
    rest = rest.replace(TOMORROW, ' ');
  } else if (TODAY.test(rest)) {
    dayOffset = 0;
    rest = rest.replace(TODAY, ' ');
  }

  let due: Date | null = null;
  const time = parseTime(rest);
  if (time) {
    rest = time.rest;
    due = new Date(now);
    due.setSeconds(0, 0);
    due.setHours(time.hour, time.minute);
    if (dayOffset) due.setDate(due.getDate() + dayOffset);
    else if (due.getTime() <= now.getTime()) {
      if (time.ambiguous && due.getTime() + 12 * 3_600_000 > now.getTime()) due.setHours(time.hour + 12);
      else if (dayOffset === null) {
        due.setDate(due.getDate() + 1);
        // Tomorrow at "1".."6" with no am/pm is the afternoon (nobody plans lunch at 1 am).
        if (time.ambiguous && time.hour <= 6) due.setHours(time.hour + 12);
      }
    }
  } else if (dayOffset !== null) {
    due = new Date(now);
    due.setDate(due.getDate() + dayOffset);
    due.setHours(23, 59, 0, 0);
  }

  const title = rest
    .replace(/\s+/g, ' ')
    .replace(/^(?:to |called |named |for |ki |ka )/i, '')
    .replace(/[\s,:-]+$/g, '')
    .trim();
  if (!title) return null;
  return { title: title.charAt(0).toUpperCase() + title.slice(1), due, priority };
}

/** "today at 7:00 PM", "tomorrow at 10:30 AM", "on 3 Nov at 9:00 AM" (no time part when only a day was given). */
export function describeDue(due: Date, now = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(due) - day(now)) / 86_400_000);
  const dayText = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : `on ${due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  const allDay = due.getHours() === 23 && due.getMinutes() === 59;
  return allDay ? dayText : `${dayText} at ${due.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

/** "check my system", "how is my pc doing", "cpu usage", "system kaisa chal raha hai" */
const SYSTEM_Q =
  /\b(check|how(?:'s| is| are)?|status|health|usage|load|kaisa|kaisi|kya haal|halat)\b.*\b(system|pc|computer|laptop|cpu|ram|memory|disk|storage|gpu)\b|\b(system|pc|computer|laptop|cpu|ram|memory|disk|gpu)\b.*\b(status|check|usage|load|kaisa|kaisi|chal raha|halat|kitna|kitni)\b|सिस्टम|कंप्यूटर कैसा/i;
export const asksAboutSystem = (message: string) => SYSTEM_Q.test(message);
