import { afterEach, describe, expect, it, vi } from 'vitest';
import { TavilyProvider } from '../src/ai/providers/tavily.js';
import { needsWebSearch, withWebContext } from '../src/ai/websearch.js';

afterEach(() => vi.unstubAllGlobals());

describe('needsWebSearch', () => {
  it.each([
    'what is the latest news about India',
    'bitcoin price today',
    'aaj ki khabar batao',
    'delhi ka mausam kaisa hai',
    'kal ka match kaun jeeta',
    'ipl live score',
    'search karo best phones under 20000',
    'आज की ताज़ा खबर क्या है',
  ])('%s -> search', (p) => expect(needsWebSearch(p)).toBe(true));

  it.each(['hello jarvis', 'tum kaise ho', 'what is the capital of France', 'ek joke sunao', 'mujhe samjhao photosynthesis kya hai', 'hi'])(
    '%s -> no search',
    (p) => expect(needsWebSearch(p)).toBe(false),
  );

  it('attaches the results to the question', () => {
    const out = withWebContext('bitcoin price today', '- BTC: 70000 dollars');
    expect(out.startsWith('bitcoin price today')).toBe(true);
    expect(out).toContain('- BTC: 70000 dollars');
  });
});

describe('Tavily provider', () => {
  it('returns a short context block and sends the key', async () => {
    let auth = '';
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      auth = String((init.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ answer: 'Bitcoin is about 70000 dollars.', results: [{ title: 'BTC', content: 'Bitcoin traded near 70000 dollars today.', url: 'https://x' }] }));
    });
    const ctx = await new TavilyProvider(() => 'tvly-test').searchContext('bitcoin price');
    expect(auth).toBe('Bearer tvly-test');
    expect(ctx).toContain('Summary: Bitcoin is about 70000 dollars.');
    expect(ctx).toContain('- BTC: Bitcoin traded near 70000 dollars today.');
    expect(ctx).not.toContain('https://x'); // links are never read aloud
  });

  it('gives null without a key, and never throws on failure', async () => {
    expect(await new TavilyProvider(() => undefined).searchContext('x news')).toBeNull();
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 429 }));
    expect(await new TavilyProvider(() => 'tvly-test').searchContext('x news')).toBeNull();
  });

  it('testConnection reports a rejected key', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    await expect(new TavilyProvider(() => 'tvly-test').testConnection()).rejects.toMatchObject({ code: 'INVALID_KEY' });
  });
});
