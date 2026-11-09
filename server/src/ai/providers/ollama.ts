/**
 * Offline chat fallback: a local Ollama server (default http://127.0.0.1:11434).
 * Used only when the cloud AI cannot answer (no internet, no key, quota). It needs no key and
 * nothing leaves this computer. If Ollama is not running or has no model, it reports "unavailable"
 * and the router carries on as before.
 */
import { currentDateLine, withLanguageHint } from '../language.js';
import { OFFLINE_FEW_SHOT, OFFLINE_RULES, personalize } from '../persona.js';
import { AiError, isAbortError, type ChatRequestOptions, type ChatTurn, type Persona } from '../types.js';

/** Rules and examples live in persona.ts (one persona for every model). */
const offlinePrompt = (now = new Date(), persona?: Persona) => `${personalize(OFFLINE_RULES, persona)} Today is ${currentDateLine(now, false)}.`;
const FEW_SHOT: ChatTurn[] = OFFLINE_FEW_SHOT;

const MODEL_LIST_TIMEOUT_MS = 1500;
const MODEL_CACHE_MS = 30_000;
const LOADED_CACHE_MS = 5_000; // how long a "model is in memory" answer from /api/ps is trusted
const FIRST_TOKEN_TIMEOUT_MS = 45_000; // a local model can be slow to load the first time
const MAX_TOKENS = 110; // spoken replies are short
const KEEP_ALIVE = '30m'; // keep the model in memory so only the very first answer is slow
/**
 * Best installed model first (OLLAMA_MODEL in .env overrides). Measured 2026-10-30 on the RTX 4050 6 GB:
 * qwen2.5:7b does not fit next to the reactor (18% runs on the CPU) and its Hindi facts are often wrong;
 * qwen2.5:3b is fast but its Hindi is unusable. gemma3:4b (3.4 GB) fits fully on the GPU and is the
 * recommended upgrade; it is used as soon as it is installed ("ollama pull gemma3:4b").
 */
export const DEFAULT_OLLAMA_MODEL = 'gemma3:4b';
const PREFERENCE = [DEFAULT_OLLAMA_MODEL, 'qwen2.5:7b', 'qwen2.5:3b'];

export { replyLanguage } from '../language.js';

/** System prompt + few-shot examples + the conversation, with the language reminder on the last user turn. */
export function buildMessages(turns: ChatTurn[], now = new Date(), persona?: Persona): { role: string; content: string }[] {
  return [{ role: 'system', content: offlinePrompt(now, persona) }, ...FEW_SHOT, ...withLanguageHint(turns, { short: true })].map((t) => ({
    role: t.role,
    content: t.content,
  }));
}

export class OllamaFallback {
  readonly label = 'Ollama (local)';
  private cached: { model: string | null; at: number } | null = null;
  private inMemory: { loaded: boolean; at: number } | null = null;
  private warming: Promise<void> | null = null;

  constructor(
    private readonly url: string | (() => string),
    private readonly preferred?: string,
  ) {}

  /** The address can change at runtime (API Key Manager), so it is read on every call. */
  private baseUrl(): string {
    return (typeof this.url === 'function' ? this.url() : this.url).replace(/\/+$/, '');
  }

  /** The model to use, or null when Ollama is not running or has no model installed. Cached for 30 s. */
  async model(): Promise<string | null> {
    if (this.cached && Date.now() - this.cached.at < MODEL_CACHE_MS) return this.cached.model;
    let model: string | null = null;
    try {
      const res = await fetch(`${this.baseUrl()}/api/tags`, { signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS) });
      if (res.ok) {
        const data = (await res.json()) as { models?: { name?: string }[] };
        const names = (data.models ?? []).map((m) => m.name ?? '').filter(Boolean);
        const hasGemma = names.some((n) => n === DEFAULT_OLLAMA_MODEL || n.startsWith(`${DEFAULT_OLLAMA_MODEL}:`));
        const wanted = this.preferred && !(/^qwen2\.5:/i.test(this.preferred) && hasGemma) ? this.preferred : DEFAULT_OLLAMA_MODEL;
        const byRank = PREFERENCE.map((p) => names.find((n) => n === p)).find(Boolean);
        model = (wanted && names.find((n) => n === wanted || n.startsWith(`${wanted}:`))) || byRank || names[0] || null;
      }
    } catch {
      model = null; // not running
    }
    this.cached = { model, at: Date.now() };
    return model;
  }

  /**
   * True when the model is already in GPU/CPU memory (Ollama /api/ps), i.e. it answers in a few hundred
   * ms. A cold model needs several seconds to load, so the fast lane only uses a loaded one.
   */
  async ready(): Promise<boolean> {
    if (this.inMemory && Date.now() - this.inMemory.at < LOADED_CACHE_MS) return this.inMemory.loaded;
    const model = await this.model();
    let loaded = false;
    if (model) {
      try {
        const res = await fetch(`${this.baseUrl()}/api/ps`, { signal: AbortSignal.timeout(800) });
        if (res.ok) {
          const data = (await res.json()) as { models?: { name?: string; model?: string }[] };
          loaded = (data.models ?? []).some((m) => m.name === model || m.model === model);
        }
      } catch {
        loaded = false;
      }
    }
    this.inMemory = { loaded, at: Date.now() };
    return loaded;
  }

  /**
   * Starts loading the model in the background if it is not in memory (e.g. Ollama was started after
   * this server, or the model was unloaded after KEEP_ALIVE). Called on every chat; never waits, never throws.
   */
  ensureWarm(): void {
    if (this.warming) return;
    this.warming = this.ready()
      .then((loaded) => (loaded ? undefined : this.warm()))
      .finally(() => {
        this.warming = null;
        this.inMemory = null; // re-check on the next call
      });
  }

  /** Load the model into memory in the background so the first offline answer is not slow. Never throws. */
  async warm(): Promise<void> {
    try {
      const model = await this.model();
      if (!model) return;
      // A one-token chat with the real prompt: loads the weights AND processes the system prompt and
      // examples, so the first real answer starts as fast as later ones.
      await fetch(`${this.baseUrl()}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: false, messages: buildMessages([{ role: 'user', content: 'hi' }]), keep_alive: KEEP_ALIVE, options: { num_predict: 1 } }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      /* Ollama not running: nothing to warm */
    }
  }

  async chat(turns: ChatTurn[], options: ChatRequestOptions): Promise<{ text: string; model: string }> {
    const model = await this.model();
    if (!model) throw new AiError('UNSUPPORTED', 'No local AI model is installed (Ollama).');

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), FIRST_TOKEN_TIMEOUT_MS);
    let timedOut = false;
    controller.signal.addEventListener('abort', () => {
      if (!options.signal?.aborted) timedOut = true;
    });

    try {
      const res = await fetch(`${this.baseUrl()}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: true,
          messages: options.system
            ? [{ role: 'system', content: options.system }, ...turns.map((t) => ({ role: t.role, content: t.content }))]
            : buildMessages(turns, new Date(), options.persona),
          keep_alive: KEEP_ALIVE,
          options: { num_predict: options.system ? 8 : MAX_TOKENS, temperature: options.system ? 0 : 0.3 },
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new AiError('NETWORK', 'The local AI model did not answer.');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let chunk: { message?: { content?: string }; error?: string };
          try {
            chunk = JSON.parse(line);
          } catch {
            continue;
          }
          if (chunk.error) throw new AiError('SERVER', 'The local AI model reported an error.');
          const delta = chunk.message?.content;
          if (delta) {
            clearTimeout(timer); // first words arrived: no more first-token deadline
            full += delta;
            options.onText?.(delta);
          }
        }
      }
      if (!full.trim()) throw new AiError('SERVER', 'The local AI model returned nothing.');
      this.inMemory = { loaded: true, at: Date.now() };
      return { text: full, model };
    } catch (err) {
      if (timedOut) throw new AiError('NETWORK', 'The local AI model took too long.');
      if (isAbortError(err)) throw err; // the client left
      if (err instanceof AiError) throw err;
      throw new AiError('NETWORK', 'The local AI model could not be reached.');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
}
