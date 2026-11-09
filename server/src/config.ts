import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { ensureMasterSecret } from './lib/keystore.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// server/ is one level above src/ (and dist/), so .env resolves the same in dev and prod.
export const SERVER_ROOT = path.resolve(here, '..');

// Generate the vault master secret on first run and persist it to server/.env before
// dotenv loads it, so the AI-KEY storage works out of the box.
ensureMasterSecret(SERVER_ROOT, process.env);

dotenv.config({ path: path.join(SERVER_ROOT, '.env'), quiet: true });

const optionalNumber = (min: number, max: number) =>
  z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? Number(v) : undefined))
    .pipe(z.number().min(min).max(max).optional());

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  GEMINI_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
/** Optional cloud fallback for chat when Gemini is slow or rate limited (https://openrouter.ai/keys). */
OPENROUTER_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
OPENROUTER_MODEL: z.string().trim().min(1).optional(),
  /** Optional fastest chat provider (https://console.groq.com/keys). */
  GROQ_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
  GROQ_MODEL: z.string().trim().min(1).optional(),
  /** Optional best-in-class Hindi/English speech-to-text (https://console.deepgram.com/). */
  /** Optional phone notifications through a Telegram bot (token from @BotFather). */
  TELEGRAM_BOT_TOKEN: z.string().trim().optional().transform((v) => v || undefined),
  /** Kill switch for controlling the PC from Telegram: set TELEGRAM_REMOTE=off to disable. */
  TELEGRAM_REMOTE: z.enum(['on', 'off']).default('on'),
  /** The bot's OWNER (your Telegram user id = your private chat id, ask @userinfobot). Always admin. */
  TELEGRAM_ALLOWED_CHAT_ID: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : undefined))
    .refine((v) => v === undefined || /^\d{4,15}$/.test(v), 'TELEGRAM_ALLOWED_CHAT_ID must be your numeric Telegram user id'),
  /** Older name for the same thing (used when TELEGRAM_ALLOWED_CHAT_ID is not set). */
  TELEGRAM_OWNER_ID: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : undefined))
    .refine((v) => v === undefined || /^\d{4,15}$/.test(v), 'TELEGRAM_OWNER_ID must be your numeric Telegram user id'),
  DEEPGRAM_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
/** Optional ElevenLabs voice output: one fixed male voice in every chat (https://elevenlabs.io). */
ELEVENLABS_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
ELEVENLABS_VOICE_ID: z.string().trim().min(1).optional(),
ELEVENLABS_MODEL: z.string().trim().min(1).optional(),
/** Optional Tavily web search: lets Jarvis answer news / prices / scores from the live web (https://tavily.com). */
TAVILY_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
/** Optional long-term memory in your own Supabase project: SUPABASE_URL (not secret) here, the service-role key in the API KEYS panel. */
SUPABASE_URL: z.string().trim().optional().transform((v) => v || undefined),
SUPABASE_SERVICE_KEY: z.string().trim().optional().transform((v) => v || undefined),
  GEMINI_MODEL: z.string().trim().min(1).optional(),
  GEMINI_TTS_MODEL: z.string().trim().min(1).optional(),
  /** Prebuilt Gemini TTS voice name (default Charon, a male voice; Puck also works). */
  GEMINI_TTS_VOICE: z.string().trim().min(1).optional(),
  GEMINI_STT_MODEL: z.string().trim().min(1).optional(),
  GEMINI_IMAGE_MODEL: z.string().trim().min(1).optional(),
  /** A chat reply is abandoned after this long without any output from Gemini (ms). */
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(30_000),
  /** Offline chat fallback: a local Ollama server. Used only when Gemini cannot answer. */
  OLLAMA_URL: z.string().trim().url().default('http://127.0.0.1:11434'),
  /** Preferred local model (e.g. qwen2.5:3b); empty = the first installed model. */
  OLLAMA_MODEL: z.string().trim().min(1).default('gemma3:4b'),
  KEYS_SECRET: z.string().trim().min(8).optional(),
  /** Who writes every user-facing reply, best first: tiers separated by ",", same-quality providers by "|". */
  SPEAKER_PRIORITY: z.string().trim().regex(/^[a-z|,\s-]+$/i).optional(),
  /** Local speech-to-text (faster-whisper in server/stt/.venv). off = never start it; the browser recognizer is used. */
  STT_LOCAL: z.enum(['on', 'off']).default('on'),
  /** Whisper model: small (fast) or medium (more accurate, ~2.5 GB VRAM). */
  WHISPER_MODEL: z.enum(['tiny', 'base', 'small', 'medium', 'large-v3', 'large-v3-turbo']).default('large-v3-turbo'),
  WHISPER_PORT: z.coerce.number().int().min(1024).max(65535).default(3002),
  WEATHER_LAT: optionalNumber(-90, 90),
  WEATHER_LON: optionalNumber(-180, 180),
  WEATHER_LOCATION: z.string().trim().max(80).default('Local'),
  DRIVE_DIR: z.string().trim().default('./drive'),
  DB_FILE: z.string().trim().default('./data/jarvis.db'),
  UPLOAD_MAX_MB: z.coerce.number().positive().max(1024).default(25),
});

export type Config = z.infer<typeof EnvSchema> & { driveDir: string; dbFile: string; dataDir: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Field names and messages only: never echo raw values (they may be secrets).
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const cfg = parsed.data;
  return {
    ...cfg,
    driveDir: path.resolve(SERVER_ROOT, cfg.DRIVE_DIR),
    dbFile: cfg.DB_FILE === ':memory:' ? ':memory:' : path.resolve(SERVER_ROOT, cfg.DB_FILE),
    // Where keys.json and settings.json live; tied to the SQLite file's folder.
    dataDir: path.resolve(SERVER_ROOT, path.dirname(cfg.DB_FILE)),
  };
}
