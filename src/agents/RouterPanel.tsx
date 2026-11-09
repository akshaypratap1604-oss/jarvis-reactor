import { useCallback, useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { api, type RouterMode, type RouterState } from '../lib/api';

const MODE_HINT: Record<RouterMode, string> = {
  auto: 'Jarvis khud chunta hai',
  local: 'sirf laptop ka model',
  fast: 'hamesha tez chat model',
  strong: 'reasoning model, Claude ke bina',
  top: 'reasoning + Claude (agar key ho)',
};
const CLAUDE_TEXT = { connected: 'connected', capped: 'monthly cap poora', not_connected: 'not connected' } as const;
const LANE_TEXT = { fast: 'local fast lane', cloud: 'cloud', fallback: 'local fallback', local: 'local', mock: 'mock' } as const;

const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const order = (ids: string[], local: string | null) => [...ids, ...(local ? ['local'] : [])].join(' → ') || 'koi provider nahi';

/** Model router at a glance: mode switch, the provider order, Claude's cap and the last routing decisions. */
export default function RouterPanel() {
  const [state, setState] = useState<RouterState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await api.router.get());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Router ka status nahi mila');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(t);
  }, [load]);

  const pick = async (mode: RouterMode) => {
    if (!state || mode === state.mode) return;
    setBusy(true);
    try {
      setState(await api.router.setMode(mode));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mode nahi badla');
    } finally {
      setBusy(false);
    }
  };

  const toggleStop = async () => {
    if (!state) return;
    setBusy(true);
    try {
      setState(await api.router.setStopped(!state.stopped.engaged));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kill switch nahi badla');
    } finally {
      setBusy(false);
    }
  };

  if (!state) return error ? <p className="ag-empty" role="alert">Model router: {error}</p> : null;

  const claude = state.usage.providers.find((p) => p.id === 'anthropic');
  const cap = claude?.capUsd ?? state.usage.defaultCapUsd;
  const pct = Math.min(100, cap > 0 ? ((claude?.costUsd ?? 0) / cap) * 100 : 100);
  const barColor = claude?.capped ? '#ef4444' : pct >= 80 ? '#f59e0b' : '#38bdf8';

  return (
    <section aria-label="Model router" style={{ border: '1px solid rgba(120,200,255,0.25)', borderRadius: 10, padding: 12, margin: '8px 0', display: 'grid', gap: 8 }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <strong>MODEL ROUTER</strong>
        <button
          type="button"
          className={`ag-btn ${state.stopped.engaged ? 'ag-btn--allow' : 'ag-btn--deny'}`}
          disabled={busy}
          onClick={() => void toggleStop()}
          title={state.stopped.engaged ? 'Jarvis wapas chalu karo' : 'Sab kaam turant roko (kill switch)'}
        >
          {state.stopped.engaged ? 'Resume' : 'Stop all'}
        </button>
        <div role="group" aria-label="Router mode" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {state.modes.map((m) => (
            <button
              key={m}
              type="button"
              className={`ag-btn ${m === state.mode ? 'ag-btn--primary' : 'ag-btn--ghost'}`}
              aria-pressed={m === state.mode}
              title={MODE_HINT[m]}
              disabled={busy}
              onClick={() => void pick(m)}
            >
              {m}
            </button>
          ))}
        </div>
      </header>
      {state.stopped.engaged ? (
        <strong role="status" style={{ color: '#ef4444' }}>
          🛑 Jarvis roka hua hai ({state.stopped.reason || 'kill switch'}). AI, PC aur agent kaam band hain.
        </strong>
      ) : null}
      <span className="ag-empty" style={{ margin: 0 }}>
        Mode {state.mode}: {MODE_HINT[state.mode]}.
      </span>
      <div style={{ display: 'grid', gap: 2, fontSize: '0.9em' }}>
        <span>Chat: {order(state.chains.chat, state.local)}</span>
        <span>Reasoning: {order(state.chains.reasoning, state.local)}</span>
        <span>
          Local: {state.local ? `✅ ${state.local}` : '❌ Ollama model nahi mila'} · Claude: {CLAUDE_TEXT[state.claude]}
        </span>
      </div>
      {claude ? (
        <div style={{ display: 'grid', gap: 4 }}>
          <span style={{ fontSize: '0.85em' }}>
            Claude is mahine (andaza): ${claude.costUsd.toFixed(2)} of ${cap.toFixed(2)} · {claude.calls} calls
          </span>
          <div style={{ height: 6, borderRadius: 3, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }} aria-hidden="true">
            <div style={{ width: `${pct}%`, height: '100%', background: barColor }} />
          </div>
        </div>
      ) : null}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 2, fontSize: '0.85em' }} aria-label="Recent routing decisions">
        {state.recent.length ? (
          state.recent.map((d, i) => (
            <li key={`${d.at}-${i}`} title={d.skipped.map((s) => `${s.id}: ${s.why === 'private' ? 'private baat' : 'cap poora'}`).join(', ')}>
              {hhmm(d.at)} · {d.provider} ({d.model}) · {d.task} · {LANE_TEXT[d.lane]}
              {d.private ? (
                <>
                  {' '}
                  <Lock size={12} aria-label="private" style={{ verticalAlign: 'middle' }} />
                </>
              ) : null}
              {d.skipped.length ? ` · skip: ${d.skipped.map((s) => s.id).join(', ')}` : ''}
            </li>
          ))
        ) : (
          <li className="ag-empty">Abhi koi jawab nahi (restart ke baad). Kuch poochho.</li>
        )}
      </ol>
      {error ? <span role="alert">{error}</span> : null}
    </section>
  );
}
