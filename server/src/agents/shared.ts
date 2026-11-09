/**
 * Agents shared by the dashboard (src/agents re-exports this file) and the server (Telegram /agent, /agents).
 * Pure: no React, no Node APIs.
 *
 *  - AGENTS: ids, names, aliases (Hinglish too), icons, one-line help.
 *  - parseAgentCommand / agentCompletions: "/agent <name> <task>" (typed) or "agent media, ..." (spoken).
 *  - classify / isRisky: the Router's rules (no AI call) and what Safety must confirm.
 *
 * ready: 'yes' = works now, 'partial' = some of it works, 'no' = skeleton ("abhi connect nahi hua").
 */
export type AgentId = 'router' | 'safety' | 'reminder' | 'search' | 'media' | 'comms' | 'home' | 'memory' | 'vision' | 'files' | 'browser' | 'coder' | 'library';
/** Agents that run on the server (work-agents.ts); the dashboard and Telegram hand them the task. */
export const WORK_AGENT_IDS = ['files', 'browser', 'coder', 'library'] as const;
export type AgentDef = { id: AgentId; name: string; icon: string; aliases: string[]; ready: 'yes' | 'partial' | 'no'; about: string; help: string; examples: string[] };
export type AgentParse =
  | { kind: 'run'; agentId: AgentId; task: string }
  | { kind: 'help'; agentId: AgentId }
  | { kind: 'unknown'; name: string; suggestions: string[] }
  | { kind: 'list' };

export const AGENTS: AgentDef[] = [
  {
    id: 'router',
    name: 'Router',
    icon: 'GitBranch',
    aliases: ['router', 'route', 'rasta'],
    ready: 'yes',
    about: 'Har command ko sahi agent tak bhejta hai (rules pehle, AI sirf zarurat par).',
    help: '/agent router <kuch bhi>  -> batata hai kaunsa agent ye kaam karega, aur use chala deta hai.',
    examples: ['papa ko call karo', 'kesariya chalao'],
  },
  {
    id: 'safety',
    name: 'Safety',
    icon: 'ShieldCheck',
    aliases: ['safety', 'suraksha', 'confirm'],
    ready: 'yes',
    about: 'Risky kaam (call, message, delete, shutdown) se pehle Allow / Deny maangta hai.',
    help: '/agent safety  -> pending confirm requests dikhata hai. "haan" / "nahi" se jawab do.',
    examples: ['pending'],
  },
  {
    id: 'reminder',
    name: 'Reminder',
    icon: 'AlarmClock',
    aliases: ['reminder', 'reminders', 'alarm', 'yaad dilao', 'briefing'],
    ready: 'partial',
    about: 'Alarm aur reminders (Tasks mein time ke saath). Bajne wala alarm aur daily briefing abhi connect nahi hue.',
    help: '/agent reminder kal 7 baje doodh lana  -> Tasks mein reminder ban jaata hai.',
    examples: ['kal 7 baje doodh lana', 'sham 6 baje gym'],
  },
  {
    id: 'search',
    name: 'Search',
    icon: 'Globe',
    aliases: ['search', 'khoj', 'khojo', 'dhundo', 'weather', 'news'],
    ready: 'yes',
    about: 'Mausam, news aur live sawaal (web search key ho to live results).',
    help: '/agent search aaj delhi ka mausam',
    examples: ['aaj ka mausam', 'aaj ki news'],
  },
  {
    id: 'media',
    name: 'Media',
    icon: 'Music',
    aliases: ['media', 'music', 'gaana', 'gana', 'song', 'spotify', 'youtube'],
    ready: 'yes',
    about: 'Spotify / YouTube pe gaana chalata hai (API key ke bina, PC par).',
    help: '/agent media Kesariya chalao   (YouTube ke liye: "youtube pe ...")',
    examples: ['Kesariya chalao', 'youtube pe lofi'],
  },
  {
    id: 'comms',
    name: 'Comms',
    icon: 'PhoneCall',
    aliases: ['comms', 'call', 'message', 'msg', 'whatsapp', 'instagram'],
    ready: 'yes',
    about: 'Contacts se call / WhatsApp / Instagram (phone se, confirm ke baad).',
    help: '/agent comms papa ko call karo   |   /agent comms rahul ko whatsapp bhejo ki main late hoon',
    examples: ['papa ko call karo', 'rahul ko whatsapp bhejo ki main late hoon'],
  },
  {
    id: 'home',
    name: 'Home',
    icon: 'Lightbulb',
    aliases: ['home', 'ghar', 'arduino', 'light', 'lights', 'fan', 'pankha'],
    ready: 'partial',
    about: 'Arduino se light aur fan on/off (Arduino PC se juda ho tab).',
    help: '/agent home light on   |   /agent home fan band karo',
    examples: ['light on', 'fan band karo'],
  },
  {
    id: 'memory',
    name: 'Memory',
    icon: 'BrainCircuit',
    aliases: ['memory', 'yaad', 'yaad rakho', 'note', 'notes'],
    ready: 'yes',
    about: 'Naam, pasand yaad rakhta hai (memory) aur notes banata hai.',
    help: '/agent memory mujhe chai pasand hai   |   /agent memory note: kal meeting 5 baje',
    examples: ['mujhe chai pasand hai', 'note: kal meeting 5 baje', 'kya yaad hai'],
  },
  {
    id: 'vision',
    name: 'Vision',
    icon: 'Eye',
    aliases: ['vision', 'camera', 'dekho', 'webcam', 'screen', 'gesture'],
    ready: 'partial',
    about: 'Screenshot leta hai aur camera kholta hai. Agent ka khud dekhna / gesture samajhna abhi connect nahi hua.',
    help: '/agent vision screenshot   |   /agent vision camera',
    examples: ['screenshot', 'camera kholo'],
  },
  {
    id: 'files',
    name: 'Files',
    icon: 'FolderOpen',
    aliases: ['files', 'file', 'folder', 'fileagent'],
    ready: 'yes',
    about: 'PC pe files dhoondhta hai, folder dikhata / kholta hai, Downloads ko type ke hisaab se folders mein jamata hai (confirm ke baad, kabhi delete nahi).',
    help: '/agent files resume pdf   |   "Downloads mein kya hai"   |   "Downloads organize karo"',
    examples: ['resume pdf dhoondo', 'downloads mein kya hai', 'downloads organize karo'],
  },
  {
    id: 'browser',
    name: 'Browser',
    icon: 'Compass',
    aliases: ['browser', 'website', 'site', 'web'],
    ready: 'yes',
    about: 'Website kholta hai, Google pe search kholta hai, aur kisi page ko padh ke uska summary batata hai.',
    help: '/agent browser wikipedia.org   |   "google pe best laptop 2026 search karo"   |   "example.com padh ke batao"',
    examples: ['github.com kholo', 'google pe weather delhi search karo', 'en.wikipedia.org/wiki/India padh ke batao'],
  },
  {
    id: 'coder',
    name: 'Coder',
    icon: 'Code2',
    aliases: ['coder', 'code', 'coding', 'programmer'],
    ready: 'yes',
    about: 'Chhota Python / JavaScript code likhta hai (Documents\\Jarvis Code mein save), aur "haan" ke baad chala ke output batata hai.',
    help: '/agent coder 1 se 100 tak prime numbers ka python code likho aur chalao',
    examples: ['1 se 100 tak prime numbers print karne ka code likh ke chalao', 'fibonacci ka python code likho'],
  },
  {
    id: 'library',
    name: 'Library',
    icon: 'Library',
    aliases: ['library', 'apps', 'agent library'],
    ready: 'partial',
    about: 'Agent Library (D:\\old\\AGENTS) mein se kaam ke hisaab se sahi agent chunta hai, chalata hai aur browser mein kholta hai.',
    help: '/agent library pdf chat   |   "PDF se baat karni hai"   |   "travel agent chalao"   |   "sab agents band karo"',
    examples: ['pdf se baat karni hai', 'website scrape karo', 'travel agent chalao', 'kaun se agents chal rahe hain'],
  },
];

export const AGENT_IDS = AGENTS.map((a) => a.id);
export const agentById = (id: string): AgentDef | null => AGENTS.find((a) => a.id === id) ?? null;

// ---------- /agent parsing ----------
const clean = (s: unknown) => String(s ?? '').toLowerCase().replace(/[,.:!?।]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Levenshtein distance (small strings only). */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  const row: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

/** The agent for a name or alias ("gaana" -> media), or null. Multi-word aliases are matched first. */
export function resolveAgent(words: string): { agent: AgentDef; alias: string } | null {
  const text = clean(words);
  if (!text) return null;
  let best: { agent: AgentDef; alias: string } | null = null;
  for (const a of AGENTS) {
    for (const alias of [a.id, a.name.toLowerCase(), ...a.aliases]) {
      const al = clean(alias);
      if ((text === al || text.startsWith(`${al} `)) && (!best || al.length > best.alias.length)) best = { agent: a, alias: al };
    }
  }
  return best;
}

/** Agent ids that look like a mistyped name ("medai" -> media), closest first. */
export function suggestAgents(name: string, max = 3): string[] {
  const n = clean(name);
  if (!n) return [];
  return AGENTS.map((a) => {
    const d = Math.min(...[a.id, ...a.aliases].map((al) => distance(n, clean(al)) - (clean(al).startsWith(n) ? 2 : 0)));
    return { id: a.id, d };
  })
    .filter((x) => x.d <= Math.max(2, Math.floor(n.length / 2)))
    .sort((x, y) => x.d - y.d)
    .slice(0, max)
    .map((x) => x.id);
}

const KEEP_IN_TASK = new Set(['call', 'message', 'msg', 'whatsapp', 'instagram', 'light', 'lights', 'fan', 'pankha', 'weather', 'news', 'youtube', 'spotify', 'camera', 'screen', 'webcam', 'note', 'notes', 'gesture', 'alarm', 'briefing', 'song']);

// "/agent ...", "/agents ..." (typed) or "agent media, ..." / "एजेंट media ..." (spoken, at the start only).
// (\b does not work next to Devanagari, so the word end is a lookahead.)
const PREFIX = /^\s*(?:\/agents?|(?:hey\s+|ok\s+)?(?:agent|एजेंट|ऐजेंट))(?=$|[\s,:-])\s*[,:-]?\s*/i;

export function isAgentCommand(text: string): boolean {
  return PREFIX.test(String(text ?? ''));
}

export function parseAgentCommand(text: string): AgentParse | null {
  const raw = String(text ?? '');
  const m = raw.match(PREFIX);
  if (!m) return null;
  const rest = raw.slice(m[0].length).trim();
  if (!rest) return { kind: 'list' };
  const hit = resolveAgent(rest);
  if (!hit) {
    const name = rest.split(/[\s,:]+/)[0];
    return { kind: 'unknown', name, suggestions: suggestAgents(name) };
  }
  // Remove the alias words from the original text (keeps the task's own case and script). An alias that is
  // also part of the job ("call papa", "light on", "youtube pe lofi") stays in the task.
  const aliasWords = KEEP_IN_TASK.has(hit.alias) ? 0 : hit.alias.split(' ').length;
  const task = rest
    .split(/\s+/)
    .slice(aliasWords)
    .join(' ')
    .replace(/^[\s,:;-]+/, '')
    .trim();
  if (!task) return { kind: 'help', agentId: hit.agent.id };
  return { kind: 'run', agentId: hit.agent.id, task };
}

/**
 * Autocomplete for a chat box: "/" -> ["/agent "], "/agent me" -> ["/agent media ", ...],
 * "/agent media " -> the agent's example tasks.
 */
export function agentCompletions(input: string, max = 8): string[] {
  const t = String(input ?? '');
  if (!t.startsWith('/')) return [];
  if (!/^\/agents?\s/i.test(t)) return '/agent '.startsWith(t.toLowerCase()) ? ['/agent '] : [];
  const rest = t.replace(/^\/agents?\s+/i, '');
  const [first = '', ...more] = rest.split(' ');
  if (!more.length) {
    const f = first.toLowerCase();
    return AGENTS.filter((a) => !f || a.id.startsWith(f) || a.aliases.some((al) => al.startsWith(f)))
      .slice(0, max)
      .map((a) => `/agent ${a.id} `);
  }
  const hit = resolveAgent(first);
  if (!hit || more.join(' ').trim()) return [];
  return hit.agent.examples.slice(0, max).map((e) => `/agent ${hit.agent.id} ${e}`);
}

/** "Media agent band hai, AGENTS tab se on karo." etc. — the user-facing lines, Hinglish. */
export const AGENT_LINES = {
  disabled: (name: string) => `${name} agent band hai, AGENTS tab se on karo.`,
  unknown: (name: string, suggestions: string[]) =>
    `"${name}" naam ka koi agent nahi hai.${suggestions.length ? ` Kya aapka matlab ${suggestions.map((s) => `"${s}"`).join(' ya ')} tha?` : ''} Agents: ${AGENTS.map((a) => a.id).join(', ')}.`,
  list: () => `Agents: ${AGENTS.map((a) => a.id).join(', ')}. Likho: /agent <naam> <kaam>, jaise /agent media Kesariya chalao.`,
  help: (agent: AgentDef) => `${agent.name}: ${agent.about}\n${agent.help}`,
};

// ---------- Router rules ----------
const RULES: [AgentId, RegExp][] = [
  // Work agents first (more specific sentences); the server's work-agents.ts has the full rules.
  ['library', /\b(?:agent|app)\b.*\b(?:chalao|chala do|kholo|start|launch|band karo|stop)\b|\bpdf\s*(?:se|ke saath)?\s*(?:baat|chat)|\bscrap(?:e|ing)\b/i],
  ['coder', /\b(?:code|script|program)\b.*\b(?:likh\w*|bana\w*|write|chala\w*|run)\b/i],
  ['files', /\b(?:files?|pdfs?|folder)\b.*\b(?:dh[ou]+n?dh?o|khojo|find|kahan hai)\b|\bdownloads?\b.*\b(?:organi[sz]e|kya hai|dikhao|kholo)\b/i],
  ['browser', /\b[a-z0-9-]+\.(?:com|in|org|net|io|dev|ai)\b.*\b(?:kholo|open|padh\w*|summar\w*)\b|\bgoogle\s+(?:pe|par)\b/i],
  ['comms', /\b(?:call|phone|whatsapp|watsapp|instagram|insta|dm|message|msg|sms)\b.*\b(?:karo|kar|kr|bhejo|bhej|lagao|milao|do|to|send)\b|\b(?:call|text|message|dm)\s+\w+|\bko\s+(?:call|phone|whatsapp|message|msg|insta)|को\s*(?:कॉल|फोन|फ़ोन|मैसेज|व्हाट्सएप)/i],
  ['home', /\b(?:light|lights|bulb|batti|fan|pankha|pankhe)\b|लाइट|बत्ती|पंखा/i],
  ['media', /\b(?:chalao|chala do|bajao|baja do|sunao|play|song|gaana|gana|music|spotify|youtube|yt)\b|चलाओ|बजाओ|सुनाओ|गाना/i],
  ['reminder', /\b(?:remind|reminder|alarm|yaad\s+dila\w*|add\s+task|task\s+add|task\s+bana\w*)\b|अलार्म|याद\s*दिला/i],
  ['memory', /\b(?:yaad\s+rakh\w*|remember|bhool\s+ja\w*|forget|note|notes|kya\s+yaad\s+hai)\b|याद\s*रख|नोट/i],
  ['vision', /\b(?:screenshot|screen\s*shot|ss|camera|webcam|gesture|screen\s+pe\s+kya|dekh\w*\s+(?:ke|kar)\s+batao)\b|स्क्रीनशॉट|कैमरा/i],
  ['search', /\b(?:weather|mausam|temperature|news|khabar|score|price|bhav|rate|search|google|latest|aaj\s+kya\s+hua)\b|मौसम|खबर|न्यूज़/i],
];

const RISKY = /\b(?:delete|del|remove|hata\s*do|mita\s*do|shutdown|shut\s*down|restart|reboot|format|band\s+kar\s+do\s+(?:pc|computer|laptop)|uninstall|wipe)\b|डिलीट|शटडाउन/i;

/** { agentId: 'media' | ... | 'chat', reason } */
export function classify(text: string): { agentId: AgentId | 'chat'; reason: string } {
  const t = String(text ?? '').trim();
  for (const [agentId, re] of RULES) {
    const m = t.match(re);
    if (m) return { agentId, reason: `"${m[0].trim()}" -> ${agentId}` };
  }
  return { agentId: 'chat', reason: 'koi agent rule match nahi hua -> Jarvis AI (chat)' };
}

export const isRisky = (text: string): boolean => RISKY.test(String(text ?? ''));
