/**
 * TELEGRAM ACCESS for the dashboard (localhost only):
 *   GET    /api/telegram/access                  { ownerId, users, requests, log, permissions, sensitive, roleDefaults }
 *   POST   /api/telegram/access/users            add { id, name, username?, role, expires: '1d' | '1w' | 'never' }
 *   PATCH  /api/telegram/access/users/:id        { role?, permissions?, blocked?, expiresAt?, name? }
 *   DELETE /api/telegram/access/users/:id
 *   POST   /api/telegram/access/requests/:id/approve   { role }
 *   POST   /api/telegram/access/requests/:id/deny
 *   POST   /api/telegram/access/requests/:id/block
 *   POST   /api/telegram/access/block-all        emergency: everyone except the owner
 * The owner can never be blocked, removed or changed (409).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, notFound } from '../lib/errors.js';
import { localOnly } from '../lib/guard.js';
import { AccessError, PERMISSIONS, type TelegramAccess } from '../telegram/access.js';

const Id = z.object({ id: z.coerce.number().int().positive().max(1e15) });
const RoleIn = z.enum(['trusted', 'guest']);
const AddUser = z.object({
  id: z.coerce.number().int().positive().max(1e15),
  name: z.string().trim().min(1).max(60),
  username: z.string().trim().max(40).optional(),
  role: RoleIn,
  expires: z.enum(['1d', '1w', 'never']).default('never'),
});
const Patch = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  role: RoleIn.optional(),
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length).optional(),
  blocked: z.boolean().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const EXPIRES_MS = { '1d': 86_400_000, '1w': 7 * 86_400_000 } as const;

export async function telegramAccessRoutes(app: FastifyInstance, { access, allowedOrigins, notify }: { access: TelegramAccess; allowedOrigins: string[]; notify?: (chatId: number, text: string) => Promise<void> }) {
  const guarded = { preHandler: localOnly(allowedOrigins), config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const safe = <T,>(run: () => T): T => {
    try {
      return run();
    } catch (err) {
      if (err instanceof AccessError) throw new HttpError(409, 'ACCESS_RULE', err.message);
      throw err;
    }
  };

  app.get('/api/telegram/access', guarded, async () => access.snapshot());

  app.post('/api/telegram/access/users', guarded, async (req, reply) => {
    const b = AddUser.parse(req.body);
    const expiresAt = b.expires === 'never' ? null : new Date(Date.now() + EXPIRES_MS[b.expires]).toISOString();
    const u = safe(() => access.addUser({ id: b.id, name: b.name, username: b.username, role: b.role, expiresAt }));
    return reply.status(201).send(u);
  });

  app.patch('/api/telegram/access/users/:id', guarded, async (req) => {
    const { id } = Id.parse(req.params);
    const u = safe(() => access.update(id, Patch.parse(req.body)));
    if (!u) throw notFound('User');
    return u;
  });

  app.delete('/api/telegram/access/users/:id', guarded, async (req, reply) => {
    const { id } = Id.parse(req.params);
    if (!safe(() => access.remove(id))) throw notFound('User');
    return reply.status(204).send();
  });

  app.post('/api/telegram/access/requests/:id/approve', guarded, async (req) => {
    const { id } = Id.parse(req.params);
    const { role } = z.object({ role: RoleIn.default('guest') }).parse(req.body ?? {});
    const u = safe(() => access.approve(id, role));
    if (!u) throw notFound('Request');
    void notify?.(id, `✅ Aapko access mil gaya (${u.role}). /myaccess se permissions dekho.`).catch(() => {});
    return u;
  });

  app.post('/api/telegram/access/requests/:id/deny', guarded, async (req) => {
    const { id } = Id.parse(req.params);
    if (!access.deny(id)) throw notFound('Request');
    return { ok: true };
  });

  app.post('/api/telegram/access/requests/:id/block', guarded, async (req) => {
    const { id } = Id.parse(req.params);
    return safe(() => access.block(id));
  });

  app.post('/api/telegram/access/block-all', guarded, async () => ({ blocked: access.blockAll() }));
}
