/**
 * Uniform AI provider contract and error mapping.
 * Every provider adapter implements this; the task router only sees these types.
 */
import type { AiCapability, AiProviderId, AiTaskId } from './models.js';

/** Codes surfaced to the UI. Never carry key material or request bodies in errors/logs. */
export type AiErrorCode =
  | 'MISSING_KEY'
  | 'INVALID_KEY'
  | 'RATE_LIMIT'
  | 'NETWORK'
  | 'UNSUPPORTED'
  | 'SERVER'
  | 'ABORTED';

export class AiError extends Error {
  constructor(
    public readonly code: AiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export const missingKey = (id: AiProviderId) =>
  new AiError('MISSING_KEY', `No API key is set for ${id}. Add one in the API KEYS panel.`);

/** Map a provider HTTP status to a uniform code. Status values from SDKs/REST. */
export function codeFromStatus(status: number): AiErrorCode {
  if (status === 401 || status === 403) return 'INVALID_KEY';
  if (status === 402) return 'INVALID_KEY';
  if (status === 429) return 'RATE_LIMIT';
  if (status >= 500) return 'NETWORK';
  if (status === 404) return 'UNSUPPORTED';
  return 'SERVER';
}

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type ChatRequestOptions = {
  /** Streams reply chunks as they arrive. Absent = return the full text only. */
  onText?: (delta: string) => void;
  signal?: AbortSignal;
  /** One picture that goes with the newest user turn (a screen frame). Kept in memory only. */
  image?: ChatImage;
  /** Names from the dashboard's Personalization: who the assistant is and what to call the user. */
  persona?: Persona;
  /** Replaces the persona system prompt (agent planner, reply rewrite: prompts from persona.ts). */
  system?: string;
  /** No per-turn language reminder (the caller's own system prompt says what it needs). */
  noLanguageHint?: boolean;
  /** Longer output than a spoken reply (a JSON plan with Hindi text needs more tokens). */
  maxTokens?: number;
};

export type Persona = { assistantName: string; userName: string; /** Contact names / aliases (never numbers). */ contacts?: { name: string; aliases: string[] }[] };

export type ChatImage = { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string };

export type AudioResult = { audio: Buffer; mime: string; model?: string; voice?: string };
export type ImageResult = { image: Buffer; mime: string };

/** A key retriever; adapters ask for the key on every call so saved keys take effect instantly. */
export type KeyRetriever = () => string | undefined;

export interface AiProvider {
  readonly id: AiProviderId;
  readonly label: string;
  /** Capabilities this adapter can actually serve (routing lists are built from this). */
  readonly capabilities: readonly AiCapability[];
  /** Models this provider uses per task (from ai/models.ts). */
  modelFor(task: AiTaskId): string;
  chat(task: AiTaskId, turns: ChatTurn[], options: ChatRequestOptions): Promise<string>;
  stt(task: AiTaskId, audio: Buffer, mimeType: string): Promise<string>;
  tts(task: AiTaskId, text: string): Promise<AudioResult>;
  image(task: AiTaskId, prompt: string): Promise<ImageResult>;
  /** Minimal real call used by POST /api/keys/:provider/test. Throws AiError. */
  testConnection(): Promise<void>;
  /**
   * Optional: a free request (no tokens) that opens the HTTPS connection (DNS + TLS) so the next chat
   * request reuses it. Never throws.
   */
  warm?(): Promise<void>;
}

const UNSUPPORTED = (cap: string) => new AiError('UNSUPPORTED', `This provider cannot do ${cap}.`);

/** Shared base so adapters only implement what they actually support. */
export class BaseProvider implements AiProvider {
  constructor(
    readonly id: AiProviderId,
    readonly label: string,
    readonly capabilities: readonly AiCapability[],
    protected readonly key: KeyRetriever,
  ) {}

  modelFor(_task: AiTaskId): string {
    throw UNSUPPORTED('this task');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  chat(_task: AiTaskId, _turns: ChatTurn[], _o: ChatRequestOptions): Promise<string> {
    return Promise.reject(UNSUPPORTED('chat'));
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  stt(_task: AiTaskId, _audio: Buffer, _mime: string): Promise<string> {
    return Promise.reject(UNSUPPORTED('speech to text'));
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  tts(_task: AiTaskId, _text: string): Promise<AudioResult> {
    return Promise.reject(UNSUPPORTED('speech synthesis'));
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  image(_task: AiTaskId, _prompt: string): Promise<ImageResult> {
    return Promise.reject(UNSUPPORTED('image generation'));
  }
  async testConnection(): Promise<void> {
    throw new AiError('UNSUPPORTED', 'This provider has no test call.');
  }

  /** Adapters call this first thing on every request. */
  protected requireKey(): string {
    const value = this.key();
    if (!value) throw missingKey(this.id);
    return value;
  }
}

export const isAbortError = (err: unknown): boolean =>
  err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');

/** Short, safe text for the client. Provider details never include key material. */
export function describeAiError(err: unknown): string {
  if (err instanceof AiError) return err.message;
  if (isAbortError(err)) return 'Request cancelled.';
  return 'The AI provider request failed. Try again shortly.';
}
