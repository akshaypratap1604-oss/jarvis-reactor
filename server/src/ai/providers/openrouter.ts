/**
 * OpenRouter adapter (chat + reasoning only). OpenRouter speaks the OpenAI chat-completions protocol
 * and routes to many models with one key (https://openrouter.ai/keys). It is the cloud fallback when
 * Gemini is slow or rate limited; voice, speech-to-text and images stay on Gemini.
 */
import { withLanguageHint } from '../language.js';
import { systemPrompt } from '../prompts.js';
import type { AiTaskId } from '../models.js';
import { AiError, BaseProvider, codeFromStatus, isAbortError, type ChatRequestOptions, type ChatTurn, type KeyRetriever } from '../types.js';

const API_ROOT = 'https://openrouter.ai/api/v1';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TOKENS = 400; // spoken replies are short

export class OpenRouterProvider extends BaseProvider {
  constructor(
    key: KeyRetriever,
    private readonly model: string,
    /** No output for this long ends the reply with an error. */
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {
    super('openrouter', 'OpenRouter', ['chat', 'reasoning'], key);
  }

  override modelFor(_task: AiTaskId): string {
    return this.model;
  }

  private headers(key: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'HTTP-Referer': 'http://localhost:5173',
      'X-Title': 'Jarvis',
    };
  }

  override async chat(_task: AiTaskId, turns: ChatTurn[], options: ChatRequestOptions): Promise<string> {
    const key = this.requireKey();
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

    try {
      let res: Response;
      try {
        res = await fetch(`${API_ROOT}/chat/completions`, {
          method: 'POST',
          headers: this.headers(key),
          body: JSON.stringify({
            model: this.model,
            stream: true,
            max_tokens: options.maxTokens ?? MAX_TOKENS,
            messages: [{ role: 'system', content: options.system ?? systemPrompt(new Date(), options.persona) }, ...(options.noLanguageHint ? turns : withLanguageHint(turns)).map((t) => ({ role: t.role, content: t.content }))],
          }),
          signal: controller.signal,
        });
      } catch (err) {
        if (isAbortError(err) && !timedOut) throw err; // the client left
        throw new AiError('NETWORK', timedOut ? 'OpenRouter took too long.' : 'Could not reach OpenRouter.');
      }
      if (!res.ok || !res.body) throw new AiError(codeFromStatus(res.status), `OpenRouter returned ${res.status}.`);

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
          if (!line.startsWith('data:')) continue; // also skips ": OPENROUTER PROCESSING" keep-alives
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let chunk: { choices?: { delta?: { content?: string } }[]; error?: { code?: number; message?: string } };
          try {
            chunk = JSON.parse(payload);
          } catch {
            continue;
          }
          if (chunk.error) throw new AiError(codeFromStatus(Number(chunk.error.code) || 500), 'OpenRouter reported an error.');
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            full += delta;
            options.onText?.(delta);
          }
        }
      }
      if (!full.trim()) throw new AiError('SERVER', 'OpenRouter returned an empty reply.');
      return full;
    } catch (err) {
      if (err instanceof AiError) throw err;
      if (isAbortError(err) && !timedOut) throw err;
      throw new AiError('NETWORK', timedOut ? 'OpenRouter took too long.' : 'The OpenRouter connection dropped.');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Free key-info GET: opens (or refreshes) the HTTPS connection the chat stream reuses. */
  async warm(): Promise<void> {
    const key = this.key();
    if (!key) return;
    try {
      const res = await fetch(`${API_ROOT}/auth/key`, { headers: this.headers(key), signal: AbortSignal.timeout(5000) });
      await res.arrayBuffer();
    } catch {
      /* offline: nothing to warm */
    }
  }

  override async testConnection(): Promise<void> {
    const key = this.requireKey();
    let res: Response;
    try {
      res = await fetch(`${API_ROOT}/auth/key`, { headers: this.headers(key), signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AiError('NETWORK', 'Could not reach OpenRouter.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `OpenRouter returned ${res.status}.`);
  }
}
