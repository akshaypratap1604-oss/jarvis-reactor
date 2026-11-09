import { memo, useEffect, useState } from 'react';
import { AppWindow, Calculator, Code2, FileText, Globe, Loader2, Music, Plus, Power, Trash2, Wrench, type LucideIcon } from 'lucide-react';
import { api, ApiError, type Tool, type ToolIcon } from '../../lib/api';
import { pcAction } from '../../lib/pc.js';
import { logEvent } from '../../store/log';
import Modal from '../Modal';
import Panel from '../Panel';

const ICONS: Record<ToolIcon, LucideIcon> = { globe: Globe, calculator: Calculator, music: Music, code: Code2, file: FileText, power: Power, app: AppWindow };
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Request failed');

/**
 * QUICK TOOLS: buttons from the server whitelist (server/tools.json). The browser only sends a
 * tool id; the server decides what that opens. Power always asks here first.
 */
function QuickToolsPanel({ order }: { order: number }) {
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmPower, setConfirmPower] = useState<Tool | null>(null);
  const [managing, setManaging] = useState(false);
  const [shutdownPending, setShutdownPending] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    api.tools
      .list(ac.signal)
      .then((r) => setTools(r.tools))
      .catch(() => setTools([]));
    return () => ac.abort();
  }, []);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 3500);
    return () => window.clearTimeout(t);
  }, [note]);

  const open = async (tool: Tool, confirm = false) => {
    if ('power' in tool.open && !confirm) return setConfirmPower(tool);
    setBusy(tool.id);
    try {
      const r = await api.tools.open(tool.id, confirm);
      if (r.ok && 'power' in tool.open) setShutdownPending(true);
      else setNote({ ok: r.ok, text: r.ok ? `${tool.label} opened` : r.message });
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
      setConfirmPower(null);
    }
  };

  return (
    <Panel
      id="tools"
      icon={Wrench}
      title="Quick Tools"
      order={order}
      area="tools"
      className="dp-tools"
      badge={
        <button type="button" className="dp-chip-btn" onClick={() => setManaging(true)} disabled={!tools}>
          <Plus size={12} aria-hidden="true" /> Manage
        </button>
      }
    >
      {confirmPower ? (
        <div className="dp-confirm2" role="alertdialog" aria-label="Confirm shutdown">
          <p>Shut down this PC in 30 seconds?</p>
          <div>
            <button type="button" className="dp-btn dp-btn--ghost" onClick={() => setConfirmPower(null)} autoFocus>
              Cancel
            </button>
            <button type="button" className="dp-btn dp-btn--danger" onClick={() => void open(confirmPower, true)} disabled={busy !== null}>
              Shut down
            </button>
          </div>
        </div>
      ) : tools === null ? (
        <p className="dp-empty2">Loading tools…</p>
      ) : tools.length ? (
        <div className="dp-tools__grid">
          {tools.map((tool) => {
            const Icon = ICONS[tool.icon] ?? AppWindow;
            return (
              <button key={tool.id} type="button" className={`dp-tool ${'power' in tool.open ? 'is-power' : ''}`} onClick={() => void open(tool)} disabled={busy !== null} title={tool.label}>
                {busy === tool.id ? <Loader2 size={18} className="dp-spin" aria-hidden="true" /> : <Icon size={18} aria-hidden="true" />}
                <span>{tool.label}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="dp-empty2">No tools yet — add one with Manage.</p>
      )}
      {shutdownPending ? (
        <div className="dp-confirm2 is-danger" role="alert">
          <p>Shutting down in 30 seconds.</p>
          <div>
            <button
              type="button"
              className="dp-btn dp-btn--primary"
              autoFocus
              onClick={async () => {
                const r = await pcAction({ action: 'cancel_shutdown' });
                setShutdownPending(false);
                setNote({ ok: r.ok, text: r.ok ? 'Shutdown cancelled' : r.message });
              }}
            >
              Cancel shutdown
            </button>
          </div>
        </div>
      ) : null}
      {note ? (
        <p className={`dp-tools__note ${note.ok ? 'is-ok' : 'is-bad'}`} role="status">
          {note.text}
        </p>
      ) : null}
      {managing && tools ? (
        <ManageTools
          tools={tools}
          onClose={() => setManaging(false)}
          onSaved={(next) => {
            setTools(next);
            setManaging(false);
            logEvent('info', 'Quick tools edited');
          }}
        />
      ) : null}
    </Panel>
  );
}

export default memo(QuickToolsPanel);

const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'tool';

/** Add / remove whitelist entries. New entries open an app by name or a web link, never a command line. */
function ManageTools({ tools, onClose, onSaved }: { tools: Tool[]; onClose: () => void; onSaved: (tools: Tool[]) => void }) {
  const [list, setList] = useState<Tool[]>(tools);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<'app' | 'url'>('app');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const add = () => {
    const name = label.trim();
    const value = target.trim();
    if (!name || !value) return setError('Give the tool a name and what it opens.');
    if (kind === 'url' && !/^https?:\/\//i.test(value)) return setError('Links must start with http:// or https://');
    let id = slug(name);
    while (list.some((t) => t.id === id)) id = `${id.slice(0, 28)}-${Math.floor(Math.random() * 90 + 10)}`;
    setList([...list, { id, label: name.slice(0, 24), icon: kind === 'url' ? 'globe' : 'app', open: kind === 'url' ? { url: value } : { app: value } }]);
    setLabel('');
    setTarget('');
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved((await api.tools.save(list)).tools);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const describe = (t: Tool) => ('app' in t.open ? `app: ${t.open.app}` : 'url' in t.open ? t.open.url : 'shutdown (asks first)');

  return (
    <Modal
      title="Manage quick tools"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="dp-btn dp-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="dp-btn dp-btn--primary" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 size={14} className="dp-spin" aria-hidden="true" /> : null} Save
          </button>
        </>
      }
    >
      <p className="dp-hint">The server only opens what is listed here: an app by its name (as in the Start menu) or a web link. It never runs typed commands.</p>
      <ul className="dp-manage">
        {list.map((t) => (
          <li key={t.id}>
            <span>
              <strong>{t.label}</strong>
              <small>{describe(t)}</small>
            </span>
            <button type="button" className="dp-icon-btn dp-icon-btn--sm" aria-label={`Remove ${t.label}`} onClick={() => setList(list.filter((x) => x.id !== t.id))}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <div className="dp-manage__add">
        <input className="dp-input" placeholder="Name (e.g. Paint)" value={label} maxLength={24} onChange={(e) => setLabel(e.target.value)} aria-label="Tool name" />
        <select className="dp-input" value={kind} onChange={(e) => setKind(e.target.value as 'app' | 'url')} aria-label="Opens">
          <option value="app">App</option>
          <option value="url">Web link</option>
        </select>
        <input
          className="dp-input"
          placeholder={kind === 'app' ? 'App name (e.g. paint)' : 'https://…'}
          value={target}
          maxLength={kind === 'app' ? 40 : 500}
          onChange={(e) => setTarget(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          aria-label={kind === 'app' ? 'App name' : 'Link'}
        />
        <button type="button" className="dp-btn dp-btn--ghost" onClick={add}>
          <Plus size={14} aria-hidden="true" /> Add
        </button>
      </div>
      {error ? (
        <p className="dp-inline-error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
