// Sentences as the LOCAL Whisper (offline microphone) writes them: Roman or Devanagari Hinglish with its own spellings.
// They must reach the same command rules as Chrome's text. The rules run in the browser and the actions go to the
// local server, so none of this needs internet.
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module outside this package
import { matchCommand } from '../../src/voice/commands.js';

function rule(phrase: string): string | null {
  const m = matchCommand(phrase);
  if (!m) return null;
  const ctx = { say: vi.fn(), openUrl: vi.fn(), openApp: vi.fn(), openDesktopApp: vi.fn(), pc: vi.fn(), confirm: vi.fn(), setLang: vi.fn() };
  try {
    m.command.run(m.args, ctx);
  } catch {
    // the rule name is what matters here
  }
  return m.command.name;
}

describe('commands written the way offline Whisper writes them', () => {
  it.each([
    ['light on karo', 'device'],
    ['Light on karo.', 'device'],
    ['fan off karo', 'device'],
    ['लाइट ऑन', 'device'],
    ['पंखा चालू करो', 'device'],
    ['fan on', 'device'],
  ])('%s -> %s', (phrase, expected) => {
    expect(rule(phrase)).toBe(expected);
  });

  it.each(['YouTube khulo', 'youtube kholo', 'open YouTube', 'ओपन यूट्यूब', 'यूट्यूब खोलो', 'Chrome kholiye', 'notepad open karo'])('%s opens something', (phrase) => {
    expect(rule(phrase)).not.toBeNull();
    expect(rule(phrase)).not.toBe('device');
  });
});
