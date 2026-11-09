/**
 * Monthly usage + spending cap for the router. Counts calls and ESTIMATED tokens per provider and works out an
 * estimated cost for paid providers (today: Claude). A paid provider is skipped by the router once its monthly cap
 * is reached, so Jarvis falls back to the free providers instead of spending more. Unpaid providers are counted
 * only (their cost is 0).
 *
 * Token counts are estimates (characters / 4 for English, more for Devanagari), not the provider's invoice:
 * keep the cap a little below what you can really afford. Stored in server/data/usage.json (no prompts, no keys).
 */
import fs from 'node:fs';
import path from 'node:path';

/** USD per million tokens. Claude prices from platform.claude.com/docs/en/about-claude/pricing (checked 2026-11-01). */
const PRICES: Record<string, { in: number; out: number }> = {
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-fable-5-1': { in: 10, out: 50 },
};
/** An unknown model is priced like the most expensive known one, so the cap errs on the safe side. */
const FALLBACK_PRICE = { in: 10, out: 50 };

/** Providers that cost real money. Everything else is free-tier and only counted. */
export const PAID_PROVIDERS: ReadonlySet<string> = new Set(['anthropic']);
/** Monthly cap (USD) applied to a paid provider until the owner sets one. */
export const DEFAULT_PAID_CAP_USD = Number(process.env.DEFAULT_PAID_CAP_USD) > 0 ? Number(process.env.DEFAULT_PAID_CAP_USD) : 5;
/** Tokens the persona/system prompt adds to every request (estimate). */
const PROMPT_OVERHEAD_TOKENS = 600;

export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const ch of text) (ch.charCodeAt(0) < 128 ? ascii++ : other++);
  return Math.ceil(ascii / 4 + other / 1.5);
}

export function priceFor(model: string): { in: number; out: number } {
  return PRICES[model] ?? FALLBACK_PRICE;
}

type ProviderUsage = { calls: number; inTokens: number; outTokens: number; costUsd: number };
type UsageFile = { month: string; providers: Record<string, ProviderUsage>; caps: Record<string, number>; alerted: Record<string, 0 | 80 | 100> };

export type UsageRow = ProviderUsage & { id: string; paid: boolean; capUsd: number | null; pct: number | null; capped: boolean };
export type UsageSnapshot = { month: string; estimated: true; defaultCapUsd: number; providers: UsageRow[] };
export type UsageAlert = (message: string, level: 'info' | 'warn') => void;

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const empty = (): ProviderUsage => ({ calls: 0, inTokens: 0, outTokens: 0, costUsd: 0 });

export class UsageStore {
  private data: UsageFile;
  private alert: UsageAlert = () => {};

  constructor(
    private readonly file: string | null,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.data = { month: monthKey(this.now()), providers: {}, caps: {}, alerted: {} };
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<UsageFile>;
      if (raw && typeof raw === 'object') {
        this.data = {
          month: typeof raw.month === 'string' ? raw.month : this.data.month,
          providers: raw.providers && typeof raw.providers === 'object' ? raw.providers : {},
          caps: raw.caps && typeof raw.caps === 'object' ? raw.caps : {},
          alerted: raw.alerted && typeof raw.alerted === 'object' ? raw.alerted : {},
        };
      }
    } catch {
      /* first run */
    }
    this.rollover();
  }

  /** Where cap alerts go (dashboard log + Telegram). */
  onAlert(fn: UsageAlert): void {
    this.alert = fn;
  }

  /** A new month starts from zero; caps stay. */
  private rollover(): void {
    const current = monthKey(this.now());
    if (this.data.month === current) return;
    this.data.month = current;
    this.data.providers = {};
    this.data.alerted = {};
    this.save();
  }

  capUsd(id: string): number | null {
    const own = this.data.caps[id];
    if (typeof own === 'number') return own;
    return PAID_PROVIDERS.has(id) ? DEFAULT_PAID_CAP_USD : null;
  }

  /** True when a paid provider has used up its monthly cap (free providers are never capped). */
  isCapped(id: string): boolean {
    if (!PAID_PROVIDERS.has(id)) return false;
    this.rollover();
    const cap = this.capUsd(id);
    return cap !== null && (this.data.providers[id]?.costUsd ?? 0) >= cap;
  }

  /** Counts one finished reply. Tokens are estimated from the text lengths. */
  record(id: string, model: string, promptText: string, replyText: string): void {
    this.rollover();
    const inTokens = estimateTokens(promptText) + PROMPT_OVERHEAD_TOKENS;
    const outTokens = estimateTokens(replyText);
    const row = (this.data.providers[id] ??= empty());
    row.calls++;
    row.inTokens += inTokens;
    row.outTokens += outTokens;
    if (PAID_PROVIDERS.has(id)) {
      const price = priceFor(model);
      row.costUsd += (inTokens * price.in + outTokens * price.out) / 1_000_000;
      this.checkAlerts(id, row.costUsd);
    }
    this.save();
  }

  private checkAlerts(id: string, costUsd: number): void {
    const cap = this.capUsd(id);
    if (!cap || cap <= 0) return;
    const pct = (costUsd / cap) * 100;
    const done = this.data.alerted[id] ?? 0;
    if (pct >= 100 && done < 100) {
      this.data.alerted[id] = 100;
      this.alert(`Monthly cap reached for ${id} ($${cap.toFixed(2)}). Jarvis switched to the free providers until next month or until you raise the cap.`, 'warn');
    } else if (pct >= 80 && done < 80) {
      this.data.alerted[id] = 80;
      this.alert(`${id} has used 80% of its monthly cap ($${costUsd.toFixed(2)} of $${cap.toFixed(2)}).`, 'warn');
    }
  }

  setCap(id: string, usd: number): void {
    if (!PAID_PROVIDERS.has(id)) throw new Error('Only paid providers have a cap.');
    if (!Number.isFinite(usd) || usd < 0 || usd > 10_000) throw new Error('Cap must be between 0 and 10000 USD.');
    this.data.caps[id] = Math.round(usd * 100) / 100;
    this.data.alerted[id] = 0; // a raised cap can alert again
    this.save();
  }

  snapshot(): UsageSnapshot {
    this.rollover();
    const ids = new Set<string>([...PAID_PROVIDERS, ...Object.keys(this.data.providers)]);
    const providers: UsageRow[] = [...ids].sort().map((id) => {
      const u = this.data.providers[id] ?? empty();
      const paid = PAID_PROVIDERS.has(id);
      const cap = this.capUsd(id);
      return {
        id,
        paid,
        ...u,
        costUsd: Math.round(u.costUsd * 10_000) / 10_000,
        capUsd: cap,
        pct: paid && cap ? Math.round((u.costUsd / cap) * 1000) / 10 : null,
        capped: paid && cap !== null && u.costUsd >= cap,
      };
    });
    return { month: this.data.month, estimated: true, defaultCapUsd: DEFAULT_PAID_CAP_USD, providers };
  }

  private save(): void {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      /* usage numbers are best-effort */
    }
  }
}
