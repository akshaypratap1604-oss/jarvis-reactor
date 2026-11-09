import { describe, expect, it } from 'vitest';
import { serialLoopScript } from '../src/pc/serial.js';

describe('Arduino serial loop script', () => {
  it('has real regex word boundaries (a stray backspace character made every "OK" reply look like no reply)', () => {
    const script = serialLoopScript('');
    expect(script).not.toContain('\b'); // JS backspace, from an unescaped "\b" in the template
    expect(script).toContain("-match '\\bOK\\b'");
    expect(script).toContain("-notmatch '\\bOK\\b|LIGHT='");
  });
});
