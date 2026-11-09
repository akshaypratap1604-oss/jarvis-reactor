/**
 * Live link between the Telegram bot and the dashboard (localhost only):
 *   GET  /api/activity                 { items, telegram }   newest first
 *   POST /api/activity                 add an entry from the dashboard / voice
 *   GET  /api/activity/stream          Server-Sent Events: snapshot, activity, contacts, telegram, chat
 *   GET  /api/activity/:id/image       the screenshot kept with an entry (PNG)
 *   GET  /api/telegram/status          { configured, linked, ownerLocked, connected, lastOkAt }  (never the token)
 *
 * Stream: every activity change carries an SSE id (a running number). EventSource sends it back as
 * Last-Event-ID when it reconnects and gets exactly what it missed; if that is no longer kept (or the
 * server restarted) it gets a fresh snapshot instead.
 */
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ActivityChange, ActivityLog } from '../activity.js';
import { notFound } from '../lib/errors.js';
import { localOnly } from '../lib/guard.js';
import type { Contact, ContactStore } from '../pc/contacts.js';
import type { TelegramStatus } from '../telegram/remote.js';

export type ChatMirror = { role: 'user' | 'assistant'; content: string; provider: string; createdAt: string; id: number };

export interface LiveDeps {
  activity: ActivityLog;
  contacts: ContactStore;
  telegram: () => TelegramStatus;
  onTelegram: (listener: (s: TelegramStatus) => void) => () => void;
  onChat: (listener: (messages: ChatMirror[]) => void) => () => void;
  allowedOrigins: string[];
  /** Telegram users / requests / access log for the TELEGRAM ACCESS window (pushed as 'access'). */
  access?: { snapshot: () => unknown; onChange: (listener: () => void) => () => void };
  /** Agent log + agent states (pushed as 'agent-event' / 'agents'). */
  agents?: { states: () => unknown; recent: (o: { limit: number }) => unknown[]; onChange: (listener: (e: { event?: unknown; states?: unknown }) => void) => () => void };
  /** Agent health (pushed as 'agent-health' after every check). */
  health?: { latest: () => unknown; onChange: (listener: (h: unknown) => void) => () => void };
}

const NewEntry = z.object({
  source: z.enum(['dashboard', 'voice']),
  type: z.enum(['task', 'command', 'message', 'call', 'status']),
  text: z.string().trim().min(1).max(300),
  status: z.enum(['pending', 'running', 'done', 'failed']).default('done'),
  result: z.string().max(400).optional(),
});
const IdParam = z.object({ id: z.coerce.number().int().positive() });
const HEARTBEAT_MS = 25_000;
const SNAPSHOT = 60;

export async function activityRoutes(app: FastifyInstance, deps: LiveDeps) {
  const { activity, contacts } = deps;
  const guarded = { preHandler: localOnly(deps.allowedOrigins) };

  app.get('/api/activity', guarded, async () => ({ items: activity.recent(SNAPSHOT), telegram: deps.telegram() }));

  app.post('/api/activity', { ...guarded, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    return reply.status(201).send(activity.add(NewEntry.parse(req.body)));
  });

  app.get('/api/telegram/status', guarded, async () => deps.telegram());

  app.get('/api/activity/:id/image', guarded, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const file = activity.imagePath(id);
    if (!file) throw notFound('Image');
    return reply.header('Content-Type', 'image/png').header('Cache-Control', 'private, max-age=86400').send(fs.createReadStream(file));
  });

  app.get('/api/activity/stream', guarded, (req, reply) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    const send = (event: string, data: unknown, id?: number) => {
      if (raw.destroyed || raw.writableEnded) return;
      raw.write(`${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    raw.write('retry: 3000\n\n');

    // Reconnect: replay what was missed; first connect (or too old): one snapshot.
    const last = Number(req.headers['last-event-id']);
    const missed = Number.isFinite(last) && last > 0 ? activity.since(last) : null;
    if (missed) for (const c of missed) send('activity', c.entry, c.seq);
    else send('snapshot', { items: activity.recent(SNAPSHOT), seq: activity.lastSeq }, activity.lastSeq || undefined);
    send('contacts', contacts.list());
    send('telegram', deps.telegram());
    if (deps.access) send('access', deps.access.snapshot());
    if (deps.agents) {
      send('agents', deps.agents.states());
      send('agent-events', deps.agents.recent({ limit: 200 })); // catch-up on every (re)connect; the page drops duplicates by id
    }
    if (deps.health?.latest()) send('agent-health', deps.health.latest());

    let accessTimer: NodeJS.Timeout | null = null;
    const offs = [
      // Access changes come in bursts (touch + record): one push per 300 ms is enough.
      deps.access?.onChange(() => {
        if (accessTimer) return;
        accessTimer = setTimeout(() => {
          accessTimer = null;
          send('access', deps.access!.snapshot());
        }, 300);
      }) ?? (() => {}),
      deps.health?.onChange((h) => send('agent-health', h)) ?? (() => {}),
      deps.agents?.onChange((e) => {
        if (e.event) send('agent-event', e.event);
        if (e.states) send('agents', e.states);
      }) ?? (() => {}),
      activity.onChange((c: ActivityChange) => send('activity', c.entry, c.seq)),
      contacts.onChange((list: Contact[]) => send('contacts', list)),
      deps.onTelegram((s) => send('telegram', s)),
      deps.onChat((messages) => send('chat', messages)),
    ];
    const beat = setInterval(() => {
      if (!raw.destroyed) raw.write(': ping\n\n');
      send('telegram', deps.telegram()); // "connected" also ends by time running out, not only by events
    }, HEARTBEAT_MS);
    const close = () => {
      clearInterval(beat);
      offs.forEach((off) => off());
    };
    req.raw.on('close', close);
    raw.on('close', close);
  });
}
