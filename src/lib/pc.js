/**
 * Client for the local PC-control endpoint (server/src/routes/pc.ts).
 * Never throws: always resolves { ok, code, message, ... }. code 'offline' means the Jarvis
 * server is not running / not reachable, so callers can fall back to browser-only behaviour.
 */
export async function pcAction(payload, { timeoutMs = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('/api/pc/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => null);
    if (data && typeof data.ok === 'boolean') return data;
    return { ok: false, code: res.status === 403 ? 'forbidden' : 'failed', message: data?.error?.message ?? `HTTP ${res.status}` };
  } catch {
    return { ok: false, code: 'offline', message: 'Jarvis server not reachable' };
  } finally {
    clearTimeout(timer);
  }
}
