/**
 * Launches Agent Library apps on this PC, one process each:
 *   streamlit / gradio / script: own venv in data/agent-envs/<id> (pip install -r requirements.txt once), then run.
 *   node: npm install in the app folder once, then npm run dev on a free port.
 * The child never gets Jarvis's own secrets: its environment is a short allow-list plus the LLM target
 * (OPENAI_BASE_URL -> OmniRoute or Ollama), so OpenAI-SDK apps talk to the local model.
 * Max 3 at a time (RAM); the kill switch stops all of them and blocks new launches.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { KillSwitch } from '../killswitch.js';
import type { AgentLibrary, LibraryApp } from './library.js';

export type RunStatus = 'installing' | 'starting' | 'running' | 'finished' | 'stopped' | 'error';
export type LlmMode = 'omniroute' | 'ollama';
export type RunState = {
  id: string;
  name: string;
  status: RunStatus;
  entry: string | null;
  port: number | null;
  url: string | null;
  llm: LlmMode;
  startedAt: string;
  endedAt: string | null;
  message: string;
};
export type LiveTest = { ok: boolean; reason: string; fixed?: string[]; at: string };

/** Runs a Streamlit page once in AppTest and prints one JARVIS_RESULT line (stack traces too, for missing packages). */
const APPTEST_PY = `import sys, os, json, traceback
script = os.path.abspath(sys.argv[1])
sys.path.insert(0, os.path.dirname(script))
os.chdir(os.path.dirname(script))
try:
    from streamlit.testing.v1 import AppTest
    at = AppTest.from_file(script, default_timeout=120)
    at.run()
    exc = []
    for e in at.exception:
        msg = str(getattr(e, "message", "") or e)
        st = getattr(e, "stack_trace", None) or []
        print("\\n".join(st)[-2000:])
        print(msg)
        exc.append(msg[:400])
    errs = [str(getattr(x, "value", x))[:200] for x in at.error]
    print("JARVIS_RESULT " + json.dumps({"ok": not exc, "exceptions": exc[:3], "errors": errs[:3]}))
except Exception as e:
    print(traceback.format_exc()[-2500:])
    print("JARVIS_RESULT " + json.dumps({"ok": False, "exceptions": [repr(e)[:400]], "errors": []}))
`;

export type LlmTarget = { mode: LlmMode; baseUrl: string; apiKey: string; model: string; available: boolean; note: string };

const IS_WIN = process.platform === 'win32';
const MAX_LOG_LINES = 400;
const BUSY: RunStatus[] = ['installing', 'starting', 'running'];
/** Environment variables a child may inherit from the server (no keys, no tokens). */
const ENV_ALLOW = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|HOME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|COMMONPROGRAMFILES|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|OS|LANG|LC_ALL|TZ|CUDA_PATH|NVM_HOME|NVM_SYMLINK)$/i;

const mask = (s: string) =>
  s
    .replace(/\b(?:sk|pk|ghp|gho|github_pat|AIza|xox[abp]|gsk|tvly)[-_A-Za-z0-9]{12,}\b/g, '[secret]')
    .replace(/(api[_-]?key["'\s:=]+)[^\s"']{8,}/gi, '$1[secret]');

/** gen: bumped on every (re)start, so a dead process or an old wait loop cannot touch a newer attempt. */
type Run = { state: RunState; child: ChildProcess | null; logs: string[]; stopping: boolean; gen: number };

const PIP_NAME = /^[A-Za-z0-9][A-Za-z0-9_.\-]*(\[[A-Za-z0-9_,\-]+\])?$/;
/** Import name -> pip name where they differ. */
const PIP_ALIASES: Record<string, string> = {
  cv2: 'opencv-python',
  PIL: 'pillow',
  sklearn: 'scikit-learn',
  yaml: 'pyyaml',
  bs4: 'beautifulsoup4',
  dotenv: 'python-dotenv',
  docx: 'python-docx',
  pptx: 'python-pptx',
  fitz: 'pymupdf',
  duckduckgo_search: 'ddgs',
  googlesearch: 'googlesearch-python',
  serpapi: 'google-search-results',
};

/** The package a crash asks for: a "pip install X" hint wins, else "No module named 'x'". Exported for tests. */
export function missingPackage(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const hint = l.match(/pip install\s+[`'"]?([A-Za-z0-9][\w.\-]*(?:\[[\w,\-]+\])?)[`'"]?/i);
    if (hint && PIP_NAME.test(hint[1]!) && !/^-/.test(hint[1]!)) return hint[1]!;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i]!.match(/No module named ['"]([\w.]+)['"]/);
    if (m) {
      const top = m[1]!.split('.')[0]!;
      const name = PIP_ALIASES[top] ?? top.replace(/_/g, '-');
      return PIP_NAME.test(name) ? name : null;
    }
  }
  return null;
}

export interface RunnerOptions {
  library: AgentLibrary;
  envsDir: string;
  killSwitch?: KillSwitch;
  python?: string;
  maxRunning?: number;
  portRange?: [number, number];
  /** OmniRoute key etc. are read from process.env at launch time (server/.env). */
  env?: NodeJS.ProcessEnv;
  onEvent?: (level: 'info' | 'warn', text: string) => void;
}

export class LibraryRunner {
  private runs = new Map<string, Run>();
  private readonly max: number;

  constructor(private readonly o: RunnerOptions) {
    this.max = o.maxRunning ?? 3;
    o.killSwitch?.onChange((s) => {
      if (s.engaged) this.stopAll();
    });
  }

  /** Where launched apps send their OpenAI-style calls. */
  llm(mode?: LlmMode): LlmTarget {
    const env = this.o.env ?? process.env;
    const omniKey = env.OMNIROUTE_API_KEY?.trim();
    const ollama = (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const ollamaModel = env.OLLAMA_MODEL || 'gemma3:4b';
    const want: LlmMode = mode ?? (omniKey ? 'omniroute' : 'ollama');
    if (want === 'omniroute') {
      return {
        mode: 'omniroute',
        baseUrl: (env.OMNIROUTE_URL || 'http://localhost:20128/v1').replace(/\/+$/, ''),
        apiKey: omniKey || '',
        model: env.OMNIROUTE_MODEL || 'ollama/llama3.2',
        available: Boolean(omniKey),
        note: omniKey ? 'OmniRoute (localhost:20128)' : 'OMNIROUTE_API_KEY is not set in server/.env',
      };
    }
    return { mode: 'ollama', baseUrl: `${ollama}/v1`, apiKey: 'ollama', model: ollamaModel, available: true, note: `Ollama direct (${ollamaModel})` };
  }

  states(): RunState[] {
    return [...this.runs.values()].map((r) => ({ ...r.state }));
  }

  state(id: string): RunState | null {
    const r = this.runs.get(id);
    return r ? { ...r.state } : null;
  }

  logs(id: string, limit = 200): string[] {
    return (this.runs.get(id)?.logs ?? []).slice(-limit);
  }

  busyCount(): number {
    return [...this.runs.values()].filter((r) => BUSY.includes(r.state.status)).length;
  }

  /** Starts install + run in the background and returns at once. */
  launch(id: string, opts: { entry?: string; llm?: LlmMode } = {}): RunState {
    if (this.o.killSwitch?.isEngaged()) throw new Error('Kill switch is on: resume Jarvis first.');
    const app = this.o.library.get(id);
    if (!app) throw new Error('Agent not found in the library.');
    if (app.kind === 'skill') throw new Error('This is an agent skill (instructions for a coding agent), not an app: open its README.');
    const cur = this.runs.get(id);
    if (cur && BUSY.includes(cur.state.status)) return { ...cur.state };
    if (this.busyCount() >= this.max) throw new Error(`Already ${this.max} agents running: stop one first (RAM).`);
    const entry = app.kind === 'node' ? null : opts.entry && app.entries.includes(opts.entry) ? opts.entry : app.entries[0] ?? null;
    if (app.kind !== 'node' && !entry) throw new Error('No Python entry file found for this agent.');
    const target = this.llm(opts.llm);
    if (!target.available) throw new Error(`${target.note}. Add it, or launch with Ollama direct.`);

    const run: Run = {
      state: { id, name: app.name, status: 'installing', entry, port: null, url: null, llm: target.mode, startedAt: new Date().toISOString(), endedAt: null, message: 'Preparing...' },
      child: null,
      logs: [],
      stopping: false,
      gen: 0,
    };
    this.runs.set(id, run);
    void this.start(app, run, target).catch((err) => this.fail(run, err instanceof Error ? err.message : String(err)));
    return { ...run.state };
  }

  stop(id: string): RunState | null {
    const r = this.runs.get(id);
    if (!r) return null;
    r.stopping = true;
    if (r.child?.pid) killTree(r.child.pid);
    if (BUSY.includes(r.state.status)) this.end(r, 'stopped', 'Stopped');
    return { ...r.state };
  }

  stopAll(): void {
    for (const id of this.runs.keys()) this.stop(id);
  }

  private line(run: Run, text: string) {
    for (const l of mask(text).split(/\r?\n/)) {
      if (!l.trim()) continue;
      run.logs.push(l.slice(0, 600));
    }
    if (run.logs.length > MAX_LOG_LINES) run.logs.splice(0, run.logs.length - MAX_LOG_LINES);
  }

  private set(run: Run, status: RunStatus, message: string) {
    run.state.status = status;
    run.state.message = message;
    this.line(run, `[jarvis] ${message}`);
  }

  private end(run: Run, status: RunStatus, message: string) {
    this.set(run, status, message);
    run.state.endedAt = new Date().toISOString();
    run.child = null;
  }

  private fail(run: Run, message: string) {
    if (run.stopping) return;
    this.end(run, 'error', message);
    this.o.onEvent?.('warn', `Agent library: ${run.state.name} failed: ${message}`);
  }

  private childEnv(target: LlmTarget, port: number | null): NodeJS.ProcessEnv {
    const base = this.o.env ?? process.env;
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(base)) if (ENV_ALLOW.test(k) && v !== undefined) env[k] = v;
    Object.assign(env, {
      OPENAI_BASE_URL: target.baseUrl,
      OPENAI_API_BASE: target.baseUrl,
      OPENAI_API_KEY: target.apiKey,
      OLLAMA_HOST: (base.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
      JARVIS_LLM_MODEL: target.model,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
      STREAMLIT_BROWSER_GATHER_USAGE_STATS: 'false',
      NEXT_TELEMETRY_DISABLED: '1',
    });
    if (port) Object.assign(env, { PORT: String(port), GRADIO_SERVER_PORT: String(port), GRADIO_SERVER_NAME: '127.0.0.1', HOSTNAME: '127.0.0.1' });
    return env;
  }

  /** Runs a setup command to the end; rejects on a non-zero exit. */
  private exec(run: Run, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, shell = false): Promise<void> {
    return new Promise((resolve, reject) => {
      if (run.stopping) return reject(new Error('Stopped'));
      this.line(run, `> ${cmd} ${args.join(' ')}`);
      const child = spawn(cmd, args, { cwd, env, windowsHide: true, shell });
      run.child = child;
      child.stdout?.on('data', (d: Buffer) => this.line(run, d.toString('utf8')));
      child.stderr?.on('data', (d: Buffer) => this.line(run, d.toString('utf8')));
      child.on('error', (e) => reject(new Error(`${cmd}: ${e.message}`)));
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(run.stopping ? 'Stopped' : `${path.basename(cmd)} exited with code ${code} (see log)`))));
    });
  }

  private async start(app: LibraryApp, run: Run, target: LlmTarget) {
    const envDir = this.envDir(app.id);
    fs.mkdirSync(envDir, { recursive: true });
    const setupEnv = this.childEnv(target, null);

    if (app.kind === 'node') {
      const stamp = path.join(envDir, '.installed');
      const want = hash(readSafe(path.join(app.dir, 'package.json')));
      if (readSafe(stamp) !== want || !fs.existsSync(path.join(app.dir, 'node_modules'))) {
        this.set(run, 'installing', 'npm install (first time, can take a few minutes)...');
        await this.exec(run, 'npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], app.dir, setupEnv, IS_WIN);
        fs.writeFileSync(stamp, want);
      }
      const pkg = JSON.parse(readSafe(path.join(app.dir, 'package.json')) || '{}') as { scripts?: Record<string, string> };
      const script = pkg.scripts?.dev ? 'dev' : pkg.scripts?.start ? 'start' : null;
      if (!script) throw new Error('package.json has no dev or start script.');
      const port = await freePort(this.o.portRange);
      return this.serve(run, 'npm', ['run', script], app.dir, this.childEnv(target, port), port, IS_WIN);
    }

    const py = await this.preparePython(app, run, setupEnv);
    const entry = run.state.entry!;
    // Example apps often miss a package in requirements.txt: install what the crash names and retry (max 4).
    const tried = new Set<string>();
    const pip = ['-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '300', '--retries', '10'];
    const retry = async (): Promise<boolean> => {
      // Only this attempt's output (after the last "[jarvis] Running / Starting" line).
      let from = 0;
      for (let i = run.logs.length - 1; i >= 0; i--) if (/^\[jarvis\] (Running|Starting)/.test(run.logs[i]!)) { from = i; break; }
      const pkg = missingPackage(run.logs.slice(from));
      if (!pkg || tried.has(pkg) || tried.size >= 4 || run.stopping) return false;
      tried.add(pkg);
      this.set(run, 'installing', `Missing package ${pkg}: installing it and trying again...`);
      await this.exec(run, py, [...pip, pkg], app.dir, setupEnv);
      await launchPy();
      return true;
    };
    const launchPy = async (): Promise<void> => {
      if (run.stopping) return;
      if (app.kind === 'script') {
        run.state.port = null;
        run.state.url = null;
        this.set(run, 'running', `Running ${entry} (output below; Open appears if it starts a server)`);
        const child = spawn(py, [entry], { cwd: app.dir, env: this.childEnv(target, null), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        return this.watch(run, child, null, retry);
      }
      const port = await freePort(this.o.portRange);
      const args =
        app.kind === 'streamlit'
          ? ['-m', 'streamlit', 'run', entry, '--server.port', String(port), '--server.address', '127.0.0.1', '--server.headless', 'true', '--browser.gatherUsageStats', 'false']
          : [entry];
      return this.serve(run, py, args, app.dir, this.childEnv(target, port), port, false, retry);
    };
    return launchPy();
  }

  /**
   * The app's venv folder. Short on purpose (name + hash): Windows stops at 260 characters, and packages such
   * as streamlit have deep folders, so "agent-envs\<long id>\Lib\site-packages\..." failed to install.
   * An older long-named venv that is already installed keeps being used.
   */
  envDir(id: string): string {
    const legacy = path.join(this.o.envsDir, id);
    if (fs.existsSync(path.join(legacy, '.installed'))) return legacy;
    const tail = id.split('--').pop()!.slice(0, 18).replace(/-+$/, '');
    return path.join(this.o.envsDir, `${tail}-${hash(id).slice(0, 6)}`);
  }

  /** One venv per app, packages installed once (stamp = hash of requirements.txt). Returns the venv's python. */
  private async preparePython(app: LibraryApp, run: Run, setupEnv: NodeJS.ProcessEnv): Promise<string> {
    const envDir = this.envDir(app.id);
    fs.mkdirSync(envDir, { recursive: true });
    const py = IS_WIN ? path.join(envDir, 'Scripts', 'python.exe') : path.join(envDir, 'bin', 'python');
    if (!fs.existsSync(py)) {
      this.set(run, 'installing', 'Creating Python environment...');
      await this.exec(run, this.o.python || (IS_WIN ? 'python' : 'python3'), ['-m', 'venv', envDir], app.dir, setupEnv);
    }
    const req = path.join(app.dir, 'requirements.txt');
    const extra = app.kind === 'streamlit' ? ['streamlit'] : app.kind === 'gradio' ? ['gradio'] : [];
    const stamp = path.join(envDir, '.installed');
    const want = hash(readSafe(req) + extra.join(','));
    if (readSafe(stamp) !== want) {
      this.set(run, 'installing', 'Installing packages (first time, can take several minutes)...');
      const pip = ['-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '300', '--retries', '10'];
      if (fs.existsSync(req)) await this.exec(run, py, [...pip, '-r', 'requirements.txt'], app.dir, setupEnv);
      if (extra.length) await this.exec(run, py, [...pip, ...extra], app.dir, setupEnv);
      fs.writeFileSync(stamp, want);
    }
    return py;
  }

  isInstalled(id: string): boolean {
    return fs.existsSync(path.join(this.envDir(id), '.installed'));
  }

  /**
   * Live test of a Streamlit agent: install its packages, then run the page once in Streamlit's own test harness
   * (AppTest: no browser, no button clicks, so no AI calls). Missing packages are installed and the test retried.
   */
  async test(id: string): Promise<LiveTest> {
    const app = this.o.library.get(id);
    if (!app) return { ok: false, reason: 'not found', at: new Date().toISOString() };
    if (app.kind !== 'streamlit') return { ok: false, reason: `live test only for Streamlit apps (this is ${app.kind})`, at: new Date().toISOString() };
    if (this.o.killSwitch?.isEngaged()) return { ok: false, reason: 'kill switch on', at: new Date().toISOString() };
    const cur = this.runs.get(id);
    if (cur && BUSY.includes(cur.state.status)) return { ok: false, reason: 'already running', at: new Date().toISOString() };
    const target = this.llm('ollama');
    const run: Run = {
      state: { id, name: app.name, status: 'installing', entry: app.entries[0] ?? null, port: null, url: null, llm: 'ollama', startedAt: new Date().toISOString(), endedAt: null, message: 'Testing: preparing...' },
      child: null,
      logs: [],
      stopping: false,
      gen: 0,
    };
    this.runs.set(id, run);
    const done = (ok: boolean, reason: string, fixed: string[] = []): LiveTest => {
      this.end(run, ok ? 'finished' : 'error', `Test ${ok ? 'passed' : 'failed'}: ${reason}`);
      return { ok, reason, fixed, at: new Date().toISOString() };
    };
    try {
      const setupEnv = this.childEnv(target, null);
      const py = await this.preparePython(app, run, setupEnv);
      const harness = path.join(this.envDir(id), '_jarvis_apptest.py');
      fs.writeFileSync(harness, APPTEST_PY);
      const fixed: string[] = [];
      const pip = ['-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '300', '--retries', '10'];
      for (let attempt = 0; attempt < 5; attempt++) {
        if (run.stopping) return done(false, 'stopped', fixed);
        this.set(run, 'running', `Testing ${run.state.entry}...`);
        const out = await this.capture(run, py, [harness, path.join(app.dir, run.state.entry!)], app.dir, this.childEnv(target, null), 150_000);
        const m = out.match(/JARVIS_RESULT (\{.*\})/);
        const res = m ? (JSON.parse(m[1]!) as { ok: boolean; exceptions: string[]; errors: string[] }) : null;
        if (res?.ok) return done(true, res.errors.length ? `page loads (shows: ${res.errors[0]!.slice(0, 120)})` : 'page loads without errors', fixed);
        const pkg = missingPackage(out.split(/\r?\n/));
        if (pkg && !fixed.includes(pkg)) {
          fixed.push(pkg);
          this.set(run, 'installing', `Missing package ${pkg}: installing...`);
          await this.exec(run, py, [...pip, pkg], app.dir, setupEnv);
          continue;
        }
        const why = res?.exceptions[0] ?? (out.trim().split(/\r?\n/).slice(-3).join(' ') || 'no output');
        return done(false, why.replace(/\s+/g, ' ').slice(0, 300), fixed);
      }
      return done(false, 'too many missing packages', fixed);
    } catch (err) {
      // The pip / venv line that explains it ("ERROR: No matching distribution found for X") beats "exited with code 1".
      const why = [...run.logs].reverse().find((l) => /^ERROR:|error:|No matching distribution|Could not|requires a different Python/i.test(l) && !l.startsWith('[jarvis]'));
      return done(false, `${err instanceof Error ? err.message : String(err)}${why ? `: ${why.trim().slice(0, 220)}` : ''}`);
    }
  }

  /** Runs a command, returns stdout+stderr (also logged). Killed after timeoutMs. */
  private capture(run: Run, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
    return new Promise((resolve) => {
      let out = '';
      const child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      run.child = child;
      const add = (d: Buffer) => {
        const s = d.toString('utf8');
        out += s;
        this.line(run, s);
      };
      child.stdout?.on('data', add);
      child.stderr?.on('data', add);
      const timer = setTimeout(() => {
        if (child.pid) killTree(child.pid);
        out += '\nJARVIS_TIMEOUT';
      }, timeoutMs);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve(`${out}\n${e.message}`);
      });
      child.on('close', () => {
        clearTimeout(timer);
        run.child = null;
        resolve(out);
      });
    });
  }

  /** Starts a web app and waits until its port answers. */
  private async serve(run: Run, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, port: number, shell: boolean, retry?: () => Promise<boolean>) {
    if (run.stopping) return;
    const gen = ++run.gen;
    this.set(run, 'starting', `Starting on port ${port}...`);
    this.line(run, `> ${cmd} ${args.join(' ')}`);
    const child = spawn(cmd, args, { cwd, env, windowsHide: true, shell, stdio: ['ignore', 'pipe', 'pipe'] });
    run.state.port = port;
    this.watch(run, child, port, retry);
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      if (run.stopping || run.gen !== gen || run.state.status !== 'starting') return;
      if (await answers(port)) {
        run.state.url = `http://localhost:${port}`;
        this.set(run, 'running', `Running at http://localhost:${port}`);
        this.o.onEvent?.('info', `Agent library: ${run.state.name} running on port ${port}`);
        return;
      }
      await sleep(1000);
    }
    this.stop(run.state.id);
    this.end(run, 'error', 'Did not start within 4 minutes (see log).');
  }

  private watch(run: Run, child: ChildProcess, port: number | null, retry?: () => Promise<boolean>) {
    run.child = child;
    const gen = run.gen;
    const out = (d: Buffer) => {
      const text = d.toString('utf8');
      this.line(run, text);
      // A script that starts its own server (FastAPI / AgentOS on :7777): show Open for it.
      if (port === null && !run.state.url) {
        const m = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/);
        if (m) {
          run.state.port = Number(m[1]);
          run.state.url = `http://localhost:${m[1]}${/uvicorn|fastapi|agentos/i.test(text) ? '/docs' : ''}`;
          this.set(run, 'running', `Server running at ${run.state.url}`);
        }
      }
    };
    child.stdout?.on('data', out);
    child.stderr?.on('data', out);
    child.on('error', (e) => this.fail(run, e.message));
    child.on('close', (code) => {
      if (run.stopping || run.gen !== gen || !BUSY.includes(run.state.status)) return;
      if (code === 0 && port === null) return this.end(run, 'finished', 'Finished');
      run.gen++;
      const failed = () => this.fail(run, `Exited with code ${code} (see log)`);
      if (!retry) return failed();
      retry()
        .then((handled) => (handled ? undefined : failed()))
        .catch((e: unknown) => this.fail(run, e instanceof Error ? e.message : String(e)));
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex');

function readSafe(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function killTree(pid: number) {
  try {
    if (IS_WIN) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid);
    } catch {
      /* already gone */
    }
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

async function freePort(range: [number, number] = [8601, 8699]): Promise<number> {
  for (let p = range[0]; p <= range[1]; p++) if (await portFree(p)) return p;
  throw new Error('No free port between 8601 and 8699.');
}

/** Next.js may listen on ::1 only, Streamlit on 127.0.0.1: either counts. */
async function answers(port: number): Promise<boolean> {
  return (await answersOn(port, '127.0.0.1')) || answersOn(port, '::1');
}

function answersOn(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    s.setTimeout(800);
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('timeout', () => (s.destroy(), resolve(false)));
    s.once('error', () => resolve(false));
  });
}
