/**
 * Agent Library: a catalogue of the example agent apps in AGENT_LIBRARY_DIR (default D:\old\AGENTS, the
 * awesome-llm-apps repo). Each app is a folder with requirements.txt / package.json / SKILL.md. The scan reads
 * only text (README, source) to describe the app: name, category, how it runs, which keys and models it uses.
 * Nothing is executed here; launching is library-runner.ts.
 */
import fs from 'node:fs';
import path from 'node:path';

export type LibraryKind = 'streamlit' | 'gradio' | 'script' | 'node' | 'skill';
export type LibraryApp = {
  id: string;
  name: string;
  category: string;
  categoryLabel: string;
  description: string;
  kind: LibraryKind;
  /** Absolute app folder. */
  dir: string;
  /** Relative to the library root (shown in the UI). */
  rel: string;
  /** Python entry files (relative to dir), best first. Empty for node / skill. */
  entries: string[];
  /** Providers the code mentions: openai, gemini, anthropic, groq, ollama, ... */
  providers: string[];
  /** Environment variables the code reads (API keys etc.). */
  envVars: string[];
  /** OpenAI-style model names hard-coded in the source (gpt-4o, o3-mini ...). */
  models: string[];
  /** Has a local (Ollama) version or reads Ollama itself. */
  local: boolean;
  /** Can be pointed at OmniRoute / Ollama through OPENAI_BASE_URL (uses the OpenAI SDK). */
  redirectable: boolean;
  readme: string | null;
  hasRequirements: boolean;
};

export const CATEGORY_LABELS: Record<string, string> = {
  starter_ai_agents: 'Starter agents',
  advanced_ai_agents: 'Advanced agents',
  voice_ai_agents: 'Voice agents',
  mcp_ai_agents: 'MCP agents',
  always_on_agents: 'Always-on agents',
  generative_ui_agents: 'Generative UI',
  agent_skills: 'Agent skills',
  rag_tutorials: 'RAG',
  advanced_llm_apps: 'LLM apps',
  ai_agent_framework_crash_course: 'Framework course',
};

const SKIP_DIRS = new Set(['node_modules', '.git', '.github', '.next', '__pycache__', '.venv', 'venv', 'env', 'dist', 'build', '.pytest_cache', 'docs', '.idea', '.vscode', 'tests', 'test']);
const MARKERS = ['requirements.txt', 'package.json', 'SKILL.md', 'pyproject.toml'];
const MAX_SOURCE_BYTES = 400_000;

const PROVIDER_PATTERNS: [string, RegExp][] = [
  ['openai', /\bopenai\b|OPENAI_API_KEY|OpenAIChat|ChatOpenAI/i],
  ['gemini', /google\.genai|google\.generativeai|GOOGLE_API_KEY|GEMINI_API_KEY|\bGemini\(/i],
  ['anthropic', /anthropic|ANTHROPIC_API_KEY|\bClaude\(/i],
  ['groq', /\bgroq\b|GROQ_API_KEY/i],
  ['ollama', /\bollama\b/i],
  ['xai', /\bxai\b|XAI_API_KEY|\bGrok\b/i],
  ['deepseek', /deepseek/i],
  ['mistral', /mistral/i],
  ['cohere', /cohere/i],
  ['perplexity', /perplexity/i],
  ['elevenlabs', /elevenlabs/i],
  ['firecrawl', /firecrawl/i],
  ['tavily', /tavily/i],
  ['serpapi', /serpapi|SERP_API/i],
  ['exa', /\bexa_py\b|EXA_API_KEY|\bExa\(/i],
  ['composio', /composio/i],
  ['e2b', /\be2b\b/i],
  ['qdrant', /qdrant/i],
];

export const slugId = (rel: string) =>
  rel
    .toLowerCase()
    .replace(/[\\/]+/g, '--')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{3,}/g, '--')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);

const titleize = (s: string) =>
  s
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(ai|llm|rag|mcp|gpt|ui|api|r1|hn|aqi|gtm|xai)\b/gi, (m) => m.toUpperCase())
    .replace(/\b[a-z]/g, (m) => m.toUpperCase());

const cleanMd = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`#>]/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200B}-\u{200D}\u{2060}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

function readText(file: string, max = MAX_SOURCE_BYTES): string {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return '';
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function listDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Source files of one app (depth <= 3, no vendored folders). */
function sourceFiles(dir: string, exts: string[], depth = 0, out: string[] = []): string[] {
  if (depth > 3 || out.length > 200) return out;
  for (const e of listDir(dir)) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) sourceFiles(full, exts, depth + 1, out);
    } else if (exts.includes(path.extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

function parseReadme(text: string): { title: string | null; description: string } {
  let title: string | null = null;
  let description = '';
  let inCode = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode || !line) continue;
    if (/^#{1,3}\s/.test(line)) {
      if (!title) title = cleanMd(line) || null;
      continue;
    }
    if (/^(!\[|<img|<p|<\/p|<a |\[!\[|---|\||-\s*\[)/i.test(line)) continue;
    const c = cleanMd(line);
    if (c.length < 25 || /click here|step-by-step tutorial|follow our|star this repo|^(features|setup|installation)\b/i.test(c)) continue;
    description = c;
    break;
  }
  return { title, description: description.length > 240 ? `${description.slice(0, 237).trimEnd()}...` : description };
}

function analyse(dir: string, root: string): LibraryApp | null {
  const names = new Set(listDir(dir).map((e) => e.name));
  const rel = path.relative(root, dir);
  const category = rel.split(/[\\/]/)[0] ?? 'other';
  const readmeName = [...names].find((n) => /^readme\.md$/i.test(n)) ?? null;
  const readmePath = readmeName ? path.join(dir, readmeName) : null;
  const { title, description } = parseReadme(readmePath ? readText(readmePath) : '');
  const isNode = names.has('package.json');
  const isSkill = names.has('SKILL.md') && !names.has('requirements.txt') && !isNode;

  const py = isNode ? [] : sourceFiles(dir, ['.py']);
  const sources = isNode ? sourceFiles(dir, ['.ts', '.tsx', '.js', '.mjs']).filter((f) => !/\.d\.ts$|next\.config|tailwind|postcss/.test(f)) : py;
  const texts = new Map(sources.map((f) => [f, readText(f)]));
  const all = [...texts.values()].join('\n') + (isNode ? readText(path.join(dir, 'package.json')) : readText(path.join(dir, 'requirements.txt')));

  let kind: LibraryKind = isNode ? 'node' : isSkill ? 'skill' : 'script';
  const streamlit = py.filter((f) => /^\s*(import streamlit|from streamlit)/m.test(texts.get(f) ?? ''));
  const gradio = py.filter((f) => /^\s*(import gradio|from gradio)/m.test(texts.get(f) ?? ''));
  let entries: string[] = [];
  if (!isNode && !isSkill) {
    if (streamlit.length) {
      kind = 'streamlit';
      entries = streamlit;
    } else if (gradio.length) {
      kind = 'gradio';
      entries = gradio;
    } else {
      entries = py.filter((f) => /if\s+__name__\s*==\s*['"]__main__['"]/.test(texts.get(f) ?? ''));
      if (!entries.length) entries = py.filter((f) => /^(main|app|agent|run)\.py$/i.test(path.basename(f)));
      if (!entries.length && py.length === 1) entries = py;
    }
    // Best first: a local / Ollama version, then shallow files, then app.py / main.py.
    const score = (f: string) =>
      (/local|ollama/i.test(path.basename(f)) || /\bollama\b/i.test(texts.get(f) ?? '') ? -100 : 0) +
      path.relative(dir, f).split(/[\\/]/).length * 10 +
      (/^(app|main|streamlit_app)\.py$/i.test(path.basename(f)) ? -5 : 0) +
      (/test|eval|benchmark|setup/i.test(path.basename(f)) ? 50 : 0);
    entries = entries.sort((a, b) => score(a) - score(b)).map((f) => path.relative(dir, f).replace(/\\/g, '/'));
  }

  const providers = PROVIDER_PATTERNS.filter(([, re]) => re.test(all)).map(([n]) => n);
  const envVars = [...new Set([...all.matchAll(/(?:getenv\(\s*|environ(?:\.get)?\(\s*|environ\[\s*|process\.env\.|process\.env\[\s*)['"]?([A-Z][A-Z0-9_]{2,})/g)].map((m) => m[1]!))]
    .filter((v) => !/^(PATH|HOME|PORT|HOST|NODE_ENV|DEBUG|LOG_LEVEL)$/.test(v))
    .sort();
  const models = [...new Set([...all.matchAll(/['"]((?:gpt-[\w.-]+)|(?:o[1-4](?:-mini|-pro)?(?:-[\d-]+)?)|(?:chatgpt-[\w.-]+))['"]/g)].map((m) => m[1]!))].slice(0, 8);
  const local = providers.includes('ollama');
  const redirectable = providers.includes('openai') || local;
  if (!isNode && !isSkill && !entries.length && !names.has('requirements.txt')) return null;

  // "Backend" / "Frontend" / "Npm Start" readmes: name the app after its parent folder.
  const part = path.basename(dir);
  const generic = !title || title.length > 70 || /^(backend|frontend|client|server|web|npm start|app|readme)$/i.test(title);
  const name = generic && /^(backend|frontend|client|server|web|app)$/i.test(part) ? `${titleize(path.basename(path.dirname(dir)))} (${titleize(part)})` : titleize(generic ? part : title!);

  return {
    id: slugId(rel),
    name,
    category,
    categoryLabel: CATEGORY_LABELS[category] ?? titleize(category),
    description,
    kind,
    dir,
    rel: rel.replace(/\\/g, '/'),
    entries,
    providers,
    envVars,
    models,
    local,
    redirectable,
    readme: readmePath,
    hasRequirements: names.has('requirements.txt'),
  };
}

/** Walks the library: a folder with a marker file is one app (its sub-folders are not scanned for more apps). */
export function scanLibrary(root: string): LibraryApp[] {
  const apps: LibraryApp[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number) => {
    if (depth > 6) return;
    const entries = listDir(dir);
    if (depth > 0 && entries.some((e) => e.isFile() && MARKERS.includes(e.name))) {
      const app = analyse(dir, root);
      if (app && !seen.has(app.id)) {
        seen.add(app.id);
        apps.push(app);
      }
      return;
    }
    for (const e of entries) if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1);
  };
  // The folder may hold the repo itself or the repo as a sub-folder (D:\old\AGENTS\awesome-llm-apps-main).
  const top = listDir(root).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  const repoRoots = top.some((e) => CATEGORY_LABELS[e.name]) ? [root] : top.map((e) => path.join(root, e.name));
  for (const r of repoRoots) {
    const before = apps.length;
    const walkFrom = (d: string) => walk(d, 0);
    walkFrom(r);
    // Ids and categories are relative to the repo root, not to AGENT_LIBRARY_DIR.
    if (r !== root) for (let i = before; i < apps.length; i++) Object.assign(apps[i]!, fixRoot(apps[i]!, r));
  }
  return apps.sort((a, b) => a.categoryLabel.localeCompare(b.categoryLabel) || a.name.localeCompare(b.name));
}

function fixRoot(app: LibraryApp, repoRoot: string): Partial<LibraryApp> {
  const rel = path.relative(repoRoot, app.dir);
  const category = rel.split(/[\\/]/)[0] ?? 'other';
  return { rel: rel.replace(/\\/g, '/'), id: slugId(rel), category, categoryLabel: CATEGORY_LABELS[category] ?? titleize(category) };
}

export class AgentLibrary {
  private apps: LibraryApp[] | null = null;
  private scannedAt: string | null = null;

  constructor(readonly root: string) {}

  exists(): boolean {
    try {
      return fs.statSync(this.root).isDirectory();
    } catch {
      return false;
    }
  }

  list(refresh = false): { root: string; found: boolean; scannedAt: string | null; apps: LibraryApp[] } {
    if (!this.exists()) return { root: this.root, found: false, scannedAt: null, apps: [] };
    if (!this.apps || refresh) {
      this.apps = scanLibrary(this.root);
      this.scannedAt = new Date().toISOString();
    }
    return { root: this.root, found: true, scannedAt: this.scannedAt, apps: this.apps };
  }

  get(id: string): LibraryApp | null {
    return this.list().apps.find((a) => a.id === id) ?? null;
  }

  readme(id: string): string | null {
    const app = this.get(id);
    if (!app) return null;
    const file = app.readme ?? (app.kind === 'skill' ? path.join(app.dir, 'SKILL.md') : null);
    return file ? readText(file, 300_000) || null : null;
  }
}
