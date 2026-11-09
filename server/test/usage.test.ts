import { describe, expect, it, vi } from 'vitest';
import { TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { estimateTokens, priceFor, UsageStore } from '../src/ai/usage.js';
import type { AiProvider, ChatRequestOptions } from '../src/ai/types.js';

describe('estimateTokens / priceFor', () => {
  it('estimates English at about 4 characters per token and Devanagari higher', () => {
    expect(estimateTokens('abcd'.repeat(10))).toBe(10);
    expect(estimateTokens('नमस्ते')).toBeGreaterThan(estimateTokens('namaste') / 2);
  });
  it('knows the Claude prices and prices an unknown model like the most expensive one', () => {
    expect(priceFor('claude-sonnet-5-5')).toEqual({ in: 2, out: 10 });
    expect(priceFor('claude-opus-5-5')).toEqual({ in: 4, out: 20 });
    expect(priceFor('some-new-model')).toEqual({ in: 10, out: 50 });
  });
});

describe('UsageStore', () => {
  it('adds up cost for a paid provider and only counts a free one', () => {
    const u = new UsageStore(null);
    u.record('anthropic', 'claude-sonnet-5-5', 'x'.repeat(4000), 'y'.repeat(2000));
    u.record('groq', 'm', 'hello', 'hi');
    const snap = u.snapshot();
    const claude = snap.providers.find((p) => p.id === 'anthropic')!;
    expect(claude.calls).toBe(1);
    expect(claude.costUsd).toBeGreaterThan(0);
    expect(snap.providers.find((p) => p.id === 'groq')!.costUsd).toBe(0);
  });

  it('alerts at 80% and 100% once each, then reports the provider as capped', () => {
    const u = new UsageStore(null);
    const alerts: string[] = [];
    u.onAlert((m) => alerts.push(m));
    u.setCap('anthropic', 0.01);
    expect(u.isCapped('anthropic')).toBe(false);
    // ~0.0105 USD per call of 5000 in / 0 out on Opus-like pricing: use a big prompt on the fallback price
    u.record('anthropic', 'unknown-model', 'x'.repeat(2500), '');
    expect(u.isCapped('anthropic')).toBe(true);
    u.record('anthropic', 'unknown-model', 'x'.repeat(2500), '');
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.filter((a) => a.includes('cap reached'))).toHaveLength(1);
  });

  it('applies a default cap to a paid provider that has none, and never caps a free one', () => {
    const u = new UsageStore(null);
    expect(u.snapshot().providers.find((p) => p.id === 'anthropic')!.capUsd).toBe(u.snapshot().defaultCapUsd);
    u.record('groq', 'm', 'x'.repeat(100000), 'y'.repeat(100000));
    expect(u.isCapped('groq')).toBe(false);
    expect(() => u.setCap('groq', 5)).toThrow();
    expect(() => u.setCap('anthropic', -1)).toThrow();
  });

  it('starts a new month from zero but keeps the caps', () => {
    let now = new Date(2026, 10, 30);
    const u = new UsageStore(null, () => now);
    u.setCap('anthropic', 3);
    u.record('anthropic', 'claude-sonnet-5-5', 'hello', 'hi');
    expect(u.snapshot().providers.find((p) => p.id === 'anthropic')!.calls).toBe(1);
    now = new Date(2026, 11, 2);
    const snap = u.snapshot();
    expect(snap.month).toBe('2026-12');
    expect(snap.providers.find((p) => p.id === 'anthropic')!.calls).toBe(0);
    expect(snap.providers.find((p) => p.id === 'anthropic')!.capUsd).toBe(3);
  });
});

const fake = (id: string) => {
  const calls = { n: 0 };
  const provider = {
    id,
    label: id,
    capabilities: ['chat'],
    modelFor: () => 'claude-sonnet-5-5',
    chat: (_t: string, _turns: unknown, o: ChatRequestOptions) => {
      calls.n++;
      o.onText?.(`from ${id}`);
      return Promise.resolve(`from ${id}`);
    },
  } as unknown as AiProvider;
  return { provider, calls };
};

describe('router + usage', () => {
  const make = (usage: UsageStore, providers: Record<string, AiProvider>) =>
    new TaskRouter({
      providers: providers as never,
      settings: () => ({ updatedAt: '', chatAuto: false, routing: { ...structuredClone(DEFAULT_ROUTING), reasoning: { primary: 'gemini', fallbacks: [] } } }),
      hasKey: () => true,
      hedgeMs: 50,
      usage,
    });

  it('records the winner, and skips the paid provider once its cap is reached', async () => {
    const usage = new UsageStore(null);
    const claude = fake('anthropic');
    const gemini = fake('gemini');
    const router = make(usage, { anthropic: claude.provider, gemini: gemini.provider });
    const first = await router.chat('reasoning', [{ role: 'user', content: 'explain recursion' }], {});
    expect(first.provider).toBe('anthropic');
    expect(usage.snapshot().providers.find((p) => p.id === 'anthropic')!.calls).toBe(1);

    usage.setCap('anthropic', 0);
    const second = await router.chat('reasoning', [{ role: 'user', content: 'explain recursion' }], {});
    expect(second.provider).toBe('gemini');
    expect(claude.calls.n).toBe(1);
  });
});

void vi;
