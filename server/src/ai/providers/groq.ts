/**
 * Groq adapter (chat + reasoning only). Groq speaks the OpenAI chat-completions protocol on very fast hardware:
 * the first word usually arrives in 0.2-0.5 s, so with a key it is tried first for voice replies and Gemini
 * hedges behind it (https://console.groq.com/keys). Voice, speech-to-text and images stay on Gemini / ElevenLabs.
 */
import { withLanguageHint } from '../language.js';
import { systemPrompt } from '../prompts.js';
import type { AiTaskId } from '../models.js';
import { AiError, BaseProvider, codeFromStatus, isAbortError, type ChatRequestOptions, type ChatTurn, type KeyRetriever } from '../types.js';

const API_ROOT = 'https://api.groq.com/openai/v1';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TOKENS = 600; // spoken replies stay short because the prompt says so; this only leaves room to explain on Telegram

/** Thinking models answer slowly by default; spoken replies want the answer at once. */
function reasoningOptions(model: string, task: AiTaskId): Record<string, string> {
  if (model.startsWith('qwen/')) return { reasoning_effort: 'none' };
  if (model.startsWith('openai/gpt-oss')) return { reasoning_effort: task === 'reasoning' ? 'medium' : 'low' };
  return {};
}

export class GroqProvider extends BaseProvider {
  constructor(
    key: KeyRetriever,
    private readonly model: string,
    /** No output for this long ends the reply with an error. */
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
    /** Bigger model for the 'reasoning' task (hard-looking prompts); chat keeps the fast model. */
    private readonly reasoningModel: string = model,
    /**
     * Asked in the same call when the model answers 429. Groq's free limits are PER MODEL (1000 requests/day,
     * 8000 tokens/min each, measured 2026-11-09) and Jarvis's system prompt alone is ~1100 tokens, so one model
     * runs dry after a few replies a minute; a second model doubles what Groq can answer before Gemini is needed.
     */
    private readonly fallbackModel?: string,
  ) {
    super('groq', 'Groq', ['chat', 'reasoning'], key);
  }

  override modelFor(task: AiTaskId): string {
    return task === 'reasoning' ? this.reasoningModel : this.model;
  }

  private headers(key: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    };
  }

  override async chat(task: AiTaskId, turns: ChatTurn[], options: ChatRequestOptions): Promise<string> {
    const key = this.requireKey();
    const model = this.modelFor(task);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    let timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
    };

    const messages = [{ role: 'system', content: options.system ?? systemPrompt(new Date(), options.persona) }, ...(options.noLanguageHint ? turns : withLanguageHint(turns)).map((t) => ({ role: t.role, content: t.content }))];
    const post = async (m: string): Promise<Response> => {
      try {
        return await fetch(`${API_ROOT}/chat/completions`, {
          method: 'POST',
          headers: this.headers(key),
          body: JSON.stringify({ model: m, stream: true, max_tokens: options.maxTokens ?? MAX_TOKENS, ...reasoningOptions(m, task), messages }),
          signal: controller.signal,
        });
      } catch (err) {
        if (isAbortError(err) && !timedOut) throw err; // the client left
        throw new AiError('NETWORK', timedOut ? 'Groq took too long.' : 'Could not reach Groq.');
      }
    };

    try {
      let res = await post(model);
      // This model's free quota is used up (per model): the second model has its own.
      if (res.status === 429 && this.fallbackModel && this.fallbackModel !== model) {
        await res.arrayBuffer().catch(() => undefined);
        res = await post(this.fallbackModel);
      }
      if (!res.ok || !res.body) throw new AiError(codeFromStatus(res.status), `Groq returned ${res.status}.`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bump();
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let chunk: { choices?: { delta?: { content?: string } }[]; error?: { code?: number; message?: string } };
          try {
            chunk = JSON.parse(payload);
          } catch {
            continue;
          }
          if (chunk.error) throw new AiError(codeFromStatus(Number(chunk.error.code) || 500), 'Groq reported an error.');
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            full += delta;
            options.onText?.(delta);
          }
        }
      }
      if (!full.trim()) throw new AiError('SERVER', 'Groq returned an empty reply.');
      return full;
    } catch (err) {
      if (err instanceof AiError) throw err;
      if (isAbortError(err) && !timedOut) throw err;
      throw new AiError('NETWORK', timedOut ? 'Groq took too long.' : 'The Groq connection dropped.');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Free model-list GET: opens (or refreshes) the HTTPS connection the chat stream reuses. */
  async warm(): Promise<void> {
    const key = this.key();
    if (!key) return;
    try {
      const res = await fetch(`${API_ROOT}/models`, { headers: this.headers(key), signal: AbortSignal.timeout(5000) });
      await res.arrayBuffer();
    } catch {
      /* offline: nothing to warm */
    }
  }

  override async testConnection(): Promise<void> {
    const key = this.requireKey();
    let res: Response;
    try {
      res = await fetch(`${API_ROOT}/models`, { headers: this.headers(key), signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Groq.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Groq returned ${res.status}.`);
  }
}
