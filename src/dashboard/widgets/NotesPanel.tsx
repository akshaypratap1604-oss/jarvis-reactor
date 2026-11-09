import { memo, useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, StickyNote, Trash2 } from 'lucide-react';
import { api, ApiError, type Note } from '../../lib/api';
import { useJarvisStore } from '../../store/jarvis';
import Modal from '../Modal';
import Panel from '../Panel';

const COLORS = ['cyan', 'violet', 'amber', 'green', 'pink'] as const;
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Request failed');
const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

/** NOTES: stored on the server (/api/notes). Click a note to edit it. */
function NotesPanel({ order }: { order: number }) {
  const connection = useJarvisStore((s) => s.connection);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Note | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setNotes((await api.notes.list()).items);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (connection === 'online') void load();
  }, [connection, load]);

  // A note saved from the Telegram bot (or another tab) arrives as a /ws event.
  useEffect(() => {
    const onChange = () => void load();
    window.addEventListener('jarvis:notes-changed', onChange);
    return () => window.removeEventListener('jarvis:notes-changed', onChange);
  }, [load]);

  return (
    <Panel
      id="notes"
      icon={StickyNote}
      title="Notes"
      order={order}
      area="notes"
      className="dp-notes2"
      badge={
        <button type="button" className="dp-chip-btn" onClick={() => setEditing('new')}>
          <Plus size={12} aria-hidden="true" /> New note
        </button>
      }
    >
      {error ? (
        <p className="dp-inline-error" role="alert">
          {error}
        </p>
      ) : null}
      {notes === null ? (
        <p className="dp-empty2">{error ? '' : 'Loading notes…'}</p>
      ) : notes.length ? (
        <ul className="dp-notelist dp-cyan-scroll">
          {notes.map((n) => (
            <li key={n.id}>
              <button type="button" className="dp-note2" onClick={() => setEditing(n)}>
                <span className={`dp-note2__icon is-${COLORS[n.id % COLORS.length]}`} aria-hidden="true">
                  <StickyNote size={14} />
                </span>
                <span className="dp-note2__main">
                  <span className="dp-note2__title">{n.title || n.text.split('\n')[0] || 'Untitled'}</span>
                  <span className="dp-note2__preview">{n.title ? n.text : n.text.split('\n').slice(1).join(' ')}</span>
                </span>
                <time className="dp-note2__time dp-num" dateTime={n.updatedAt}>
                  {stamp(n.updatedAt)}
                </time>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dp-empty2">No notes yet — add one with New note.</p>
      )}

      {editing ? (
        <NoteEditor
          note={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setNotes((list) => [saved, ...(list ?? []).filter((n) => n.id !== saved.id)]);
            setEditing(null);
          }}
          onDeleted={(id) => {
            setNotes((list) => list?.filter((n) => n.id !== id) ?? null);
            setEditing(null);
          }}
        />
      ) : null}
    </Panel>
  );
}

export default memo(NotesPanel);

function NoteEditor({ note, onClose, onSaved, onDeleted }: { note: Note | null; onClose: () => void; onSaved: (n: Note) => void; onDeleted: (id: number) => void }) {
  const [title, setTitle] = useState(note?.title ?? '');
  const [text, setText] = useState(note?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!title.trim() && !text.trim()) return setError('Write a title or some text.');
    setBusy(true);
    setError(null);
    try {
      onSaved(note ? await api.notes.update(note.id, { title: title.trim(), text: text.trim() }) : await api.notes.create({ title: title.trim(), text: text.trim() }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!note) return;
    setBusy(true);
    try {
      await api.notes.remove(note.id);
      onDeleted(note.id);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={note ? 'Edit note' : 'New note'}
      onClose={onClose}
      footer={
        confirmDelete ? (
          <>
            <span className="dp-modal2__ask">Delete this note?</span>
            <button type="button" className="dp-btn dp-btn--ghost" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
            <button type="button" className="dp-btn dp-btn--danger" onClick={() => void remove()} disabled={busy}>
              Delete
            </button>
          </>
        ) : (
          <>
            {note ? (
              <button type="button" className="dp-btn dp-btn--ghost dp-modal2__left" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={14} aria-hidden="true" /> Delete
              </button>
            ) : null}
            <button type="button" className="dp-btn dp-btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="dp-btn dp-btn--primary" onClick={() => void save()} disabled={busy}>
              {busy ? <Loader2 size={14} className="dp-spin" aria-hidden="true" /> : null} Save
            </button>
          </>
        )
      }
    >
      <input className="dp-input" placeholder="Title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} aria-label="Title" data-autofocus />
      <textarea className="dp-input dp-note-editor" placeholder="Write your note…" value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} aria-label="Note text" rows={10} />
      {error ? (
        <p className="dp-inline-error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
