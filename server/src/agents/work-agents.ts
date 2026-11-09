/**
 * Work agents (idea from IRIS-GO: specialised agents that DO things), run on the server so voice, chat and
 * Telegram all reach them:
 *   files   - find files, list a folder, open a folder, organise Downloads into sub-folders (confirm first, never deletes)
 *   browser - open a website, Google something, read a page and summarise it
 *   coder   - write a small Python / JavaScript script, save it, run it after "haan"
 *   library - pick the matching Agent Library app for what the user wants, launch it and open it in the browser
 * Matching is rule-based (no AI call). Every step is an agent event (AGENTS tab live feed) and is returned as
 * `steps` for the chat's execution log. Risky steps (moving files, running code) wait for "haan".
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentLog, AgentEventSource } from './log.js';
import type { AgentLibrary, LibraryApp } from './library.js';
import type { LibraryRunner } from './library-runner.js';
import { extraNeeds, type LibraryTests } from './library-tests.js';

export type WorkAgentId = 'files' | 'browser' | 'coder' | 'library';
export type WorkStep = { agent: WorkAgentId; type: 'thought' | 'action' | 'result' | 'error'; text: string };
export type WorkReply = { agentId: WorkAgentId; text: string; steps: WorkStep[]; pending?: boolean };
export type FolderKey = 'downloads' | 'desktop' | 'documents' | 'pictures' | 'videos' | 'music';
export type FileType = 'pdf' | 'image' | 'video' | 'audio' | 'excel' | 'word' | 'ppt' | 'zip' | 'code';
export type WorkMatch =
  | { agent: 'files'; kind: 'find'; query: string; type: FileType | null; folder: FolderKey | null; open: boolean }
  | { agent: 'files'; kind: 'list' | 'organize' | 'open'; folder: FolderKey }
  | { agent: 'browser'; kind: 'open'; url: string }
  | { agent: 'browser'; kind: 'google'; query: string }
  | { agent: 'browser'; kind: 'read'; url: string; question: string }
  | { agent: 'coder'; kind: 'write'; task: string; run: boolean; lang: 'python' | 'javascript' }
  | { agent: 'library'; kind: 'launch'; query: string }
  | { agent: 'library'; kind: 'stop'; query: string | null }
  | { agent: 'library'; kind: 'list' };

// ---------------- matching (pure) ----------------
const norm = (s: string) => s.toLowerCase().replace(/[“”"'`]/g, ' ').replace(/[?!।,;]+/g, ' ').replace(/\s+/g, ' ').trim();

const FOLDERS: [FolderKey, RegExp][] = [
  ['downloads', /\b(?:downloads?(?:\s+folder)?)\b|डाउनलोड/],
  ['desktop', /\bdesktop\b|डेस्कटॉप/],
  ['documents', /\b(?:documents|my documents|documents folder|docs folder)\b|डॉक्यूमेंट्स/],
  ['pictures', /\b(?:pictures|pictures folder|photos folder|photo folder|images folder)\b/],
  ['videos', /\b(?:videos folder|video folder)\b/],
  ['music', /\b(?:music folder)\b/],
];
const TYPES: [FileType, RegExp, string[]][] = [
  ['pdf', /\bpdfs?\b/, ['.pdf']],
  ['image', /\b(?:photos?|images?|pics?|pictures?|screenshots?|jpg|png)\b|फोटो|फ़ोटो/, ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.gif', '.bmp']],
  ['video', /\b(?:videos?|mp4|movies?)\b|वीडियो/, ['.mp4', '.mkv', '.mov', '.avi', '.webm']],
  ['audio', /\b(?:mp3|songs? files?|audio)\b/, ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']],
  ['excel', /\b(?:excel|xlsx|spreadsheets?|csv)\b/, ['.xlsx', '.xls', '.csv']],
  ['word', /\b(?:word|docx?)\b/, ['.docx', '.doc', '.rtf', '.odt']],
  ['ppt', /\b(?:ppts?|pptx|powerpoint|presentations?)\b/, ['.pptx', '.ppt']],
  ['zip', /\b(?:zip|rar|archives?)\b/, ['.zip', '.rar', '.7z', '.tar', '.gz']],
  ['code', /\b(?:code files?|python files?|scripts?)\b/, ['.py', '.js', '.ts', '.tsx', '.java', '.c', '.cpp', '.html', '.css']],
];
export const TYPE_EXTS: Record<FileType, string[]> = Object.fromEntries(TYPES.map(([t, , e]) => [t, e])) as Record<FileType, string[]>;

const FIND_VERB = /\b(?:dh[ou]+n?dh?[oa]?|dhundh?o|dhoondh?o|khojo|khoj do|find|search|locate|kahan hai|kaha hai|kidhar hai|kahan rakhi|kaha rakhi|dikhao|dikha do|show)\b|ढूंढो|ढूँढो|खोजो|कहाँ है/;
const FILE_WORD = /\b(?:files?|pdfs?|photos?|images?|documents?|docs?|excel|ppts?|videos?|folders?|screenshots?|resume|cv|zip)\b|फ़ाइल|फाइल/;
const OPEN_VERB = /\b(?:kholo|khol do|kholiye|open|khulo|chalao|chala do|launch|start|chalu karo|chalu kar do|lagao|run)\b|खोलो|खोल दो|चलाओ|चालू/;
const LIST_VERB = /\b(?:me kya hai|mein kya hai|main kya hai|kya kya hai|latest|recent|nayi files|new files|list|dikhao|show)\b|में क्या है/;
const ORGANIZE_VERB = /\b(?:organi[sz]e|arrange|sort|saaf karo|saaf kar do|clean ?up|set karo|set kar do|jamao|jama do|thik karo|theek karo)\b/;
const URL_RE = /(https?:\/\/[^\s]+)|\b((?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|in|org|net|io|dev|ai|co|app|edu|gov|info|me|tv|xyz|news|tech|blog)(?:\/[^\s]*)?)/i;
const READ_VERB = /\b(?:padh|padho|padh ke|padhkar|read|summar\w*|summary|saar|kya likha|kya bol|batao|samjhao|explain|bata do)\b/;
const GOOGLE = /\b(?:google|browser|chrome)\s+(?:pe|par|per|mein|me|main|on)\b|\bgoogle\s+(?:karo|kar do|search)\b/;
const CODE_WORD = /\b(?:code|script|program|programme|function|coding)\b|कोड/;
const CODE_VERB = /\b(?:likh|likho|likh do|likhna|likhke|bana|banao|bana do|write|create|generate|make|chala|chalao|run)\b|लिखो|बनाओ/;
const RUN_VERB = /\b(?:chala|chalao|chala do|chala ke|chalake|run|execute|output|result batao)\b|चलाओ/;
const AGENT_WORD = /\b(?:agent|agents|app|tool)\b|एजेंट/;
const STOP_VERB = /\b(?:band karo|band kar do|band|stop|close|rok do|roko)\b|बंद/;

/** Capability phrases that pick a Library agent without the word "agent". [regex, search words] */
const CAPABILITIES: [RegExp, string][] = [
  [/\bpdf\s*(?:se|ke saath|ke sath|ko|mein|me)?\s*(?:baat|chat|sawal|questions?|poochh?\w*)|chat with (?:a |my )?pdf/, 'chat pdf'],
  [/\b(?:website|site|page|web)\s*(?:ko|se|ka data)?\s*scrap\w*|\bscrap(?:e|ing|er)\b/, 'web scraping scrape'],
  [/\bresume\b.*\b(?:match|check|job|score)\b|\bjob\b.*\bresume\b/, 'resume job matcher'],
  [/\b(?:youtube|yt)\s*(?:video)?\s*(?:se|ke saath|ke sath)\s*(?:baat|chat)/, 'chat youtube videos'],
  [/\b(?:github|repo)\s*(?:se|ke saath|ke sath)\s*(?:baat|chat)/, 'chat github repo'],
  [/\b(?:arxiv|research papers?)\s*(?:se|ke saath|ke sath)?\s*(?:baat|chat)/, 'chat arxiv research papers'],
  [/\btarot\b/, 'tarot'],
];
const NATIVE = /\b(?:router|safety|reminder|search|media|comms|home|memory|vision|files?|browser|coder|library)\s+agent\b/;

function folderIn(t: string): FolderKey | null {
  for (const [k, re] of FOLDERS) if (re.test(t)) return k;
  return null;
}
function typeIn(t: string): FileType | null {
  for (const [k, re] of TYPES) if (re.test(t)) return k;
  return null;
}

const FILLER =
  /\b(?:jarvis|please|plz|mera|meri|mere|my|the|a|an|ko|ki|ka|ke|se|me|mein|main|wali|wala|wale|file|files|folder|pc|computer|laptop|par|pe|mein|kahan|kaha|kidhar|hai|h|dhoondo|dhundo|dhundho|dhoondho|khojo|find|search|locate|dikhao|show|karo|kar|do|naam|name|called|jo|jisme|kholo|open|khol)\b/g;

/** The work agent for a sentence, or null (then the normal chat / other handlers answer). */
export function matchWorkAgent(raw: string): WorkMatch | null {
  const t = norm(raw);
  if (!t || t.length > 400) return null;
  if (t.startsWith('/')) return null;

  // ---- library: running agents / stop / launch ----
  if (AGENT_WORD.test(t) && /\b(?:kaun kaun|konse|kaunse|kya kya|list|chal rahe|running)\b/.test(t) && !OPEN_VERB.test(t)) return { agent: 'library', kind: 'list' };
  if (AGENT_WORD.test(t) && STOP_VERB.test(t) && !NATIVE.test(t)) {
    const q = t.replace(AGENT_WORD, ' ').replace(STOP_VERB, ' ').replace(/\b(?:sab|sabhi|saare|sare|all|wala|wali|ko|jarvis|karo|kar|do)\b/g, ' ').replace(/\s+/g, ' ').trim();
    return { agent: 'library', kind: 'stop', query: q || null };
  }
  for (const [re, words] of CAPABILITIES) if (re.test(t)) return { agent: 'library', kind: 'launch', query: words };

  // ---- coder ----
  if (CODE_WORD.test(t) && CODE_VERB.test(t) && !/\b(?:otp|pin|qr|code\s*word|promo|coupon|discount|zip ?code|pin ?code)\b/.test(t)) {
    const lang = /\b(?:javascript|js|node|nodejs)\b/.test(t) ? 'javascript' : 'python';
    return { agent: 'coder', kind: 'write', task: raw.trim(), run: RUN_VERB.test(t), lang };
  }

  // ---- browser ----
  const url = raw.match(URL_RE);
  if (url) {
    const u = (url[1] ?? url[2] ?? '').replace(/[),.]+$/, '');
    const full = /^https?:\/\//i.test(u) ? u : `https://${u}`;
    if (READ_VERB.test(t)) return { agent: 'browser', kind: 'read', url: full, question: raw.replace(url[0], ' ').replace(/\s+/g, ' ').trim() };
    if (OPEN_VERB.test(t) || /\b(?:jao|visit|le chalo)\b/.test(t)) return { agent: 'browser', kind: 'open', url: full };
  }
  if (GOOGLE.test(t) && /\b(?:search|dhoondo|dhundo|khojo|karo|kar do|dekho|find)\b/.test(t)) {
    const q = t
      .replace(GOOGLE, ' ')
      .replace(/\b(?:jarvis|google|browser|chrome|search|dhoondo|dhundo|khojo|karo|kar do|dekho|find|pe|par|per|mein|me|for|please|ke|baare|bare)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (q) return { agent: 'browser', kind: 'google', query: q };
  }

  // ---- files ----
  const folder = folderIn(t);
  if (folder && ORGANIZE_VERB.test(t)) return { agent: 'files', kind: 'organize', folder };
  const type = typeIn(t);
  if ((FILE_WORD.test(t) || type) && FIND_VERB.test(t) && !/\b(?:google|youtube|internet|web)\b/.test(t)) {
    let q = t;
    for (const [, re] of FOLDERS) q = q.replace(re, ' ');
    for (const [, re] of TYPES) q = q.replace(re, ' ');
    q = q.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
    if (q || type || folder) return { agent: 'files', kind: 'find', query: q, type, folder, open: OPEN_VERB.test(t) };
  }
  if (folder && LIST_VERB.test(t) && !OPEN_VERB.test(t)) return { agent: 'files', kind: 'list', folder };
  if (folder && OPEN_VERB.test(t) && /\b(?:folder|downloads|desktop|documents)\b|डाउनलोड/.test(t)) return { agent: 'files', kind: 'open', folder };

  // ---- library: "<something> agent chalao" ----
  if (AGENT_WORD.test(t) && OPEN_VERB.test(t) && !NATIVE.test(t)) {
    const q = t
      .replace(AGENT_WORD, ' ')
      .replace(OPEN_VERB, ' ')
      .replace(/\b(?:jarvis|wala|wali|wale|ka|ki|ke|ko|mera|mujhe|do|karo|kar|please|ek|koi|vo|woh|ye|yeh|library|se)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (q) return { agent: 'library', kind: 'launch', query: q };
  }
  return null;
}

/** Hinglish / everyday words -> words found in the library's English names and descriptions. */
const SYNONYMS: Record<string, string> = {
  paisa: 'finance money', paise: 'finance money', finance: 'finance financial', stock: 'stock finance investment', share: 'stock finance', invest: 'investment finance',
  safar: 'travel trip', trip: 'travel trip', ghumne: 'travel', yatra: 'travel', travel: 'travel',
  khana: 'recipe meal food', recipe: 'recipe meal', diet: 'meal health fitness',
  naukri: 'job resume recruitment', job: 'job resume', resume: 'resume job',
  padhai: 'teaching tutor study', tutor: 'tutor teaching math', math: 'math tutor',
  sehat: 'health fitness', fitness: 'fitness health', gym: 'fitness health',
  kanoon: 'legal law', legal: 'legal law', vakil: 'legal law',
  ghar: 'home real estate renovation', makaan: 'real estate home',
  website: 'web scraping website', scrape: 'scraping scraper scrape', news: 'news journalist podcast',
  research: 'research researcher deep', khoj: 'research', podcast: 'podcast audio',
  meeting: 'meeting', email: 'email', chess: 'chess game', game: 'game', meme: 'meme', music: 'music',
  data: 'data analysis analyst visualisation', chart: 'visualisation data', csv: 'data analysis',
  coding: 'coding code', code: 'coding code', pdf: 'pdf', youtube: 'youtube', github: 'github', arxiv: 'arxiv research papers',
  insurance: 'insurance', breakup: 'breakup recovery', mental: 'mental wellbeing', tension: 'mental wellbeing',
  customer: 'customer support', support: 'customer support', sales: 'sales', marketing: 'marketing seo', seo: 'seo audit',
  chat: 'chat', baat: 'chat', memory: 'memory', local: 'local llama ollama', rag: 'rag',
};
const STOP_WORDS = new Set(['ai', 'agent', 'agents', 'app', 'the', 'and', 'with', 'for', 'of', 'a', 'an', 'to', 'karo', 'ka', 'ki', 'ke', 'se', 'me', 'mein', 'wala', 'wali']);

function tokens(s: string): string[] {
  return norm(s)
    .split(/[^a-z0-9.]+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

/** Best library apps for a request, best first (score > 0). Exported for tests. */
export function rankLibrary(apps: LibraryApp[], query: string, extra: { installed?: (id: string) => boolean; tested?: (id: string) => boolean | null } = {}): { app: LibraryApp; score: number }[] {
  const words = tokens(query).flatMap((w) => [w, ...(SYNONYMS[w]?.split(' ') ?? [])]);
  const uniq = [...new Set(words)];
  if (!uniq.length) return [];
  return apps
    .filter((a) => a.kind !== 'skill')
    .map((a) => {
      const name = new Set(tokens(a.name));
      const rel = new Set(tokens(a.rel.replace(/[_/-]+/g, ' ')));
      const desc = new Set(tokens(a.description));
      let score = 0;
      for (const w of uniq) {
        if (name.has(w)) score += 3;
        else if (rel.has(w)) score += 2;
        else if (desc.has(w)) score += 1;
      }
      if (score === 0) return { app: a, score: 0 };
      if (a.local) score += 1.5;
      if (!extraNeeds(a).length) score += 1;
      if (extra.installed?.(a.id)) score += 0.5;
      const t = extra.tested?.(a.id);
      if (t === true) score += 2;
      if (t === false) score -= 2;
      if (a.kind === 'streamlit') score += 0.5;
      return { app: a, score };
    })
    .filter((x) => x.score >= 2.5)
    .sort((x, y) => y.score - x.score);
}

// ---------------- folders + files ----------------
export function folderPath(key: FolderKey, home = os.homedir()): string {
  const name = { downloads: 'Downloads', desktop: 'Desktop', documents: 'Documents', pictures: 'Pictures', videos: 'Videos', music: 'Music' }[key];
  const plain = path.join(home, name);
  const onedrive = path.join(home, 'OneDrive', name);
  const count = (p: string) => {
    try {
      return fs.readdirSync(p).length;
    } catch {
      return -1;
    }
  };
  return count(onedrive) > count(plain) ? onedrive : plain;
}

const ORGANIZE_GROUPS: [string, string[]][] = [
  ['Images', TYPE_EXTS.image],
  ['Videos', TYPE_EXTS.video],
  ['Music', TYPE_EXTS.audio],
  ['Documents', [...TYPE_EXTS.pdf, ...TYPE_EXTS.word, ...TYPE_EXTS.excel, ...TYPE_EXTS.ppt, '.txt', '.md', '.epub']],
  ['Archives', TYPE_EXTS.zip],
  ['Installers', ['.exe', '.msi', '.apk', '.msix', '.appx']],
  ['Code', [...TYPE_EXTS.code, '.json', '.ipynb']],
];
const groupOf = (file: string) => {
  const ext = path.extname(file).toLowerCase();
  return ORGANIZE_GROUPS.find(([, exts]) => exts.includes(ext))?.[0] ?? 'Others';
};
const SKIP_WALK = new Set(['node_modules', '.git', 'appdata', '$recycle.bin', 'system volume information', 'windows', 'program files', 'program files (x86)', 'programdata', '.venv', 'venv', '__pycache__', '.cache', 'agent-envs']);

type Hit = { path: string; name: string; mtime: number; size: number };

/** Walks roots (BFS, depth <= 6) for files whose name has every word; capped by count and time. */
export function findFiles(roots: string[], words: string[], exts: string[] | null, opts: { maxResults?: number; timeMs?: number } = {}): Hit[] {
  const deadline = Date.now() + (opts.timeMs ?? 6000);
  const hits: Hit[] = [];
  const queue: [string, number][] = roots.map((r) => [r, 0]);
  let seen = 0;
  while (queue.length && Date.now() < deadline && seen < 60_000) {
    const [dir, depth] = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen++;
      const full = path.join(dir, e.name);
      const low = e.name.toLowerCase();
      if (e.isDirectory()) {
        if (depth < 6 && !SKIP_WALK.has(low) && !low.startsWith('.')) queue.push([full, depth + 1]);
        continue;
      }
      if (!e.isFile()) continue;
      if (exts && !exts.includes(path.extname(low))) continue;
      if (words.length && !words.every((w) => low.includes(w))) continue;
      try {
        const st = fs.statSync(full);
        hits.push({ path: full, name: e.name, mtime: st.mtimeMs, size: st.size });
      } catch {
        /* vanished */
      }
    }
  }
  return hits.sort((a, b) => b.mtime - a.mtime).slice(0, opts.maxResults ?? 8);
}

export function ago(ms: number, now = Date.now()): string {
  const m = Math.round((now - ms) / 60000);
  if (m < 60) return `${Math.max(m, 1)} min pehle`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} ghante pehle`;
  return `${Math.round(h / 24)} din pehle`;
}

/** Plan for organising a folder: top-level files only, skips partial downloads and anything changed in the last 2 min. */
export function organizePlan(dir: string, now = Date.now()): { file: string; group: string }[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const plan: { file: string; group: string }[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const low = e.name.toLowerCase();
    if (/\.(?:crdownload|part|tmp|download|partial)$/.test(low) || low === 'desktop.ini' || low.startsWith('~$')) continue;
    try {
      if (now - fs.statSync(path.join(dir, e.name)).mtimeMs < 120_000) continue;
    } catch {
      continue;
    }
    plan.push({ file: e.name, group: groupOf(e.name) });
  }
  return plan;
}

/** Moves files into group folders (never overwrites: "name (1).ext"). Returns moves done, for the undo file. */
export function applyOrganize(dir: string, plan: { file: string; group: string }[]): { from: string; to: string }[] {
  const moved: { from: string; to: string }[] = [];
  for (const { file, group } of plan) {
    const from = path.join(dir, file);
    if (!fs.existsSync(from)) continue;
    const targetDir = path.join(dir, group);
    fs.mkdirSync(targetDir, { recursive: true });
    const ext = path.extname(file);
    const base = path.basename(file, ext);
    let to = path.join(targetDir, file);
    for (let i = 1; fs.existsSync(to) && i < 500; i++) to = path.join(targetDir, `${base} (${i})${ext}`);
    try {
      fs.renameSync(from, to);
      moved.push({ from, to });
    } catch {
      /* in use: leave it */
    }
  }
  return moved;
}

/** Visible page text (scripts, styles and tags removed), at most `max` characters. */
export function pageText(html: string, max = 9000): string {
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? '';
  const body = html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<title[\s\S]*?<\/title>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(?:nav|footer|header)[\s\S]*?<\/(?:nav|footer|header)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return `${title ? `${title}\n` : ''}${body}`.slice(0, max);
}

/** The code inside the first ``` block (or the whole text). */
export function extractCode(text: string): string {
  const m = text.match(/```[a-zA-Z0-9]*\s*\n([\s\S]*?)```/);
  return (m ? m[1]! : text).trim();
}

/** Lines in generated code worth a warning before it runs. */
export function codeRisks(code: string): string[] {
  const risks: [RegExp, string][] = [
    [/\b(?:os\.remove|os\.unlink|shutil\.rmtree|os\.rmdir|unlinkSync|rmSync|rmdirSync|\.unlink\()/, 'files delete karta hai'],
    [/\b(?:subprocess|os\.system|child_process|exec\(|execSync|spawn\()/, 'PC pe command chalata hai'],
    [/\b(?:requests\.(?:post|put|delete)|urllib\.request|fetch\(|axios|http\.request)/, 'internet pe data bhejta/leta hai'],
    [/\b(?:open\([^)]*['"]w|writeFileSync|fs\.writeFile)/, 'file likhta hai'],
  ];
  return risks.filter(([re]) => re.test(code)).map(([, why]) => why);
}

// ---------------- the agents ----------------
type Lang = 'hi' | 'en';
export type WorkCtx = { source: AgentEventSource; lang?: Lang; user?: string; signal?: AbortSignal };
type Pending = { agentId: WorkAgentId; what: string; run: () => Promise<string>; expires: number };

export interface WorkDeps {
  log?: AgentLog;
  pc: { execute: (a: { action: 'open_url'; url: string }) => Promise<{ ok: boolean; message?: string; code?: string }> };
  /** One-shot AI call (summaries, code). */
  complete?: (system: string, user: string, signal?: AbortSignal) => Promise<string>;
  library?: AgentLibrary;
  runner?: LibraryRunner;
  tests?: LibraryTests;
  /** Extra folders to search (AGENT_FILE_ROOTS, e.g. D:\). */
  extraRoots?: string[];
  dataDir?: string | null;
  python?: string;
  home?: string;
  /** Opens a file / folder in Explorer (default: explorer.exe on Windows). */
  reveal?: (p: string) => void;
  fetchPage?: (url: string, signal?: AbortSignal) => Promise<string>;
  isEnabled?: (id: WorkAgentId) => boolean;
  killed?: () => boolean;
  now?: () => number;
}

const YES = /^(?:haan|haa|han|ha|hn|yes|yeah|yep|ok|okay|kar do|chala do|theek hai|thik hai|bilkul|हाँ|हां|जी|ठीक है|कर दो|चला दो)(?:\s+(?:ji|जी|please|kar do|chala do))?[.! ]*$/i;
const NO = /^(?:no|nope|nahi|nahin|na|mat|cancel|ruko|rehne do|नहीं|ना|मत|रहने दो)\b/i;
const NAMES: Record<WorkAgentId, string> = { files: 'Files', browser: 'Browser', coder: 'Coder', library: 'Library' };
const CHILD_ENV = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|HOME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|LANG|TZ)$/i;

/** "chala do" / "run karo" right after Coder wrote a script (no other words). */
const RUN_LAST = /^(?:jarvis\s*,?\s*)?(?:ise |isko |ye |yeh |woh |wo |code |script |abhi )?(?:chala do|chalao|chala ke dikhao|run karo|run kar do|run it|run|execute karo|chalu karo)(?: please| na)?[.! ]*$/i;

export class WorkAgents {
  private pending: Pending | null = null;
  /** The script Coder wrote last, for a following "chala do" (15 min). */
  private lastCode: { file: string; lang: 'python' | 'javascript'; at: number } | null = null;
  private watchers = new Set<NodeJS.Timeout>();

  constructor(private readonly d: WorkDeps) {}

  hasPending(): boolean {
    return Boolean(this.pending && this.pending.expires > this.now());
  }

  private now() {
    return this.d.now?.() ?? Date.now();
  }

  close() {
    for (const t of this.watchers) clearInterval(t);
    this.watchers.clear();
  }

  /**
   * Handles a sentence when it belongs to a work agent (or answers a waiting "haan / nahi"). null = not ours.
   * `force` runs one agent on the text even without a matching rule ("/agent files resume").
   */
  async handle(text: string, ctx: WorkCtx, force?: WorkAgentId): Promise<WorkReply | null> {
    const t = text.trim();
    if (this.pending && this.pending.expires > this.now() && (YES.test(t) || NO.test(t))) {
      const p = this.pending;
      this.pending = null;
      const steps: WorkStep[] = [];
      const step = this.stepper(p.agentId, ctx, steps);
      step('thought', `Jawab: ${t}`);
      if (NO.test(t)) {
        step('result', 'Theek hai, nahi kiya.');
        this.status(p.agentId, 'idle');
        return { agentId: p.agentId, text: 'Theek hai, nahi kiya.', steps };
      }
      step('action', p.what);
      this.status(p.agentId, 'working');
      try {
        const out = await p.run();
        step('result', out);
        this.status(p.agentId, 'idle');
        return { agentId: p.agentId, text: out, steps };
      } catch (err) {
        const msg = `Nahi ho paya: ${err instanceof Error ? err.message : String(err)}`;
        step('error', msg);
        this.status(p.agentId, 'error');
        return { agentId: p.agentId, text: msg, steps };
      }
    }
    // "chala do" after Coder wrote a script: the user has seen the code and asked for it, so it runs now
    // (unless it deletes files / runs commands / uses the network: then it still asks).
    if (!force && this.lastCode && this.now() - this.lastCode.at < 15 * 60_000 && RUN_LAST.test(t)) {
      if (this.d.killed?.()) return { agentId: 'coder', text: 'Jarvis abhi stopped hai (kill switch). Resume dabao, phir bolo.', steps: [] };
      if (this.d.isEnabled && !this.d.isEnabled('coder')) return { agentId: 'coder', text: 'Coder agent band hai, AGENTS tab se on karo.', steps: [] };
      const last = this.lastCode;
      this.lastCode = null;
      const steps: WorkStep[] = [];
      const step = this.stepper('coder', ctx, steps);
      const code = fs.existsSync(last.file) ? fs.readFileSync(last.file, 'utf8') : '';
      if (!code) return { agentId: 'coder', text: `⚠️ ${path.basename(last.file)} ab nahi mili.`, steps };
      const risks = codeRisks(code);
      if (risks.length) {
        this.ask('coder', `Run ${path.basename(last.file)}`, () => this.runCode(last.file, last.lang));
        return { agentId: 'coder', text: `⚠️ Ye code ${risks.join(', ')}. Phir bhi chalaun? "haan" ya "nahi" bolo.`, steps, pending: true };
      }
      step('action', `Run ${path.basename(last.file)}`);
      this.status('coder', 'working');
      const out = await this.runCode(last.file, last.lang);
      step(out.startsWith('✅') ? 'result' : 'error', out.slice(0, 200));
      this.status('coder', 'idle');
      return { agentId: 'coder', text: out, steps };
    }
    let m = matchWorkAgent(t);
    if (force && (!m || m.agent !== force)) m = this.forced(force, t);
    if (!m) return null;
    if (this.d.isEnabled && !this.d.isEnabled(m.agent)) return { agentId: m.agent, text: `${NAMES[m.agent]} agent band hai, AGENTS tab se on karo.`, steps: [] };
    if (this.d.killed?.()) return { agentId: m.agent, text: 'Jarvis abhi stopped hai (kill switch). Resume dabao, phir bolo.', steps: [] };
    const steps: WorkStep[] = [];
    const step = this.stepper(m.agent, ctx, steps);
    this.d.log?.add({ agentId: m.agent, type: 'input', text: t, source: ctx.source, user: ctx.user });
    this.status(m.agent, 'thinking');
    try {
      const out = await this.run(m, ctx, step);
      if (!this.hasPending()) this.status(m.agent, 'idle');
      return { agentId: m.agent, text: out, steps, pending: this.hasPending() };
    } catch (err) {
      const msg = `Kuch gadbad: ${err instanceof Error ? err.message : String(err)}`;
      step('error', msg);
      this.status(m.agent, 'error');
      return { agentId: m.agent, text: msg, steps };
    }
  }

  private forced(agent: WorkAgentId, t: string): WorkMatch | null {
    if (!t) return null;
    if (agent === 'library') return { agent, kind: 'launch', query: t };
    if (agent === 'files') return { agent, kind: 'find', query: norm(t).replace(FILLER, ' ').replace(/\s+/g, ' ').trim(), type: typeIn(norm(t)), folder: folderIn(norm(t)), open: false };
    if (agent === 'coder') return { agent, kind: 'write', task: t, run: RUN_VERB.test(norm(t)), lang: /\b(?:javascript|js|node)\b/i.test(t) ? 'javascript' : 'python' };
    const url = t.match(URL_RE);
    if (url) return { agent, kind: 'open', url: /^https?:/i.test(url[0]) ? url[0] : `https://${url[0]}` };
    return { agent, kind: 'google', query: t };
  }

  private status(id: WorkAgentId, s: 'idle' | 'thinking' | 'working' | 'waiting-confirm' | 'error') {
    this.d.log?.setStatus(id, s);
  }

  private stepper(agent: WorkAgentId, ctx: WorkCtx, steps: WorkStep[]) {
    return (type: WorkStep['type'], text: string) => {
      steps.push({ agent, type, text });
      this.d.log?.add({ agentId: agent, type, text, source: ctx.source, user: ctx.user });
      if (type === 'action') this.status(agent, 'working');
    };
  }

  private ask(agentId: WorkAgentId, what: string, run: () => Promise<string>) {
    this.pending = { agentId, what, run, expires: this.now() + 2 * 60_000 };
    this.status(agentId, 'waiting-confirm');
  }

  private async run(m: WorkMatch, ctx: WorkCtx, step: (type: WorkStep['type'], text: string) => void): Promise<string> {
    switch (m.agent) {
      case 'files':
        return this.files(m, step);
      case 'browser':
        return this.browser(m, ctx, step);
      case 'coder':
        return this.coder(m, ctx, step);
      case 'library':
        return this.libraryAgent(m, ctx, step);
    }
  }

  // ---------- files ----------
  private reveal(p: string) {
    if (this.d.reveal) return this.d.reveal(p);
    if (process.platform !== 'win32') return;
    spawn('explorer.exe', fs.existsSync(p) && fs.statSync(p).isFile() ? [`/select,${p}`] : [p], { windowsHide: false, detached: true, stdio: 'ignore' }).unref();
  }

  private async files(m: Extract<WorkMatch, { agent: 'files' }>, step: (type: WorkStep['type'], text: string) => void): Promise<string> {
    const home = this.d.home ?? os.homedir();
    if (m.kind === 'open') {
      const dir = folderPath(m.folder, home);
      step('action', `Explorer: ${dir}`);
      this.reveal(dir);
      return `✅ ${path.basename(dir)} folder khol diya.`;
    }
    if (m.kind === 'list') {
      const dir = folderPath(m.folder, home);
      step('action', `Folder padh raha hoon: ${dir}`);
      let items: { name: string; mtime: number; dir: boolean }[] = [];
      try {
        items = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((e) => !e.name.startsWith('.') && e.name.toLowerCase() !== 'desktop.ini')
          .map((e) => {
            let mtime = 0;
            try {
              mtime = fs.statSync(path.join(dir, e.name)).mtimeMs;
            } catch {
              /* skip */
            }
            return { name: e.name, mtime, dir: e.isDirectory() };
          })
          .sort((a, b) => b.mtime - a.mtime);
      } catch {
        return `⚠️ ${dir} padh nahi paya.`;
      }
      if (!items.length) return `${path.basename(dir)} khaali hai.`;
      const now = this.now();
      const lines = items.slice(0, 10).map((f, i) => `${i + 1}. ${f.dir ? '📁 ' : ''}${f.name} (${ago(f.mtime, now)})`);
      step('result', `${items.length} items`);
      return `${path.basename(dir)} mein ${items.length} cheezein hain. Sabse nayi:\n${lines.join('\n')}`;
    }
    if (m.kind === 'organize') {
      const dir = folderPath(m.folder, home);
      step('action', `Plan bana raha hoon: ${dir}`);
      const plan = organizePlan(dir, this.now());
      if (!plan.length) return `${path.basename(dir)} mein organise karne layak koi file nahi mili (folders ko nahi chhedta).`;
      const counts = new Map<string, number>();
      for (const p of plan) counts.set(p.group, (counts.get(p.group) ?? 0) + 1);
      const summary = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([g, n]) => `${n} ${g}`).join(', ');
      step('thought', `${plan.length} files: ${summary}`);
      this.ask('files', `${path.basename(dir)} organise`, async () => {
        const moved = applyOrganize(dir, plan);
        if (this.d.dataDir) {
          try {
            const undo = path.join(this.d.dataDir, 'files-undo');
            fs.mkdirSync(undo, { recursive: true });
            fs.writeFileSync(path.join(undo, `organize-${new Date(this.now()).toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(moved, null, 1));
          } catch {
            /* undo list is best effort */
          }
        }
        return `✅ ${moved.length} files folders mein rakh di (${summary}). Kuch delete nahi kiya; undo list Jarvis ke data/files-undo mein hai.`;
      });
      return `${path.basename(dir)} mein ${plan.length} files hain: ${summary}. Inhe type ke hisaab se folders (Images, Documents, ...) mein rakh dun? Kuch delete nahi hoga. "haan" ya "nahi" bolo.`;
    }
    if (m.kind !== 'find') return '';
    const roots = m.folder ? [folderPath(m.folder, home)] : [...(['desktop', 'downloads', 'documents', 'pictures', 'videos', 'music'] as FolderKey[]).map((k) => folderPath(k, home)), ...(this.d.extraRoots ?? [])];
    const words = m.query.split(' ').filter((w) => w.length > 1);
    const exts = m.type ? TYPE_EXTS[m.type] : null;
    if (!words.length && !exts) return 'Kaunsi file? Jaise: "resume wali pdf dhoondo" ya "Downloads mein photos dikhao".';
    step('action', `Dhoondh raha hoon: ${[words.join(' '), m.type].filter(Boolean).join(' / ')} (${roots.length} folders)`);
    const hits = findFiles(roots, words, exts, { maxResults: 8 });
    if (!hits.length) {
      step('result', 'Kuch nahi mila');
      return `"${[words.join(' '), m.type].filter(Boolean).join(' ')}" jaisi koi file nahi mili (Desktop, Downloads, Documents, Pictures, Videos, Music${this.d.extraRoots?.length ? `, ${this.d.extraRoots.join(', ')}` : ''} mein dekha).`;
    }
    const now = this.now();
    step('result', `${hits.length} mili`);
    if (m.open) {
      step('action', `Khol raha hoon: ${hits[0]!.name}`);
      this.reveal(hits[0]!.path);
    }
    const lines = hits.map((h, i) => `${i + 1}. ${h.name} (${path.basename(path.dirname(h.path))}, ${ago(h.mtime, now)})`);
    return `${m.open ? `✅ ${hits[0]!.name} Explorer mein dikha di.\n` : ''}${hits.length} file${hits.length > 1 ? 's' : ''} mili:\n${lines.join('\n')}`;
  }

  // ---------- browser ----------
  private async browser(m: Extract<WorkMatch, { agent: 'browser' }>, ctx: WorkCtx, step: (type: WorkStep['type'], text: string) => void): Promise<string> {
    if (m.kind === 'open' || m.kind === 'google') {
      const url = m.kind === 'open' ? m.url : `https://www.google.com/search?q=${encodeURIComponent(m.query)}`;
      step('action', `Browser: ${url}`);
      const r = await this.d.pc.execute({ action: 'open_url', url });
      if (!r.ok) return `⚠️ Browser nahi khul paya: ${r.message ?? r.code}`;
      return m.kind === 'open' ? `✅ ${new URL(url).hostname} khol diya.` : `✅ Google pe "${m.query}" search khol diya.`;
    }
    if (!this.d.complete) return '⚠️ Page padhne ke liye AI chahiye, abhi connect nahi hai.';
    step('action', `Page padh raha hoon: ${m.url}`);
    let text: string;
    try {
      const html = await (this.d.fetchPage ?? defaultFetch)(m.url, ctx.signal);
      text = pageText(html);
    } catch (err) {
      return `⚠️ ${new URL(m.url).hostname} khul nahi paya: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (text.length < 80) return `⚠️ ${new URL(m.url).hostname} ka text nahi mila (page JavaScript se banta hoga). Browser mein kholun? "${new URL(m.url).hostname} kholo" bolo.`;
    step('thought', `${text.length} characters mile, AI se summary`);
    const q = m.question.replace(/\b(?:jarvis|padh|padho|read|ke|kar|karo|batao|bata do|please)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const answer = await this.d.complete(
      'Tum Jarvis ho. Neeche ek web page ka text hai. Sirf usi text se jawab do, kuch apni taraf se mat jodo. User Hindi/Hinglish likhe to Hinglish (Roman Hindi) mein, English likhe to English mein. ' +
        'Seedha kaam ki baat se shuru karo ("Ye page ... ke baare mein hai"), koi greeting / "ok" / "yeah" nahi. 4-6 chhoti lines, koi markdown table nahi.',
      `Page: ${m.url}\n---\n${text}\n---\nUser ka sawaal: ${q || 'Is page ka chhota summary do: kya hai, main baatein kya hain.'}`,
      ctx.signal,
    );
    step('result', answer.slice(0, 200));
    return answer.trim() || '⚠️ Summary nahi ban payi.';
  }

  // ---------- coder ----------
  private codeDir(): string {
    const dir = path.join(this.d.home ?? os.homedir(), 'Documents', 'Jarvis Code');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private async coder(m: Extract<WorkMatch, { agent: 'coder' }>, ctx: WorkCtx, step: (type: WorkStep['type'], text: string) => void): Promise<string> {
    if (!this.d.complete) return '⚠️ Code likhne ke liye AI chahiye, abhi connect nahi hai.';
    step('action', `${m.lang === 'python' ? 'Python' : 'JavaScript'} code likh raha hoon`);
    const raw = await this.d.complete(
      `You write ONE small, complete, runnable ${m.lang === 'python' ? 'Python 3 script (standard library only)' : 'Node.js script (built-in modules only, CommonJS)'} for the user's request. ` +
        'It must print its results. Never delete files, never run shell commands, never use the network unless the user clearly asked for it. ' +
        'Short comments in simple English. Reply with ONLY the code inside one ``` block.',
      m.task,
      ctx.signal,
    );
    const code = extractCode(raw);
    if (code.length < 10) return '⚠️ AI ne code nahi diya, dobara bolo.';
    const slug =
      norm(m.task)
        .replace(/\b(?:jarvis|code|script|program|likh\w*|bana\w*|write|create|ek|a|python|javascript|js|mein|me|ka|ki|ke|jo|aur|chala\w*|run|please)\b/g, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 5)
        .join('-')
        .replace(/[^a-z0-9-]/g, '')
        .slice(0, 40) || 'script';
    const d = new Date(this.now());
    const pad = (n: number) => String(n).padStart(2, '0');
    // PC's local time; "_" so the agent log's phone-number mask does not hide the date.
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    const file = path.join(this.codeDir(), `${slug}-${stamp}.${m.lang === 'python' ? 'py' : 'js'}`);
    fs.writeFileSync(file, `${code}\n`, 'utf8');
    this.lastCode = { file, lang: m.lang, at: this.now() };
    const lines = code.split('\n');
    step('result', `Saved: ${file} (${lines.length} lines)`);
    const preview = lines.slice(0, 18).join('\n') + (lines.length > 18 ? `\n# ... (${lines.length - 18} aur lines)` : '');
    const head = `Code likh diya (${lines.length} lines), file: ${file}\n\`\`\`${m.lang}\n${preview}\n\`\`\``;
    if (!m.run) return `${head}\nChalana ho to bolo "chala do".`;
    const risks = codeRisks(code);
    this.ask('coder', `Run ${path.basename(file)}`, () => this.runCode(file, m.lang));
    return `${head}\n${risks.length ? `⚠️ Dhyan do: ye code ${risks.join(', ')}.\n` : ''}Chalaun? "haan" ya "nahi" bolo.`;
  }

  private runCode(file: string, lang: 'python' | 'javascript'): Promise<string> {
    return new Promise((resolve) => {
      const env: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) if (CHILD_ENV.test(k) && v !== undefined) env[k] = v;
      env.PYTHONIOENCODING = 'utf-8';
      env.PYTHONUTF8 = '1';
      const cmd = lang === 'python' ? this.d.python || (process.platform === 'win32' ? 'python' : 'python3') : process.execPath;
      const child = spawn(cmd, [file], { cwd: path.dirname(file), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const add = (d: Buffer) => {
        if (out.length < 6000) out += d.toString('utf8');
      };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      const timer = setTimeout(() => {
        child.kill();
        out += '\n[30 second ke baad rok diya]';
      }, 30_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve(`⚠️ Chal nahi paya: ${e.message}`);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const o = out.trim().slice(0, 3000) || '(koi output nahi)';
        resolve(code === 0 ? `✅ Chal gaya. Output:\n${o}` : `⚠️ Error aaya (exit ${code}):\n${o}`);
      });
    });
  }

  // ---------- library ----------
  private async libraryAgent(m: Extract<WorkMatch, { agent: 'library' }>, ctx: WorkCtx, step: (type: WorkStep['type'], text: string) => void): Promise<string> {
    const lib = this.d.library;
    const runner = this.d.runner;
    if (!lib || !runner) return '⚠️ Agent Library connect nahi hai.';
    const listing = lib.list();
    if (!listing.found) return `⚠️ Agent Library folder nahi mila (${listing.root}).`;
    const live = runner.states().filter((s) => s.status === 'running' || s.status === 'starting' || s.status === 'installing');
    if (m.kind === 'list') return live.length ? `Abhi chal rahe agents: ${live.map((s) => `${s.name} (${s.status})`).join(', ')}.` : `Abhi koi library agent nahi chal raha. Library mein ${listing.apps.length} agents hain.`;
    if (m.kind === 'stop') {
      const targets = m.query ? live.filter((s) => rankLibrary(listing.apps.filter((a) => a.id === s.id), m.query!).length) : live;
      if (!targets.length) return live.length ? `"${m.query}" naam ka koi agent nahi chal raha. Chal rahe: ${live.map((s) => s.name).join(', ')}.` : 'Koi library agent nahi chal raha.';
      for (const s of targets) {
        step('action', `Stop: ${s.name}`);
        runner.stop(s.id);
      }
      return `✅ Band kar diya: ${targets.map((s) => s.name).join(', ')}.`;
    }
    const tests = this.d.tests?.all() ?? {};
    const ranked = rankLibrary(listing.apps, m.query, { installed: (id) => runner.isInstalled(id), tested: (id) => tests[id]?.live?.ok ?? null });
    step('thought', ranked.length ? `"${m.query}": ${ranked.slice(0, 3).map((r) => `${r.app.name} (${r.score.toFixed(1)})`).join(', ')}` : `"${m.query}": koi match nahi`);
    if (!ranked.length) return `Library mein "${m.query}" jaisa koi agent nahi mila. Agents page ke Agent Library tab mein dekh sakte ho.`;
    const app = ranked[0]!.app;
    const already = runner.state(app.id);
    if (already?.status === 'running' && already.url) {
      step('action', `Pehle se chal raha hai, khol raha hoon: ${already.url}`);
      await this.d.pc.execute({ action: 'open_url', url: already.url });
      return `✅ ${app.name} pehle se chal raha hai, browser mein khol diya.`;
    }
    const needs = extraNeeds(app);
    step('action', `Launch: ${app.name}`);
    let state;
    try {
      state = runner.launch(app.id);
    } catch (err) {
      return `⚠️ ${app.name} start nahi hua: ${err instanceof Error ? err.message : String(err)}`;
    }
    const note = needs.length ? ` Isme ${needs.join(', ')} ki key chahiye hogi (app ke page pe maangega).` : '';
    const others = ranked.length > 1 ? ` (Aur milte-julte: ${ranked.slice(1, 3).map((r) => r.app.name).join(', ')}.)` : '';
    // Up to ~40 s: a ready app opens now; a first install opens by itself later.
    for (let i = 0; i < 40 && !ctx.signal?.aborted; i++) {
      state = runner.state(app.id);
      if (!state || state.status === 'error' || state.status === 'stopped') break;
      if (state.status === 'running' && (state.url || app.kind === 'script')) break;
      if (state.status === 'installing' && i >= 3) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    state = runner.state(app.id);
    if (!state || state.status === 'error') return `⚠️ ${app.name} start nahi ho paya: ${state?.message ?? 'unknown'}. Agent Library tab mein Log dekho.${others}`;
    if (state.status === 'running' && state.url) {
      step('action', `Browser: ${state.url}`);
      await this.d.pc.execute({ action: 'open_url', url: state.url });
      step('result', `${app.name} chalu`);
      return `✅ ${app.name} chalu kar diya aur browser mein khol diya.${note}${others}`;
    }
    if (state.status === 'running') return `✅ ${app.name} chal raha hai (iska web page nahi hai, output Agent Library tab ke Log mein).${note}`;
    this.openWhenReady(app, ctx);
    step('result', `${app.name}: ${state.message}`);
    return `⏳ ${app.name} ${state.status === 'installing' ? 'pehli baar install ho raha hai (5-30 minute lag sakte hain)' : 'start ho raha hai'}. Ready hote hi browser mein khud khul jayega.${note}${others}`;
  }

  /** Opens the app's page once it runs (checks every 3 s, gives up after 45 min or on error). */
  private openWhenReady(app: LibraryApp, ctx: WorkCtx) {
    const runner = this.d.runner!;
    const until = Date.now() + 45 * 60_000;
    const timer = setInterval(() => {
      const s = runner.state(app.id);
      if (!s || Date.now() > until || s.status === 'error' || s.status === 'stopped' || s.status === 'finished') {
        if (s?.status === 'error') this.d.log?.add({ agentId: 'library', type: 'error', text: `${app.name}: ${s.message}`, source: ctx.source });
        clearInterval(timer);
        this.watchers.delete(timer);
        return;
      }
      if (s.status === 'running' && s.url) {
        clearInterval(timer);
        this.watchers.delete(timer);
        this.d.log?.add({ agentId: 'library', type: 'result', text: `${app.name} ready: ${s.url}`, source: ctx.source });
        void this.d.pc.execute({ action: 'open_url', url: s.url });
      }
    }, 3000);
    this.watchers.add(timer);
  }
}

async function defaultFetch(url: string, signal?: AbortSignal): Promise<string> {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('sirf http(s) links');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  try {
    const r = await fetch(u, { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) JarvisReader/1.0', Accept: 'text/html,text/plain' }, redirect: 'follow' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    return text.slice(0, 2_000_000);
  } finally {
    clearTimeout(timer);
  }
}
