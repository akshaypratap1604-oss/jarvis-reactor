/**
 * PC control endpoints (localhost only):
 *   POST /api/pc/action  { action: 'open_app' | 'open_url' | 'volume' | 'media' | 'screenshot' | 'lock' | ... }
 *   GET  /api/pc/log     last 50 actions (for the dashboard action log)
 *
 * These move the real machine, so beyond the CORS list every request must come from an allowed
 * browser origin (or no Origin at all, e.g. curl on this PC) and from a loopback Host header.
 * That blocks other websites and DNS-rebinding tricks from driving the PC.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { KEY_NAMES, PcController, type PcAction } from '../pc/controller.js';

const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open_app'), name: z.string().trim().min(1).max(80) }),
  z.object({ action: z.literal('open_url'), url: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal('volume'), direction: z.enum(['up', 'down', 'mute']), steps: z.number().int().min(1).max(25).optional(), level: z.number().int().min(0).max(100).optional() }),
  z.object({ action: z.literal('media'), command: z.enum(['play_pause', 'next', 'prev']) }),
  z.object({ action: z.literal('screenshot') }),
  z.object({ action: z.literal('lock') }),
  z.object({ action: z.literal('minimize_all') }),
  z.object({ action: z.literal('shutdown'), confirm: z.boolean().optional() }),
  z.object({ action: z.literal('restart'), confirm: z.boolean().optional() }),
  z.object({ action: z.literal('cancel_shutdown') }),
  z.object({ action: z.literal('spotify_play'), query: z.string().trim().min(1).max(120) }),
  z.object({
    action: z.literal('youtube_play'),
    query: z.string().trim().min(1).max(120),
    speed: z.number().min(0.25).max(2).optional(),
    quality: z.number().int().min(144).max(2160).optional(),
  }),
  z.object({ action: z.literal('close_app'), name: z.string().trim().min(1).max(60) }),
  z.object({ action: z.literal('type_text'), text: z.string().min(1).max(500), enter: z.boolean().optional() }),
  z.object({ action: z.literal('key'), key: z.enum(KEY_NAMES) }),
  z.object({
    action: z.literal('brightness'),
    direction: z.enum(['up', 'down']).optional(),
    level: z.number().int().min(0).max(100).optional(),
  }),
  z.object({ action: z.literal('device'), target: z.enum(['light', 'fan', 'all']), state: z.enum(['on', 'off']) }),
  z.object({ action: z.literal('phone_message'), text: z.string().trim().min(1).max(500) }),
]);

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export async function pcRoutes(
  app: FastifyInstance,
  { controller, allowedOrigins }: { controller: PcController; allowedOrigins: string[] },
) {
  const guard = (req: { headers: Record<string, string | string[] | undefined> }) => {
    const host = String(req.headers.host ?? '');
    if (!LOOPBACK_HOST.test(host)) throw new HttpError(403, 'FORBIDDEN', 'PC control is only reachable from this computer');
    const origin = req.headers.origin;
    if (typeof origin === 'string') {
      // The Vite dev origin (CORS_ORIGIN) or the same origin the server itself serves in production.
      let sameHost = false;
      try {
        sameHost = new URL(origin).host === host;
      } catch {
        // malformed Origin: not same host
      }
      if (!allowedOrigins.includes(origin) && !sameHost) throw new HttpError(403, 'FORBIDDEN', 'Origin not allowed');
    }
  };

  app.post('/api/pc/action', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    guard(req);
    const body = ActionSchema.parse(req.body) as PcAction;
    const result = await controller.execute(body);
    req.log.info({ event: 'pc_action', action: body.action, ok: result.ok, code: result.code }, 'pc action');
    return result;
  });

  app.get('/api/pc/log', async (req) => {
    guard(req);
    return { entries: controller.recent() };
  });
}
