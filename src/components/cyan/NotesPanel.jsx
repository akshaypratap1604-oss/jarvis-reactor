import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, Plus, Trash2, X } from 'lucide-react';
import usePersistentNotes from '../../hooks/usePersistentNotes';
import CyanPanel from './CyanPanel';

export default function NotesPanel() {
  const { notes, addNote, deleteNote } = usePersistentNotes();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!draft.trim()) return;
    addNote(draft);
    setDraft('');
    setAdding(false);
  };

  return (
    <CyanPanel
      title="Notes"
      subtitle={`${notes.length} saved`}
      badge={`${notes.length} TOTAL`}
      className="cyan-notes-panel"
    >
      <ul className="cyan-notes-list cyan-scroll" aria-label="Notes">
        {notes.map((note) => (
          <li key={note.id} className="cyan-note">
            <div className="cyan-note-head">
              <h3>{note.title}</h3>
              <button
                type="button"
                className="cyan-task-delete"
                onClick={() => deleteNote(note.id)}
                aria-label={`Delete note: ${note.title}`}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
            <p>{note.subtitle}</p>
            <span className="cyan-note-date">
              <CalendarDays size={11} aria-hidden="true" />
              {note.date}
            </span>
          </li>
        ))}
        {notes.length === 0 ? <li className="cyan-empty">No notes saved.</li> : null}
      </ul>

      {adding ? (
        <form className="cyan-add-form" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Note title..."
            aria-label="New note title"
            autoComplete="off"
          />
          <button type="submit" className="cyan-mini-btn" disabled={!draft.trim()}>
            <Plus size={14} aria-hidden="true" />
            Add
          </button>
          <button
            type="button"
            className="cyan-icon-btn cyan-icon-btn--ghost"
            onClick={() => {
              setDraft('');
              setAdding(false);
            }}
            aria-label="Cancel new note"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </form>
      ) : (
        <button type="button" className="cyan-add-btn" onClick={() => setAdding(true)}>
          <Plus size={14} aria-hidden="true" />
          New Note
        </button>
      )}
    </CyanPanel>
  );
}
