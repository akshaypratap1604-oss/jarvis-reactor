import { describe, expect, it } from 'vitest';
import { romanizeHindiCommand } from '../src/pc/devanagari.js';
import { PhoneAssistant } from '../src/pc/phone-assistant.js';
import type { PhoneAction } from '../src/pc/adb.js';

describe('Devanagari phone commands', () => {
  it('romanizes spoken Hindi', () => {
    expect(romanizeHindiCommand('फोन में यूट्यूब खोलो')).toBe('phone me youtube kholo');
    expect(romanizeHindiCommand('open youtube')).toBe('open youtube');
  });

  it('opens an app on the phone from a Devanagari sentence', async () => {
    const seen: PhoneAction[] = [];
    const assistant = new PhoneAssistant({
      phone: { act: async (a) => (seen.push(a), { ok: true, code: 'ok', message: 'Opened' }) },
    });
    const reply = await assistant.handle('मेरे फोन में यूट्यूब खोलो');
    expect(reply).not.toBeNull();
    expect(seen).toEqual([{ action: 'open_app', name: 'youtube' }]);
  });
});
