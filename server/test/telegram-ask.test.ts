import { describe, expect, it, vi } from 'vitest';
import { createAsk } from '../src/telegram/ask.js';

describe('telegram ask', () => {
  it('remembers earlier turns and tells the model this is a text chat', async () => {
    const chat = vi.fn(async () => ({ text: 'theek hu' }));
    const ask = createAsk({ chat });
    expect(await ask('kaise ho')).toBe('theek hu');
    await ask('aur tum?');
    const turns = (chat.mock.calls[1] as unknown as [{ role: string; content: string }[]])[0];
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    expect(turns[0]!.content).toBe('kaise ho');
    expect(turns[2]!.content).toContain('Telegram text chat');
    expect(turns[2]!.content).toContain('aur tum?');
  });

  it('adds saved memories, and keeps only the last turns', async () => {
    const chat = vi.fn(async () => ({ text: 'ok' }));
    const ask = createAsk({ chat, memories: () => [{ content: 'Akshay ko chai pasand hai' }] });
    for (let i = 0; i < 8; i++) await ask(`msg ${i}`);
    const turns = (chat.mock.calls.at(-1) as unknown as [{ role: string; content: string }[]])[0];
    expect(turns.length).toBeLessThanOrEqual(11);
    expect(turns.at(-1)!.content).toContain('chai pasand');
  });

  it('does not store an empty reply', async () => {
    const chat = vi.fn(async () => ({ text: '  ' }));
    const ask = createAsk({ chat });
    await ask('hello');
    await ask('hello again');
    expect((chat.mock.calls[1] as unknown as [unknown[]])[0]).toHaveLength(1);
  });
});