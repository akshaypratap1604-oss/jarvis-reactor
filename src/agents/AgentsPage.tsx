import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlarmClock,
  BrainCircuit,
  Code2,
  Compass,
  Eye,
  FolderOpen,
  GitBranch,
  Globe,
  LayoutDashboard,
  Library,
  Lightbulb,
  Music,
  PhoneCall,
  Power,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useChatStore } from '../store/chat';
import { AGENTS, agentById, type AgentDef, type AgentId } from './catalog';
import { agentCompletions } from './commandParser';
import { allowConfirm, denyConfirm } from './runtime';
import { recheckHealth, startHealthLoop } from './health';
import { useAgentsStore, type AgentEvent, type AgentStatus } from './store';
import RouterPanel from './RouterPanel';
import ApprovalsPanel from './ApprovalsPanel';
import LibraryPanel from './LibraryPanel';
import './agents.css';

const ICONS: Record<string, LucideIcon> = { GitBranch, ShieldCheck, AlarmClock, Globe, Music, PhoneCall, Lightbulb, BrainCircuit, Eye, FolderOpen, Compass, Code2, Library };
const STATUS_TEXT: Record<AgentStatus, string> = { idle: 'idle', thinking: 'thinking', working: 'working', 'waiting-confirm': 'waiting confirm', error: 'error' };
const TYPE_TEXT = { input: 'INPUT', thought: 'THOUGHT', action: 'ACTION', result: 'RESULT', error: 'ERROR' } as const;

const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const ago = (iso: string | null) => {
  if (!iso) return 'abhi tak kuch nahi';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? `${s}s pehle` : s < 3600 ? `${Math.round(s / 60)}m pehle` : `${Math.round(s / 3600)}h pehle`;
};

/** Chat box with "/" autocomplete. Text goes through the normal chat (which hands "/agent ..." to the agents). */
function CommandBar({ inputRef }: { inputRef: React.RefObject<HTMLInputElement> }) {
  const draft = useChatStore((s) => s.draft);
  const setDraft = useChatStore((s) => s.setDraft);
  const [pick, setPick] = useState(0);
  const options = useMemo(() => agentCompletions(draft), [draft]);
  useEffect(() => setPick(0), [draft]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void useChatStore.getState().send(text);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!options.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
    } else if (e.key === 'Tab' || (e.key === 'Enter' && options[pick] !== draft && options[pick]!.endsWith(' '))) {
      e.preventDefault();
      setDraft(options[pick]!);
    } else if (e.key === 'Escape') setDraft(draft.trimEnd() + ' ');
  };

  return (
    <form className="ag-cmd" onSubmit={submit}>
      <Terminal size={16} aria-hidden="true" className="ag-cmd__icon" />
      <input
        ref={inputRef}
        className="ag-cmd__input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        placeholder="/agent media Kesariya chalao   (/ likho, suggestions aayenge)"
        aria-label="Command"
        aria-autocomplete="list"
        aria-controls="ag-cmd-list"
        autoComplete="off"
        spellCheck={false}
      />
      <button type="submit" className="ag-btn ag-btn--primary" disabled={!draft.trim()}>
        <Send size={14} aria-hidden="true" /> Send
      </button>
      {options.length ? (
        <ul id="ag-cmd-list" className="ag-cmd__list" role="listbox">
          {options.map((o, i) => (
            <li key={o} role="option" aria-selected={i === pick}>
              <button type="button" className={i === pick ? 'is-on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => setDraft(o)}>
                {o}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}

/** Corner badge: ✅ can work / ❌ cannot (click: why + how to fix) / grey when switched off. */
function HealthBadge({ id }: { id: AgentId }) {
  const h = useAgentsStore((s) => s.health?.[id]);
  const enabled = useAgentsStore((s) => s.agents[id].enabled);
  const [open, setOpen] = useState(false);
  const off = !enabled || h?.disabled;
  const state = off ? 'off' : !h ? 'unknown' : h.ok ? 'ok' : 'bad';
  const label = { off: 'Agent band hai', unknown: 'Health check ho raha hai…', ok: `OK: ${h?.reason ?? ''}`, bad: `Kaam nahi kar sakta: ${h?.reason ?? ''}` }[state];
  return (
    <span className="ag-health" onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className={`ag-health__btn is-${state}`}
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        onMouseEnter={() => state === 'bad' && setOpen(true)}
      >
        {state === 'ok' ? '✓' : state === 'bad' ? '✕' : state === 'off' ? '–' : '…'}
      </button>
      {open ? (
        <span className={`ag-health__pop is-${state}`} role="tooltip">
          <strong>{state === 'ok' ? 'Ready' : state === 'bad' ? 'Not ready' : state === 'off' ? 'Off' : 'Checking'}</strong>
          <span>{off ? 'Agent band hai (switch off). Health tab check hogi jab on karoge.' : h?.reason ?? 'Abhi check ho raha hai.'}</span>
          {state === 'bad' && h?.hint ? (
            <span className="ag-health__fix">
              <b>Fix kaise karein:</b> {h.hint}
            </span>
          ) : null}
          {h?.checkedAt ? <time>{new Date(h.checkedAt).toLocaleTimeString([], { hour12: false })}</time> : null}
        </span>
      ) : null}
    </span>
  );
}

/** "7/9 agents OK" + Re-check (red when something cannot work). */
function HealthSummary() {
  const health = useAgentsStore((s) => s.health);
  const agents = useAgentsStore((s) => s.agents);
  const checking = useAgentsStore((s) => s.healthChecking);
  const error = useAgentsStore((s) => s.healthError);
  const ids = AGENTS.map((a) => a.id);
  const okCount = health ? ids.filter((id) => agents[id].enabled && health[id]?.ok).length : 0;
  const red = health ? ids.filter((id) => agents[id].enabled && !health[id]?.disabled && health[id] && !health[id].ok).length : 0;
  return (
    <div className={`ag-hsum ${red ? 'is-bad' : health ? 'is-ok' : ''}`} role="status" aria-live="polite">
      <span>{error ? error : health ? `${okCount}/${ids.length} agents OK${red ? ` · ${red} red` : ''}` : 'Health check…'}</span>
      <button type="button" className="ag-btn ag-btn--ghost" onClick={() => void recheckHealth()} disabled={checking}>
        <RefreshCw size={13} aria-hidden="true" className={checking ? 'ag-spin' : ''} /> Re-check
      </button>
    </div>
  );
}

function AgentCard({ def, onOpen, onCommand }: { def: AgentDef; onOpen: () => void; onCommand: () => void }) {
  const rt = useAgentsStore((s) => s.agents[def.id]);
  const setEnabled = useAgentsStore((s) => s.setEnabled);
  const Icon = ICONS[def.icon] ?? GitBranch;
  const status = rt.enabled ? rt.status : 'idle';
  return (
    <article className={`ag-card is-${status} ${rt.enabled ? '' : 'is-off'}`}>
      <HealthBadge id={def.id} />
      <button type="button" className="ag-card__open" onClick={onOpen} aria-label={`${def.name} agent ki working kholo`}>
        <span className="ag-card__icon">
          <Icon size={20} aria-hidden="true" />
        </span>
        <span className="ag-card__head">
          <strong>{def.name}</strong>
          <span className="ag-card__status">
            <span className="ag-dot" aria-hidden="true" />
            {rt.enabled ? STATUS_TEXT[status] : 'off'}
            {def.ready !== 'yes' ? <span className="ag-card__ready">{def.ready === 'partial' ? 'partial' : 'not connected'}</span> : null}
          </span>
        </span>
        <span className="ag-card__last" title={rt.lastAction}>
          {rt.lastAction || def.about}
        </span>
        <span className="ag-card__time">{ago(rt.lastAt)}</span>
      </button>
      <div className="ag-card__foot">
        <button type="button" className="ag-btn ag-btn--ghost" onClick={onCommand} disabled={!rt.enabled}>
          Command do
        </button>
        <label className="ag-switch" title={rt.enabled ? 'Agent band karo' : 'Agent on karo'}>
          <input type="checkbox" checked={rt.enabled} onChange={(e) => setEnabled(def.id, e.target.checked)} aria-label={`${def.name} agent on/off`} />
          <span aria-hidden="true" />
        </label>
      </div>
    </article>
  );
}

function Bubble({ e, showAgent = false }: { e: AgentEvent; showAgent?: boolean }) {
  return (
    <li className={`ag-ev is-${e.type} ${e.type === 'input' ? 'is-in' : ''}`}>
      <div className="ag-ev__meta">
        <time dateTime={e.time}>{hhmmss(e.time)}</time>
        <span className={`ag-ev__type is-${e.type}`}>{TYPE_TEXT[e.type]}</span>
        {showAgent ? <span className="ag-ev__agent">{agentById(e.agentId)?.name ?? e.agentId}</span> : null}
        <span className={`ag-ev__src is-${e.source}`}>{e.source}</span>
        {e.user ? <span className="ag-ev__user">{e.user}</span> : null}
      </div>
      <p className="ag-ev__text">{e.text}</p>
    </li>
  );
}

function AgentWindow({ id, onClose, onCommand, query }: { id: AgentId; onClose: () => void; onCommand: () => void; query: string }) {
  const def = agentById(id)!;
  const events = useAgentsStore((s) => s.events);
  const rt = useAgentsStore((s) => s.agents[id]);
  const mine = useMemo(() => events.filter((e) => e.agentId === id && (!query || e.text.toLowerCase().includes(query))), [events, id, query]);
  const endRef = useRef<HTMLLIElement>(null);
  useEffect(() => endRef.current?.scrollIntoView({ block: 'end' }), [mine.length]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const Icon = ICONS[def.icon] ?? GitBranch;
  return (
    <div className="ag-layer" role="presentation" onClick={onClose}>
      <section className={`ag-win is-${rt.enabled ? rt.status : 'idle'}`} role="dialog" aria-modal="true" aria-label={`${def.name} agent`} onClick={(e) => e.stopPropagation()}>
        <header className="ag-win__head">
          <span className="ag-card__icon">
            <Icon size={18} aria-hidden="true" />
          </span>
          <div>
            <h2>{def.name} agent</h2>
            <p>{def.about}</p>
          </div>
          <button type="button" className="ag-icon" onClick={onClose} aria-label="Close" autoFocus>
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <p className="ag-win__help">{def.help}</p>
        <ol className="ag-tl">
          {mine.length ? mine.map((e) => <Bubble key={e.id} e={e} />) : <li className="ag-empty">Abhi tak koi kaam nahi. "Command do" dabao.</li>}
          <li ref={endRef} aria-hidden="true" />
        </ol>
        <footer className="ag-win__foot">
          <button type="button" className="ag-btn ag-btn--primary" onClick={onCommand} disabled={!rt.enabled}>
            Command do
          </button>
        </footer>
      </section>
    </div>
  );
}

function SafetyPanel() {
  const confirms = useAgentsStore((s) => s.confirms);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!confirms.length) return undefined;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [confirms.length]);
  if (!confirms.length) return null;
  return (
    <section className="ag-safety" aria-label="Safety confirm requests" aria-live="assertive">
      <h2>
        <ShieldCheck size={16} aria-hidden="true" /> Safety: confirm chahiye
      </h2>
      {confirms.map((c) => (
        <div key={c.id} className="ag-safety__row">
          <div>
            <strong>{c.text}?</strong>
            <span>
              {agentById(c.agentId)?.name} · {c.source} · {Math.max(0, Math.round((c.expiresAt - Date.now()) / 1000))}s
            </span>
          </div>
          <div className="ag-safety__btns">
            <button type="button" className="ag-btn ag-btn--allow" onClick={() => allowConfirm(c.id)}>
              Allow
            </button>
            <button type="button" className="ag-btn ag-btn--deny" onClick={() => denyConfirm(c.id)}>
              Deny
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

function Feed({ query }: { query: string }) {
  const events = useAgentsStore((s) => s.events);
  const [agent, setAgent] = useState<'all' | AgentId>('all');
  const [source, setSource] = useState<'all' | AgentEvent['source']>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const shown = useMemo(
    () =>
      events
        .filter((e) => (agent === 'all' || e.agentId === agent) && (source === 'all' || e.source === source) && (!errorsOnly || e.type === 'error') && (!query || e.text.toLowerCase().includes(query)))
        .slice(-200)
        .reverse(),
    [events, agent, source, errorsOnly, query],
  );
  return (
    <section className="ag-feed" aria-label="Live activity feed">
      <header className="ag-feed__head">
        <h2>Live Activity Feed</h2>
        <div className="ag-feed__filters">
          <select value={agent} onChange={(e) => setAgent(e.target.value as 'all' | AgentId)} aria-label="Agent filter">
            <option value="all">All agents</option>
            {AGENTS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select value={source} onChange={(e) => setSource(e.target.value as 'all' | AgentEvent['source'])} aria-label="Source filter">
            <option value="all">All sources</option>
            <option value="voice">voice</option>
            <option value="chat">chat</option>
            <option value="telegram">telegram</option>
            <option value="manual">manual</option>
            <option value="health">health</option>
          </select>
          <label className="ag-check">
            <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> errors only
          </label>
        </div>
      </header>
      <ol className="ag-feed__list" aria-live="polite">
        {shown.length ? shown.map((e) => <Bubble key={e.id} e={e} showAgent />) : <li className="ag-empty">Kuch nahi mila.</li>}
      </ol>
    </section>
  );
}

/** AGENTS: every agent's status and working, live. Route /agents (Reactor and Dashboard are one click away). */
export default function AgentsPage() {
  const navigate = useNavigate();
  const [open, setOpen] = useState<AgentId | null>(null);
  const [q, setQ] = useState('');
  const [askClear, setAskClear] = useState(false);
  const [view, setView] = useState<'jarvis' | 'library'>(() => {
    try {
      return localStorage.getItem('jarvis.agents.view') === 'library' ? 'library' : 'jarvis';
    } catch {
      return 'jarvis';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('jarvis.agents.view', view);
    } catch {
      /* storage blocked */
    }
  }, [view]);
  const clearLogs = useAgentsStore((s) => s.clearLogs);
  const agents = useAgentsStore((s) => s.agents);
  const cmdRef = useRef<HTMLInputElement>(null);
  const query = q.trim().toLowerCase();
  const busy = Object.values(agents).filter((a) => a.enabled && (a.status === 'working' || a.status === 'thinking')).length;

  // Health: a check now and every 30 s while this tab is open (the server also pushes its own runs).
  useEffect(() => startHealthLoop(), []);

  useEffect(() => {
    const prev = document.title;
    document.title = 'JARVIS Agents';
    return () => {
      document.title = prev;
    };
  }, []);

  const command = (id: AgentId) => {
    useChatStore.getState().setDraft(`/agent ${id} `);
    setOpen(null);
    window.setTimeout(() => cmdRef.current?.focus(), 0);
  };
  const visible = AGENTS.filter((a) => !query || a.name.toLowerCase().includes(query) || a.aliases.some((al) => al.includes(query)) || agents[a.id].lastAction.toLowerCase().includes(query));

  return (
    <div className="ag">
      <header className="ag-top">
        <div className="ag-top__brand">
          <span className="ag-top__core" aria-hidden="true" />
          <div>
            <h1>AGENTS</h1>
            <span>
              {AGENTS.length} agents · {busy} busy
            </span>
          </div>
        </div>
        <label className="ag-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search agents and logs" aria-label="Search" />
        </label>
        <div className="ag-top__btns">
          {askClear ? (
            <>
              <button type="button" className="ag-btn ag-btn--deny" onClick={() => (clearLogs(), setAskClear(false))}>
                Clear all logs?
              </button>
              <button type="button" className="ag-btn ag-btn--ghost" onClick={() => setAskClear(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="ag-btn ag-btn--ghost" onClick={() => setAskClear(true)}>
              <Trash2 size={14} aria-hidden="true" /> Clear logs
            </button>
          )}
          <button type="button" className="ag-btn ag-btn--ghost" onClick={() => navigate('/dashboard')}>
            <LayoutDashboard size={14} aria-hidden="true" /> Dashboard
          </button>
          <button type="button" className="ag-btn ag-btn--ghost" onClick={() => navigate('/')} title="Reactor view">
            <Power size={14} aria-hidden="true" /> Reactor
          </button>
        </div>
      </header>

      <nav className="lib-tabs" role="tablist" aria-label="Agents view">
        <button type="button" role="tab" aria-selected={view === 'jarvis'} className={view === 'jarvis' ? 'is-on' : ''} onClick={() => setView('jarvis')}>
          Jarvis agents ({AGENTS.length})
        </button>
        <button type="button" role="tab" aria-selected={view === 'library'} className={view === 'library' ? 'is-on' : ''} onClick={() => setView('library')}>
          <Library size={14} aria-hidden="true" /> Agent Library
        </button>
      </nav>

      {view === 'library' ? (
        <LibraryPanel query={query} />
      ) : (
        <>
      <HealthSummary />
      <CommandBar inputRef={cmdRef} />
      <SafetyPanel />
      <RouterPanel />
      <ApprovalsPanel />

      <main className="ag-main">
        <section className="ag-grid" aria-label="Agents">
          {visible.map((def) => (
            <AgentCard key={def.id} def={def} onOpen={() => setOpen(def.id)} onCommand={() => command(def.id)} />
          ))}
          {!visible.length ? <p className="ag-empty">Koi agent "{q}" se match nahi hua.</p> : null}
        </section>
        <Feed query={query} />
      </main>
        </>
      )}

      {open ? <AgentWindow id={open} onClose={() => setOpen(null)} onCommand={() => command(open)} query={query} /> : null}
    </div>
  );
}
