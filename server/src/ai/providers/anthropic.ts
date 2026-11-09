/**
 * Anthropic (Claude) adapter: the optional "For Better Performance" top tier. Chat + reasoning only.
 * It does nothing until a key is added in API Keys (the router skips providers without a key), so Jarvis
 * runs on the free providers until then. Streams the Messages API (server-sent events).
 */
import { withLanguageHint } from '../language.js';
import { systemPrompt } from '../prompts.js';
import type { AiTaskId } from '../models.js';
import { AiError, BaseProvider, codeFromStatus, isAbortError, type ChatRequestOptions, type ChatTurn, type KeyRetriever } from '../types.js';

const API_ROOT = 'https://api.anthropic.com/v1';
const API_VERSION = '2023-06-01';
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TOKENS = 1200; // room to explain on Telegram / in the dashboard; spoken replies stay short via the prompt

export class AnthropicProvider extends BaseProvider {
  constructor(
    key: KeyRetriever,
    private readonly model: string,
    /** No output for this long ends the reply with an error. */
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {
    super('anthropic', 'Claude (Anthropic)', ['chat', 'reasoning'], key);
  }

  override modelFor(_task: AiTaskId): string {
    return this.model;
  }

  private headers(key: string): Record<string, string> {
    return { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': API_VERSION };
  }

  override async chat(_task: AiTaskId, turns: ChatTurn[], options: ChatRequestOptions): Promise<string> {
    const key = this.requireKey();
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
        res = await fetch(`${API_ROOT}/messages`, {
          method: 'POST',
          headers: this.headers(key),
          body: JSON.stringify({
            model: this.model,
            stream: true,
            max_tokens: options.maxTokens ?? MAX_TOKENS,
            system: options.system ?? systemPrompt(new Date(), options.persona),
            messages: (options.noLanguageHint ? turns : withLanguageHint(turns)).map((t) => ({ role: t.role, content: t.content })),
          }),
          signal: controller.signal,
        });
      } catch (err) {
        if (isAbortError(err) && !timedOut) throw err; // the client left
        throw new AiError('NETWORK', timedOut ? 'Claude took too long.' : 'Could not reach Claude.');
      }
      if (!res.ok || !res.body) throw new AiError(codeFromStatus(res.status), `Claude returned ${res.status}.`);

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
          if (!payload) continue;
          let event: { type?: string; delta?: { type?: string; text?: string }; error?: { type?: string } };
          try {
            event = JSON.parse(payload);
          } catch {
            continue;
          }
          if (event.type === 'error') {
            const rate = event.error?.type === 'rate_limit_error' || event.error?.type === 'overloaded_error';
            throw new AiError(rate ? 'RATE_LIMIT' : 'SERVER', 'Claude reported an error.');
          }
          if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
            full += event.delta.text;
            options.onText?.(event.delta.text);
          }
        }
      }
      if (!full.trim()) throw new AiError('SERVER', 'Claude returned an empty reply.');
      return full;
    } catch (err) {
      if (err instanceof AiError) throw err;
      if (isAbortError(err) && !timedOut) throw err;
      throw new AiError('NETWORK', timedOut ? 'Claude took too long.' : 'The Claude connection dropped.');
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
      res = await fetch(`${API_ROOT}/models?limit=1`, { headers: this.headers(key), signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Claude.');
    }
    await res.arrayBuffer();
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Claude returned ${res.status}.`);
  }
}
