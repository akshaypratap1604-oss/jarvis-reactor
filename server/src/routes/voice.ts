/**
 * Voice endpoints served through the AI task router:
 *   POST /api/stt  multipart 'audio' -> { text, provider }
 *                  Local Whisper (faster-whisper, this PC) first when it is running; the cloud router otherwise.
 *                  ?engine=local = local only (503 if it is not ready: the browser then uses its own recognizer).
 *                  ?assistant=&user= names go into Whisper's initial prompt so they are spelled right.
 *   GET  /api/stt/status -> { local: { available, ready, loading, device, model, error }, gpuBusy }
 *   POST /api/tts  { text }          -> WAV audio (X-Ai-Provider header), { provider } trailer in JSON when requested
 * The dashboard currently speaks with the browser speechSynthesis; these endpoints expose
 * server-side provider TTS/STT and are wired into the same routing/fallback logic.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TaskRouter } from '../ai/router.js';
import { HttpError } from '../lib/errors.js';
import { AiError, describeAiError } from '../ai/types.js';
import { localOnly } from '../lib/guard.js';
import { buildPrompt, looksLikeHallucination, type LocalStt } from '../stt/whisper.js';

const SttQuery = z.object({
  engine: z.enum(['auto', 'local', 'cloud']).default('auto'),
  assistant: z.string().max(40).optional(),
  user: z.string().max(40).optional(),
});

export interface VoiceRouteOptions {
  router: TaskRouter;
  localStt?: LocalStt;
  /** The GPU is rendering (Video Studio export): Whisper runs on the CPU model instead. */
  gpuBusy?: () => boolean;
  contactNames?: () => string[];
  allowedOrigins?: string[];
}

const TtsBody = z.object({ text: z.string().trim().min(1).max(2000) });

// Small LRU of generated audio: common lines ("All systems nominal...") are synthesised once.
const TTS_CACHE_MAX = 100;
type Cached = { audio: Buffer; mime: string; provider: string; model: string; voice: string };
const ttsCache = new Map<string, Cached>();

function statusFor(code: string): number {
  switch (code) {
    case 'MISSING_KEY':
      return 409;
    case 'INVALID_KEY':
      return 401;
    case 'RATE_LIMIT':
      return 429;
    case 'NETWORK':
      return 502;
    case 'UNSUPPORTED':
      return 415;
    default:
      return 500;
  }
}

export async function voiceRoutes(app: FastifyInstance, { router, localStt, gpuBusy = () => false, contactNames = () => [], allowedOrigins = [] }: VoiceRouteOptions) {
  const guard = localOnly(allowedOrigins);

  app.get('/api/stt/status', { preHandler: guard }, async () => ({
    local: localStt?.status() ?? { available: false, ready: false, loading: false, device: null, model: '', error: 'not configured' },
    gpuBusy: gpuBusy(),
  }));

  app.post('/api/stt', { preHandler: guard, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!req.isMultipart()) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected multipart/form-data audio');
    const query = SttQuery.parse(req.query ?? {});
    const part = await req.file();
    if (!part) throw new HttpError(400, 'NO_FILE', 'No audio field in the upload');
    const buffer = (await part.toBuffer()) as Buffer; // bodyLimit caps the size upstream.
    if (!buffer.length) throw new HttpError(400, 'NO_FILE', 'Empty audio payload');

    // Local Whisper: 16 kHz WAV from the call's VAD recorder. The transcript is not logged (only timings).
    const local = localStt?.status();
    const isWav = (part.mimetype || '').includes('wav');
    if (query.engine !== 'cloud' && localStt && local?.ready && isWav) {
      const device = gpuBusy() ? 'cpu' : 'auto';
      const started = Date.now();
      try {
        const prompt = buildPrompt({ assistant: query.assistant, user: query.user, contacts: contactNames() });
        const r = await localStt.transcribe(buffer, { prompt, device });
        const dropped = looksLikeHallucination(r, prompt);
        req.log.info({ event: 'stt_local', device: r.device, ms: r.ms, totalMs: Date.now() - started, language: r.language, confidence: r.confidence, dropped }, 'local STT');
        return {
          text: dropped ? '' : r.text,
          provider: 'whisper-local',
          language: r.language,
          languageProb: r.languageProb,
          confidence: r.confidence,
          noSpeechProb: r.noSpeechProb,
          device: r.device,
          ms: r.ms,
          dropped,
        };
      } catch (err) {
        req.log.warn({ event: 'stt_local_failed', message: err instanceof Error ? err.message : 'error' }, 'local STT failed');
        if (query.engine === 'local') return reply.status(503).send({ error: { code: 'LOCAL_STT_FAILED', message: 'Local Whisper failed.' } });
      }
    } else if (query.engine === 'local') {
      return reply.status(503).send({ error: { code: 'LOCAL_STT_UNAVAILABLE', message: local?.loading ? 'Whisper is still loading.' : 'Local Whisper is not running.' } });
    }

    try {
      const outcome = await router.transcribe(buffer, part.mimetype || 'audio/webm');
      return { text: outcome.text, provider: outcome.provider };
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'SERVER';
      req.log.warn({ event: 'stt_failed', code }, 'STT failed');
      return reply.status(statusFor(code)).send({ error: { code, message: code === 'MISSING_KEY' ? describeAiError(err) : 'Speech-to-text failed.' } });
    }
  });

  app.post('/api/tts', { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { text } = TtsBody.parse(req.body);
    const send = (r: Cached, cache: 'hit' | 'miss') =>
      reply
        .header('Content-Type', r.mime || 'audio/wav')
        .header('X-Ai-Provider', r.provider)
        .header('X-Tts-Model', r.model)
        .header('X-Tts-Voice', r.voice)
        .header('X-Tts-Cache', cache)
        .send(r.audio);
    const hit = ttsCache.get(text);
    if (hit) {
      ttsCache.delete(text); // refresh recency
      ttsCache.set(text, hit);
      return send(hit, 'hit');
    }
    try {
      const outcome = await router.synthesize(text);
      const entry: Cached = {
        audio: outcome.audio,
        mime: outcome.mime || 'audio/wav',
        provider: outcome.provider,
        model: outcome.model ?? '',
        voice: outcome.voice ?? '',
      };
      ttsCache.set(text, entry);
      if (ttsCache.size > TTS_CACHE_MAX) ttsCache.delete(ttsCache.keys().next().value as string);
      return send(entry, 'miss');
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'SERVER';
      req.log.warn({ event: 'tts_failed', code }, 'TTS failed');
      return reply.status(statusFor(code)).send({ error: { code, message: code === 'MISSING_KEY' ? describeAiError(err) : 'Speech synthesis failed.' } });
    }
  });
}
