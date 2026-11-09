import { describe, expect, it } from 'vitest';
import { matchCommand } from '../../src/voice/commands.js';

describe('voice: opening an app on the phone', () => {
  it('leaves phone sentences to the server', () => {
    expect(matchCommand('phone me youtube kholo')).toBeNull();
    expect(matchCommand('फ़ोन में यूट्यूब खोल।')).toBeNull();
    expect(matchCommand('फ़ोन में यूट्यूब कॉल।')).toBeNull();
  });
  it('still opens PC apps', () => {
    expect(matchCommand('open youtube')).not.toBeNull();
    expect(matchCommand('chrome kholo')).not.toBeNull();
  });
});
