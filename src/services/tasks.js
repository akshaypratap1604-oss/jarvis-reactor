import { api, ApiError } from '../lib/api';
import { MOCK_TASKS } from '../data/mock.js';

/**
 * Task service for the TASKS panel.
 *
 * Talks to /api/tasks (SQLite on the server). When the backend is offline it works on a
 * session-only copy of MOCK_TASKS so the panel stays usable; those items have negative ids
 * and are never sent to the API. Every call resolves with { data, source }.
 *
 * TODO: To sync with another task service (e.g. Google Tasks), implement it on the server
 * behind /api/tasks (see README) so this file and the panel do not change.
 *
 * @typedef {import('../lib/api').Task} Task
 * @typedef {import('../lib/api').TaskStatus} TaskStatus
 * @typedef {'live' | 'mock'} Source
 */

/** @type {Task[] | null} */
let local = null;
let nextLocalId = -1000;
const localTasks = () => (local ??= MOCK_TASKS.map((t) => ({ ...t })));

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
export const listTasks = (signal) =>
  withFallback(
    () => api.tasks.list(signal).then((r) => r.items),
    () => localTasks().map((t) => ({ ...t })),
  );

/** @param {{ title: string, status?: TaskStatus, estimate?: string | null }} input */
export const createTask = (input) =>
  withFallback(
    () => api.tasks.create(input),
    () => {
      const status = input.status ?? 'pending';
      /** @type {Task} */
      const task = {
        id: nextLocalId--,
        title: input.title,
        status,
        done: status === 'completed',
        estimate: input.estimate ?? null,
        createdAt: new Date().toISOString(),
      };
      local = [task, ...localTasks()];
      return { ...task };
    },
  );

/**
 * @param {number} id
 * @param {{ title?: string, status?: TaskStatus, estimate?: string | null }} patch
 */
export async function updateTask(id, patch) {
  const offline = () => {
    let updated = null;
    local = localTasks().map((t) => {
      if (t.id !== id) return t;
      const status = patch.status ?? t.status;
      updated = { ...t, ...patch, status, done: status === 'completed' };
      return updated;
    });
    return updated;
  };
  if (id < 0) return { data: offline(), source: /** @type {Source} */ ('mock') };
  return withFallback(() => api.tasks.update(id, patch), offline);
}

/** @param {number} id */
export async function removeTask(id) {
  const offline = () => {
    local = localTasks().filter((t) => t.id !== id);
    return true;
  };
  if (id < 0) return { data: offline(), source: /** @type {Source} */ ('mock') };
  return withFallback(() => api.tasks.remove(id).then(() => true), offline);
}
