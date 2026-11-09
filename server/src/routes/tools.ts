/**
 * QUICK TOOLS and the SYSTEM LOG.
 *   GET  /api/tools                 the whitelist
 *   POST /api/tools/open { id, confirm? }  open one whitelisted tool (power needs confirm: true)
 *   PUT  /api/tools { tools }       replace the whitelist (validated: apps by name, http(s) links, power)
 *   GET  /api/events?limit=         system log, newest first
 *   POST /api/events { level, message }   the dashboard adds an event
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { EventLog } from '../events.js';
import { localOnly } from '../lib/guard.js';
import { HttpError } from '../lib/errors.js';
import type { PcAction, PcController } from '../pc/controller.js';
import { ToolList, type ToolEntry, type ToolStore } from '../tools.js';

const OpenBody = z.object({ id: z.string().trim().min(1).max(32), confirm: z.boolean().optional() });
const PutBody = z.object({ tools: ToolList });
const EventBody = z.object({
  level: z.enum(['info', 'warn', 'error']).default('info'),
  message: z.string().trim().min(1).max(200),
});
const EventQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

const actionFor = (tool: ToolEntry, confirm: boolean): PcAction =>
  'app' in tool.open
    ? { action: 'open_app', name: tool.open.app }
    : 'url' in tool.open
      ? { action: 'open_url', url: tool.open.url }
      : { action: 'shutdown', confirm };

type Deps = { tools: ToolStore; pc: PcController; log: EventLog; allowedOrigins: string[] };

export async function toolRoutes(app: FastifyInstance, { tools, pc, log, allowedOrigins }: Deps) {
  const guard = localOnly(allowedOrigins);

  app.get('/api/tools', { preHandler: guard }, async () => ({ tools: tools.list() }));

  app.post('/api/tools/open', { preHandler: guard, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { id, confirm } = OpenBody.parse(req.body);
    const tool = tools.get(id);
    if (!tool) throw new HttpError(404, 'UNKNOWN_TOOL', 'That tool is not in the whitelist.');
    const result = await pc.execute(actionFor(tool, Boolean(confirm)));
    if (result.code !== 'needs_confirm') log.add(result.ok ? 'info' : 'warn', result.ok ? `${tool.label} opened` : `${tool.label} could not be opened`);
    req.log.info({ event: 'tool_open', id, ok: result.ok, code: result.code }, 'tool open');
    return { id, ...result };
  });

  app.put('/api/tools', { preHandler: guard, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { tools: next } = PutBody.parse(req.body);
    const saved = tools.replace(next);
    log.add('info', `Quick tools updated (${saved.length} tools)`);
    return { tools: saved };
  });

  app.get('/api/events', async (req) => {
    const { limit } = EventQuery.parse(req.query);
    return { events: log.recent(limit) };
  });

  app.post('/api/events', { preHandler: guard, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { level, message } = EventBody.parse(req.body);
    log.add(level, message, 'ui');
    return reply.status(204).send();
  });
}
