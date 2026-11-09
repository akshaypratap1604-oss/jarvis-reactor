import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Check,
  ChevronLeft,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  MoreVertical,
  Plus,
  Server,
  ShieldAlert,
  ShieldCheck,
  X,
  type LucideIcon,
} from 'lucide-react';
import { api, ApiError, type KeyInfo, type UsageSnapshot, type VaultId } from '../../lib/api';
import { keySummary, useKeysStore } from '../../store/keys';
import { PROVIDERS, STATUS_LABEL, when } from './providers';
import './keys.css';


const STATUS_TONE: Record<KeyInfo['status'], string> = { active: 'ok', inactive: 'muted', failed: 'danger', not_configured: 'muted' };
const TRANSITION_MS = 250;

const SECURITY_TIPS = [
  'Keys are encrypted with AES-256-GCM and stored only on this computer.',
  'The browser never receives a full key, only "AIza…9f3k".',
  'Give each key only the access Jarvis needs, and set spending limits at the provider.',
  'If a key may have leaked, replace it here and revoke the old one at the provider.',
  'Never paste keys into chats, screenshots or code you share.',
];


const errorText = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : 'Request failed');
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

type Props = { onClose: () => void };

export default function ApiKeysPage({ onClose }: Props) {
  const listing = useKeysStore((s) => s.listing);
  const loadError = useKeysStore((s) => s.error);
  const load = useKeysStore((s) => s.load);
  const setListing = useKeysStore((s) => s.setListing);
  const applyInfo = useKeysStore((s) => s.applyInfo);
  const removeInfo = useKeysStore((s) => s.removeInfo);

  const [closing, setClosing] = useState(false);
  const [selected, setSelected] = useState<VaultId>('gemini');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [menuFor, setMenuFor] = useState<VaultId | null>(null);
  const [form, setForm] = useState<{ provider: VaultId; replace: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<VaultId | null>(null);
  const [ollamaDraft, setOllamaDraft] = useState<string | null>(null);
  const [ollamaResult, setOllamaResult] = useState<{ ok: boolean; message: string } | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void load();
    backRef.current?.focus();
  }, [load]);

  const close = useCallback(() => {
    if (closing) return;
    if (reducedMotion()) return onClose();
    setClosing(true);
    window.setTimeout(onClose, TRANSITION_MS);
  }, [closing, onClose]);

  // Esc closes the innermost thing first: menu, dialog, then the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (menuFor) setMenuFor(null);
      else if (confirmDelete) setConfirmDelete(null);
      else if (form) setForm(null);
      else close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuFor, confirmDelete, form, close]);

  // Click outside a ⋮ menu closes it.
  useEffect(() => {
    if (!menuFor) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest?.('.akm-menu, .akm-menu-btn')) setMenuFor(null);
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [menuFor]);

  const rows = listing?.keys ?? [];
  const others = listing?.others ?? [];
  const better = listing?.better ?? [];
  const free = listing?.free ?? [];
  const all = useMemo(() => [...rows, ...others, ...better, ...free], [rows, others, better, free]);
  const sum = keySummary(listing);
  const envKeys = all.filter((r) => r.source === 'env').length;
  const current = all.find((r) => r.provider === selected) ?? null;

  const run = async (id: string, fn: () => Promise<string | void>) => {
    setBusy(id);
    setNotice(null);
    try {
      const ok = await fn();
      if (ok) setNotice({ tone: 'ok', text: ok });
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const toggle = (row: KeyInfo) =>
    run(`${row.provider}#toggle`, async () => {
      applyInfo(await api.keys.setEnabled(row.provider, !row.enabled));
      return `${PROVIDERS[row.provider].name} ${row.enabled ? 'switched off' : 'switched on'}.`;
    });

  const test = (row: KeyInfo) =>
    run(`${row.provider}#test`, async () => {
      setSelected(row.provider);
      const r = await api.keys.testOne(row.provider);
      applyInfo(r.info);
      if (!r.ok) throw new Error(`${PROVIDERS[row.provider].name}: ${r.message}`);
      return `${PROVIDERS[row.provider].name}: ${r.message}`;
    });

  const testAll = () =>
    run('test-all', async () => {
      const r = await api.keys.testAll();
      setListing({ keys: r.keys, others: r.others, better: r.better, free: r.free, ollama: r.ollama, encryption: r.encryption });
      setOllamaResult(r.ollamaTest);
      const failed = r.results.filter((x) => !x.ok).length;
      if (!r.results.length) return 'No keys to test yet.';
      if (failed) throw new Error(`${failed} of ${r.results.length} keys failed. See the rows marked Failed.`);
      return `All ${r.results.length} keys work.`;
    });

  const remove = (provider: VaultId) =>
    run(`${provider}#delete`, async () => {
      await api.keys.delete(provider);
      removeInfo(provider);
      setConfirmDelete(null);
      void load(); // a server/.env key may take over: show it
      return `${PROVIDERS[provider].name} key deleted.`;
    });

  const saveOllama = () =>
    run('ollama', async () => {
      const url = (ollamaDraft ?? '').trim();
      setListing(await api.keys.setOllamaUrl(url));
      setOllamaDraft(null);
      const r = await api.keys.testOllama();
      setOllamaResult(r);
      return `Ollama address saved. ${r.message}`;
    });

  const testOllama = () =>
    run('ollama#test', async () => {
      const r = await api.keys.testOllama();
      setOllamaResult(r);
      if (!r.ok) throw new Error(`Ollama: ${r.message}`);
      return `Ollama: ${r.message}`;
    });

  const exportSettings = () => {
    // Settings only: which providers are set up and how. No key, not even the masked form.
    const data = {
      exportedAt: new Date().toISOString(),
      encryption: listing?.encryption,
      ollama: listing?.ollama,
      providers: all.map(({ provider, configured, source, enabled, status, addedAt, lastUsedAt, lastTest }) => ({
        provider,
        configured,
        source,
        enabled,
        status,
        addedAt,
        lastUsedAt,
        lastTest,
      })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jarvis-key-settings.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({ tone: 'ok', text: 'Settings exported (no keys included).' });
  };

  const renderRow = (row: KeyInfo) => {
    const meta = PROVIDERS[row.provider];
    const Icon = meta.icon;
    const isSel = row.provider === selected;
    return (
      <li key={row.provider} className={`akm-row ${isSel ? 'is-selected' : ''}`}>
        <button type="button" className="akm-row__select" onClick={() => setSelected(row.provider)} aria-pressed={isSel}>
          <span className="akm-logo" aria-hidden="true">
            <Icon size={18} />
          </span>
          <span className="akm-row__name">
            <strong>{meta.name}</strong>
            <small>
              {meta.desc}
              {meta.required ? <em className="akm-req"> · required</em> : <span className="akm-opt"> · optional</span>}
            </small>
          </span>
        </button>
        <code className="akm-row__mask dp-num">{row.masked ?? '—'}</code>
        <span className={`akm-pill akm-pill--${STATUS_TONE[row.status]}`}>{STATUS_LABEL[row.status]}</span>
        <div className="akm-row__actions">
          {row.configured ? (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={row.enabled}
                aria-label={`${meta.name} key ${row.enabled ? 'on' : 'off'}`}
                className="akm-switch"
                disabled={row.source !== 'saved' || busy !== null}
                title={row.source === 'env' ? 'This key comes from server/.env. Add it here to switch it on or off.' : undefined}
                onClick={() => void toggle(row)}
              >
                <span />
              </button>
              <button type="button" className="akm-btn akm-btn--ghost akm-btn--sm" disabled={busy !== null || !row.enabled} onClick={() => void test(row)}>
                {busy === `${row.provider}#test` ? <Loader2 size={14} className="dp-spin" /> : <FlaskConical size={14} />} Test
              </button>
              <div className="akm-menu-wrap">
                <button
                  type="button"
                  className="akm-menu-btn"
                  aria-label={`More actions for ${meta.name}`}
                  aria-haspopup="menu"
                  aria-expanded={menuFor === row.provider}
                  onClick={() => setMenuFor((m) => (m === row.provider ? null : row.provider))}
                >
                  <MoreVertical size={16} />
                </button>
                {menuFor === row.provider ? (
                  <div className="akm-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuFor(null);
                        setForm({ provider: row.provider, replace: true });
                      }}
                    >
                      Replace key
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="is-danger"
                      disabled={row.source !== 'saved'}
                      title={row.source === 'env' ? 'This key is in server/.env; remove it there.' : undefined}
                      onClick={() => {
                        setMenuFor(null);
                        setSelected(row.provider);
                        setConfirmDelete(row.provider);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <button type="button" className="akm-btn akm-btn--sm" onClick={() => setForm({ provider: row.provider, replace: false })}>
              <Plus size={14} /> Add key
            </button>
          )}
        </div>
      </li>
    );
  };

  const ollamaUrl = ollamaDraft ?? listing?.ollama.url ?? 'http://localhost:11434';

  return (
    <div className={`akm ${closing ? 'is-closing' : ''}`} role="dialog" aria-modal="true" aria-labelledby="akm-title">
      <div className="akm__inner">
        <button ref={backRef} type="button" className="akm-back" onClick={close}>
          <ChevronLeft size={16} aria-hidden="true" /> Back to Dashboard
        </button>

        <header className="akm-head">
          <span className="akm-head__icon" aria-hidden="true">
            <KeyRound size={26} />
          </span>
          <div>
            <h1 id="akm-title">API Keys</h1>
            <p>Manage your API keys securely. Keys are encrypted on the server and never shown in full.</p>
          </div>
        </header>

        <section className="akm-stats" aria-label="Summary">
          <Stat icon={Layers} label="Total Keys" value={String(sum.total)} />
          <Stat icon={Check} label="Active Keys" value={String(sum.active)} tone="ok" />
          <Stat icon={X} label="Inactive Keys" value={String(sum.inactive)} tone={sum.inactive ? 'warn' : undefined} />
          <Stat
            icon={envKeys ? ShieldAlert : ShieldCheck}
            label="Security Status"
            value={envKeys ? 'Review' : 'Secure'}
            tone={envKeys ? 'warn' : 'ok'}
            note={envKeys ? `${envKeys} key${envKeys === 1 ? '' : 's'} read from server/.env (not encrypted)` : 'All keys encrypted, server-side'}
          />
        </section>

        {notice ? (
          <p className={`akm-notice akm-notice--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
            {notice.text}
            <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </p>
        ) : null}

        <div className="akm-body">
          <section className="akm-card akm-list" aria-labelledby="akm-list-title">
            <div className="akm-card__head">
              <h2 id="akm-list-title">API Keys List</h2>
              <button type="button" className="akm-btn" onClick={() => setForm({ provider: rows.find((r) => !r.configured)?.provider ?? 'gemini', replace: false })}>
                <Plus size={15} /> Add New Key
              </button>
            </div>

            {!listing ? (
              <p className="akm-empty">{loadError ? `Could not read the key vault: ${loadError}` : 'Reading key vault…'}</p>
            ) : (
              <>
                <ul className="akm-rows">
                  {rows.map(renderRow)}
                  <li className="akm-row akm-row--ollama">
                    <div className="akm-row__select" aria-hidden="false">
                      <span className="akm-logo" aria-hidden="true">
                        <Server size={18} />
                      </span>
                      <span className="akm-row__name">
                        <strong>Ollama (Local)</strong>
                        <small>Local LLM, used when offline</small>
                      </span>
                    </div>
                    <form
                      className="akm-ollama"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void saveOllama();
                      }}
                    >
                      <label className="dp-sr" htmlFor="akm-ollama-url">
                        Ollama address
                      </label>
                      <input
                        id="akm-ollama-url"
                        className="akm-input dp-num"
                        value={ollamaUrl}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => setOllamaDraft(e.target.value)}
                      />
                      {ollamaDraft !== null && ollamaDraft !== listing.ollama.url ? (
                        <button type="submit" className="akm-btn akm-btn--sm" disabled={busy !== null}>
                          Save
                        </button>
                      ) : null}
                    </form>
                    <span className={`akm-pill akm-pill--${ollamaResult ? (ollamaResult.ok ? 'ok' : 'warn') : 'muted'}`} title={ollamaResult?.message}>
                      {ollamaResult ? (ollamaResult.ok ? 'Running' : 'Not running') : 'Not required'}
                    </span>
                    <div className="akm-row__actions">
                      <button type="button" className="akm-btn akm-btn--ghost akm-btn--sm" disabled={busy !== null} onClick={() => void testOllama()}>
                        {busy === 'ollama#test' ? <Loader2 size={14} className="dp-spin" /> : <FlaskConical size={14} />} Test
                      </button>
                    </div>
                  </li>
                </ul>

                <h3 className="akm-subhead">Other services Jarvis uses</h3>
                <ul className="akm-rows akm-rows--compact">{others.map(renderRow)}</ul>

                <h3 className="akm-subhead">For Better Performance</h3>
                <p className="akm-empty" style={{ marginTop: 0 }}>
                  Add paid keys later to unlock higher quality. Until then Jarvis runs on the free providers and picks the best one for each task by itself.
                </p>
                <CapCard configured={better.some((r) => r.configured)} />
                <ul className="akm-rows akm-rows--compact">{better.map(renderRow)}</ul>

                <h3 className="akm-subhead">More free models (optional)</h3>
                <p className="akm-empty" style={{ marginTop: 0 }}>
                  Extra free providers Jarvis can fall back to when the main ones are slow or busy. Free tiers can use prompts for training, so Jarvis keeps them as last fallbacks.
                </p>
                <ul className="akm-rows akm-rows--compact">{free.map(renderRow)}</ul>
              </>
            )}
          </section>

          <aside className="akm-side">
            <section className="akm-card" aria-labelledby="akm-details-title">
              <h2 id="akm-details-title">Key Details</h2>
              {current ? (
                <KeyDetails
                  row={current}
                  busy={busy}
                  confirming={confirmDelete === current.provider}
                  onReplace={() => setForm({ provider: current.provider, replace: current.configured })}
                  onDelete={() => setConfirmDelete(current.provider)}
                  onCancelDelete={() => setConfirmDelete(null)}
                  onConfirmDelete={() => void remove(current.provider)}
                />
              ) : (
                <p className="akm-empty">Select a key.</p>
              )}
            </section>

            <section className="akm-card" aria-labelledby="akm-tips-title">
              <h2 id="akm-tips-title">Security Tips</h2>
              <ul className="akm-tips">
                {SECURITY_TIPS.map((t) => (
                  <li key={t}>
                    <Lock size={13} aria-hidden="true" /> {t}
                  </li>
                ))}
              </ul>
            </section>

            <section className="akm-card" aria-labelledby="akm-actions-title">
              <h2 id="akm-actions-title">Quick Actions</h2>
              <div className="akm-quick">
                <button type="button" className="akm-btn akm-btn--ghost" disabled={busy !== null || !listing} onClick={() => void testAll()}>
                  {busy === 'test-all' ? <Loader2 size={15} className="dp-spin" /> : <FlaskConical size={15} />} Test All Keys
                </button>
                <button type="button" className="akm-btn akm-btn--ghost" disabled={!listing} onClick={exportSettings}>
                  <Download size={15} /> Export settings (without keys)
                </button>
              </div>
            </section>
          </aside>
        </div>

        <footer className="akm-foot">
          <span className={sum.tone === 'check' ? 'is-warn' : 'is-ok'}>
            ● {sum.tone === 'check' ? 'Some keys need attention' : 'All systems operational'}
          </span>
          <span className="dp-num">
            {sum.total} key{sum.total === 1 ? '' : 's'} configured · {listing?.encryption ?? 'AES-256-GCM'}
          </span>
        </footer>
      </div>

      {form ? (
        <KeyForm
          initial={form.provider}
          replace={form.replace}
          choices={all}
          onCancel={() => setForm(null)}
          onSaved={(info) => {
            applyInfo(info);
            setSelected(info.provider);
            setForm(null);
            setNotice({ tone: 'ok', text: `${PROVIDERS[info.provider].name} key saved, encrypted on the server. Use Test to check it.` });
          }}
        />
      ) : null}
    </div>
  );
}

function Stat({ icon: Icon, label, value, tone, note }: { icon: LucideIcon; label: string; value: string; tone?: 'ok' | 'warn'; note?: string }) {
  return (
    <div className={`akm-card akm-stat ${tone ? `is-${tone}` : ''}`}>
      <span className="akm-stat__icon" aria-hidden="true">
        <Icon size={18} />
      </span>
      <div>
        <span className="akm-stat__label">{label}</span>
        <strong className="akm-stat__value dp-num">{value}</strong>
        {note ? <small className="akm-stat__note">{note}</small> : null}
      </div>
    </div>
  );
}

function KeyDetails({
  row,
  busy,
  confirming,
  onReplace,
  onDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  row: KeyInfo;
  busy: string | null;
  confirming: boolean;
  onReplace: () => void;
  onDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const meta = PROVIDERS[row.provider];
  const Icon = meta.icon;
  const item = (label: string, value: ReactNode) => (
    <div className="akm-dl__row">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <div className="akm-details">
      <div className="akm-details__title">
        <span className="akm-logo" aria-hidden="true">
          <Icon size={18} />
        </span>
        <strong>{meta.name}</strong>
      </div>
      <dl className="akm-dl">
        {item('Key', <code className="dp-num">{row.masked ?? '—'}</code>)}
        {item('Status', <span className={`akm-pill akm-pill--${STATUS_TONE[row.status]}`}>{STATUS_LABEL[row.status]}</span>)}
        {item('Stored', row.source === 'saved' ? 'Encrypted vault' : row.source === 'env' ? 'server/.env' : '—')}
        {item('Last used', when(row.lastUsedAt))}
        {item('Added on', row.addedAt ? new Date(row.addedAt).toLocaleString() : '—')}
        {item(
          'Last test',
          row.lastTest ? (
            <span className={row.lastTest.ok ? 'is-ok' : 'is-bad'}>
              {row.lastTest.ok ? '✓' : '✕'} {row.lastTest.message} <small>({when(row.lastTest.at)})</small>
            </span>
          ) : (
            'Not tested yet'
          ),
        )}
      </dl>

      {confirming ? (
        <div className="akm-confirm" role="alertdialog" aria-labelledby="akm-confirm-text">
          <p id="akm-confirm-text">
            Delete the {meta.name} key? Jarvis stops using it at once{row.provider === 'gemini' ? ' (the server/.env key is used if there is one)' : ''}.
          </p>
          <div>
            <button type="button" className="akm-btn akm-btn--ghost akm-btn--sm" onClick={onCancelDelete} autoFocus>
              Cancel
            </button>
            <button type="button" className="akm-btn akm-btn--danger akm-btn--sm" disabled={busy !== null} onClick={onConfirmDelete}>
              {busy === `${row.provider}#delete` ? <Loader2 size={14} className="dp-spin" /> : null} Delete
            </button>
          </div>
        </div>
      ) : (
        <div className="akm-details__actions">
          <button type="button" className="akm-btn akm-btn--ghost" onClick={onReplace}>
            {row.configured ? 'Replace' : 'Add key'}
          </button>
          <button type="button" className="akm-btn akm-btn--danger" disabled={row.source !== 'saved'} onClick={onDelete} title={row.source === 'env' ? 'This key is in server/.env; remove it there.' : undefined}>
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

function KeyForm({
  initial,
  replace,
  choices,
  onCancel,
  onSaved,
}: {
  initial: VaultId;
  replace: boolean;
  choices: KeyInfo[];
  onCancel: () => void;
  onSaved: (info: KeyInfo) => void;
}) {
  const [provider, setProvider] = useState<VaultId>(initial);
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const meta = PROVIDERS[provider];

  useEffect(() => inputRef.current?.focus(), [provider]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = key.trim();
    if (value.length < 8) return setError('That does not look like an API key.');
    setSaving(true);
    setError(null);
    try {
      const info = await api.keys.add(provider, value);
      setKey(''); // never keep the key in the page longer than needed
      onSaved(info);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="akm-modal" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form className="akm-card akm-form" onSubmit={(e) => void submit(e)} aria-labelledby="akm-form-title">
        <h2 id="akm-form-title">{replace ? `Replace ${meta.name} key` : 'Add API key'}</h2>
        {!replace ? (
          <label className="akm-field">
            <span>Provider</span>
            <select className="akm-input" value={provider} onChange={(e) => setProvider(e.target.value as VaultId)}>
              {choices.map((c) => (
                <option key={c.provider} value={c.provider}>
                  {PROVIDERS[c.provider].name}
                  {c.configured ? ' (replace)' : ''}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="akm-field">
          <span>API key</span>
          <span className="akm-secret">
            <input
              ref={inputRef}
              className="akm-input dp-num"
              type={show ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              placeholder={meta.hint}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="button" className="akm-eye" aria-label={show ? 'Hide what I typed' : 'Show what I typed'} aria-pressed={show} onClick={() => setShow((s) => !s)}>
              {show ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </span>
        </label>
        <p className="akm-form__hint">
          Sent once to the local server, encrypted there, then cleared from this page.{' '}
          <a href={meta.keyUrl} target="_blank" rel="noreferrer">
            Get a {meta.name} key
          </a>
        </p>
        {error ? (
          <p className="akm-form__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="akm-form__actions">
          <button type="button" className="akm-btn akm-btn--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="akm-btn" disabled={saving || !key.trim()}>
            {saving ? <Loader2 size={15} className="dp-spin" /> : <Lock size={15} />} Save key
          </button>
        </div>
      </form>
    </div>
  );
}

/** Monthly spending cap for the paid Claude key. Numbers are estimates (see server/src/ai/usage.ts). */
function CapCard({ configured }: { configured: boolean }) {
  const [snap, setSnap] = useState<UsageSnapshot | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api.usage
      .get()
      .then((s) => alive && setSnap(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [configured]);

  const row = snap?.providers.find((p) => p.id === 'anthropic');
  if (!snap || !row) return null;
  const cap = row.capUsd ?? snap.defaultCapUsd;
  const pct = Math.min(100, cap > 0 ? (row.costUsd / cap) * 100 : 100);
  const bar = row.capped ? '#ef4444' : pct >= 80 ? '#f59e0b' : '#38bdf8';

  const save = async () => {
    const value = Number(draft);
    if (!Number.isFinite(value) || value < 0) return setError('Enter an amount in USD, for example 5.');
    setSaving(true);
    setError(null);
    try {
      setSnap(await api.usage.setCap('anthropic', value));
      setDraft('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ border: '1px solid rgba(120,200,255,0.25)', borderRadius: 10, padding: 12, margin: '8px 0 12px', display: 'grid', gap: 8 }}>
      <strong>Claude monthly cap</strong>
      <span className="akm-empty" style={{ margin: 0 }}>
        ${row.costUsd.toFixed(2)} of ${cap.toFixed(2)} used in {snap.month} ({row.calls} calls, estimated).{' '}
        {row.capped ? 'Cap reached: Jarvis is using the free providers.' : 'At the cap Jarvis switches to the free providers.'}
      </span>
      <div style={{ height: 6, borderRadius: 3, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }} aria-hidden="true">
        <div style={{ width: `${pct}%`, height: '100%', background: bar }} />
      </div>
      <form
        style={{ display: 'flex', gap: 8, alignItems: 'center' }}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor="akm-cap" style={{ whiteSpace: 'nowrap' }}>
          Cap (USD / month)
        </label>
        <input id="akm-cap" className="akm-input dp-num" inputMode="decimal" value={draft} placeholder={String(cap)} onChange={(e) => setDraft(e.target.value)} style={{ maxWidth: 110 }} />
        <button type="submit" className="akm-btn akm-btn--sm" disabled={saving || draft.trim() === ''}>
          Save
        </button>
      </form>
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}
