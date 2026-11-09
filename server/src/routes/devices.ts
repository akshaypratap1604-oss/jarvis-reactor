/**
 * Phone / device connection endpoints (localhost only):
 *   GET  /api/devices             connected phones (USB + Wi-Fi) and which one is active
 *   POST /api/devices/select      { serial }   make a connected phone the active one
 *   POST /api/devices/connect     { address }  adb connect 192.168.x.x[:5555]
 *   POST /api/devices/disconnect  { serial }   drop a Wi-Fi connection
 *   POST /api/devices/wireless    { serial }   switch a USB phone to Wi-Fi
 *   POST /api/devices/action      { action ... } run one whitelisted action on the active phone
 *
 * These drive a real phone (calls, WhatsApp), so they sit behind the same loopback / origin guard as
 * the PC control routes. Calls and messages need `confirm: true`, so nothing that talks to another
 * person happens from a request that did not ask for it explicitly.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { localOnly } from '../lib/guard.js';
import { PHONE_KEYS, type AdbManager, type PhoneAction } from '../pc/adb.js';
import type { ActivityLog, ActivitySource, ActivityType } from '../activity.js';
import { maskNumber, type ContactStore } from '../pc/contacts.js';

const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('call'), number: z.string().trim().min(7).max(24), confirm: z.boolean().optional() }),
  z.object({ action: z.literal('end_call') }),
  z.object({ action: z.literal('whatsapp_message'), number: z.string().trim().min(7).max(24), text: z.string().trim().min(1).max(1000), confirm: z.boolean().optional() }),
  z.object({ action: z.literal('whatsapp_call'), number: z.string().trim().min(7).max(24), confirm: z.boolean().optional() }),
  z.object({ action: z.literal('open_app'), name: z.string().trim().min(1).max(80) }),
  z.object({ action: z.literal('open_url'), url: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal('key'), key: z.enum(PHONE_KEYS) }),
  z.object({ action: z.literal('instagram_message'), username: z.string().trim().regex(/^[A-Za-z0-9._]{1,30}$/), text: z.string().trim().min(1).max(300), confirm: z.boolean().optional() }),
  z.object({ action: z.literal('screenshot') }),
]);

const Serial = z.object({ serial: z.string().trim().min(3).max(100) });
const Address = z.object({ address: z.string().trim().min(7).max(30) });

/** "Call Papa (+91 98xxxxx210)": a name when the number is a saved contact, never the whole number. */
function describeAction(a: PhoneAction, contacts?: ContactStore): { text: string; type: ActivityType } | null {
  const who = (num: string) => {
    const d = num.replace(/\D/g, '').slice(-10);
    const c = contacts?.list().find((x) => [x.phone, x.whatsapp].some((n) => n && n.replace(/\D/g, '').endsWith(d)));
    return `${c ? `${c.name} ` : ''}(${maskNumber(d.length === 10 ? `91${d}` : num)})`;
  };
  switch (a.action) {
    case 'call':
      return { type: 'call', text: `Call ${who(a.number)}` };
    case 'whatsapp_call':
      return { type: 'call', text: `WhatsApp call ${who(a.number)}` };
    case 'whatsapp_message':
      return { type: 'message', text: `WhatsApp to ${who(a.number)}: "${a.text.slice(0, 80)}"` };
    case 'instagram_message':
      return { type: 'message', text: `Instagram DM to @${a.username}: "${a.text.slice(0, 80)}"` };
    case 'end_call':
      return { type: 'call', text: 'End call' };
    case 'screenshot':
      return { type: 'command', text: 'Phone screenshot' };
    case 'open_app':
      return { type: 'command', text: `Open ${a.name} on the phone` };
    default:
      return null; // keys, links: too small to log
  }
}

export async function deviceRoutes(
  app: FastifyInstance,
  { adb, allowedOrigins, activity, contacts }: { adb: AdbManager; allowedOrigins: string[]; activity?: ActivityLog; contacts?: ContactStore },
) {
  const guarded = { preHandler: localOnly(allowedOrigins), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.get('/api/devices', guarded, async () => adb.list());

  app.post('/api/devices/select', guarded, async (req) => {
    const { serial } = Serial.parse(req.body);
    try {
      return await adb.select(serial);
    } catch (err) {
      throw new HttpError(409, 'DEVICE_UNAVAILABLE', (err as Error).message);
    }
  });

  app.post('/api/devices/connect', guarded, async (req) => adb.connect(Address.parse(req.body).address));

  app.post('/api/devices/disconnect', guarded, async (req) => adb.disconnect(Serial.parse(req.body).serial));

  app.post('/api/devices/wireless', guarded, async (req) => adb.goWireless(Serial.parse(req.body).serial));

  app.post('/api/devices/action', guarded, async (req) => {
    const body = ActionSchema.parse(req.body) as PhoneAction;
    // Shared activity log: who asked (voice or the dashboard) and how it went, with masked numbers only.
    const source: ActivitySource = req.headers['x-jarvis-source'] === 'voice' ? 'voice' : 'dashboard';
    const what = activity ? describeAction(body, contacts) : null;
    const entry = what ? activity!.add({ source, type: what.type, text: what.text, status: 'running' }) : null;
    const result = await adb.act(body);
    if (entry) activity!.update(entry.id, { status: result.ok ? 'done' : result.code === 'needs_confirm' ? 'pending' : 'failed', result: result.message });
    if (entry && result.ok && body.action === 'screenshot' && result.path) activity!.attachImage(entry.id, result.path);
    req.log.info({ event: 'phone_action', action: body.action, ok: result.ok, code: result.code }, 'phone action');
    return result;
  });
}
