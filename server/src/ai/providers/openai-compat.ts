/**
 * One adapter for every free provider that speaks the OpenAI chat-completions protocol (Mistral, NVIDIA, Cerebras).
 * Chat + reasoning only. A provider without a key is skipped by the router, so adding the slot costs nothing.
 */
import { withLanguageHint } from '../language.js';
import { systemPrompt } from '../prompts.js';
import type { AiCapability, AiProviderId, AiTaskId } from '../models.js';
import { AiError, BaseProvider, codeFromStatus, isAbortError, type ChatRequestOptions, type ChatTurn, type KeyRetriever } from '../types.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TOKENS = 800;

export class OpenAiCompatProvider extends BaseProvider {
  constructor(
    id: AiProviderId,
    label: string,
    key: KeyRetriever,
    private readonly apiRoot: string,
    private readonly model: string,
    private readonly opts: {
      /** Extra request headers (GitHub Models wants an API version). */
      headers?: Record<string, string>;
      /** Key check: a GET url, or 'chat' for a one-token chat call when the provider has no model-list endpoint. */
      test?: string;
    } = {},
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {
    super(id, label, ['chat', 'reasoning'] as AiCapability[], key);
  }

  override modelFor(_task: AiTaskId): string {
    return this.model;
  }

  private headers(key: string): Record<string, string> {
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, ...this.opts.headers };
  }

  override async chat(_task: AiTaskId, turns: ChatTurn[], options: ChatRequestOptions): Promise<string> {
    const key = this.requireKey();
    const name = this.label;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const arm = () =>
      setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
    let timer = arm();
    const bump = () => {
      clearTimeout(timer);
      timer = arm();
    };
    try {
      let res: Response;
      try {
        res = await fetch(`${this.apiRoot}/chat/completions`, {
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
        if (isAbortError(err) && !timedOut) throw err;
        throw new AiError('NETWORK', timedOut ? `${name} took too long.` : `Could not reach ${name}.`);
      }
      if (!res.ok || !res.body) throw new AiError(codeFromStatus(res.status), `${name} returned ${res.status}.`);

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
          let chunk: { choices?: { delta?: { content?: string } }[]; error?: { code?: number } };
          try {
            chunk = JSON.parse(payload);
          } catch {
            continue;
          }
          if (chunk.error) throw new AiError(codeFromStatus(Number(chunk.error.code) || 500), `${name} reported an error.`);
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            full += delta;
            options.onText?.(delta);
          }
        }
      }
      if (!full.trim()) throw new AiError('SERVER', `${name} returned an empty reply.`);
      return full;
    } catch (err) {
      if (err instanceof AiError) throw err;
      if (isAbortError(err) && !timedOut) throw err;
      throw new AiError('NETWORK', timedOut ? `${name} took too long.` : `The ${name} connection dropped.`);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Free model-list GET: checks the key without spending tokens. */
  override async testConnection(): Promise<void> {
    const key = this.requireKey();
    let res: Response;
    try {
      res =
        this.opts.test === 'chat'
          ? await fetch(`${this.apiRoot}/chat/completions`, {
              method: 'POST',
              headers: this.headers(key),
              body: JSON.stringify({ model: this.model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
              signal: AbortSignal.timeout(15_000),
            })
          : await fetch(this.opts.test ?? `${this.apiRoot}/models`, { headers: this.headers(key), signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AiError('NETWORK', `Could not reach ${this.label}.`);
    }
    await res.arrayBuffer();
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `${this.label} returned ${res.status}.`);
  }
}
