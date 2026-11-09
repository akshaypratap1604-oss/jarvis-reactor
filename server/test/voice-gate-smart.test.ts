// Smart reply mode (src/voice/gate.ts): the name, a known command, or a conversation going on. Room talk is ignored.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useJarvisStore } from '../../src/store/jarvis.js';
import { noteSpoken, resetEcho } from '../../src/voice/echo.js';
import { GATE_CONFIG, UNCLEAR_RE, gateTurn, noteConversation, resetGate } from '../../src/voice/gate.js';
import { normalizeSettings } from '../../src/store/settings.js';

const talk = (on: boolean) => useJarvisStore.getState().setSpeaking('tts', on);
const jarvisSays = (line: string) => {
  talk(true);
  noteSpoken(line);
  talk(false);
};

afterEach(() => {
  vi.useRealTimers();
  talk(false);
  resetEcho();
  resetGate();
});

describe('smart reply mode', () => {
  it('ignores room talk when no conversation is going on (the logged TV / family lines)', () => {
    vi.useFakeTimers();
    for (const text of ['हम ऐसा ही मूवी देख ली मेरी टीम', 'धनबाद के भी देखते हैं।', 'आज फ़ोन अभी तेन्दुलकर के लोग आने वाले।']) {
      expect(gateTurn({ text, mode: 'smart', inCall: true, confidence: 0.9 }).pass).toBe(false);
    }
  });

  it('always lets the name and known commands through', () => {
    expect(gateTurn({ text: 'Jarvis aaj mausam kaisa hai', mode: 'smart' }).pass).toBe(true);
    expect(gateTurn({ text: 'जार्विस मौसम बताओ', mode: 'smart' }).pass).toBe(true);
    expect(gateTurn({ text: 'youtube kholo', mode: 'smart', knownCommand: true }).pass).toBe(true);
    expect(gateTurn({ text: 'fan on', mode: 'smart', knownCommand: true }).pass).toBe(true);
  });

  it('answers follow-ups without the name while a conversation is going on, then stops', () => {
    vi.useFakeTimers();
    jarvisSays('जी, बताइए।');
    vi.advanceTimersByTime(5000);
    expect(gateTurn({ text: 'aaj kya plan hai', mode: 'smart', inCall: true }).pass).toBe(true);
    vi.advanceTimersByTime(GATE_CONFIG.CONVERSATION_MS);
    expect(gateTurn({ text: 'aaj kya plan hai', mode: 'smart', inCall: true }).reason).toMatch(/side talk/);
  });

  it('a freshly started call opens the window even before Jarvis said anything', () => {
    vi.useFakeTimers();
    expect(gateTurn({ text: 'mausam kaisa hai aaj', mode: 'smart', inCall: true }).pass).toBe(false);
    noteConversation();
    vi.advanceTimersByTime(4000);
    expect(gateTurn({ text: 'mausam kaisa hai aaj', mode: 'smart', inCall: true }).pass).toBe(true);
  });

  it('always mode is unchanged', () => {
    expect(gateTurn({ text: 'हम ऐसा ही मूवी देख ली मेरी टीम', mode: 'always' }).pass).toBe(true);
  });
});

describe('settings', () => {
  it('keeps a saved mode, smart for new / unknown', () => {
    expect(normalizeSettings({ replyMode: 'always' } as never).replyMode).toBe('always');
    expect(normalizeSettings({ replyMode: 'addressed' } as never).replyMode).toBe('addressed');
    expect(normalizeSettings({} as never).replyMode).toBe('smart');
    expect(normalizeSettings({ replyMode: 'weird' } as never).replyMode).toBe('smart');
  });
});

describe('model "did not understand" lines are rationed too', () => {
  it('matches the logged variants', () => {
    for (const line of ['मुझे आपकी बात ठीक से समझ नहीं आई।', 'जी, आपकी बात मैं ठीक से समझ नहीं पाता हूँ।', 'मुझे समझ नहीं आया कि आपकी टीम ने कौन सी मूवी देखी है।', 'मैं समझ नहीं पा रहा हूँ।']) {
      expect(UNCLEAR_RE.test(line), line).toBe(true);
    }
    expect(UNCLEAR_RE.test('सूर्य का व्यास पृथ्वी से लगभग एक सौ नौ गुना बड़ा है।')).toBe(false);
  });
});
