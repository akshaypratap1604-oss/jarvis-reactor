/**
 * Long-term memory in the user's own Supabase project (PostgREST over plain fetch, no SDK).
 * Jarvis saves only what the user explicitly asks it to remember ("yaad rakh ..."), keeps a small
 * in-process copy so a chat never waits on the database, and puts it in front of the model.
 *
 * One-time table (run in Supabase -> SQL editor). RLS is on with no policies, so only the server's
 * service-role key can read or write it; the public anon key cannot:
 *
 *   create table if not exists public.jarvis_memories (
 *     id bigint generated always as identity primary key,
 *     content text not null check (char_length(content) <= 300),
 *     created_at timestamptz not null default now()
 *   );
 *   alter table public.jarvis_memories enable row level security;
 */
import { AiError, BaseProvider, codeFromStatus, type KeyRetriever } from '../types.js';

const TABLE = 'jarvis_memories';
const TIMEOUT_MS = 6_000;
const CACHE_MS = 60_000;
const MAX_LOADED = 50;
export const MAX_MEMORY_CHARS = 300;

export type Memory = { id: number; content: string };

export class SupabaseMemory extends BaseProvider {
  private cache: { items: Memory[]; at: number } | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(
    key: KeyRetriever,
    private readonly url: () => string | undefined,
  ) {
    super('supabase', 'Supabase', [], key);
  }

  override modelFor(): string {
    return 'supabase-memory';
  }

  /** True when both the project URL and the service key are set. */
  configured(): boolean {
    return Boolean(this.key() && this.baseUrl());
  }

  private baseUrl(): string | null {
    const raw = this.url()?.trim().replace(/\/+$/, '');
    return raw && /^https:\/\/[a-z0-9.-]+$/i.test(raw) ? raw : null;
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const key = this.requireKey();
    const base = this.baseUrl();
    if (!base) throw new AiError('MISSING_KEY', 'SUPABASE_URL is not set in server/.env.');
    let res: Response;
    try {
      res = await fetch(`${base}/rest/v1/${path}`, {
        ...init,
        headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Supabase.');
    }
    if (!res.ok) throw new AiError(res.status === 404 ? 'UNSUPPORTED' : codeFromStatus(res.status), `Supabase returned ${res.status}.`);
    return res;
  }

  /** Reloads the memories from the database into the in-process copy. */
  async refresh(): Promise<Memory[]> {
    const res = await this.call(`${TABLE}?select=id,content&order=created_at.desc&limit=${MAX_LOADED}`);
    const items = ((await res.json()) as Memory[]).filter((m) => typeof m.content === 'string');
    this.cache = { items, at: Date.now() };
    return items;
  }

  /** What Jarvis knows right now, instantly (never waits on the network; refreshes in the background when stale). */
  snapshot(): Memory[] {
    if (!this.configured()) return [];
    if (!this.cache || Date.now() - this.cache.at > CACHE_MS) {
      this.refreshing ??= this.refresh().then(
        () => undefined,
        () => undefined,
      ).finally(() => (this.refreshing = null));
    }
    return this.cache?.items ?? [];
  }

  async remember(fact: string): Promise<Memory> {
    const content = fact.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_CHARS);
    const res = await this.call(TABLE, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ content }) });
    const row = ((await res.json()) as Memory[])[0];
    if (!row) throw new AiError('SERVER', 'Supabase did not return the saved memory.');
    this.cache = { items: [row, ...(this.cache?.items ?? [])].slice(0, MAX_LOADED), at: Date.now() };
    return row;
  }

  /** Deletes every memory whose text contains `target` (case-insensitive). Returns how many were removed. */
  async forget(target: string): Promise<number> {
    const needle = target.trim().toLowerCase();
    if (!needle) return 0;
    const items = await this.refresh();
    const FILLER = new Set(['wali','wala','waali','vali','vala','baat','batein','ki','ka','ke','ko','me','mein','about','that','the','my','mera','meri','mere','is','ye','yeh','wo','woh','fact','memory','yaad']);
    const words = needle.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !FILLER.has(w));
    const hits = items.filter((m) => {
      const c = m.content.toLowerCase();
      return c.includes(needle) || (words.length > 0 && words.every((w) => c.includes(w)));
    });
    for (const m of hits) await this.call(`${TABLE}?id=eq.${Number(m.id)}`, { method: 'DELETE' });
    this.cache = { items: items.filter((m) => !hits.includes(m)), at: Date.now() };
    return hits.length;
  }

  async forgetAll(): Promise<number> {
    const items = await this.refresh();
    if (items.length) await this.call(`${TABLE}?id=gt.0`, { method: 'DELETE' });
    this.cache = { items: [], at: Date.now() };
    return items.length;
  }

  override async testConnection(): Promise<void> {
    await this.call(`${TABLE}?select=id&limit=1`);
  }
}
