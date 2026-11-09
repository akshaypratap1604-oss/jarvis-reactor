/**
 * Agent Library tests ("smart test"):
 *  1. Quick check of EVERY app, no install: the entry file exists and compiles (python -m py_compile with the
 *     system Python), package.json parses, and which outside keys it needs.
 *  2. Live test of the apps that can run on the local AI with no extra keys (Streamlit only): install once and
 *     load the page in Streamlit's AppTest harness (library-runner.ts test()).
 * Results persist in data/agent-library-tests.json and show as badges in the Library tab.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentLibrary, LibraryApp } from './library.js';
import type { LibraryRunner, LiveTest } from './library-runner.js';

export type QuickStatus = 'ready' | 'needs-key' | 'broken' | 'skill' | 'node';
export type QuickTest = { status: QuickStatus; reason: string; at: string };
export type TestRecord = { quick?: QuickTest; live?: LiveTest };
export type TestJob = { running: boolean; phase: 'idle' | 'quick' | 'live' | 'done'; done: number; total: number; current: string | null; startedAt: string | null; endedAt: string | null };

const KEYLESS = new Set(['openai', 'ollama']);
/** Outside services an app needs (beyond the local LLM). Qdrant counts only when the app has no local mode. */
export const extraNeeds = (a: Pick<LibraryApp, 'providers' | 'local'>) => a.providers.filter((p) => !KEYLESS.has(p) && !(p === 'qdrant' && a.local));
/** Can run on the local AI alone, with a page we can test. */
export const liveCandidate = (a: LibraryApp) => a.kind === 'streamlit' && a.redirectable && extraNeeds(a).length === 0;

const COMPILE_PY = `import sys, os, json, py_compile
out = {}
tmp = os.path.dirname(sys.argv[1])
for i, f in enumerate(json.load(open(sys.argv[1], encoding="utf-8"))):
    try:
        py_compile.compile(f, doraise=True, cfile=os.path.join(tmp, str(i) + ".pyc"))
        out[f] = None
    except py_compile.PyCompileError as e:
        out[f] = str(e.msg)[-300:]
    except Exception as e:
        out[f] = repr(e)[-300:]
print(json.dumps(out))
`;

export class LibraryTests {
  private results: Record<string, TestRecord> = {};
  private job: TestJob = { running: false, phase: 'idle', done: 0, total: 0, current: null, startedAt: null, endedAt: null };
  private cancel = false;
  private closing = false;

  constructor(private readonly deps: { library: AgentLibrary; runner: LibraryRunner; file: string | null; python?: string; onEvent?: (level: 'info' | 'warn', text: string) => void }) {
    if (deps.file) {
      try {
        this.results = JSON.parse(fs.readFileSync(deps.file, 'utf8')) as Record<string, TestRecord>;
        for (const r of Object.values(this.results)) if (r.live?.reason === 'kill switch on') delete r.live;
      } catch {
        /* first run */
      }
    }
  }

  all(): Record<string, TestRecord> {
    return this.results;
  }

  status(): TestJob {
    return { ...this.job };
  }

  private save() {
    if (!this.deps.file) return;
    try {
      fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
      const tmp = `${this.deps.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.results, null, 1));
      fs.renameSync(tmp, this.deps.file);
    } catch {
      /* best effort */
    }
  }

  /** Quick check of every app (a few seconds). */
  async quickAll(): Promise<void> {
    const apps = this.deps.library.list(true).apps;
    const files = apps.flatMap((a) => (a.kind === 'node' || a.kind === 'skill' ? [] : a.entries.map((e) => path.join(a.dir, e))));
    const compiled = await this.compile(files);
    const at = new Date().toISOString();
    for (const a of apps) {
      let q: QuickTest;
      if (a.kind === 'skill') q = { status: 'skill', reason: 'Agent skill: instructions to read, not an app', at };
      else if (a.kind === 'node') {
        let okPkg = true;
        try {
          JSON.parse(fs.readFileSync(path.join(a.dir, 'package.json'), 'utf8'));
        } catch {
          okPkg = false;
        }
        q = okPkg ? { status: 'node', reason: 'Node app: package.json OK (not live-tested, needs npm install)', at } : { status: 'broken', reason: 'package.json does not parse', at };
      } else {
        const errs = a.entries.map((e) => compiled[path.join(a.dir, e)]).filter((x): x is string => Boolean(x));
        const needs = extraNeeds(a);
        if (!a.entries.length) q = { status: 'broken', reason: 'No entry file found', at };
        else if (errs.length === a.entries.length) q = { status: 'broken', reason: `Code does not compile: ${errs[0]}`, at };
        else if (needs.length) q = { status: 'needs-key', reason: `Needs: ${needs.join(', ')}`, at };
        else q = { status: 'ready', reason: a.local ? 'Has a local (Ollama) mode' : 'OpenAI-style: runs on the local AI via OPENAI_BASE_URL', at };
      }
      this.results[a.id] = { ...this.results[a.id], quick: q };
    }
    this.save();
  }

  /** py_compile with the system Python in one process; cleans its .pyc files. */
  private compile(files: string[]): Promise<Record<string, string | null>> {
    return new Promise((resolve) => {
      if (!files.length) return resolve({});
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-compile-'));
      const list = path.join(dir, 'files.json');
      const script = path.join(dir, 'compile.py');
      fs.writeFileSync(list, JSON.stringify(files));
      fs.writeFileSync(script, COMPILE_PY);
      let out = '';
      const child = spawn(this.deps.python || (process.platform === 'win32' ? 'python' : 'python3'), [script, list], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      const finish = () => {
        fs.rmSync(dir, { recursive: true, force: true });
        try {
          resolve(JSON.parse(out) as Record<string, string | null>);
        } catch {
          resolve({});
        }
      };
      child.on('error', finish);
      child.on('close', finish);
    });
  }

  /** A full live round was still going when the server stopped (resumed on start, skipping tested apps). */
  shouldResume(): boolean {
    return Boolean(this.deps.file && fs.existsSync(`${this.deps.file}.running`));
  }

  private markRunning(on: boolean) {
    if (!this.deps.file) return;
    try {
      if (on) fs.writeFileSync(`${this.deps.file}.running`, new Date().toISOString());
      else fs.rmSync(`${this.deps.file}.running`, { force: true });
    } catch {
      /* best effort */
    }
  }

  /** Quick check of all, then live tests of the candidates (sequential; installs once each). Runs in the background. */
  start(opts: { live: boolean; ids?: string[]; retest?: boolean }): TestJob {
    if (this.job.running) return this.status();
    this.cancel = false;
    const fullRound = opts.live && !opts.ids;
    if (fullRound) this.markRunning(true);
    this.job = { running: true, phase: 'quick', done: 0, total: 0, current: null, startedAt: new Date().toISOString(), endedAt: null };
    void (async () => {
      try {
        await this.quickAll();
        if (opts.live) {
          // A full round skips apps already live-tested (a server restart then continues where it stopped);
          // "ids" re-tests the named apps.
          const apps = this.deps.library
            .list()
            .apps.filter((a) => (opts.ids ? opts.ids.includes(a.id) : liveCandidate(a) && this.results[a.id]?.quick?.status === 'ready' && (opts.retest || !this.results[a.id]?.live)));
          this.job = { ...this.job, phase: 'live', total: apps.length, done: 0 };
          for (const a of apps) {
            if (this.cancel) break;
            this.job.current = a.name;
            const live = await this.deps.runner.test(a.id);
            // Kill switch / user stop: not the agent's fault, stop the round without a result.
            if (live.reason === 'kill switch on' || live.reason === 'stopped') {
              this.deps.onEvent?.('warn', `Agent library test paused: ${live.reason}`);
              this.cancel = true;
              break;
            }
            this.results[a.id] = { ...this.results[a.id], live };
            this.save();
            this.job.done++;
          }
        }
        this.deps.onEvent?.('info', `Agent library test done: ${this.summary()}`);
      } catch (err) {
        this.deps.onEvent?.('warn', `Agent library test stopped: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.job = { ...this.job, running: false, phase: 'done', current: null, endedAt: new Date().toISOString() };
        // Finished or stopped by the user: no resume. (A server stop never gets here, so it resumes.)
        if (fullRound && !this.closing) this.markRunning(false);
      }
    })();
    return this.status();
  }

  /** The user's Stop button: ends the round after the current app (no resume). */
  stop(): void {
    this.cancel = true;
  }

  /** Server shutting down: stop, but resume the round on the next start. */
  close(): void {
    this.closing = true;
    this.cancel = true;
  }

  summary(): string {
    const r = Object.values(this.results);
    const count = (f: (x: TestRecord) => boolean) => r.filter(f).length;
    return `${count((x) => x.quick?.status === 'ready')} ready, ${count((x) => x.quick?.status === 'needs-key')} need keys, ${count((x) => x.quick?.status === 'broken')} broken; live: ${count((x) => x.live?.ok === true)} passed, ${count((x) => x.live?.ok === false)} failed`;
  }
}
