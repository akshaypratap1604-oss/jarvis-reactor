/**
 * Startup check: once the server is listening, send Gemini a tiny "Say hi." and log how long the
 * reply took. Only the timing, model and an error code are logged, never the key or the reply.
 * A slow answer usually means a quota/billing limit on the key's Google Cloud project.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AiProvider } from './types.js';
import { AiError } from './types.js';

export const SLOW_REPLY_WARN_MS = 5000;

export async function geminiStartupCheck(gemini: AiProvider, hasKey: boolean, log: FastifyBaseLogger): Promise<void> {
  const model = gemini.modelFor('chat');
  if (!hasKey) {
    log.warn({ model }, 'Gemini check skipped: no GEMINI_API_KEY in server/.env and none saved in the API KEYS panel (chat will use mock replies)');
    return;
  }
  const started = Date.now();
  try {
    await gemini.chat('chat', [{ role: 'user', content: 'Say hi.' }], {});
    const ms = Date.now() - started;
    if (ms > SLOW_REPLY_WARN_MS) {
      log.warn(
        { model, ms },
        `Gemini is SLOW: "say hi" took ${(ms / 1000).toFixed(1)} s (over ${SLOW_REPLY_WARN_MS / 1000} s). ` +
          'This usually means a quota or billing limit on the Google project of this key, or an overloaded model. ' +
          'Check https://aistudio.google.com (usage / billing) or set a faster GEMINI_MODEL in server/.env.',
      );
    } else {
      log.info({ model, ms }, `Gemini OK: "say hi" answered in ${(ms / 1000).toFixed(1)} s`);
    }
  } catch (err) {
    const ms = Date.now() - started;
    const code = err instanceof AiError ? err.code : 'SERVER';
    const message = err instanceof AiError ? err.message : 'Gemini request failed.';
    log.warn({ model, ms, code }, `Gemini check FAILED after ${(ms / 1000).toFixed(1)} s: ${message}`);
  }
}
