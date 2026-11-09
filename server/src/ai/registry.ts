/** Builds the Gemini provider adapter and exposes task->provider capability lookups. */
import type { Config } from '../config.js';
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_CEREBRAS_MODEL, DEFAULT_GITHUB_MODEL, DEFAULT_GROQ_REASONING_MODEL, DEFAULT_MISTRAL_MODEL, DEFAULT_ZAI_MODEL, DEFAULT_NVIDIA_MODEL, DEFAULT_GROQ_MODEL, DEFAULT_GROQ_FALLBACK_MODEL, DEFAULT_OPENROUTER_MODEL, resolveModels, type AiTaskId, type Models } from './models.js';
import { GeminiProvider } from './providers/gemini.js';
import { OpenRouterProvider } from './providers/openrouter.js';
import { GroqProvider } from './providers/groq.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { OpenAiCompatProvider } from './providers/openai-compat.js';
import { DeepgramProvider } from './providers/deepgram.js';
import { TelegramProvider } from './providers/telegram.js';
import { ElevenLabsProvider } from './providers/elevenlabs.js';
import { TavilyProvider } from './providers/tavily.js';
import { SupabaseMemory } from './providers/supabase.js';
import type { AiProviderId } from './models.js';
import type { AiProvider } from './types.js';

export type ProviderMap = Record<AiProviderId, AiProvider>;

export function buildProviders(config: Config, getKey: (id: AiProviderId) => string | undefined): ProviderMap {
  const models: Models = resolveModels({
    GEMINI_MODEL: config.GEMINI_MODEL,
    GEMINI_TTS_MODEL: config.GEMINI_TTS_MODEL,
    GEMINI_STT_MODEL: config.GEMINI_STT_MODEL,
    GEMINI_IMAGE_MODEL: config.GEMINI_IMAGE_MODEL,
  });
  // The adapter re-reads its key on every call, so a key saved in the panel applies instantly.
  return {
    gemini: new GeminiProvider(() => getKey('gemini'), models, config.GEMINI_TIMEOUT_MS, config.GEMINI_TTS_VOICE, () => config.GEMINI_API_KEY),
    openrouter: new OpenRouterProvider(() => getKey('openrouter'), config.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL),
    groq: new GroqProvider(
      () => getKey('groq'),
      config.GROQ_MODEL || DEFAULT_GROQ_MODEL,
      undefined,
      process.env.GROQ_REASONING_MODEL?.trim() || DEFAULT_GROQ_REASONING_MODEL,
      process.env.GROQ_FALLBACK_MODEL?.trim() || DEFAULT_GROQ_FALLBACK_MODEL,
    ),
    anthropic: new AnthropicProvider(() => getKey('anthropic'), process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL),
    mistral: new OpenAiCompatProvider('mistral', 'Mistral', () => getKey('mistral'), 'https://api.mistral.ai/v1', process.env.MISTRAL_MODEL?.trim() || DEFAULT_MISTRAL_MODEL),
    nvidia: new OpenAiCompatProvider('nvidia', 'NVIDIA', () => getKey('nvidia'), 'https://integrate.api.nvidia.com/v1', process.env.NVIDIA_MODEL?.trim() || DEFAULT_NVIDIA_MODEL),
    cerebras: new OpenAiCompatProvider('cerebras', 'Cerebras', () => getKey('cerebras'), 'https://api.cerebras.ai/v1', process.env.CEREBRAS_MODEL?.trim() || DEFAULT_CEREBRAS_MODEL),
    github: new OpenAiCompatProvider('github', 'GitHub Models', () => getKey('github'), 'https://models.github.ai/inference', process.env.GITHUB_MODELS_MODEL?.trim() || DEFAULT_GITHUB_MODEL, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      test: 'https://models.github.ai/catalog/models',
    }),
    zai: new OpenAiCompatProvider('zai', 'Z.ai (GLM)', () => getKey('zai'), 'https://api.z.ai/api/paas/v4', process.env.ZAI_MODEL?.trim() || DEFAULT_ZAI_MODEL, { test: 'chat' }),
    telegram: new TelegramProvider(() => getKey('telegram'), config.dataDir),
    deepgram: new DeepgramProvider(() => getKey('deepgram')),
    elevenlabs: new ElevenLabsProvider(() => getKey('elevenlabs'), config.ELEVENLABS_VOICE_ID, config.ELEVENLABS_MODEL),
    tavily: new TavilyProvider(() => getKey('tavily')),
    supabase: new SupabaseMemory(() => getKey('supabase'), () => config.SUPABASE_URL),
  };
}

/** True when the provider adapter supports the task. */
export const supportsTask = (provider: AiProvider, task: AiTaskId): boolean =>
  task === 'chat' || task === 'reasoning'
    ? provider.capabilities.includes('chat')
    : provider.capabilities.includes(task === 'voice_stt' ? 'stt' : task === 'voice_tts' ? 'tts' : 'image');
/** Methods that really spend a key (not warm-ups, polls, tests or "is it configured" checks). */
const KEY_USE_METHODS = new Set(['chat', 'stt', 'tts', 'image', 'searchContext', 'refresh', 'remember', 'forget', 'forgetAll', 'send', 'replyTo', 'sendPhotoTo']);

/** Wraps each adapter so a real call stamps the key's "last used" time in the vault. */
export function trackKeyUse(providers: ProviderMap, keys: { markUsed(id: AiProviderId): void }): ProviderMap {
  const out = {} as ProviderMap;
  for (const id of Object.keys(providers) as AiProviderId[]) {
    const target = providers[id];
    out[id] = new Proxy(target, {
      get(obj, prop) {
        const value = Reflect.get(obj, prop, obj);
        if (typeof value !== 'function') return value;
        if (typeof prop === 'string' && KEY_USE_METHODS.has(prop)) {
          return (...args: unknown[]) => {
            keys.markUsed(id);
            return (value as (...a: unknown[]) => unknown).apply(obj, args);
          };
        }
        return (value as (...a: unknown[]) => unknown).bind(obj);
      },
    });
  }
  return out;
}
