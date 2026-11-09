/**
 * Voice gate (src/voice/gate.ts): only real speech TO Jarvis gets a reply. Noise, TV, fillers and Jarvis's own
 * voice are ignored silently, and "सुन नहीं पाया" is rationed. Includes the 12-input verification table.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useJarvisStore } from '../../src/store/jarvis.js';
import { isSelfEcho, msSinceJarvisAsked, noteSpoken, resetEcho } from '../../src/voice/echo.js';
import { GATE_CONFIG, UNCLEAR_RE, gateTurn, noteUnclear, resetGate, unclearAllowed, wantsUnclearLine } from '../../src/voice/gate.js';
import { buildPrompt, echoesPrompt, looksLikeHallucination } from '../src/stt/whisper.js';

const talk = (on: boolean) => useJarvisStore.getState().setSpeaking('tts', on);
/** Jarvis says a line: speaking starts, the line is noted, speaking ends. */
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

describe('gate rules', () => {
  it('needs two real words; fillers alone are ignored', () => {
    expect(gateTurn({ text: 'hmm' }).pass).toBe(false);
    expect(gateTurn({ text: 'haan okay' }).pass).toBe(false);
    expect(gateTurn({ text: 'uh' }).reason).toBe('only filler words');
    expect(gateTurn({ text: 'Ben.' }).pass).toBe(false);
    expect(gateTurn({ text: 'weather batao' }).pass).toBe(true);
  });

  it('a known command passes even when it is one word', () => {
    expect(gateTurn({ text: 'stop', knownCommand: true }).pass).toBe(true);
    expect(gateTurn({ text: 'fan on', knownCommand: true }).pass).toBe(true);
  });

  it('"haan" counts when it answers a question Jarvis just asked', () => {
    vi.useFakeTimers();
    jarvisSays('पंखा चालू करूँ या बंद?');
    vi.advanceTimersByTime(2000);
    expect(msSinceJarvisAsked()).toBeLessThan(GATE_CONFIG.ANSWER_WINDOW_MS);
    expect(gateTurn({ text: 'haan' })).toMatchObject({ pass: true, reason: "answer to Jarvis's question" });
    vi.advanceTimersByTime(30_000);
    expect(gateTurn({ text: 'haan' }).pass).toBe(false);
  });

  it('nothing passes while Jarvis talks or within 600 ms after', () => {
    vi.useFakeTimers();
    talk(true);
    expect(gateTurn({ text: 'mausam kaisa hai aaj' }).reason).toBe('Jarvis was speaking');
    talk(false);
    vi.advanceTimersByTime(300);
    expect(gateTurn({ text: 'mausam kaisa hai aaj' }).pass).toBe(false);
    vi.advanceTimersByTime(400);
    expect(gateTurn({ text: 'mausam kaisa hai aaj' }).pass).toBe(true);
  });

  it('confidence only counts when the recognizer really gives one (0 / undefined = unknown)', () => {
    expect(gateTurn({ text: 'mausam kaisa hai aaj', confidence: 0 }).pass).toBe(true);
    expect(gateTurn({ text: 'mausam kaisa hai aaj', confidence: undefined }).pass).toBe(true);
    expect(gateTurn({ text: 'mausam kaisa hai aaj', confidence: 0.3 }).pass).toBe(false);
  });

  it('addressed mode: only with the name, or a follow-up within 8 s in a call', () => {
    vi.useFakeTimers();
    expect(gateTurn({ text: 'aaj kya plan hai', mode: 'addressed' }).reason).toBe('not addressed to Jarvis');
    expect(gateTurn({ text: 'Jarvis aaj kya plan hai', mode: 'addressed' }).pass).toBe(true);
    jarvisSays('बताइए, क्या करूँ?');
    vi.advanceTimersByTime(3000);
    expect(gateTurn({ text: 'aaj kya plan hai', mode: 'addressed', inCall: true }).pass).toBe(true);
    vi.advanceTimersByTime(8000);
    expect(gateTurn({ text: 'aaj kya plan hai', mode: 'addressed', inCall: true }).pass).toBe(false);
  });
});

describe('echo: Jarvis\'s own voice, even garbled', () => {
  it('the real logged echo "मैं तिख से नी सिन पाया" of "मैं ठीक से सुन नहीं पाया" is caught', () => {
    vi.useFakeTimers();
    jarvisSays('मैं ठीक से सुन नहीं पाया, दोबारा बोलेंगे?');
    vi.advanceTimersByTime(2500);
    expect(isSelfEcho('मैं तिख से नी सिन पाया.')).toBe(true);
  });

  it('a real answer that repeats a few of his words is not an echo', () => {
    vi.useFakeTimers();
    jarvisSays('Kya main YouTube pe gaana chalaun?');
    vi.advanceTimersByTime(1500);
    expect(isSelfEcho('haan youtube pe gaana chalao')).toBe(false);
  });
});

describe('"सुन नहीं पाया" only now and then', () => {
  it('needs 3+ words and a real low confidence, and never twice in 20 s', () => {
    vi.useFakeTimers();
    expect(wantsUnclearLine('kya bola', 0.55)).toBe(false); // too short: just ignored
    expect(wantsUnclearLine('mujhe vo wala gaana chahiye', 0)).toBe(false); // unknown confidence is not "low"
    expect(wantsUnclearLine('mujhe vo wala gaana chahiye', 0.55)).toBe(true);
    noteUnclear();
    expect(unclearAllowed()).toBe(false);
    expect(wantsUnclearLine('mujhe vo wala gaana chahiye', 0.55)).toBe(false);
    vi.advanceTimersByTime(GATE_CONFIG.UNCLEAR_GAP_MS);
    expect(unclearAllowed()).toBe(true);
    expect(UNCLEAR_RE.test('मैं आपकी बात ठीक से समझ नहीं पाया।')).toBe(true);
  });
});

describe('Whisper: no-speech segments and prompt echoes are dropped on the server', () => {
  const prompt = buildPrompt({ assistant: 'Jarvis', user: 'Akshay', contacts: ['Mummy'] });
  it('drops no_speech_prob > 0.6 and transcripts made of the prompt', () => {
    expect(looksLikeHallucination({ text: 'aaj ka mausam', noSpeechProb: 0.7, avgLogprob: -0.2 })).toBe(true);
    expect(echoesPrompt('Hinglish, Hindi aur English mix.', prompt)).toBe(true);
    expect(echoesPrompt('Akshay. Jarvis.', prompt)).toBe(true);
    expect(looksLikeHallucination({ text: 'Hinglish, Hindi aur English mix.', noSpeechProb: 0.1, avgLogprob: -0.3 }, prompt)).toBe(true);
    expect(looksLikeHallucination({ text: 'YouTube pe Arijit Singh ke gaane chalao', noSpeechProb: 0.02, avgLogprob: -0.3 }, prompt)).toBe(false);
    expect(looksLikeHallucination({ text: 'Light on karo', noSpeechProb: 0.02, avgLogprob: -0.3 }, prompt)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// VERIFY: 12 inputs, as the recognizer would hand them over (text + confidence + timing), through every layer.
// ---------------------------------------------------------------------------------------------------------------
type Case = {
  kind: 'real' | 'noise' | 'echo' | 'filler';
  text: string;
  confidence?: number;
  /** what Whisper's server filter sees (noise only) */
  whisper?: { noSpeechProb: number; avgLogprob: number };
  /** ms since Jarvis stopped talking when this was heard (default: long ago) */
  afterJarvisMs?: number;
  jarvisLine?: string;
  mode?: 'always' | 'addressed';
};

const CASES: Case[] = [
  { kind: 'real', text: 'भारत की राजधानी क्या है?', confidence: 0.86 },
  { kind: 'real', text: 'What is the capital of Australia?', confidence: 0.92 },
  { kind: 'real', text: 'fan on karo', confidence: 0.9 },
  { kind: 'real', text: 'mujhe ek chhoti si kahani sunao', confidence: 0.83 },
  { kind: 'real', text: 'Remind me to call mummy at 7', confidence: 0.88 },
  { kind: 'real', text: 'आज मौसम कैसा है?', confidence: 0.84 },
  // TV in the next room: Whisper itself says "not speech" (the segment was quiet and garbled)
  { kind: 'noise', text: 'विर्टी सवास. अप तेरी वारी, मेरे तोटार बू', confidence: 0.42, whisper: { noSpeechProb: 0.66, avgLogprob: -1.1 } },
  // Noise turned into the prompt words (a real logged case)
  { kind: 'noise', text: 'Hinglish, Hindi aur English mix.', confidence: 0.81, whisper: { noSpeechProb: 0.2, avgLogprob: -0.4 } },
  // Somebody else talking in the room, clearly; Jarvis is set to "Reply only when addressed"
  { kind: 'noise', text: 'arre khana kab banega aaj', confidence: 0.85, mode: 'addressed' },
  // Jarvis's own voice
  { kind: 'echo', text: 'मैं तिख से नी सिन पाया.', confidence: 0.7, jarvisLine: 'मैं ठीक से सुन नहीं पाया, दोबारा बोलेंगे?', afterJarvisMs: 2500 },
  { kind: 'echo', text: 'पंखा चालू कर दिया', confidence: 0.9, jarvisLine: 'पंखा चालू कर दिया।', afterJarvisMs: 300 },
  { kind: 'filler', text: 'hmm', confidence: 0.6 },
];

describe('VERIFY: 12 inputs, only real speech gets a reply', () => {
  it('prints the table', () => {
    const prompt = buildPrompt({ assistant: 'Jarvis', user: 'Akshay', contacts: ['Mummy'] });
    vi.useFakeTimers();
    const rows = CASES.map((c) => {
      resetEcho();
      resetGate();
      vi.advanceTimersByTime(60_000);
      if (c.jarvisLine) {
        jarvisSays(c.jarvisLine);
        vi.advanceTimersByTime(c.afterJarvisMs ?? 0);
      }
      // layer 1: Whisper's server filter (no-speech / prompt echo)
      const serverDrop = c.whisper ? looksLikeHallucination({ text: c.text, ...c.whisper }, prompt) : false;
      // layer 2: the gate in the browser
      const gate = serverDrop ? null : gateTurn({ text: c.text, confidence: c.confidence, inCall: true, mode: c.mode ?? 'always', assistantName: 'Jarvis' });
      const unclear = gate?.pass ? wantsUnclearLine(c.text, c.confidence) : false;
      const replied = Boolean(gate?.pass) && !unclear;
      return {
        kind: c.kind,
        transcript: c.text,
        gate: serverDrop ? 'FAIL (Whisper: no speech / prompt echo)' : gate!.pass ? `PASS (${gate!.reason})` : `FAIL (${gate!.reason})`,
        reply: replied ? 'yes' : 'no, silent',
      };
    });
    console.table(rows);
    for (const r of rows) expect([r.transcript, r.reply]).toEqual([r.transcript, r.kind === 'real' ? 'yes' : 'no, silent']);
  });
});
