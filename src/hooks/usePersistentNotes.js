import { useCallback, useEffect, useState } from 'react';
import { mockNotes } from '../data/mock.js';

const STORAGE_KEY = 'jarvis-cyan-notes-v1';

const dateLabel = (date = new Date()) =>
  date
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    .toUpperCase();

function seedNotes() {
  return mockNotes.slice(0, 4).map((note, index) => ({
    id: note.id,
    title: note.title,
    subtitle: note.body,
    date: index === 3 ? 'YESTERDAY' : `TODAY · ${note.updated}`,
  }));
}

function loadNotes() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedNotes();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return seedNotes();
    return parsed
      .filter((note) => note && typeof note.title === 'string')
      .map((note) => ({
        id: note.id ?? `cyan-note-${Math.random().toString(36).slice(2)}`,
        title: note.title,
        subtitle: note.subtitle ?? note.body ?? 'Captured from the AI dashboard.',
        date: note.date ?? dateLabel(),
      }));
  } catch {
    return seedNotes();
  }
}

export default function usePersistentNotes() {
  const [notes, setNotes] = useState(loadNotes);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch {
      // The dashboard still works when storage is unavailable.
    }
  }, [notes]);

  const addNote = useCallback((title) => {
    const value = String(title ?? '').trim();
    if (!value) return;
    setNotes((current) => [
      {
        id: `cyan-note-${Date.now()}`,
        title: value,
        subtitle: 'Captured from the AI dashboard.',
        date: dateLabel(),
      },
      ...current,
    ]);
  }, []);

  const deleteNote = useCallback((id) => {
    setNotes((current) => current.filter((note) => note.id !== id));
  }, []);

  return { notes, addNote, deleteNote };
}
