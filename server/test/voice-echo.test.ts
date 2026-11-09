import { afterEach, describe, expect, it, vi } from 'vitest';
import { useJarvisStore } from '../../src/store/jarvis.js';
import { isSelfEcho, msSinceJarvisSpoke, noteSpoken, resetEcho } from '../../src/voice/echo.js';

const talk = (on: boolean) => useJarvisStore.getState().setSpeaking('tts', on);

describe('self-echo filter', () => {
  afterEach(() => {
    vi.useRealTimers();
    talk(false);
    resetEcho();
  });

  it('drops Jarvis\'s own line heard back right after he spoke (Devanagari said, Latin heard)', () => {
    vi.useFakeTimers();
    talk(true);
    noteSpoken('जी सर, अभी YouTube पे गाना चला देता हूँ।');
    talk(false);
    vi.advanceTimersByTime(800);
    expect(isSelfEcho('ji sir abhi youtube pe gana chala deta hun')).toBe(true);
    expect(isSelfEcho('youtube pe gaana chala')).toBe(true);
  });

  it('keeps a real reply that repeats a few of his words', () => {
    vi.useFakeTimers();
    talk(true);
    noteSpoken('Kya main YouTube pe gaana chalaun?');
    talk(false);
    vi.advanceTimersByTime(1500);
    expect(isSelfEcho('haan youtube pe gaana chalao')).toBe(false);
  });

  it('keeps a short answer to his question a moment later ("Rahul Sharma")', () => {
    vi.useFakeTimers();
    talk(true);
    noteSpoken('Rahul Sharma ya Rahul Verma?');
    talk(false);
    vi.advanceTimersByTime(2000);
    expect(isSelfEcho('Rahul Sharma')).toBe(false);
    expect(msSinceJarvisSpoke()).toBeGreaterThanOrEqual(2000);
  });

  it('nothing is echo long after he spoke', () => {
    vi.useFakeTimers();
    talk(true);
    noteSpoken('All systems nominal, awaiting your command.');
    talk(false);
    vi.advanceTimersByTime(15_000); // past the 12 s echo window
    expect(isSelfEcho('all systems nominal awaiting your command')).toBe(false);
  });
});
