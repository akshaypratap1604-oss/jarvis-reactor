import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { ChatMessage, Note, Task, TaskPriorityValue, TaskStatusValue } from './schemas.js';

/** How many chat messages are kept and sent back to the model as context. */
export const CHAT_CONTEXT_LIMIT = 20;

type TaskRow = { id: number; title: string; done: number; status: TaskStatusValue; estimate: string | null; due: string | null; priority: TaskPriorityValue; created_at: string };
type NoteRow = { id: number; title: string; text: string; created_at: string; updated_at: string };
type MessageRow = { id: number; role: 'user' | 'assistant'; content: string; provider: string | null; created_at: string };

const toTask = (r: TaskRow): Task => ({
  id: r.id,
  title: r.title,
  done: r.status === 'completed',
  status: r.status,
  estimate: r.estimate,
  due: r.due ?? null,
  priority: r.priority ?? 'medium',
  createdAt: r.created_at,
});
const toNote = (r: NoteRow): Note => ({
  id: r.id,
  title: r.title,
  text: r.text,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const toMessage = (r: MessageRow): ChatMessage => ({
  id: r.id,
  role: r.role,
  content: r.content,
  provider: r.provider ?? null,
  createdAt: r.created_at,
});

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Adds columns introduced after the first release to databases created before them. */
function migrate(db: Database.Database) {
  const columns = (table: string) =>
    new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));

  const task = columns('tasks');
  if (!task.has('status')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'`);
    db.exec(`UPDATE tasks SET status = 'completed' WHERE done = 1`);
  }
  if (!task.has('estimate')) db.exec('ALTER TABLE tasks ADD COLUMN estimate TEXT');
  // Dashboard v2: due date/time (ISO) and priority.
  if (!task.has('due')) db.exec('ALTER TABLE tasks ADD COLUMN due TEXT');
  if (!task.has('priority')) db.exec(`ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'`);

  const note = columns('notes');
  if (!note.has('title')) db.exec(`ALTER TABLE notes ADD COLUMN title TEXT NOT NULL DEFAULT ''`);
  if (!note.has('updated_at')) {
    // ALTER TABLE cannot use a non-constant default, so backfill from created_at.
    db.exec(`ALTER TABLE notes ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`);
    db.exec(`UPDATE notes SET updated_at = created_at WHERE updated_at = ''`);
  }

  // Which provider answered a chat message (shown as "via X" in the chat panel).
  const message = columns('messages');
  if (!message.has('provider')) db.exec('ALTER TABLE messages ADD COLUMN provider TEXT');
}

export function openDb(file: string) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      estimate TEXT,
      created_at TEXT NOT NULL DEFAULT (${NOW})
    );
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (${NOW}),
      updated_at TEXT NOT NULL DEFAULT (${NOW})
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL CHECK (role IN ('user','assistant')),
      content TEXT NOT NULL,
      provider TEXT,
      created_at TEXT NOT NULL DEFAULT (${NOW})
    );
  `);
  migrate(db);

  type TaskPatch = { id: number; title: string | null; status: string | null; estimate: string | null; setEstimate: number; due: string | null; setDue: number; priority: string | null };
  const q = {
    listTasks: db.prepare<[], TaskRow>(
      "SELECT * FROM tasks ORDER BY CASE status WHEN 'completed' THEN 1 ELSE 0 END, id DESC",
    ),
    insertTask: db.prepare<[string, string, number, string | null, string | null, string], TaskRow>(
      'INSERT INTO tasks (title, status, done, estimate, due, priority) VALUES (?, ?, ?, ?, ?, ?) RETURNING *',
    ),
    updateTask: db.prepare<[TaskPatch], TaskRow>(
      `UPDATE tasks SET
         title = COALESCE(@title, title),
         status = COALESCE(@status, status),
         done = CASE COALESCE(@status, status) WHEN 'completed' THEN 1 ELSE 0 END,
         estimate = CASE WHEN @setEstimate = 1 THEN @estimate ELSE estimate END,
         due = CASE WHEN @setDue = 1 THEN @due ELSE due END,
         priority = COALESCE(@priority, priority)
       WHERE id = @id RETURNING *`,
    ),
    deleteTask: db.prepare<[number]>('DELETE FROM tasks WHERE id = ?'),

    listNotes: db.prepare<[], NoteRow>('SELECT * FROM notes ORDER BY updated_at DESC, id DESC'),
    searchNotes: db.prepare<[string, string], NoteRow>(
      "SELECT * FROM notes WHERE title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id DESC",
    ),
    insertNote: db.prepare<[string, string], NoteRow>('INSERT INTO notes (title, text) VALUES (?, ?) RETURNING *'),
    updateNote: db.prepare<[{ id: number; title: string | null; text: string | null }], NoteRow>(
      `UPDATE notes SET title = COALESCE(@title, title), text = COALESCE(@text, text), updated_at = ${NOW}
       WHERE id = @id RETURNING *`,
    ),
    deleteNote: db.prepare<[number]>('DELETE FROM notes WHERE id = ?'),

    recentMessages: db.prepare<[number], MessageRow>(
      'SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id ASC',
    ),
    insertMessage: db.prepare<[string, string, string | null], MessageRow>(
      'INSERT INTO messages (role, content, provider) VALUES (?, ?, ?) RETURNING *',
    ),
    pruneMessages: db.prepare<[number]>(
      'DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY id DESC LIMIT ?)',
    ),
    clearMessages: db.prepare('DELETE FROM messages'),
  };

  return {
    tasks: {
      list: () => q.listTasks.all().map(toTask),
      create: (input: { title: string; status: TaskStatusValue; estimate?: string | null; due?: string | null; priority?: TaskPriorityValue }) =>
        toTask(
          q.insertTask.get(input.title, input.status, input.status === 'completed' ? 1 : 0, input.estimate ?? null, input.due ?? null, input.priority ?? 'medium')!,
        ),
      update: (
        id: number,
        patch: { title?: string; done?: boolean; status?: TaskStatusValue; estimate?: string | null; due?: string | null; priority?: TaskPriorityValue },
      ) => {
        // `done` is a shorthand: true completes the task, false reopens it as pending.
        const status = patch.status ?? (patch.done === undefined ? null : patch.done ? 'completed' : 'pending');
        const row = q.updateTask.get({
          id,
          title: patch.title ?? null,
          status,
          estimate: patch.estimate ?? null,
          setEstimate: patch.estimate === undefined ? 0 : 1,
          due: patch.due ?? null,
          setDue: patch.due === undefined ? 0 : 1,
          priority: patch.priority ?? null,
        });
        return row ? toTask(row) : null;
      },
      remove: (id: number) => q.deleteTask.run(id).changes > 0,
    },
    notes: {
      list: (search?: string) => {
        if (!search) return q.listNotes.all().map(toNote);
        const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        return q.searchNotes.all(like, like).map(toNote);
      },
      create: (title: string, text: string) => toNote(q.insertNote.get(title, text)!),
      update: (id: number, patch: { title?: string; text?: string }) => {
        const row = q.updateNote.get({ id, title: patch.title ?? null, text: patch.text ?? null });
        return row ? toNote(row) : null;
      },
      remove: (id: number) => q.deleteNote.run(id).changes > 0,
    },
    messages: {
      recent: (limit = CHAT_CONTEXT_LIMIT) => q.recentMessages.all(limit).map(toMessage),
      add: (role: 'user' | 'assistant', content: string, provider: string | null = null) => {
        const row = toMessage(q.insertMessage.get(role, content, provider)!);
        q.pruneMessages.run(CHAT_CONTEXT_LIMIT);
        return row;
      },
      clear: () => void q.clearMessages.run(),
    },
    close: () => db.close(),
  };
}

export type Db = ReturnType<typeof openDb>;
