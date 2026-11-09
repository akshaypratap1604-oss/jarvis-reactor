/**
 * Google Gemini adapter. Chat uses the official @google/genai SDK (generateContentStream);
 * transcription, TTS and images use the documented REST API (ai.google.dev/gemini-api/docs).
 */
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { AiTaskId, Models } from '../models.js';
import { withLanguageHint } from '../language.js';
import { systemPrompt } from '../prompts.js';
import {
  AiError,
  BaseProvider,
  codeFromStatus,
  isAbortError,
  type AudioResult,
  type ChatRequestOptions,
  type ChatTurn,
  type ImageResult,
  type KeyRetriever,
} from '../types.js';

const API_ROOT = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_TTS_VOICE = 'Charon'; // Calm male prebuilt voice (override with GEMINI_TTS_VOICE, e.g. Puck).
const SAMPLE_RATE_HZ = 24000;
/** Chat stream default: give up when Gemini sends nothing for this long (GEMINI_TIMEOUT_MS overrides). */
const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * Spoken replies are short and must start fast: cap the length and turn thinking down to the
 * minimum. (Gemini 3+ models use thinkingLevel "MINIMAL" as the equivalent of thinking budget 0.)
 */
const CHAT_MAX_OUTPUT_TOKENS = 120;

type GeminiPart = { text?: string; inlineData?: { mimeType?: string; data?: string } };
type GeminiCandidate = { content?: { parts?: GeminiPart[] } };
type GeminiReply = { candidates?: GeminiCandidate[] };
type GeminiError = { error?: { status?: number; message?: string } };

const textFromReply = (reply: GeminiReply): string =>
  (reply.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('')
    .trim();

/** PCM (s16le, mono) from Gemini TTS has no header; a WAV wrapper makes it playable anywhere. */
function pcmToWav(pcm: Buffer, sampleRate = SAMPLE_RATE_HZ, channels = 1): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** SDK / stream error -> AiError with a short, user-facing message (never the raw provider text). */
function geminiSdkError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  const e = err as { status?: number | string; code?: number | string; message?: string } | null;
  const status = Number(e?.status ?? e?.code) || 0;
  const text = `${e?.status ?? ''} ${e?.code ?? ''} ${e?.message ?? ''}`;
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(text)) {
    return new AiError('RATE_LIMIT', 'Rate limit reached, try again in a minute.');
  }
  if (status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(text)) {
    return new AiError('INVALID_KEY', 'The Gemini API key was rejected.');
  }
  if (status === 404 || /NOT_FOUND/i.test(text)) {
    return new AiError('UNSUPPORTED', 'Gemini model not found. Check GEMINI_MODEL in server/.env.');
  }
  if (status === 503 || /UNAVAILABLE|high demand|overloaded/i.test(text)) {
    return new AiError('NETWORK', 'Gemini is overloaded right now (503).');
  }
  if (!status && /fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|network/i.test(text)) {
    return new AiError('NETWORK', 'Could not reach Gemini.');
  }
  return new AiError(status ? codeFromStatus(status) : 'SERVER', status ? `Gemini request failed (${status}).` : 'Gemini request failed.');
}

function firstInline(reply: GeminiReply): { mimeType?: string; data?: string } | null {
  for (const part of reply.candidates?.[0]?.content?.parts ?? []) {
    if (part.inlineData?.data) return part.inlineData;
  }
  return null;
}

export class GeminiProvider extends BaseProvider {
  readonly id = 'gemini' as const;
  readonly label = 'Gemini';
  readonly capabilities = ['chat', 'reasoning', 'stt', 'tts', 'image'] as const;

  constructor(
    key: KeyRetriever,
    private readonly models: Models,
    /** No output for this long (first event or between events) ends a chat reply with an error. */
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
    private readonly ttsVoice: string = DEFAULT_TTS_VOICE,
    /** Optional fallback key (e.g. GEMINI_API_KEY from server/.env when a saved vault key hits 429/401). */
    private readonly fallbackKey?: KeyRetriever,
  ) {
    super('gemini', 'Gemini', ['chat', 'reasoning', 'stt', 'tts', 'image'], key);
  }

  modelFor(task: AiTaskId): string {
    const m = this.models.gemini;
    switch (task) {
      case 'reasoning':
        return m.chat; // The flagship Flash model doubles as the reasoning model.
      case 'voice_stt':
        return m.stt;
      case 'voice_tts':
        return m.tts;
      case 'image':
        return m.image;
      default:
        return m.chat;
    }
  }

  private async generate(model: string, body: unknown, signal?: AbortSignal): Promise<GeminiReply> {
    const key = this.requireKey();
    let res: Response;
    try {
      res = await fetch(`${API_ROOT}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      throw new AiError('NETWORK', 'Could not reach Gemini.');
    }
    if (!res.ok) throw await this.mapError(res); // mapError returns a rejected Promise: await it so the AiError is thrown, not a floating Promise
    return (await res.json()) as GeminiReply;
  }

  private mapError(res: Response): Promise<never> {
    return res
      .json()
      .catch(() => null)
      .then((body: GeminiError | null): never => {
        const message = body?.error?.message ?? '';
        // Gemini reports a rejected key as 400 API_KEY_INVALID; 403 covers restricted keys.
        if (message.includes('API_KEY_INVALID') || res.status === 401 || res.status === 403) {
          throw new AiError('INVALID_KEY', 'The Gemini API key was rejected.');
        }
        if (res.status === 429) throw new AiError('RATE_LIMIT', 'Rate limit reached, try again in a minute.');
        throw new AiError(codeFromStatus(res.status), `Gemini request failed (${res.status}).`);
      });
  }

  /**
   * Chat through the official SDK's generateContentStream API (stateless multi-turn contents),
   * with SDK internal retries disabled (attempts: 1) so 503/429 errors fail fast and let the
   * router hedge/fallback without stalling.
   */
  async chat(task: AiTaskId, turns: ChatTurn[], options: ChatRequestOptions): Promise<string> {
    // Cast: defensive against system turns; ChatTurn type is user/assistant only.
    const system = options.system ?? turns.find((t) => (t.role as string) === 'system')?.content ?? systemPrompt(new Date(), options.persona);
    const kept = (options.noLanguageHint ? turns : withLanguageHint(turns)).filter((t) => (t.role as string) !== 'system' && t.content.trim());
    const lastUser = kept.map((t) => t.role).lastIndexOf('user');
    const image = options.image;
    const contents = kept.map((t, i) => ({
      role: t.role === 'assistant' ? ('model' as const) : ('user' as const),
      parts:
        t.role !== 'assistant' && image && i === lastUser
          ? [{ inlineData: { data: image.data, mimeType: image.mimeType } }, { text: t.content }]
          : [{ text: t.content }],
    }));
    const primaryKey = this.requireKey();

    // Our own abort: follows the client's, and fires if Gemini goes silent (a stuck request
    // must end with a clear error instead of leaving the reply waiting forever).
    const ac = new AbortController();
    const onClientAbort = () => ac.abort();
    if (options.signal?.aborted) ac.abort();
    else options.signal?.addEventListener('abort', onClientAbort, { once: true });
    const withTimeout = <T>(step: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        if (ac.signal.aborted) {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        };
        const timer = setTimeout(() => {
          ac.signal.removeEventListener('abort', onAbort);
          ac.abort();
          reject(new AiError('NETWORK', 'Gemini did not respond in time. Try again in a minute.'));
        }, this.timeoutMs);
        ac.signal.addEventListener('abort', onAbort, { once: true });
        step.then(
          (v) => {
            clearTimeout(timer);
            ac.signal.removeEventListener('abort', onAbort);
            resolve(v);
          },
          (e) => {
            clearTimeout(timer);
            ac.signal.removeEventListener('abort', onAbort);
            reject(e);
          },
        );
      });

    let full = '';
    const maxOutputTokens = options.maxTokens ?? CHAT_MAX_OUTPUT_TOKENS;
    const runWithKey = async (apiKey: string) => {
      const ai = new GoogleGenAI({ apiKey });
      const open = (withMinimalThinking: boolean) =>
        withTimeout(
          ai.models.generateContentStream({
            model: this.modelFor(task),
            contents,
            config: {
              systemInstruction: system,
              maxOutputTokens,
              ...(withMinimalThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } : {}),
              abortSignal: ac.signal,
              httpOptions: { retryOptions: { attempts: 1 } },
            },
          }),
        );
      let stream;
      try {
        stream = await open(true);
      } catch (err) {
        // A model that does not accept thinkingLevel answers 400 before any text: retry without it.
        const status = Number((err as { status?: number })?.status) || 0;
        if (options.signal?.aborted || status !== 400) throw err;
        stream = await open(false);
      }
      const events = stream[Symbol.asyncIterator]();
      for (;;) {
        const { value: chunk, done } = await withTimeout(events.next());
        if (done) break;
        const piece = chunk.text ?? (chunk.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
        if (piece) {
          full += piece;
          options.onText?.(piece);
        }
      }
    };
    try {
      try {
        await runWithKey(primaryKey);
      } catch (err) {
        const mapped = geminiSdkError(err);
        const fbKey = this.fallbackKey?.()?.trim();
        if (!full && !options.signal?.aborted && !ac.signal.aborted && fbKey && fbKey !== primaryKey && (mapped.code === 'RATE_LIMIT' || mapped.code === 'INVALID_KEY')) {
          await runWithKey(fbKey);
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
      if (full) return full; // Keep whatever streamed before the connection broke.
      if (isAbortError(err)) throw new AiError('NETWORK', 'Gemini did not respond in time. Try again in a minute.');
      throw geminiSdkError(err);
    } finally {
      options.signal?.removeEventListener('abort', onClientAbort);
    }
    if (!full.trim()) throw new AiError('SERVER', 'Gemini returned an empty reply.');
    return full;
  }

  override async stt(task: AiTaskId, audio: Buffer, mimeType: string): Promise<string> {
    const reply = await this.generate(
      this.modelFor(task),
      {
        contents: [
          {
            role: 'user',
            parts: [{ text: 'Transcribe this audio. Reply with the transcript only.' }, { inlineData: { mimeType, data: audio.toString('base64') } }],
          },
        ],
      },
    );
    const text = textFromReply(reply);
    if (!text.trim()) throw new AiError('SERVER', 'Gemini returned an empty transcript.');
    return text;
  }

  override async tts(task: AiTaskId, text: string): Promise<AudioResult> {
    const model = this.modelFor(task);
    const voice = this.ttsVoice;
    const reply = await this.generate(model, {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    });
    const inline = firstInline(reply);
    const b64 = inline?.data ?? '';
    const raw = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0);
    if (!raw.length) throw new AiError('SERVER', 'Gemini returned no audio.');
    if (inline?.mimeType?.includes('wav')) return { audio: raw, mime: 'audio/wav', model, voice };
    return { audio: pcmToWav(raw), mime: 'audio/wav', model, voice };
  }

  override async image(task: AiTaskId, prompt: string): Promise<ImageResult> {
    const reply = await this.generate(this.modelFor(task), {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    });
    const inline = firstInline(reply);
    const b64 = inline?.data ?? '';
    const raw = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0);
    if (!raw.length) throw new AiError('SERVER', 'Gemini returned no image.');
    return { image: raw, mime: inline?.mimeType || 'image/png' };
  }

  /** Free metadata GET on the API host: opens (or refreshes) the HTTPS connection the chat stream reuses. */
  async warm(): Promise<void> {
    const key = this.key();
    if (!key) return;
    try {
      const res = await fetch(`${API_ROOT}/${encodeURIComponent(this.models.gemini.chat)}`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(5000) });
      await res.arrayBuffer(); // drain, so the connection goes back to the pool
    } catch {
      /* offline: nothing to warm */
    }
  }

  override async testConnection(): Promise<void> {
    await this.generate(this.models.gemini.chat, {
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      generationConfig: { maxOutputTokens: 4 },
    });
  }
}
