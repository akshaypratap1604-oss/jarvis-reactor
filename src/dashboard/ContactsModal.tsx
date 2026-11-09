import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, AtSign, Download, MessageCircle, Pencil, Phone, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { api, type PhoneAction } from '../lib/api';
import { checkContact, formatPhone, needsFix, useContactsStore, type Contact, type FormInput } from '../store/contacts';
import { errorText, useResource } from './hooks';
import Modal from './Modal';

const EMPTY: FormInput = { name: '', aliases: '', phone: '', whatsapp: '', whatsappSame: true, instagram: '' };

const toForm = (c: Contact): FormInput => ({
  name: c.name,
  aliases: c.aliases.join(', '),
  phone: c.phone,
  whatsapp: c.whatsappSame ? '' : c.whatsapp,
  whatsappSame: c.whatsappSame,
  instagram: c.instagram,
});

/** First letter for the avatar (any script). */
const initial = (name: string) => Array.from(name.trim())[0]?.toUpperCase() ?? '?';

/**
 * CONTACTS: a fixed-height dialog. Top: search, counter, Add / Export / Import. The saved list always
 * shows below and scrolls on its own; the Add / Edit form opens above it only when asked for.
 * Data: store/contacts.ts -> /api/contacts (server/data/contacts.json, shared with the Telegram bot). Edit updates the same contact by id.
 */
export default function ContactsModal({ onClose }: { onClose: () => void }) {
  const { contacts, add, update, remove, importJson, exportJson } = useContactsStore();
  // Opening the dialog re-reads the server list (the live stream keeps it fresh afterwards).
  useEffect(() => {
    void useContactsStore.getState().load();
  }, []);
  const devices = useResource((signal) => api.devices.list(signal), 8000);
  const phoneReady = Boolean(devices.data?.active);
  const [query, setQuery] = useState('');
  /** null = form closed, 'new' = adding, otherwise the id of the contact being edited. */
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormInput>(EMPTY);
  const [confirmWarn, setConfirmWarn] = useState(false);
  const [toDelete, setToDelete] = useState<Contact | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const loaded = useContactsStore((s) => s.loaded);
  const loadError = useContactsStore((s) => s.error);
  const [flash, setFlash] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const editingContact = editing && editing !== 'new' ? contacts.find((c) => c.id === editing) ?? null : null;
  const others = useMemo(() => contacts.filter((c) => c.id !== editing), [contacts, editing]);
  const check = useMemo(() => checkContact(form, others), [form, others]);
  const touched = Boolean(form.name.trim() || form.phone.trim() || form.instagram.trim());

  // Name, aliases, phone / WhatsApp digits and Instagram username; the store keeps the list A to Z.
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    const digits = q.replace(/\D/g, '');
    const handle = q.replace(/^@/, '');
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.aliases.some((a) => a.toLowerCase().includes(q)) ||
        (handle && c.instagram.includes(handle)) ||
        (digits.length >= 3 && (c.phone.replace(/\D/g, '').includes(digits) || c.whatsapp.replace(/\D/g, '').includes(digits))),
    );
  }, [contacts, query]);

  useEffect(() => {
    if (editing) nameRef.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (!flash) return undefined;
    const t = window.setTimeout(() => setFlash(null), 1600);
    return () => window.clearTimeout(t);
  }, [flash]);

  const openForm = (c: Contact | null) => {
    setForm(c ? toForm(c) : EMPTY);
    setEditing(c ? c.id : 'new');
    setConfirmWarn(false);
    setNotice(null);
  };
  const closeForm = () => {
    setEditing(null);
    setForm(EMPTY);
    setConfirmWarn(false);
  };

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!check.draft || saving) return;
    if (check.warnings.length && !confirmWarn) {
      setConfirmWarn(true);
      return;
    }
    setSaving(true);
    try {
      if (editing === 'new') {
        const c = await add(check.draft);
        setFlash(c.id);
        setNotice({ ok: true, text: `${c.name} added.` });
      } else if (editing && editingContact) {
        const c = await update(editing, check.draft); // same id: the contact is changed in place, never duplicated
        setFlash(c.id);
        setNotice({ ok: true, text: `${c.name} updated.` });
      }
      closeForm();
    } catch (err) {
      setNotice({ ok: false, text: errorText(err) }); // the form stays open with what was typed
    } finally {
      setSaving(false);
    }
  };

  const onExport = () => {
    const blob = new Blob([exportJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jarvis-contacts-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error('That file is too large for a contacts list.');
      const r = await importJson(await file.text());
      setNotice({ ok: true, text: `Imported ${r.added} contact${r.added === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} already saved` : ''}${r.invalid ? `, ${r.invalid} invalid skipped` : ''}.` });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof SyntaxError ? 'That file is not valid JSON.' : errorText(err) });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  // Quick actions on the active phone: Call dials, WhatsApp / Instagram open the chat / profile.
  const quick = async (key: string, action: PhoneAction, done: string) => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await api.devices.act(action);
      setNotice({ ok: res.ok, text: res.ok ? done : res.message });
    } catch (err) {
      setNotice({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };
  const offTitle = phoneReady ? undefined : 'Connect a phone first (Devices)';

  const confirmDelete = async () => {
    if (!toDelete) return;
    const gone = toDelete;
    setToDelete(null);
    try {
      await remove(gone.id);
      if (editing === gone.id) closeForm();
      setNotice({ ok: true, text: `${gone.name} deleted.` });
    } catch (err) {
      setNotice({ ok: false, text: errorText(err) });
    }
  };

  return (
    <Modal title="Contacts" onClose={onClose} wide className="dp-modal2--contacts">
      <div className="dp-ct">
        <div className="dp-ct__bar">
          <label className="dp-ct__search">
            <Search size={14} aria-hidden="true" />
            <input className="dp-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, alias, number, @instagram" aria-label="Search contacts" />
          </label>
          <button type="button" className="dp-btn dp-btn--primary dp-btn--sm" onClick={() => openForm(null)}>
            <Plus size={13} aria-hidden="true" /> Add contact
          </button>
          <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={onExport} disabled={!contacts.length} title="Download all contacts as a JSON file">
            <Download size={13} aria-hidden="true" /> Export
          </button>
          <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={() => fileRef.current?.click()} title="Add contacts from a JSON file exported here">
            <Upload size={13} aria-hidden="true" /> Import
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void onImport(e.target.files?.[0])} />
        </div>
        <p className="dp-ct__count" aria-live="polite">
          {contacts.length} contact{contacts.length === 1 ? '' : 's'}
          {query.trim() ? ` · ${shown.length} shown` : ''}
          {!phoneReady ? <span className="dp-ct__off"> · quick actions need a connected phone</span> : null}
        </p>

        {editing ? (
          <form className="dp-ct__form" onSubmit={(e) => void onSave(e)} noValidate aria-label={editing === 'new' ? 'Add contact' : 'Edit contact'}>
            <div className="dp-ct__form-head">
              <h3 className="dp-dev__h">{editing === 'new' ? 'Add contact' : `Edit ${editingContact?.name ?? 'contact'}`}</h3>
              <button type="button" className="dp-icon-btn dp-icon-btn--sm" aria-label="Close form" onClick={closeForm}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <div className="dp-ct__grid">
              <label className="dp-persona__field">
                <span>Name (one person)</span>
                <input ref={nameRef} className="dp-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Papa" maxLength={40} required aria-invalid={check.errors.includes('Name is required.') && touched} />
              </label>
              <label className="dp-persona__field">
                <span>Aliases (comma separated)</span>
                <input className="dp-input" value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value })} placeholder="dad, pitaji" maxLength={300} />
              </label>
              <label className="dp-persona__field">
                <span>Phone number</span>
                <input className="dp-input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="98765 43210 (+91 added)" inputMode="tel" maxLength={24} />
              </label>
              <label className="dp-persona__field">
                <span>WhatsApp number</span>
                <input
                  className="dp-input"
                  value={form.whatsappSame ? form.phone : form.whatsapp}
                  onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
                  placeholder="Same as phone"
                  inputMode="tel"
                  maxLength={24}
                  disabled={form.whatsappSame}
                />
              </label>
              <label className="dp-ct__check">
                <input type="checkbox" checked={form.whatsappSame} onChange={(e) => setForm({ ...form, whatsappSame: e.target.checked, whatsapp: e.target.checked ? '' : form.phone })} />
                Same as phone
              </label>
              <label className="dp-persona__field">
                <span>Instagram username</span>
                <input className="dp-input" value={form.instagram} onChange={(e) => setForm({ ...form, instagram: e.target.value })} placeholder="@rahul.sharma" maxLength={60} autoCapitalize="off" spellCheck={false} />
              </label>
            </div>
            {touched && check.errors.length ? (
              <ul className="dp-ct__msgs dp-ct__msgs--err" role="alert">
                {check.errors.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            ) : null}
            {check.warnings.length ? (
              <ul className="dp-ct__msgs dp-ct__msgs--warn" role="status">
                {check.warnings.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            ) : null}
            <div className="dp-persona__actions">
              <button type="submit" className="dp-btn dp-btn--primary dp-btn--sm" disabled={!check.draft || saving}>
                {confirmWarn && check.warnings.length ? 'Save anyway' : editing === 'new' ? 'Save contact' : 'Save changes'}
              </button>
              <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={closeForm}>
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        <div className="dp-ct__scroll dp-cyan-scroll">
          {!loaded ? (
            <p className="dp-ct__empty">Loading contacts…</p>
          ) : loadError && contacts.length === 0 ? (
            <p className="dp-ct__empty">
              {loadError}{' '}
              <button type="button" className="dp-chip-btn" onClick={() => void useContactsStore.getState().load()}>
                Retry
              </button>
            </p>
          ) : contacts.length === 0 ? (
            <p className="dp-ct__empty">No contacts yet. Add your first contact.</p>
          ) : shown.length === 0 ? (
            <p className="dp-ct__empty">No contact matches “{query.trim()}”.</p>
          ) : (
            <ul className="dp-ct__list">
              {shown.map((c) => (
                <li key={c.id} className={`dp-ct__row ${editing === c.id ? 'is-active' : ''} ${flash === c.id ? 'is-flash' : ''}`}>
                  <span className="dp-ct__avatar" aria-hidden="true">
                    {initial(c.name)}
                  </span>
                  <span className="dp-ct__main">
                    <span className="dp-ct__name-line">
                      <strong className="dp-ct__name">{c.name}</strong>
                      {c.aliases.map((a) => (
                        <span key={a} className="dp-ct__chip">
                          {a}
                        </span>
                      ))}
                    </span>
                    <span className="dp-ct__meta">
                      {c.phone ? (
                        <span>
                          <Phone size={11} aria-hidden="true" /> {formatPhone(c.phone)}
                        </span>
                      ) : (
                        <span className="dp-ct__none">no phone</span>
                      )}
                      {c.whatsapp && c.whatsapp !== c.phone ? (
                        <span>
                          <MessageCircle size={11} aria-hidden="true" /> {formatPhone(c.whatsapp)}
                        </span>
                      ) : null}
                      {c.instagram ? (
                        <span>
                          <AtSign size={11} aria-hidden="true" />
                          {c.instagram}
                        </span>
                      ) : null}
                    </span>
                    {needsFix(c) ? (
                      <span className="dp-ct__fix">
                        <AlertTriangle size={11} aria-hidden="true" /> Needs a fix: one person per contact and valid details. Press Edit.
                      </span>
                    ) : null}
                  </span>
                  <span className="dp-ct__btns">
                    <button type="button" className="dp-chip-btn" title={offTitle ?? `Call ${c.name}`} disabled={!phoneReady || !c.phone || busy !== null} onClick={() => void quick(`call:${c.id}`, { action: 'call', number: c.phone, confirm: true }, `Calling ${c.name}`)}>
                      <Phone size={12} aria-hidden="true" /> Call
                    </button>
                    <button
                      type="button"
                      className="dp-chip-btn"
                      title={offTitle ?? `Open ${c.name}'s WhatsApp chat on the phone`}
                      disabled={!phoneReady || !c.whatsapp || busy !== null}
                      onClick={() => void quick(`wa:${c.id}`, { action: 'open_url', url: `https://wa.me/${c.whatsapp.replace(/\D/g, '')}` }, `Opened ${c.name}'s WhatsApp chat`)}
                    >
                      <MessageCircle size={12} aria-hidden="true" /> WhatsApp
                    </button>
                    <button
                      type="button"
                      className="dp-chip-btn"
                      title={offTitle ?? `Open @${c.instagram} on the phone`}
                      disabled={!phoneReady || !c.instagram || busy !== null}
                      onClick={() => void quick(`ig:${c.id}`, { action: 'open_url', url: `https://www.instagram.com/${c.instagram}/` }, `Opened @${c.instagram}`)}
                    >
                      <AtSign size={12} aria-hidden="true" /> Instagram
                    </button>
                    <button type="button" className="dp-icon-btn dp-icon-btn--sm" aria-label={`Edit ${c.name}`} title="Edit" onClick={() => openForm(c)}>
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    <button type="button" className="dp-icon-btn dp-icon-btn--sm dp-ct__del" aria-label={`Delete ${c.name}`} title="Delete" onClick={() => setToDelete(c)}>
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {notice ? (
          <p className={notice.ok ? 'dp-hint dp-dev__ok' : 'dp-inline-error'} role={notice.ok ? 'status' : 'alert'}>
            {notice.text}
          </p>
        ) : null}

        {toDelete ? (
          <div className="dp-ct__confirm" role="presentation" onClick={() => setToDelete(null)}>
            <div
              className="dp-ct__confirm-box"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="dp-ct-del-title"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setToDelete(null);
                }
              }}
            >
              <p id="dp-ct-del-title" className="dp-ct__confirm-title">
                Delete {toDelete.name}?
              </p>
              <p className="dp-hint">This removes the contact everywhere (dashboard, voice and the Telegram bot).</p>
              <div className="dp-persona__actions">
                <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={() => setToDelete(null)} autoFocus>
                  Cancel
                </button>
                <button type="button" className="dp-btn dp-btn--danger dp-btn--sm" onClick={() => void confirmDelete()}>
                  <Trash2 size={13} aria-hidden="true" /> Delete
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
