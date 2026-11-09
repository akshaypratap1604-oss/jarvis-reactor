import React, { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { mockNotes } from '../../data/mock.js';
import Panel from './Panel';

const timeLabel = () =>
  new Date().toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });

export default function NotesPanel({ order }) {
  const [notes, setNotes] = useState(() => mockNotes.map((note) => ({ ...note })));
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return notes;
    return notes.filter((note) =>
      `${note.title} ${note.body}`.toLowerCase().includes(term)
    );
  }, [notes, query]);

  const handleAdd = (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setNotes((current) => [
      {
        id: `note-${Date.now()}`,
        title: text,
        body: 'Captured from the HUD console.',
        updated: timeLabel(),
      },
      ...current,
    ]);
    setDraft('');
  };

  return (
    <Panel
      title="Notes"
      subtitle={`${notes.length} saved`}
      order={order}
      className="hud-notes"
      actions={<span className="hud-badge">{notes.length} TOTAL</span>}
    >
      <div className="hud-search">
        <Search size={14} aria-hidden="true" />
        <label className="hud-visually-hidden" htmlFor="hud-note-search">
          Search notes
        </label>
        <input
          id="hud-note-search"
          className="hud-input hud-input--search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search notes..."
          autoComplete="off"
        />
      </div>

      <ul className="hud-list hud-scroll hud-list--notes" aria-label="Notes">
        {filtered.map((note) => (
          <li key={note.id} className="note-row">
            <div className="hud-row-between">
              <span className="note-title">{note.title}</span>
              <span className="hud-time">{note.updated}</span>
            </div>
            <p className="note-body">{note.body}</p>
          </li>
        ))}
        {filtered.length === 0 ? <li className="hud-empty">No notes match that search.</li> : null}
      </ul>

      <form className="hud-inline-form" onSubmit={handleAdd}>
        <label className="hud-visually-hidden" htmlFor="hud-note-input">
          New note
        </label>
        <input
          id="hud-note-input"
          className="hud-input"
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Add a note..."
          autoComplete="off"
        />
        <button type="submit" className="hud-icon-btn" aria-label="Add note" disabled={!draft.trim()}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </form>
    </Panel>
  );
}
