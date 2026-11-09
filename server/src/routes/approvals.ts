/** Approval queue for the dashboard (local frontend only). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApprovalQueue } from '../approvals.js';
import { HttpError } from '../lib/errors.js';
import { originGuard } from './keys.js';

const NewBody = z.object({ kind: z.string().trim().min(1).max(40), title: z.string().trim().min(1).max(120), detail: z.string().max(1000).optional(), source: z.string().max(40).optional() });
const IdParam = z.object({ id: z.string().trim().min(2).max(12) });

export async function approvalRoutes(app: FastifyInstance, { queue, allowedOrigins }: { queue: ApprovalQueue; allowedOrigins: string[] }) {
  const guard = originGuard(allowedOrigins);
  const read = { preHandler: guard, config: { rateLimit: { max: 90, timeWindow: '1 minute' } } };
  const write = { preHandler: guard, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get('/api/approvals', read, async () => ({ items: queue.list(), pending: queue.pending().length }));

  app.post('/api/approvals', write, async (req, reply) => reply.status(201).send(queue.add(NewBody.parse(req.body))));

  for (const [verb, status] of [['approve', 'approved'], ['reject', 'rejected']] as const) {
    app.post(`/api/approvals/:id/${verb}`, write, async (req) => {
      const { id } = IdParam.parse(req.params);
      const item = queue.decide(id, status);
      if (!item) throw new HttpError(404, 'NOT_FOUND', 'No approval with that id.');
      req.log.info({ id: item.id, status: item.status }, 'approval decided');
      return item;
    });
  }
}
