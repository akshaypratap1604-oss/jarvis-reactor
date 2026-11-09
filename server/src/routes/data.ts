import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import type { EventLog } from '../events.js';
import type { ActivityLog } from '../activity.js';
import type { Hub } from '../hub.js';
import { notFound } from '../lib/errors.js';
import { IdParam, NoteCreate, NoteQuery, NoteUpdate, TaskCreate, TaskUpdate } from '../schemas.js';

/** Tasks and notes CRUD, both backed by SQLite. Changes are noted in the system log (titles only). */
export async function dataRoutes(app: FastifyInstance, { db, log, activity, hub }: { db: Db; log?: EventLog; activity?: ActivityLog; hub?: Hub }) {
  // Dashboard task changes also go to the shared activity log (the Telegram bot's /status shows them).
  const note = (text: string) => activity?.add({ source: 'dashboard', type: 'task', text, status: 'done' });
  app.get('/api/tasks', async () => ({ items: db.tasks.list() }));

  app.post('/api/tasks', async (req, reply) => {
    const task = db.tasks.create(TaskCreate.parse(req.body));
    log?.add('info', `Task added: ${task.title}`);
    note(`Task added: ${task.title}`);
    return reply.status(201).send(task);
  });

  app.patch('/api/tasks/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const patch = TaskUpdate.parse(req.body);
    const before = db.tasks.list().find((t) => t.id === id);
    const task = db.tasks.update(id, patch);
    if (!task) throw notFound('Task');
    if (before && !before.done && task.done) {
      log?.add('info', `Task completed: ${task.title}`);
      note(`Task completed: ${task.title}`);
    }
    return task;
  });

  app.delete('/api/tasks/:id', async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const gone = db.tasks.list().find((t) => t.id === id);
    if (!db.tasks.remove(id)) throw notFound('Task');
    if (gone) note(`Task deleted: ${gone.title}`);
    return reply.status(204).send();
  });

  app.get('/api/notes', async (req) => {
    const { q } = NoteQuery.parse(req.query);
    return { items: db.notes.list(q || undefined) };
  });

  app.post('/api/notes', async (req, reply) => {
    const { title, text } = NoteCreate.parse(req.body);
    const note = db.notes.create(title, text);
    log?.add('info', `Note saved: ${note.title || 'Untitled'}`);
    hub?.broadcast({ type: 'notes:changed' });
    return reply.status(201).send(note);
  });

  app.patch('/api/notes/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const note = db.notes.update(id, NoteUpdate.parse(req.body));
    if (!note) throw notFound('Note');
    return note;
  });

  app.delete('/api/notes/:id', async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    if (!db.notes.remove(id)) throw notFound('Note');
    return reply.status(204).send();
  });
}
