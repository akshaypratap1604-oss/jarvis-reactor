/**
 * The ONE place where every AI model name lives. Gemini is the only provider.
 *
 * Each id can be overridden with an environment variable (see server/.env.example),
 * so no model name is ever hard-coded anywhere else in the code.
 *
 * Model names verified against ai.google.dev/gemini-api/docs/models on 2026-10-29.
 * Chat defaults to gemini-3.1-flash-lite: measured 1.3-2.2 s to the first words on 2026-10-29 while
 * gemini-3.5-flash-lite and gemini-flash-lite-latest took 15-38 s on this account (and gemini-3.8-flash
 * did not answer within 60 s). Re-measure before changing it: first words must arrive in about 2 s.
 */

export type AiProviderId = 'gemini' | 'openrouter' | 'groq' | 'anthropic' | 'mistral' | 'nvidia' | 'cerebras' | 'github' | 'zai' | 'deepgram' | 'telegram' | 'elevenlabs' | 'tavily' | 'supabase';
export type AiTaskId = 'chat' | 'reasoning' | 'voice_stt' | 'voice_tts' | 'image';
export type AiCapability = 'chat' | 'reasoning' | 'stt' | 'tts' | 'image';

export type ModelOverrides = Partial<
  Record<'GEMINI_MODEL' | 'GEMINI_TTS_MODEL' | 'GEMINI_STT_MODEL' | 'GEMINI_IMAGE_MODEL' | 'OPENROUTER_MODEL', string | undefined>
>;

/**
 * OpenRouter model for chat (override with OPENROUTER_MODEL). Measured 2026-10-30, first word:
 * google/gemini-2.5-flash-lite p50 ~1.0 s / p95 ~1.2 s, the steadiest of all; "openrouter/auto" (lets
 * OpenRouter pick, sometimes a big model) p50 3.9 s / p95 6.7 s, too slow for a voice backup.
 */
export const DEFAULT_OPENROUTER_MODEL = 'google/gemini-2.5-flash-lite';
/**
 * Groq chat model (override with GROQ_MODEL). Measured 2026-10-30 on this key, Hindi one-liner: qwen/qwen3.8-27b ~0.5 s,
 * openai/gpt-oss-20b ~1.1 s (long, markdown-heavy), allam-2-7b unusable. llama-3.3-70b-versatile no longer exists on Groq.
 * Re-measured 2026-11-09 with Jarvis's system prompt, 10 Hinglish fact questions each (first word median / correct):
 *   openai/gpt-oss-120b ~0.6 s, 8 of 10 (sun 109x, Everest 8848 m, 206 bones, moon 384,000 km, Ganga, H2O ...)
 *   qwen/qwen3.8-27b   ~0.4 s, about half (light "30 lakh km/s", sun "100x", seconds in a year wrong)
 *   openai/gpt-oss-20b ~0.5 s, about half (Everest "7350 m", bones "50-60")
 * So the accurate 120b leads and qwen is the same-call fallback when 120b's per-model quota is used up.
 */
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
/** Groq model asked when the main one answers 429 (override with GROQ_FALLBACK_MODEL; each model has its own quota). */
export const DEFAULT_GROQ_FALLBACK_MODEL = 'qwen/qwen3.8-27b';

/**
 * Claude model for the optional top tier (override with ANTHROPIC_MODEL). Sonnet is the balanced default until
 * the monthly cap is built; set ANTHROPIC_MODEL=claude-opus-5-5 in server/.env for the strongest answers.
 */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';

/**
 * Optional free providers (OpenAI-compatible). Free catalogs rotate, so every name can be overridden in server/.env
 * (MISTRAL_MODEL, NVIDIA_MODEL, CEREBRAS_MODEL). A wrong name only fails that provider; the router moves on.
 */
export const DEFAULT_MISTRAL_MODEL = 'mistral-small-latest';
export const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
export const DEFAULT_CEREBRAS_MODEL = 'gpt-oss-120b';
export const DEFAULT_GITHUB_MODEL = 'openai/gpt-4.1';
export const DEFAULT_ZAI_MODEL = 'glm-4.7-flash';
/** Groq model for the 'reasoning' task (override with GROQ_REASONING_MODEL). */
export const DEFAULT_GROQ_REASONING_MODEL = 'openai/gpt-oss-120b';

const DEFAULTS = {
  gemini: {
    chat: 'gemini-3-flash-preview',
    tts: 'gemini-3.8-flash-lite-tts',
    stt: 'gemini-3.5-transcribe',
    image: 'gemini-nano-banana-2.1',
  },
};

/** Legacy/retired or overloaded flash-lite defaults that should automatically upgrade to the active default chat model. */
const RETIRED_GEMINI_CHAT_MODELS = new Set([
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
]);

// Widen the literal defaults to plain strings so env overrides stay assignable.
export type Models = {
  [P in keyof typeof DEFAULTS]: { [K in keyof (typeof DEFAULTS)[P]]: string };
};

export function resolveModels(overrides: ModelOverrides = {}): Models {
  const rawChat = overrides.GEMINI_MODEL?.trim();
  const chat = rawChat && !RETIRED_GEMINI_CHAT_MODELS.has(rawChat) ? rawChat : DEFAULTS.gemini.chat;
  return {
    gemini: {
      chat,
      tts: overrides.GEMINI_TTS_MODEL || DEFAULTS.gemini.tts,
      stt: overrides.GEMINI_STT_MODEL || DEFAULTS.gemini.stt,
      image: overrides.GEMINI_IMAGE_MODEL || DEFAULTS.gemini.image,
    },
  };
}
