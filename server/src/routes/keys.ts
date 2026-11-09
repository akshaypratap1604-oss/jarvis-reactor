/**
 * API key management. Local-frontend only, rate limited, and never logs or returns
 * key material: only a masked form ("AIza…9f3k"), on/off, status and timestamps.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AiProviderId } from '../ai/models.js';
import { KeyStore, type KeyInfo, type VaultId } from '../lib/keystore.js';
import { HttpError } from '../lib/errors.js';
import { AiError } from '../ai/types.js';
import type { SettingsStore } from '../ai/settings.js';
import type { ProviderMap } from '../ai/registry.js';
import type { EventLog } from '../events.js';

const AI_IDS = ['gemini', 'openrouter', 'groq', 'anthropic', 'mistral', 'nvidia', 'cerebras', 'github', 'zai', 'deepgram', 'telegram', 'elevenlabs', 'tavily', 'supabase'] as const;
/** The API Key Manager's rows, in display order (Ollama has a URL instead of a key). */
const MANAGED_IDS = ['gemini', 'tavily', 'elevenlabs', 'openai', 'huggingface'] as const;
/** "For Better Performance": optional paid keys the owner adds later. Jarvis uses them automatically once present. */
const BETTER_IDS = ['anthropic'] as const;
/** More free providers (optional): extra chat/reasoning fallbacks once a key is added. */
const FREE_IDS = ['mistral', 'nvidia', 'cerebras', 'github', 'zai'] as const;
/** Keys the old panel managed that Jarvis also uses: shown in a smaller group under the main list. */
const OTHER_IDS = ['openrouter', 'groq', 'deepgram', 'telegram', 'supabase'] as const;
const ProviderParam = z.object({ provider: z.enum(AI_IDS) });
const VaultParam = z.object({ provider: z.enum([...AI_IDS, 'openai', 'huggingface']) });
const PutKeyBody = z.object({ key: z.string().trim().min(8, 'That does not look like an API key').max(400) });
const EnabledBody = z.object({ enabled: z.boolean() });
const OllamaBody = z.object({ url: z.string().trim().max(200) });
const TaskIds = ['chat', 'reasoning', 'voice_stt', 'voice_tts', 'image'] as const;
const PatchRoutingBody = z.object({
  chatAuto: z.boolean().optional(),
  // partialRecord: any subset of tasks may be patched at once.
  routing: z
    .partialRecord(
      z.enum(TaskIds),
      z.object({ primary: z.enum(AI_IDS), fallbacks: z.array(z.enum(AI_IDS)).max(4) }),
    )
    .optional(),
});

/** Format checks before saving: catches a pasted wrong key early. Messages never echo the key. */
const KEY_FORMATS: Partial<Record<VaultId, { re: RegExp; hint: string }>> = {
  // Google issues both the classic "AIza…" keys and newer "AQ.…" keys.
  gemini: { re: /^(AIza[0-9A-Za-z_-]{30,}|AQ\.[0-9A-Za-z._-]{20,})$/, hint: 'Gemini keys start with "AIza" or "AQ.".' },
  tavily: { re: /^tvly-[0-9A-Za-z_-]{10,}$/, hint: 'Tavily keys start with "tvly-".' },
  elevenlabs: { re: /^(sk_)?[0-9A-Za-z]{30,}$/, hint: 'ElevenLabs keys look like "sk_…" followed by letters and digits.' },
  anthropic: { re: /^sk-ant-[0-9A-Za-z_-]{20,}$/, hint: 'Claude (Anthropic) keys start with "sk-ant-".' },
  nvidia: { re: /^nvapi-[0-9A-Za-z_-]{20,}$/, hint: 'NVIDIA keys start with "nvapi-".' },
  cerebras: { re: /^csk-[0-9A-Za-z_-]{20,}$/, hint: 'Cerebras keys start with "csk-".' },
  openai: { re: /^sk-[0-9A-Za-z_-]{20,}$/, hint: 'OpenAI keys start with "sk-".' },
  huggingface: { re: /^hf_[0-9A-Za-z]{20,}$/, hint: 'Hugging Face tokens start with "hf_".' },
};

/** Ollama runs on this computer: only loopback addresses are accepted. */
const LOOPBACK_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?\/?$/i;

type Deps = {
  keyStore: KeyStore;
  settings: SettingsStore;
  providers: ProviderMap;
  ollamaUrl: () => string;
  allowedOrigins: string[];
  /** System log: which provider changed, never key material. */
  log?: EventLog;
};

/** Key routes lock to the configured frontend origins (or this server itself) before anything else runs. */
export function originGuard(allowedOrigins: string[]) {
  const allowed = new Set(allowedOrigins);
  return async (req: FastifyRequest) => {
    // A browser marks requests from other sites; those never reach the vault.
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Requests to the key endpoints must come from the local frontend.');
    }
    const origin = req.headers.origin;
    if (!origin) return; // Non-browser clients (tests, curl) may have no Origin header.
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === req.headers.host;
    } catch {
      sameHost = false;
    }
    if (!allowed.has(origin) && !sameHost) {
      throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Requests to the key endpoints must come from the local frontend.');
    }
  };
}

const ERROR_TEXT: Record<string, string> = {
  MISSING_KEY: 'No key saved.',
  INVALID_KEY: 'The provider rejected this key.',
  RATE_LIMIT: 'Key works, but it is rate limited right now.',
  NETWORK: 'Could not reach the provider.',
  UNSUPPORTED: 'The selected model is not available on this plan.',
  TIMEOUT: 'The provider did not answer in time.',
};

/** One minimal real request for keys that have no chat adapter. */
async function simpleTest(provider: 'openai' | 'huggingface', key: string): Promise<{ ok: boolean; message: string }> {
  const url = provider === 'openai' ? 'https://api.openai.com/v1/models' : 'https://huggingface.co/api/whoami-v2';
  try {
    const res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    await res.arrayBuffer();
    if (res.ok) return { ok: true, message: 'Key works.' };
    if (res.status === 401 || res.status === 403) return { ok: false, message: ERROR_TEXT.INVALID_KEY };
    if (res.status === 429) return { ok: false, message: ERROR_TEXT.RATE_LIMIT };
    return { ok: false, message: `Provider answered ${res.status}.` };
  } catch {
    return { ok: false, message: ERROR_TEXT.NETWORK };
  }
}

async function ollamaTest(baseUrl: string): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { ok: false, message: `Ollama answered ${res.status}.` };
    const body = (await res.json()) as { models?: unknown[] };
    const n = body.models?.length ?? 0;
    return n ? { ok: true, message: `Running, ${n} model${n === 1 ? '' : 's'} installed.` } : { ok: false, message: 'Running, but no model is installed.' };
  } catch {
    return { ok: false, message: 'Ollama is not running at this address.' };
  }
}

export async function keyRoutes(app: FastifyInstance, { keyStore, settings, providers, ollamaUrl, allowedOrigins, log: events }: Deps) {
  const guard = originGuard(allowedOrigins);
  const localOnly = { preHandler: guard, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const mutating = { preHandler: guard, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const testing = { preHandler: guard, config: { rateLimit: { max: 12, timeWindow: '1 minute' } } };

  const runTest = async (provider: VaultId): Promise<{ ok: boolean; message: string; code?: string }> => {
    const key = keyStore.get(provider);
    if (!key) return { ok: false, message: ERROR_TEXT.MISSING_KEY, code: 'MISSING_KEY' };
    if (provider === 'openai' || provider === 'huggingface') return simpleTest(provider, key);
    try {
      await providers[provider as AiProviderId].testConnection();
      return { ok: true, message: 'Key works.' };
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'SERVER';
      return { ok: false, message: ERROR_TEXT[code] ?? 'Test call failed.', code };
    }
  };

  const testAndRecord = async (provider: VaultId, log: FastifyRequest['log']) => {
    const result = await runTest(provider);
    if (result.code === 'MISSING_KEY') return { provider, ...result, at: null, info: keyStore.info(provider) };
    const test = keyStore.recordTest(provider, result.ok, result.message);
    if (!result.ok) {
      log.warn({ provider, code: result.code }, 'api key test failed');
      events?.add('warn', `API key test failed: ${provider}`);
    }
    return { provider, ...result, at: test.at, info: keyStore.info(provider) };
  };

  const listing = () => ({
    keys: MANAGED_IDS.map((id) => keyStore.info(id)) as KeyInfo[],
    others: OTHER_IDS.map((id) => keyStore.info(id)) as KeyInfo[],
    better: BETTER_IDS.map((id) => keyStore.info(id)) as KeyInfo[],
    free: FREE_IDS.map((id) => keyStore.info(id)) as KeyInfo[],
    ollama: { url: ollamaUrl() },
    encryption: 'AES-256-GCM',
  });

  // ---- API Key Manager ----
  app.get('/api/keys', localOnly, async () => listing());

  app.post('/api/keys/test-all', testing, async (req) => {
    const configured = [...MANAGED_IDS, ...OTHER_IDS, ...BETTER_IDS, ...FREE_IDS].filter((id) => keyStore.info(id).configured && keyStore.info(id).enabled);
    const results = await Promise.all(configured.map((id) => testAndRecord(id, req.log)));
    const ollama = await ollamaTest(ollamaUrl());
    return { ...listing(), results: results.map(({ provider, ok, message, at }) => ({ provider, ok, message, at })), ollamaTest: ollama };
  });

  app.put('/api/keys/ollama', mutating, async (req) => {
    const { url } = OllamaBody.parse(req.body);
    if (!LOOPBACK_URL.test(url)) throw new HttpError(400, 'INVALID_URL', 'Use a local address such as http://localhost:11434.');
    keyStore.setOllamaUrl(url.replace(/\/+$/, ''));
    req.log.info('ollama url updated');
    return listing();
  });

  app.post('/api/keys/ollama/test', testing, async () => ollamaTest(ollamaUrl()));

  app.post('/api/keys/:provider', mutating, async (req) => {
    const { provider } = VaultParam.parse(req.params);
    const { key } = PutKeyBody.parse(req.body);
    const format = KEY_FORMATS[provider];
    if (format && !format.re.test(key)) throw new HttpError(400, 'INVALID_KEY_FORMAT', `That does not look like a valid key. ${format.hint}`);
    keyStore.set(provider, key);
    // Note a save happened: never the key, its length or any prefix.
    req.log.info({ provider }, 'api key saved');
    events?.add('info', `API key saved: ${provider}`);
    return keyStore.info(provider);
  });

  app.patch('/api/keys/:provider', mutating, async (req) => {
    const { provider } = VaultParam.parse(req.params);
    const { enabled } = EnabledBody.parse(req.body);
    if (!keyStore.setEnabled(provider, enabled)) throw new HttpError(404, 'NO_SAVED_KEY', 'Save a key first; a key from server/.env cannot be switched off here.');
    req.log.info({ provider, enabled }, 'api key toggled');
    return keyStore.info(provider);
  });

  app.delete('/api/keys/:provider', mutating, async (req, reply) => {
    const { provider } = VaultParam.parse(req.params);
    keyStore.remove(provider);
    req.log.info({ provider }, 'api key removed');
    events?.add('info', `API key removed: ${provider}`);
    return reply.status(204).send();
  });

  app.post('/api/keys/:provider/test', testing, async (req) => {
    const { provider } = VaultParam.parse(req.params);
    return testAndRecord(provider, req.log);
  });

  // ---- Older endpoints (settings drawer / scripts) ----
  app.get('/api/keys/status', localOnly, async () => ({
    providers: keyStore.status(),
    // Model names for the "where to get the key" hint copy (safe to show).
    routing: settings.get().routing,
    chatAuto: settings.get().chatAuto,
  }));

  app.put('/api/keys/:provider', mutating, async (req) => {
    const { provider } = ProviderParam.parse(req.params);
    const { key } = PutKeyBody.parse(req.body);
    const entry = keyStore.set(provider as AiProviderId, key);
    req.log.info({ provider, source: 'saved' }, 'api key saved');
    return { provider, status: entry };
  });

  app.get('/api/settings/routing', localOnly, async () => settings.get());

  app.put('/api/settings/routing', mutating, async (req) => {
    const patch = PatchRoutingBody.parse(req.body);
    const lookup = (id: string) => providers[id as AiProviderId];
    const next = settings.update(patch, lookup);
    req.log.info('routing updated');
    return next;
  });
}
