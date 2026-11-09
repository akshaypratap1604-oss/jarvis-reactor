import { api, ApiError } from '../lib/api';
import { MOCK_NOTES } from '../data/mock.js';

/**
 * Note service for the NOTES panel.
 *
 * Talks to /api/notes (SQLite on the server). When the backend is offline it works on a
 * session-only copy of MOCK_NOTES (negative ids, never sent to the API).
 * Every call resolves with { data, source }.
 *
 * TODO: Swap the storage on the server side (server/src/routes/data.ts) to sync notes
 * elsewhere; keep this signature so the panel does not change.
 *
 * @typedef {import('../lib/api').Note} Note
 * @typedef {'live' | 'mock'} Source
 */

/** @type {Note[] | null} */
let local = null;
let nextLocalId = -1000;
const localNotes = () => (local ??= MOCK_NOTES.map((n) => ({ ...n })));

/**
 * @template T
 * @param {() => Promise<T>} remote
 * @param {() => T} offline
 * @returns {Promise<{ data: T, source: Source }>}
 */
async function withFallback(remote, offline) {
  try {
    return { data: await remote(), source: 'live' };
  } catch (err) {
    if (err instanceof ApiError && err.offline) return { data: offline(), source: 'mock' };
    throw err;
  }
}

/** @param {AbortSignal} [signal] */
export const listNotes = (signal) =>
  withFallback(
    () => api.notes.list(undefined, signal).then((r) => r.items),
    () => localNotes().map((n) => ({ ...n })),
  );

/** @param {{ title: string, text: string }} input */
export const createNote = (input) =>
  withFallback(
    () => api.notes.create(input),
    () => {
      const now = new Date().toISOString();
      const note = { id: nextLocalId--, title: input.title, text: input.text, createdAt: now, updatedAt: now };
      local = [note, ...localNotes()];
      return { ...note };
    },
  );

/**
 * @param {number} id
 * @param {{ title?: string, text?: string }} patch
 */
export async function updateNote(id, patch) {
  const offline = () => {
    let updated = null;
    local = localNotes().map((n) => (n.id === id ? (updated = { ...n, ...patch, updatedAt: new Date().toISOString() }) : n));
    return updated;
  };
  if (id < 0) return { data: offline(), source: /** @type {Source} */ ('mock') };
  return withFallback(() => api.notes.update(id, patch), offline);
}

/** @param {number} id */
export async function removeNote(id) {
  const offline = () => {
    local = localNotes().filter((n) => n.id !== id);
    return true;
  };
  if (id < 0) return { data: offline(), source: /** @type {Source} */ ('mock') };
  return withFallback(() => api.notes.remove(id).then(() => true), offline);
}
