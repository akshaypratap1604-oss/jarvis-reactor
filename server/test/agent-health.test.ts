import { describe, expect, it, vi } from 'vitest';
import { AgentHealth, type HealthDeps } from '../src/agents/health.js';
import { AgentLog } from '../src/agents/log.js';
import { TelegramAccess } from '../src/telegram/access.js';
import { TelegramRemote, parseRemoteMessage, permissionsFor, HELP_TEXT } from '../src/telegram/remote.js';
import { AgentRunner } from '../src/agents/runner.js';

function make(over: Partial<HealthDeps> = {}) {
  const log = new AgentLog(null);
  const state = { internet: true, ports: ['COM5'] as string[] | null };
  const health = new AgentHealth({
    log,
    aiKeys: () => ['Gemini'],
    contacts: () => 2,
    phone: async () => ({ adb: true, active: 'abc' }),
    telegram: () => ({ configured: true, connected: true }),
    dataDir: null,
    platform: 'win32',
    internet: async () => state.internet,
    serialPorts: async () => state.ports,
    arduinoPort: 'COM5',
    library: () => ({ found: true, root: 'D:\\old\\AGENTS', apps: 177, running: 0 }),
    ...over,
  });
  return { log, health, state };
}

describe('agent health', () => {
  it('all green when everything is there; never calls an AI', async () => {
    const { health } = make();
    const h = await health.check();
    expect(Object.values(h).every((x) => x.ok)).toBe(true);
  });

  it('gives clear reasons and never throws on a missing dependency', async () => {
    const { health } = make({
      aiKeys: () => [],
      ollama: async () => null,
      contacts: () => 0,
      serialPorts: async () => [],
      phone: async () => {
        throw new Error('adb exploded');
      },
    });
    const h = await health.check();
    expect(h.router).toMatchObject({ ok: false, reason: expect.stringMatching(/Koi AI key nahi mili.*Ollama/) });
    expect(h.home).toMatchObject({ ok: false, reason: 'Arduino connect nahi', hint: expect.stringContaining('ARDUINO_PORT') });
    expect(h.comms).toMatchObject({ ok: false, reason: 'Koi contact save nahi hai' });
    expect(h.search).toMatchObject({ ok: false, reason: 'Koi AI key nahi mili' });
    expect(h.safety.ok).toBe(true);
  });

  it('Ollama alone keeps the router green; a disabled agent is grey, not red', async () => {
    const { health, log } = make({ aiKeys: () => [], ollama: async () => 'gemma3:4b' });
    log.setEnabled('media', false);
    const h = await health.check();
    expect(h.router).toMatchObject({ ok: true, reason: 'Offline AI: Ollama (gemma3:4b)' });
    expect(h.media).toMatchObject({ ok: false, disabled: true, reason: 'Agent band hai' });
  });

  it('logs green -> red and red -> green with source "health"', async () => {
    const { health, log, state } = make();
    await health.check();
    state.ports = [];
    await health.check();
    state.ports = ['COM5'];
    await health.check();
    await health.check(); // no change, no event
    const ev = log.recent({ agent: 'home' });
    expect(ev.map((e) => [e.type, e.source])).toEqual([['error', 'health'], ['result', 'health']]);
    expect(ev[0]!.text).toBe('Health ❌ Arduino connect nahi');
  });
});

describe('Telegram /agents and /health', () => {
  it('shows ✅ / ❌ with reasons, and /health lists only the red ones', async () => {
    const { health, log } = make({ serialPorts: async () => [] });
    const sent: string[] = [];
    const remote = new TelegramRemote({
      telegram: { hasToken: () => true, pinnedChat: () => 1, poll: vi.fn(async () => ({ next: 0, messages: [] })), replyTo: async (_c, t) => void sent.push(t), sendPhotoTo: async () => {} },
      pc: { execute: async () => ({ ok: true, code: 'ok', message: 'ok' }) },
      ask: async (t) => t,
      log: { info: () => {}, warn: () => {} },
      access: new TelegramAccess(null, () => 1),
      agents: { log, health, runner: new AgentRunner({ log, pc: { execute: async () => ({ ok: true, code: 'ok', message: 'ok' }) } }) },
    });
    const m = (text: string) => ({ updateId: 1, chatId: 1, chatType: 'private', fromBot: false, fromId: 1, text });
    await remote.handle(m('/agents'), 1);
    expect(sent.at(-1)).toMatch(/^Agents \(12\/13 OK\):/); // 9 + Files, Browser, Coder, Library
    expect(sent.at(-1)).toMatch(/✅ Media: idle/);
    expect(sent.at(-1)).toMatch(/❌ Home: idle · Arduino connect nahi/);
    await remote.handle(m('/health'), 1);
    expect(sent.at(-1)).toBe('❌ 1 agent kaam nahi kar sakte:\n❌ Home: Arduino connect nahi\n   Fix: Arduino / HC-05 ko pair karke connect karo; server/.env me ARDUINO_PORT=COMx likho.');
    expect(parseRemoteMessage('/health')).toEqual({ kind: 'health' });
    expect(permissionsFor({ kind: 'health' })).toEqual(['agents-view']);
    expect(HELP_TEXT).toContain('/health');
  });
});
