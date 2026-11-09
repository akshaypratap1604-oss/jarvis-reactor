import type { FastifyRequest } from 'fastify';
import { HttpError } from './errors.js';

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * For endpoints that act on this PC: the request must reach the server through a loopback Host
 * (blocks DNS rebinding) and, from a browser, come from the dashboard's own origin.
 */
export function localOnly(allowedOrigins: string[]) {
  const allowed = new Set(allowedOrigins);
  return async (req: FastifyRequest) => {
    const host = String(req.headers.host ?? '');
    if (!LOOPBACK_HOST.test(host)) throw new HttpError(403, 'FORBIDDEN', 'Only reachable from this computer');
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'FORBIDDEN', 'Origin not allowed');
    const origin = req.headers.origin;
    if (typeof origin !== 'string') return;
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === host;
    } catch {
      sameHost = false;
    }
    if (!allowed.has(origin) && !sameHost) throw new HttpError(403, 'FORBIDDEN', 'Origin not allowed');
  };
}
