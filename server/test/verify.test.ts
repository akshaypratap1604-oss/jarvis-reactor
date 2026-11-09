import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEXT_CHAT_MARK } from '../src/ai/language.js';
import { isPrivateConversation, looksPrivate } from '../src/ai/privacy.js';
import { parseVerdict, TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import type { AiProvider, ChatRequestOptions } from '../src/ai/types.js';
import { createAsk, isHighStakes } from '../src/telegram/ask.js';

const fake = (id: string, reply: string, seen?: string[]) =>
  ({
    id,
    label: id,
    capabilities: ['chat'],
    modelFor: () => `${id}-model`,
    chat: (_t: string, turns: { content: string }[], o: ChatRequestOptions) => {
      seen?.push(turns.map((t) => t.content).join('\n'));
      o.onText?.(reply);
      return Promise.resolve(reply);
    },
  }) as unknown as AiProvider;

const makeRouter = (providers: Record<string, AiProvider>, extra: object = {}) =>
  new TaskRouter({
    providers: providers as never,
    settings: () => ({ updatedAt: '', chatAuto: false, routing: { ...structuredClone(DEFAULT_ROUTING), chat: { primary: 'gemini', fallbacks: [] }, reasoning: { primary: 'gemini', fallbacks: [] } } }),
    hasKey: () => true,
    hedgeMs: 50,
    ...extra,
  });

describe('privacy ignores the Telegram instruction block', () => {
  const hint = `${TEXT_CHAT_MARK} hai ... "/contact mummy 9876543210" ... "/phone 9917793216 call" ... exact command bata do.]\n`;
  it('does not flag the example numbers inside the hint', () => {
    expect(looksPrivate(`${hint}India ki capital kya hai`)).toBe(false);
    expect(isPrivateConversation([{ role: 'user', content: `${hint}gaana suggest karo` }])).toBe(false);
  });
  it('still flags private text that follows the hint', () => {
    expect(looksPrivate(`${hint}mera password hunter2 hai`)).toBe(true);
  });
});

describe('router mode persistence', () => {
  it('remembers the mode across a restart', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mode-')), 'router-mode.json');
    const a = makeRouter({ gemini: fake('gemini', 'x') }, { modeFile: file });
    a.setMode('strong');
    const b = makeRouter({ gemini: fake('gemini', 'x') }, { modeFile: file });
    expect(b.getMode()).toBe('strong');
  });
  it('ignores a broken file', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mode-')), 'router-mode.json');
    fs.writeFileSync(file, '{"mode":"warp"}');
    expect(makeRouter({ gemini: fake('gemini', 'x') }, { modeFile: file }).getMode()).toBe('auto');
  });
});

describe('verify (second opinion)', () => {
  it('parses a verdict out of wrapped text', () => {
    expect(parseVerdict('Sure! {"ok": false, "issues": ["wrong year", "made-up number"]} done')).toEqual({ ok: false, issues: ['wrong year', 'made-up number'] });
    expect(parseVerdict('no json here')).toBeNull();
    expect(parseVerdict('{"ok":"yes"}')).toBeNull();
  });

  it('asks a different provider than the one that answered', async () => {
    const seen: string[] = [];
    // Gemini speaks first here (explicit order), so the check must come from Groq.
    const router = makeRouter(
      { gemini: fake('gemini', 'Nifty will double'), groq: fake('groq', '{"ok": false, "issues": ["no one can promise that"]}', seen) },
      { speakerPriority: 'anthropic,gemini,groq,openrouter' },
    );
    await router.chat('reasoning', [{ role: 'user', content: 'nifty kitna badhega' }], {}); // gemini answers
    const answeredBy = router.lastDecision()!.provider;
    const verdict = await router.verify('nifty kitna badhega', 'Nifty will double');
    expect(verdict).not.toBeNull();
    expect(verdict!.by).not.toBe(answeredBy);
    expect(verdict!.ok).toBe(false);
  });

  it('returns null when no other provider can check', async () => {
    const router = makeRouter({ gemini: fake('gemini', 'ok') });
    await router.chat('reasoning', [{ role: 'user', content: 'hello there' }], {});
    expect(await router.verify('hello there', 'ok')).toBeNull();
  });
});

describe('ask: high-stakes answers get a warning when the check fails', () => {
  const chat = async () => ({ text: 'Bitcoin kal 2x ho jayega' });
  it('adds the warning only for high-stakes questions with issues', async () => {
    const ask = createAsk({ chat, verify: async () => ({ ok: false, issues: ['koi guarantee nahi de sakta'] }) });
    expect(await ask('bitcoin me invest karu?')).toContain('⚠️ Double-check');
    const calm = createAsk({ chat, verify: async () => ({ ok: false, issues: ['x'] }) });
    expect(await calm('gaana suggest karo')).not.toContain('⚠️');
    const fine = createAsk({ chat, verify: async () => ({ ok: true, issues: [] }) });
    expect(await fine('bitcoin me invest karu?')).not.toContain('⚠️');
    const none = createAsk({ chat, verify: async () => null });
    expect(await none('bitcoin me invest karu?')).not.toContain('⚠️');
  });
  it('detects high-stakes topics', () => {
    expect(isHighStakes('mujhe loan lena hai')).toBe(true);
    expect(isHighStakes('kaise ho')).toBe(false);
  });
});
