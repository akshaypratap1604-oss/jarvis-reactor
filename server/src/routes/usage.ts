/** Monthly usage + spending cap (local frontend only). Numbers are estimates; no prompts or keys are stored or returned. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { UsageStore } from '../ai/usage.js';
import { HttpError } from '../lib/errors.js';
import { originGuard } from './keys.js';

type Deps = { usage: UsageStore; allowedOrigins: string[] };

const CapBody = z.object({ capUsd: z.number().min(0).max(10_000) });
const Param = z.object({ provider: z.enum(['anthropic']) });

export async function usageRoutes(app: FastifyInstance, { usage, allowedOrigins }: Deps) {
  const guard = originGuard(allowedOrigins);
  const read = { preHandler: guard, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const write = { preHandler: guard, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  app.get('/api/usage', read, async () => usage.snapshot());

  app.put('/api/usage/cap/:provider', write, async (req) => {
    const { provider } = Param.parse(req.params);
    const { capUsd } = CapBody.parse(req.body);
    try {
      usage.setCap(provider, capUsd);
    } catch (err) {
      throw new HttpError(400, 'INVALID_CAP', err instanceof Error ? err.message : 'Invalid cap.');
    }
    req.log.info({ provider }, 'monthly cap updated');
    return usage.snapshot();
  });
}
