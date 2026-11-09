import { useCallback, useEffect, useState } from 'react';
import { api, type Approval } from '../lib/api';

const when = (iso: string) => new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

/** Approval queue: risky things Jarvis wants to do wait here (same queue as Telegram /approvals). */
export default function ApprovalsPanel() {
  const [items, setItems] = useState<Approval[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api.approvals.list()).items);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approvals nahi mile');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(t);
  }, [load]);

  const decide = async (id: string, verb: 'approve' | 'reject') => {
    setBusy(id);
    try {
      await api.approvals.decide(id, verb);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision save nahi hua');
    } finally {
      setBusy(null);
    }
  };

  if (!items) return error ? <p className="ag-empty" role="alert">Approvals: {error}</p> : null;
  const pending = items.filter((i) => i.status === 'pending');
  const recent = items.filter((i) => i.status !== 'pending').slice(0, 5);

  return (
    <section aria-label="Approvals" style={{ border: '1px solid rgba(120,200,255,0.25)', borderRadius: 10, padding: 12, margin: '8px 0', display: 'grid', gap: 8 }}>
      <strong>APPROVALS {pending.length ? `(${pending.length} pending)` : ''}</strong>
      {pending.length ? (
        pending.map((a) => (
          <div key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div style={{ display: 'grid', gap: 2, minWidth: 0 }}>
              <span>
                <b>{a.id}</b> · {a.kind} · {a.title}
              </span>
              {a.detail ? <span style={{ fontSize: '0.85em', opacity: 0.8 }}>{a.detail}</span> : null}
              <span style={{ fontSize: '0.75em', opacity: 0.6 }}>
                {a.source} · {when(a.createdAt)}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="ag-btn ag-btn--allow" disabled={busy !== null} onClick={() => void decide(a.id, 'approve')}>
                Approve
              </button>
              <button type="button" className="ag-btn ag-btn--deny" disabled={busy !== null} onClick={() => void decide(a.id, 'reject')}>
                Reject
              </button>
            </div>
          </div>
        ))
      ) : (
        <span className="ag-empty" style={{ margin: 0 }}>
          Koi approval pending nahi. Video Studio aur Instagram ke posts yahan aayenge.
        </span>
      )}
      {recent.length ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '0.8em', opacity: 0.75 }} aria-label="Recent decisions">
          {recent.map((a) => (
            <li key={a.id}>
              {a.status === 'approved' ? '✅' : '🚫'} {a.id} · {a.title}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <span role="alert">{error}</span> : null}
    </section>
  );
}
