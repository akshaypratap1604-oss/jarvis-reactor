/**
 * The agent log and agent state (localhost only):
 *   GET  /api/agents/status                       [{ id, name, enabled, status, lastAction, lastAt }]
 *   GET  /api/agents/logs?agent=&limit=&errors=1  newest last (masked)
 *   POST /api/agents/logs   { events: [...] }     events from the dashboard / voice (same log as Telegram)
 *   POST /api/agents/:id/enabled  { enabled }     the AGENTS tab's on/off switch (also obeyed by Telegram)
 *   GET  /api/agents/health?refresh=1             { health: { <agent>: { ok, reason, hint, disabled } } }
 * Changes are pushed live on GET /api/activity/stream ("agent-event", "agents").
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { notFound } from '../lib/errors.js';
import { localOnly } from '../lib/guard.js';
import type { AgentLog } from '../agents/log.js';
import type { AgentHealth } from '../agents/health.js';
import { AGENT_IDS, type AgentId } from '../agents/shared.js';

const AgentIdSchema = z.enum(AGENT_IDS as [AgentId, ...AgentId[]]);
const Query = z.object({
  agent: AgentIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  errors: z.enum(['0', '1', 'true', 'false']).optional(),
});
const EventIn = z.object({
  id: z.string().regex(/^[\w-]{4,40}$/).optional(),
  agentId: AgentIdSchema,
  time: z.string().max(40).optional(),
  type: z.enum(['input', 'thought', 'action', 'result', 'error']),
  text: z.string().max(2000),
  source: z.enum(['voice', 'chat', 'manual']), // "telegram" events are only written by the server itself
});

export async function agentRoutes(app: FastifyInstance, { log, allowedOrigins, health }: { log: AgentLog; allowedOrigins: string[]; health?: AgentHealth }) {
  const guarded = { preHandler: localOnly(allowedOrigins), config: { rateLimit: { max: 240, timeWindow: '1 minute' } } };

  app.get('/api/agents/status', guarded, async () => ({ agents: log.states() }));

  app.get('/api/agents/logs', guarded, async (req) => {
    const q = Query.parse(req.query);
    return { events: log.recent({ agent: q.agent, limit: q.limit, errorsOnly: q.errors === '1' || q.errors === 'true' }) };
  });

  app.post('/api/agents/logs', guarded, async (req) => {
    const { events } = z.object({ events: z.array(EventIn).max(100) }).parse(req.body);
    let added = 0;
    for (const e of events) if (log.add(e)) added++;
    return { added };
  });

  app.get('/api/agents/health', guarded, async (req) => {
    if (!health) return { health: null };
    const refresh = (req.query as { refresh?: string }).refresh;
    return { health: refresh === '1' || !health.latest() ? await health.check() : health.latest() };
  });

  app.post('/api/agents/:id/enabled', guarded, async (req) => {
    const parsed = AgentIdSchema.safeParse((req.params as { id?: string }).id);
    if (!parsed.success) throw notFound('Agent');
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    log.setEnabled(parsed.data, enabled);
    void health?.check(); // disabled = grey at once
    return log.state_(parsed.data);
  });
}
