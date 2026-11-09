import { describe, expect, it } from 'vitest';
import { isPrivateConversation, looksPrivate, trustedForPrivate } from '../src/ai/privacy.js';
import { TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider, type ChatRequestOptions } from '../src/ai/types.js';

describe('looksPrivate', () => {
  it.each([
    'mera bank account number 123456789012 hai',
    'my password is hunter2, save it',
    'OTP aaya hai 482913',
    'mail me at akshay@example.com',
    'call 98765 43210 and tell him',
    'mera salary 50000 hai, budget bana do',
    'key is sk-abcdefghijklmnopqrstuvwx',
    'meri messages padh ke batao',
    'I have a prescription for this symptom',
  ])('flags: %s', (text) => expect(looksPrivate(text)).toBe(true));

  it.each([
    'India ki capital kya hai',
    'explain how a binary search works',
    'kaise ho Jarvis',
    'gaane ka matlab samjhao',
    'write a hook for a guitar reel',
  ])('does not flag: %s', (text) => expect(looksPrivate(text)).toBe(false));
});

describe('isPrivateConversation', () => {
  it('stays private for the next few turns, on either side', () => {
    const turns = [
      { role: 'user' as const, content: 'meri messages padh do' },
      { role: 'assistant' as const, content: 'Sure.' },
      { role: 'user' as const, content: 'ab ek joke sunao' },
    ];
    expect(isPrivateConversation(turns)).toBe(true);
    expect(isPrivateConversation([{ role: 'user', content: 'ek joke sunao' }])).toBe(false);
  });
});

describe('trustedForPrivate', () => {
  it('defaults to Groq + Claude and can be overridden', () => {
    expect([...trustedForPrivate('')].sort()).toEqual(['anthropic', 'groq']);
    expect([...trustedForPrivate('Groq, gemini')].sort()).toEqual(['gemini', 'groq']);
  });
});

const fake = (id: string) => {
  const calls = { n: 0 };
  const provider = {
    id,
    label: id,
    capabilities: ['chat'],
    modelFor: () => `${id}-model`,
    chat: (_t: string, _turns: unknown, o: ChatRequestOptions) => {
      calls.n++;
      o.onText?.(`from ${id}`);
      return Promise.resolve(`from ${id}`);
    },
  } as unknown as AiProvider;
  return { provider, calls };
};

const makeRouter = (providers: Record<string, AiProvider>) =>
  new TaskRouter({
    providers: providers as never,
    settings: () => ({ updatedAt: '', chatAuto: false, routing: { ...structuredClone(DEFAULT_ROUTING), chat: { primary: 'gemini', fallbacks: [] } } }),
    hasKey: () => true,
    hedgeMs: 50,
  });

describe('router privacy filter', () => {
  it('keeps a private conversation off the untrusted providers', async () => {
    const gemini = fake('gemini');
    const openrouter = fake('openrouter');
    const groq = fake('groq');
    const router = makeRouter({ gemini: gemini.provider, openrouter: openrouter.provider, groq: groq.provider });
    const out = await router.chat('chat', [{ role: 'user', content: 'mera password hunter2 hai, yaad rakho' }], {});
    expect(out.provider).toBe('groq');
    expect(gemini.calls.n).toBe(0);
    expect(openrouter.calls.n).toBe(0);
  });

  it('uses the speaker priority for an ordinary question (Groq before Gemini, never both)', async () => {
    const gemini = fake('gemini');
    const groq = fake('groq');
    const router = makeRouter({ gemini: gemini.provider, groq: groq.provider });
    const out = await router.chat('chat', [{ role: 'user', content: 'India ki capital kya hai' }], {});
    expect(out.provider).toBe('groq'); // DEFAULT_SPEAKER_PRIORITY since 2026-11-09: anthropic, groq, gemini, openrouter
    expect(gemini.calls.n).toBe(0);
  });

  it('refuses instead of leaking when no trusted provider or local model exists', async () => {
    const gemini = fake('gemini');
    const router = makeRouter({ gemini: gemini.provider });
    await expect(router.chat('chat', [{ role: 'user', content: 'my OTP is 482913' }], {})).rejects.toBeInstanceOf(AiError);
    expect(gemini.calls.n).toBe(0);
  });
});
