import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ExternalLink, FileText, FlaskConical, Play, RefreshCw, Search, Square, Wand2, X } from 'lucide-react';

/**
 * Agent Library: ~180 example agent apps from AGENT_LIBRARY_DIR (D:\old\AGENTS). Launch installs the app once
 * (own Python venv / npm install) and runs it on a free port with OPENAI_BASE_URL -> OmniRoute or Ollama.
 */
type Kind = 'streamlit' | 'gradio' | 'script' | 'node' | 'skill';
type LlmMode = 'omniroute' | 'ollama';
type LibApp = {
  id: string;
  name: string;
  category: string;
  categoryLabel: string;
  description: string;
  kind: Kind;
  rel: string;
  entries: string[];
  providers: string[];
  envVars: string[];
  models: string[];
  local: boolean;
  redirectable: boolean;
  hasReadme: boolean;
  installed?: boolean;
};
type QuickTest = { status: 'ready' | 'needs-key' | 'broken' | 'skill' | 'node'; reason: string };
type LiveTest = { ok: boolean; reason: string; fixed?: string[] };
type TestRecord = { quick?: QuickTest; live?: LiveTest };
type TestJob = { running: boolean; phase: string; done: number; total: number; current: string | null };
type RunStatus = 'installing' | 'starting' | 'running' | 'finished' | 'stopped' | 'error';
type RunState = { id: string; name: string; status: RunStatus; entry: string | null; port: number | null; url: string | null; llm: LlmMode; startedAt: string; endedAt: string | null; message: string };
type LlmInfo = { default: LlmMode; omniroute: { available: boolean; note: string }; ollama: { available: boolean; note: string } };
type LibResponse = { root: string; found: boolean; scannedAt: string | null; apps: LibApp[]; runs: RunState[]; llm: LlmInfo; tests: Record<string, TestRecord>; testJob: TestJob | null };

/** One badge per card: the live test wins, else the quick check. */
function TestBadge({ t }: { t?: TestRecord }) {
  if (t?.live) {
    return (
      <span className={`lib-tag ${t.live.ok ? 'is-ok' : 'is-bad'}`} title={`${t.live.reason}${t.live.fixed?.length ? ` · auto-installed: ${t.live.fixed.join(', ')}` : ''}`}>
        {t.live.ok ? '✓ Tested' : '✕ Test failed'}
      </span>
    );
  }
  const q = t?.quick;
  if (!q) return null;
  const text = { ready: 'Code OK', 'needs-key': 'Needs key', broken: '✕ Broken', skill: 'Skill', node: 'Node app' }[q.status];
  return (
    <span className={`lib-tag ${q.status === 'broken' ? 'is-bad' : q.status === 'needs-key' ? 'is-key' : ''}`} title={q.reason}>
      {text}
    </span>
  );
}

const KIND_TEXT: Record<Kind, string> = { streamlit: 'Web app', gradio: 'Web app', node: 'Web app (Node)', script: 'Script', skill: 'Skill' };
const BUSY: RunStatus[] = ['installing', 'starting', 'running'];
const KEYLESS = new Set(['openai', 'ollama']);

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  const body = (await r.json().catch(() => ({}))) as T & { error?: { message?: string }; message?: string };
  if (!r.ok) throw new Error(body.error?.message ?? body.message ?? `HTTP ${r.status}`);
  return body;
}

/** Keys the app needs beyond the local LLM (Gemini, Firecrawl ...): shown as a warning, not blocked. */
const extraNeeds = (a: LibApp) => a.providers.filter((p) => !KEYLESS.has(p) && !(p === 'qdrant' && a.local));

function LogWindow({ app, onClose }: { app: { id: string; name: string }; onClose: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [state, setState] = useState<RunState | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api<{ state: RunState | null; lines: string[] }>(`/api/agents/library/${app.id}/logs?limit=400`)
        .then((r) => alive && (setLines(r.lines), setState(r.state)))
        .catch(() => {});
    void load();
    const t = window.setInterval(load, 1500);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [app.id]);
  useEffect(() => endRef.current?.scrollIntoView({ block: 'end' }), [lines.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="ag-layer" role="presentation" onClick={onClose}>
      <section className="ag-win lib-win" role="dialog" aria-modal="true" aria-label={`${app.name} log`} onClick={(e) => e.stopPropagation()}>
        <header className="ag-win__head">
          <div>
            <h2>{app.name}: log</h2>
            <p>{state ? `${state.status} · ${state.message}` : 'Not started yet'}</p>
          </div>
          <button type="button" className="ag-icon" onClick={onClose} aria-label="Close" autoFocus>
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className="lib-log" aria-live="polite">
          {lines.length ? lines.map((l, i) => <div key={i}>{l}</div>) : <div className="ag-empty">No output yet.</div>}
          <div ref={endRef} />
        </div>
      </section>
    </div>
  );
}

function ReadmeWindow({ app, onClose }: { app: LibApp; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<{ text: string }>(`/api/agents/library/${app.id}/readme`)
      .then((r) => setText(r.text))
      .catch((e: Error) => setErr(e.message));
  }, [app.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="ag-layer" role="presentation" onClick={onClose}>
      <section className="ag-win lib-win" role="dialog" aria-modal="true" aria-label={`${app.name} README`} onClick={(e) => e.stopPropagation()}>
        <header className="ag-win__head">
          <div>
            <h2>{app.name}</h2>
            <p>{app.rel}</p>
          </div>
          <button type="button" className="ag-icon" onClick={onClose} aria-label="Close" autoFocus>
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <pre className="lib-readme">{err ? `Could not load: ${err}` : text ?? 'Loading...'}</pre>
      </section>
    </div>
  );
}

function LibCard({ app, run, llm, test, onLaunch, onStop, onLog, onReadme }: { app: LibApp; run?: RunState; llm: LlmMode; test?: TestRecord; onLaunch: (entry: string | undefined) => void; onStop: () => void; onLog: () => void; onReadme: () => void }) {
  const [entry, setEntry] = useState(app.entries[0]);
  const busy = run && BUSY.includes(run.status);
  const needs = extraNeeds(app);
  const status = run ? run.status : 'idle';
  return (
    <article className={`lib-card is-${status}`}>
      <header className="lib-card__head">
        <strong title={app.rel}>{app.name}</strong>
        <span className={`lib-kind is-${app.kind}`}>{KIND_TEXT[app.kind]}</span>
      </header>
      <p className="lib-card__desc">{app.description || app.rel}</p>
      <div className="lib-tags">
        <TestBadge t={test} />
        {app.installed ? <span className="lib-tag" title="Packages pehle se install hain: turant khulega">Installed</span> : null}
        {app.local ? <span className="lib-tag is-local">Local model</span> : app.redirectable ? <span className="lib-tag is-ok">Works via {llm === 'omniroute' ? 'OmniRoute' : 'Ollama'}</span> : null}
        {needs.slice(0, 4).map((p) => (
          <span key={p} className="lib-tag is-key" title={`Needs a ${p} key or account`}>
            {p}
          </span>
        ))}
        {app.models.length ? (
          <span className="lib-tag" title={`Hard-coded model names: ${app.models.join(', ')}`}>
            {app.models[0]}
            {app.models.length > 1 ? ` +${app.models.length - 1}` : ''}
          </span>
        ) : null}
      </div>
      {app.entries.length > 1 ? (
        <select className="lib-entry" value={entry} onChange={(e) => setEntry(e.target.value)} aria-label="Which file to run" disabled={busy}>
          {app.entries.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      ) : null}
      {run ? (
        <p className={`lib-status is-${run.status}`} role="status">
          {run.status === 'installing' || run.status === 'starting' ? <RefreshCw size={12} className="ag-spin" aria-hidden="true" /> : null} {run.message}
        </p>
      ) : null}
      <footer className="lib-card__foot">
        {app.kind === 'skill' ? null : busy ? (
          <button type="button" className="ag-btn ag-btn--deny" onClick={onStop}>
            <Square size={13} aria-hidden="true" /> Stop
          </button>
        ) : (
          <button type="button" className="ag-btn ag-btn--primary" onClick={() => onLaunch(entry)}>
            <Play size={13} aria-hidden="true" /> Launch
          </button>
        )}
        {run?.status === 'running' && run.url ? (
          <a className="ag-btn ag-btn--allow" href={run.url} target="_blank" rel="noreferrer">
            <ExternalLink size={13} aria-hidden="true" /> Open
          </a>
        ) : null}
        {run ? (
          <button type="button" className="ag-btn ag-btn--ghost" onClick={onLog}>
            <FileText size={13} aria-hidden="true" /> Log
          </button>
        ) : null}
        {app.hasReadme ? (
          <button type="button" className="ag-btn ag-btn--ghost" onClick={onReadme}>
            <BookOpen size={13} aria-hidden="true" /> {app.kind === 'skill' ? 'Read skill' : 'README'}
          </button>
        ) : null}
      </footer>
    </article>
  );
}

export default function LibraryPanel({ query }: { query: string }) {
  const [data, setData] = useState<LibResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState('all');
  const [filter, setFilter] = useState<'all' | 'local' | 'nokeys' | 'running' | 'tested' | 'failed'>('all');
  const [tests, setTests] = useState<Record<string, TestRecord>>({});
  const [job, setJob] = useState<TestJob | null>(null);
  const [llm, setLlm] = useState<LlmMode | null>(null);
  const [logFor, setLogFor] = useState<{ id: string; name: string } | null>(null);
  const [readmeFor, setReadmeFor] = useState<LibApp | null>(null);
  const [runs, setRuns] = useState<RunState[]>([]);

  const load = useCallback((refresh = false) => {
    setLoading(true);
    api<LibResponse>(`/api/agents/library${refresh ? '?refresh=1' : ''}`)
      .then((r) => {
        setData(r);
        setRuns(r.runs);
        setTests(r.tests ?? {});
        setJob(r.testJob);
        setLlm((cur) => cur ?? r.llm.default);
        setError(null);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => load(), [load]);

  // Run states while anything is busy (install / start / running).
  const anyBusy = runs.some((r) => BUSY.includes(r.status)) || Boolean(job?.running);
  useEffect(() => {
    const t = window.setInterval(() => {
      api<{ runs: RunState[] }>('/api/agents/library/runs').then((r) => setRuns(r.runs)).catch(() => {});
      api<{ tests: Record<string, TestRecord>; job: TestJob | null }>('/api/agents/library/tests')
        .then((r) => (setTests(r.tests), setJob(r.job)))
        .catch(() => {});
    }, anyBusy ? 3000 : 10000);
    return () => window.clearInterval(t);
  }, [anyBusy]);
  const runTests = () =>
    api<{ job: TestJob }>('/api/agents/library/tests/run', { method: 'POST', body: JSON.stringify({ live: true }) })
      .then((r) => (setJob(r.job), setNotice('Smart test shuru: pehle sab ka quick check, phir bina-key wale agents ek-ek karke install + test (kai ghante lag sakte hain).')))
      .catch((e: Error) => setNotice(e.message));
  const stopTests = () => api<{ job: TestJob }>('/api/agents/library/tests/stop', { method: 'POST', body: '{}' }).then((r) => setJob(r.job)).catch(() => {});

  const runById = useMemo(() => new Map(runs.map((r) => [r.id, r])), [runs]);
  const categories = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const a of data?.apps ?? []) m.set(a.category, { label: a.categoryLabel, n: (m.get(a.category)?.n ?? 0) + 1 });
    return [...m.entries()];
  }, [data]);
  const shown = useMemo(
    () =>
      (data?.apps ?? []).filter(
        (a) =>
          (category === 'all' || a.category === category) &&
          (filter === 'all' ||
            (filter === 'local' && a.local) ||
            (filter === 'nokeys' && a.redirectable && !extraNeeds(a).length && a.kind !== 'skill') ||
            (filter === 'running' && runById.has(a.id)) ||
            (filter === 'tested' && tests[a.id]?.live?.ok === true) ||
            (filter === 'failed' && (tests[a.id]?.live?.ok === false || tests[a.id]?.quick?.status === 'broken'))) &&
          (!query || `${a.name} ${a.description} ${a.rel} ${a.providers.join(' ')}`.toLowerCase().includes(query)),
      ),
    [data, category, filter, query, runById, tests],
  );
  const testCounts = useMemo(() => {
    const v = Object.values(tests);
    return { ok: v.filter((t) => t.live?.ok === true).length, bad: v.filter((t) => t.live?.ok === false).length, ready: v.filter((t) => t.quick?.status === 'ready').length, key: v.filter((t) => t.quick?.status === 'needs-key').length };
  }, [tests]);

  const mode = llm ?? data?.llm.default ?? 'ollama';
  const launch = (app: LibApp, entry?: string) => {
    setNotice(null);
    api<RunState>(`/api/agents/library/${app.id}/launch`, { method: 'POST', body: JSON.stringify({ entry, llm: mode }) })
      .then((s) => setRuns((rs) => [...rs.filter((r) => r.id !== s.id), s]))
      .catch((e: Error) => setNotice(`${app.name}: ${e.message}`));
  };
  const stop = (id: string) =>
    api<RunState>(`/api/agents/library/${id}/stop`, { method: 'POST', body: '{}' })
      .then((s) => setRuns((rs) => [...rs.filter((r) => r.id !== s.id), s]))
      .catch((e: Error) => setNotice(e.message));
  const makeAliases = () => {
    const models = [...new Set((data?.apps ?? []).flatMap((a) => a.models))].filter((m) => /^gpt-|^o\d/.test(m)).slice(0, 20);
    if (!models.length) return;
    api<{ source: string; results: { model: string; ok: boolean }[] }>('/api/agents/library/aliases', { method: 'POST', body: JSON.stringify({ models }) })
      .then((r) => setNotice(`Ollama aliases -> ${r.source}: ${r.results.filter((x) => x.ok).length}/${r.results.length} made (${r.results.map((x) => x.model).join(', ')})`))
      .catch((e: Error) => setNotice(e.message));
  };

  if (error) return <p className="ag-empty">Agent library load nahi hui: {error}</p>;
  if (!data) return <p className="ag-empty">Library scan ho rahi hai...</p>;
  if (!data.found)
    return (
      <p className="ag-empty">
        Folder nahi mila: {data.root}. server/.env mein AGENT_LIBRARY_DIR=&lt;folder&gt; likho aur server restart karo.
      </p>
    );

  const running = runs.filter((r) => BUSY.includes(r.status));
  return (
    <section className="lib" aria-label="Agent library">
      <div className="lib-bar">
        <div className="lib-chips" role="tablist" aria-label="Category">
          <button type="button" role="tab" aria-selected={category === 'all'} className={category === 'all' ? 'is-on' : ''} onClick={() => setCategory('all')}>
            All {data.apps.length}
          </button>
          {categories.map(([id, c]) => (
            <button key={id} type="button" role="tab" aria-selected={category === id} className={category === id ? 'is-on' : ''} onClick={() => setCategory(id)}>
              {c.label} {c.n}
            </button>
          ))}
        </div>
        <div className="lib-ctrls">
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter">
            <option value="all">All agents</option>
            <option value="nokeys">No extra keys needed</option>
            <option value="local">Has local (Ollama) version</option>
            <option value="running">Launched</option>
            <option value="tested">✓ Test passed</option>
            <option value="failed">✕ Test failed / broken</option>
          </select>
          {job?.running ? (
            <button type="button" className="ag-btn ag-btn--deny" onClick={() => void stopTests()} title="Abhi wala test poora hoga, phir rukega">
              <Square size={13} aria-hidden="true" /> Stop test {job.done}/{job.total}
            </button>
          ) : (
            <button type="button" className="ag-btn ag-btn--ghost" onClick={() => void runTests()} title="Sab ka quick check + bina-key wale agents ka install + live test">
              <FlaskConical size={13} aria-hidden="true" /> Smart test
            </button>
          )}
          <select value={mode} onChange={(e) => setLlm(e.target.value as LlmMode)} aria-label="Model for launched agents" title="Where launched agents send OpenAI calls">
            <option value="omniroute" disabled={!data.llm.omniroute.available}>
              LLM: OmniRoute{data.llm.omniroute.available ? '' : ' (key not set)'}
            </option>
            <option value="ollama">LLM: Ollama direct</option>
          </select>
          <button type="button" className="ag-btn ag-btn--ghost" onClick={makeAliases} title="Makes gpt-4o, gpt-4o-mini ... names point to your local Ollama model (for Ollama direct)">
            <Wand2 size={13} aria-hidden="true" /> GPT names -&gt; local
          </button>
          <button type="button" className="ag-btn ag-btn--ghost" onClick={() => load(true)} disabled={loading}>
            <RefreshCw size={13} aria-hidden="true" className={loading ? 'ag-spin' : ''} /> Rescan
          </button>
        </div>
      </div>
      <p className="lib-note">
        <Search size={12} aria-hidden="true" /> {shown.length} shown · {running.length}/3 running · {mode === 'omniroute' ? data.llm.omniroute.note : data.llm.ollama.note}. Pehli baar Launch par packages install
        honge (kuch minute). Gemini / Firecrawl jaisi keys wale agents app ke andar key maangenge.
      </p>
      {Object.keys(tests).length ? (
        <p className="lib-note" role="status">
          Test: {testCounts.ready} code OK (local AI pe chal sakte) · {testCounts.key} ko key chahiye · live: {testCounts.ok} ✓ passed, {testCounts.bad} ✕ failed
          {job?.running ? ` · abhi test ho raha hai (${job.phase === 'quick' ? 'quick check' : `${job.done}/${job.total}: ${job.current ?? ''}`})` : ''}
        </p>
      ) : null}
      {notice ? (
        <p className="lib-notice" role="alert">
          {notice}
          <button type="button" className="ag-icon" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X size={13} aria-hidden="true" />
          </button>
        </p>
      ) : null}
      <div className="lib-grid">
        {shown.map((a) => (
          <LibCard
            key={a.id}
            app={a}
            run={runById.get(a.id)}
            llm={mode}
            test={tests[a.id]}
            onLaunch={(entry) => launch(a, entry)}
            onStop={() => void stop(a.id)}
            onLog={() => setLogFor({ id: a.id, name: a.name })}
            onReadme={() => setReadmeFor(a)}
          />
        ))}
        {!shown.length ? <p className="ag-empty">Koi agent match nahi hua.</p> : null}
      </div>
      {logFor ? <LogWindow app={logFor} onClose={() => setLogFor(null)} /> : null}
      {readmeFor ? <ReadmeWindow app={readmeFor} onClose={() => setReadmeFor(null)} /> : null}
    </section>
  );
}
