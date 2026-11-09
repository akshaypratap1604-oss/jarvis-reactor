/**
 * Server-side API key vault.
 *
 * - Keys are AES-256-GCM encrypted in server/data/keys.json with a master secret.
 * - The master secret comes from KEYS_SECRET in server/.env; if neither exists, a random
 *   secret is generated on first run and appended to server/.env.
 * - GEMINI_API_KEY from server/.env is used whenever no enabled key is saved in the vault (saved keys win).
 *   Entries of removed providers are dropped from the vault on load.
 * - first4/last4 are stored beside the ciphertext only so the manager can render "AIza…3f9a"
 *   without touching plaintext. The file never contains a usable key; neither do the logs.
 * - Per key metadata (enabled, added/used times, last test) lives in `meta`. A disabled saved key
 *   is skipped and the server/.env key (if any) is used instead.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AiProviderId } from '../ai/models.js';

const PROVIDER_ENV: Record<AiProviderId, string> = {
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  github: 'GITHUB_MODELS_TOKEN',
  zai: 'ZAI_API_KEY',
  deepgram: 'DEEPGRAM_API_KEY',
  telegram: 'TELEGRAM_BOT_TOKEN',
  elevenlabs: 'ELEVENLABS_API_KEY',
  tavily: 'TAVILY_API_KEY',
  supabase: 'SUPABASE_SERVICE_KEY',
};

export const KEY_ENV_VARS = PROVIDER_ENV;

/** Vault entries: the AI providers plus keys only the API Key Manager stores (not used by the chat yet). */
export const EXTRA_VAULT_IDS = ['openai', 'huggingface'] as const;
export type VaultId = AiProviderId | (typeof EXTRA_VAULT_IDS)[number];
const isVaultId = (id: string): id is VaultId => id in PROVIDER_ENV || (EXTRA_VAULT_IDS as readonly string[]).includes(id);

export type KeyStatusEntry = { set: boolean; last4: string | null; source: 'saved' | 'env' | 'none' };
export type KeyTest = { ok: boolean; message: string; at: string };
export type KeyMeta = { enabled: boolean; addedAt: string | null; lastUsedAt: string | null; lastTest: KeyTest | null };
/** What the browser may see about a key: never the key itself. */
export type KeyInfo = {
  provider: VaultId;
  configured: boolean;
  source: 'saved' | 'env' | 'none';
  masked: string | null;
  enabled: boolean;
  status: 'active' | 'inactive' | 'failed' | 'not_configured';
  addedAt: string | null;
  lastUsedAt: string | null;
  lastTest: KeyTest | null;
};

/** "AIza…9f3k": first 4 + last 4 only (short keys show only the last 4). */
export const maskKey = (first4: string | undefined, last4: string | undefined) =>
  last4 ? (first4 ? `${first4}…${last4}` : `…${last4}`) : null;
const USE_SAVE_DELAY_MS = 10_000;

type KeyFile = {
  version: 1;
  /** provider id -> { iv, tag, data } all base64; encrypted with the master secret. */
  keys: Record<string, { iv: string; tag: string; data: string }>;
  /** provider id -> last 4 chars, stored outside the ciphertext for the status endpoint. */
  last4: Record<string, string>;
  /** provider id -> first 4 chars (only for keys long enough that this stays safe). */
  first4?: Record<string, string>;
  meta?: Record<string, Partial<KeyMeta>>;
  /** Local Ollama address (not a secret). */
  ollamaUrl?: string;
};

const emptyFile = (): KeyFile => ({ version: 1, keys: {}, last4: {}, first4: {}, meta: {} });

/** Appends KEYS_SECRET to .env if neither env nor file has it. Returns the secret. */
export function ensureMasterSecret(serverRoot: string, env: NodeJS.ProcessEnv): string {
  if (env.KEYS_SECRET && env.KEYS_SECRET.length >= 8) return env.KEYS_SECRET;

  const envPath = path.join(serverRoot, '.env');
  let content = '';
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    content = '';
  }
  const match = /^KEYS_SECRET=(.+)$/m.exec(content);
  if (match) {
    // File has it but the process env did not (e.g. started without dotenv run): adopt it.
    env.KEYS_SECRET = match[1].trim();
    return env.KEYS_SECRET;
  }

  const secret = crypto.randomBytes(32).toString('hex');
  const line = `# Master secret for the API-KEY vault (rotate by deleting this line and the vault).\nKEYS_SECRET=${secret}\n`;
  try {
    fs.appendFileSync(envPath, (content && !content.endsWith('\n') ? '\n' : '') + line, 'utf8');
  } catch {
    // Unwritable .env; keep going with an ephemeral secret (keys still encrypt for this run).
  }
  env.KEYS_SECRET = secret;
  return secret;
}

export class KeyStore {
  private file: KeyFile = emptyFile();
  private encryptionKey: Buffer;
  private useSaveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly filePath: string,
    masterSecret: string,
    private readonly env: NodeJS.ProcessEnv,
  ) {
    // scrypt derives a stable 32-byte key; the salt is domain-static because the input is a secret.
    this.encryptionKey = crypto.scryptSync(masterSecret, 'jarvis-keys-vault', 32);
    this.load();
  }

  private load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as KeyFile;
      if (raw?.version === 1) this.file = { ...emptyFile(), ...raw };
    } catch {
      this.file = emptyFile(); // Missing or unreadable file: start clean.
      return;
    }
    let dirty = false;
    // Forget keys of providers that no longer exist (they are never used, so never kept).
    for (const id of Object.keys(this.file.keys).filter((k) => !isVaultId(k))) {
      delete this.file.keys[id];
      delete this.file.last4[id];
      delete this.file.first4?.[id];
      delete this.file.meta?.[id];
      dirty = true;
    }
    // Older vaults kept only last4: fill in first4 once.
    for (const [id, entry] of Object.entries(this.file.keys)) {
      if (this.file.first4?.[id]) continue;
      const plain = this.decrypt(entry);
      if (plain && plain.length >= 16) {
        (this.file.first4 ??= {})[id] = plain.slice(0, 4);
        dirty = true;
      }
    }
    if (dirty) this.save();
  }

  private save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.file, null, 2),
      // Set user-only permissions on the vault file where the OS supports it.
      { mode: 0o600 });
    fs.renameSync(temp, this.filePath);
  }

  private encrypt(plaintext: string): KeyFile['keys'][string] {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  private decrypt(entry: KeyFile['keys'][string]): string | null {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(entry.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(entry.data, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return null; // Wrong secret or corrupted record: treat as not set.
    }
  }

  set(provider: VaultId, key: string): KeyStatusEntry {
    this.file.keys[provider] = this.encrypt(key);
    this.file.last4[provider] = key.slice(-4);
    if (key.length >= 16) (this.file.first4 ??= {})[provider] = key.slice(0, 4);
    else delete this.file.first4?.[provider];
    (this.file.meta ??= {})[provider] = { enabled: true, addedAt: new Date().toISOString(), lastUsedAt: null, lastTest: null };
    this.save();
    return this.statusEntry(provider);
  }

  remove(provider: VaultId): void {
    delete this.file.keys[provider];
    delete this.file.last4[provider];
    delete this.file.first4?.[provider];
    delete this.file.meta?.[provider];
    this.save();
  }

  /** On/off for a saved key. Returns false when there is no saved key to switch. */
  setEnabled(provider: VaultId, enabled: boolean): boolean {
    if (!this.file.keys[provider]) return false;
    this.meta(provider).enabled = enabled;
    this.save();
    return true;
  }

  recordTest(provider: VaultId, ok: boolean, message: string): KeyTest {
    const test = { ok, message, at: new Date().toISOString() };
    this.meta(provider).lastTest = test;
    this.save();
    return test;
  }

  /** Marks a real use of the key (chat, voice, search…). Saved lazily: this runs on every request. */
  markUsed(provider: VaultId): void {
    if (!this.get(provider)) return;
    this.meta(provider).lastUsedAt = new Date().toISOString();
    if (this.useSaveTimer) return;
    this.useSaveTimer = setTimeout(() => {
      this.useSaveTimer = null;
      try {
        this.save();
      } catch {
        /* the next save writes it */
      }
    }, USE_SAVE_DELAY_MS);
    this.useSaveTimer.unref?.();
  }

  get ollamaUrl(): string | undefined {
    return this.file.ollamaUrl;
  }

  setOllamaUrl(url: string): void {
    this.file.ollamaUrl = url;
    this.save();
  }

  private meta(provider: VaultId): Partial<KeyMeta> {
    return ((this.file.meta ??= {})[provider] ??= { enabled: true });
  }

  private envKey(provider: VaultId): string | undefined {
    const name = (PROVIDER_ENV as Record<string, string>)[provider];
    return (name && this.env[name]?.trim()) || undefined;
  }

  /** Effective key: saved (encrypted) and enabled first, environment second. */
  get(provider: VaultId): string | undefined {
    const entry = this.file.keys[provider];
    if (entry && this.file.meta?.[provider]?.enabled !== false) {
      const plaintext = this.decrypt(entry);
      if (plaintext) return plaintext;
    }
    return this.envKey(provider);
  }

  private statusEntry(provider: VaultId): KeyStatusEntry {
    const entry = this.file.keys[provider];
    if (entry && this.decrypt(entry)) return { set: true, last4: this.file.last4[provider] ?? null, source: 'saved' };
    if (this.envKey(provider)) return { set: true, last4: null, source: 'env' };
    return { set: false, last4: null, source: 'none' };
  }

  /** Never includes the key itself. */
  status(): Record<AiProviderId, KeyStatusEntry> {
    const out = {} as Record<AiProviderId, KeyStatusEntry>;
    for (const provider of Object.keys(PROVIDER_ENV) as AiProviderId[]) out[provider] = this.statusEntry(provider);
    return out;
  }

  /** Metadata for the API Key Manager. Never includes the key itself. */
  info(provider: VaultId): KeyInfo {
    const entry = this.file.keys[provider];
    const saved = Boolean(entry && this.decrypt(entry));
    const env = this.envKey(provider);
    const meta = this.file.meta?.[provider] ?? {};
    const source = saved ? 'saved' : env ? 'env' : 'none';
    const masked = saved
      ? maskKey(this.file.first4?.[provider], this.file.last4[provider])
      : env
        ? maskKey(env.length >= 16 ? env.slice(0, 4) : undefined, env.slice(-4))
        : null;
    const enabled = saved ? meta.enabled !== false : Boolean(env);
    const lastTest = meta.lastTest ?? null;
    const status: KeyInfo['status'] =
      source === 'none' ? 'not_configured' : !enabled ? 'inactive' : lastTest && !lastTest.ok ? 'failed' : 'active';
    return {
      provider,
      configured: source !== 'none',
      source,
      masked,
      enabled,
      status,
      addedAt: meta.addedAt ?? null,
      lastUsedAt: meta.lastUsedAt ?? null,
      lastTest,
    };
  }
}
