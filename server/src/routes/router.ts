/** Model router status + mode for the dashboard (Agents page). Local frontend only; no prompts, no keys. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ROUTER_MODES, type RoutingDecision, type RouterMode, type TaskRouter } from '../ai/router.js';
import type { UsageSnapshot, UsageStore } from '../ai/usage.js';
import type { KillState, KillSwitch } from '../killswitch.js';
import { originGuard } from './keys.js';

type Deps = { router: TaskRouter; usage: UsageStore; killSwitch: KillSwitch; localModel: () => Promise<string | null>; allowedOrigins: string[] };

export type RouterState = {
  mode: RouterMode;
  modes: readonly RouterMode[];
  chains: { chat: string[]; reasoning: string[] };
  local: string | null;
  claude: 'connected' | 'capped' | 'not_connected';
  recent: RoutingDecision[];
  usage: UsageSnapshot;
  stopped: KillState;
};

const ModeBody = z.object({ mode: z.enum(ROUTER_MODES) });
const StopBody = z.object({ engaged: z.boolean() });

export async function routerRoutes(app: FastifyInstance, { router, usage, killSwitch, localModel, allowedOrigins }: Deps) {
  const guard = originGuard(allowedOrigins);
  const read = { preHandler: guard, config: { rateLimit: { max: 90, timeWindow: '1 minute' } } };
  const write = { preHandler: guard, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  const state = async (): Promise<RouterState> => {
    const snap = usage.snapshot();
    const reasoning = router.chain('reasoning').map((c) => c.id);
    const claudeRow = snap.providers.find((p) => p.id === 'anthropic');
    return {
      mode: router.getMode(),
      modes: ROUTER_MODES,
      chains: { chat: router.chain('chat').map((c) => c.id), reasoning },
      local: await localModel(),
      claude: reasoning.includes('anthropic') ? 'connected' : claudeRow?.capped ? 'capped' : 'not_connected',
      recent: router.recentDecisions(8),
      usage: snap,
      stopped: killSwitch.snapshot(),
    };
  };

  app.get('/api/router', read, state);

  app.put('/api/router/stop', write, async (req) => {
    const { engaged } = StopBody.parse(req.body);
    if (engaged) killSwitch.engage('dashboard');
    else killSwitch.release();
    req.log.warn({ engaged }, 'kill switch changed');
    return state();
  });

  app.put('/api/router/mode', write, async (req) => {
    const { mode } = ModeBody.parse(req.body);
    router.setMode(mode);
    req.log.info({ mode }, 'router mode changed');
    return state();
  });
}
