/**
 * App launcher: spoken name -> something Windows can open.
 *
 * Order: (1) the user-editable map server/data/apps.json merged over BUILT_IN,
 *        (2) a Start Menu shortcut (.lnk) whose name matches, so any installed app works.
 * Targets come only from the map (trusted) or from files found on disk, never from a shell string
 * built out of what the user said.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type AppTarget = { kind: 'command' | 'file'; target: string; label: string };

/** Spoken name (lowercase, no spaces) -> launch target. `command` goes through `cmd start`. */
const BUILT_IN: Record<string, { target: string; label: string }> = {
  notepad: { target: 'notepad', label: 'Notepad' },
  calculator: { target: 'calc', label: 'Calculator' },
  calc: { target: 'calc', label: 'Calculator' },
  paint: { target: 'mspaint', label: 'Paint' },
  chrome: { target: 'chrome', label: 'Chrome' },
  googlechrome: { target: 'chrome', label: 'Chrome' },
  edge: { target: 'msedge', label: 'Edge' },
  vscode: { target: 'code', label: 'VS Code' },
  code: { target: 'code', label: 'VS Code' },
  spotify: { target: 'spotify:', label: 'Spotify' },
  whatsapp: { target: 'whatsapp:', label: 'WhatsApp' },
  telegram: { target: 'tg:', label: 'Telegram' },
  settings: { target: 'ms-settings:', label: 'Settings' },
  camera: { target: 'microsoft.windows.camera:', label: 'Camera' },
  explorer: { target: 'explorer', label: 'File Explorer' },
  files: { target: 'explorer', label: 'File Explorer' },
  cmd: { target: 'cmd', label: 'Command Prompt' },
  powershell: { target: 'powershell', label: 'PowerShell' },
  terminal: { target: 'wt', label: 'Terminal' },
  taskmanager: { target: 'taskmgr', label: 'Task Manager' },
  store: { target: 'ms-windows-store:', label: 'Microsoft Store' },
  clock: { target: 'ms-clock:', label: 'Clock' },
  photos: { target: 'ms-photos:', label: 'Photos' },
  downloads: { target: 'shell:Downloads', label: 'Downloads' },
  documents: { target: 'shell:Personal', label: 'Documents' },
};

/** Spoken variants -> map key ("task manager" -> taskmanager). Devanagari spellings included. */
const ALIASES: Record<string, string> = {
  'कैलकुलेटर': 'calculator',
  'नोटपैड': 'notepad',
  'क्रोम': 'chrome',
  'स्पॉटिफाई': 'spotify',
  'व्हाट्सएप': 'whatsapp',
  'वॉट्सऐप': 'whatsapp',
  'सेटिंग्स': 'settings',
  'कैमरा': 'camera',
  'टर्मिनल': 'terminal',
  'टेलीग्राम': 'telegram',
  'पेंट': 'paint',
  visualstudiocode: 'vscode',
  filemanager: 'explorer',
  fileexplorer: 'explorer',
  microsoftedge: 'edge',
  commandprompt: 'cmd',
  windowsterminal: 'terminal',
  taskmgr: 'taskmanager',
  microsoftstore: 'store',
};

/** lowercase, drop filler words, keep only letters / combining marks / digits (Devanagari matras are marks). */
export const normalizeAppName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/\b(app|application|the|please|ko|jarvis|folder)\b/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');

let userMap: { mtimeMs: number; map: Record<string, { target: string; label?: string }> } | null = null;

/** server/data/apps.json: { "myapp": { "target": "C:\\Path\\app.exe", "label": "My App" } }. Edited by hand. */
function readUserMap(dataDir: string): Record<string, { target: string; label?: string }> {
  const file = path.join(dataDir, 'apps.json');
  try {
    const stat = fs.statSync(file);
    if (userMap && userMap.mtimeMs === stat.mtimeMs) return userMap.map;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { target?: unknown; label?: unknown }>;
    const map: Record<string, { target: string; label?: string }> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (value && typeof value.target === 'string' && value.target.trim()) {
        map[normalizeAppName(key)] = { target: value.target.trim(), label: typeof value.label === 'string' ? value.label : key };
      }
    }
    userMap = { mtimeMs: stat.mtimeMs, map };
    return map;
  } catch {
    return {};
  }
}

// ---- Start Menu shortcut index (cached; built lazily) ----
export type Shortcut = { key: string; label: string; file: string; words?: string[] };
const splitWords = (label: string) => label.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
let shortcutCache: { at: number; items: Shortcut[] } | null = null;
const SHORTCUT_TTL_MS = 5 * 60_000;

function startMenuRoots(): string[] {
  const roots = [
    path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  return roots.filter((r) => fs.existsSync(r));
}

function walk(dir: string, out: Shortcut[], depth = 0) {
  if (depth > 3) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out, depth + 1);
    else if (e.name.toLowerCase().endsWith('.lnk')) {
      const label = e.name.slice(0, -4);
      if (/uninstall|readme|help|license/i.test(label)) continue;
      out.push({ key: normalizeAppName(label), label, file: full, words: splitWords(label) });
    }
  }
}

export function shortcutIndex(): Shortcut[] {
  if (shortcutCache && Date.now() - shortcutCache.at < SHORTCUT_TTL_MS) return shortcutCache.items;
  const items: Shortcut[] = [];
  for (const root of startMenuRoots()) walk(root, items);
  shortcutCache = { at: Date.now(), items };
  return items;
}

/**
 * Best Start Menu match, strictest first: exact name, name prefix, a word of the name starting with
 * the query ("studio" -> "OBS Studio"), and only for long queries a plain substring. Short queries
 * never match inside a word ("obs" must not open "VobSubStrip"). Shortest name wins ties.
 */
export function findShortcut(key: string, items: Shortcut[] = shortcutIndex()): Shortcut | null {
  if (key.length < 2) return null;
  const exact = items.find((i) => i.key === key);
  if (exact) return exact;
  const rank = (list: Shortcut[]) => [...list].sort((a, b) => a.key.length - b.key.length)[0] ?? null;
  const byPrefix = rank(items.filter((i) => i.key.startsWith(key)));
  if (byPrefix) return byPrefix;
  const byWord = rank(items.filter((i) => (i.words ?? splitWords(i.label)).some((w) => w.startsWith(key))));
  if (byWord) return byWord;
  return key.length >= 5 ? rank(items.filter((i) => i.key.includes(key))) : null;
}

export function resolveApp(spoken: string, dataDir: string): AppTarget | null {
  let key = normalizeAppName(spoken);
  if (!key) return null;
  key = ALIASES[key] ?? key;

  const mine = readUserMap(dataDir)[key];
  if (mine) return { kind: 'command', target: mine.target, label: mine.label ?? spoken };
  const builtIn = BUILT_IN[key];
  if (builtIn) return { kind: 'command', ...builtIn };

  const lnk = findShortcut(key);
  return lnk ? { kind: 'file', target: lnk.file, label: lnk.label } : null;
}
