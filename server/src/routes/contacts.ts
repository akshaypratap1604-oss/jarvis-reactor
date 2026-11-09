/**
 * The shared contact book (data/contacts.json), localhost only:
 *   GET    /api/contacts             { items }
 *   POST   /api/contacts             create  -> 201 contact
 *   PUT    /api/contacts/:id         replace -> contact (same id: edited in place, never duplicated)
 *   DELETE /api/contacts/:id         -> 204
 *   POST   /api/contacts/import      { contacts: [...] } many at once, already-saved ones skipped
 *
 * The same book is used by the Telegram bot and WhatsApp Desktop, so a change here is live everywhere.
 * Logs and the activity feed only ever get the name and a masked number.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ActivityLog } from '../activity.js';
import { HttpError, notFound } from '../lib/errors.js';
import { localOnly } from '../lib/guard.js';
import { ContactError, describeContact, type ContactInput, type ContactStore } from '../pc/contacts.js';

const Body = z.object({
  name: z.string().max(80),
  aliases: z.array(z.string().max(80)).max(20).default([]),
  phone: z.string().max(30).default(''),
  whatsapp: z.string().max(30).optional(),
  whatsappSame: z.boolean().default(true),
  instagram: z.string().max(100).default(''),
});
const IdParam = z.object({ id: z.string().regex(/^[\w-]{4,40}$/) });
const ImportBody = z.object({ contacts: z.array(z.unknown()).max(500) });

export async function contactRoutes(app: FastifyInstance, { contacts, activity, allowedOrigins }: { contacts: ContactStore; activity?: ActivityLog; allowedOrigins: string[] }) {
  const guarded = { preHandler: localOnly(allowedOrigins), config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const note = (text: string) => activity?.add({ source: 'dashboard', type: 'status', text, status: 'done' });
  const clean = (input: ContactInput, run: (i: ContactInput) => ReturnType<ContactStore['create']> | null) => {
    try {
      return run(input);
    } catch (err) {
      if (err instanceof ContactError) throw new HttpError(400, 'INVALID_CONTACT', err.message);
      throw err;
    }
  };

  app.get('/api/contacts', guarded, async () => ({ items: contacts.list() }));

  app.post('/api/contacts', guarded, async (req, reply) => {
    const c = clean(Body.parse(req.body), (i) => contacts.create(i))!;
    note(`Contact added: ${describeContact(c)}`);
    return reply.status(201).send(c);
  });

  app.put('/api/contacts/:id', guarded, async (req) => {
    const { id } = IdParam.parse(req.params);
    const c = clean(Body.parse(req.body), (i) => contacts.update(id, i));
    if (!c) throw notFound('Contact');
    note(`Contact updated: ${describeContact(c)}`);
    return c;
  });

  app.delete('/api/contacts/:id', guarded, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const c = contacts.delete(id);
    if (!c) throw notFound('Contact');
    note(`Contact deleted: ${c.name}`);
    return reply.status(204).send();
  });

  app.post('/api/contacts/import', guarded, async (req) => {
    const { contacts: items } = ImportBody.parse(req.body);
    const result = contacts.importMany(items);
    if (result.added) note(`Contacts imported: ${result.added}`);
    return { ...result, items: contacts.list() };
  });
}
