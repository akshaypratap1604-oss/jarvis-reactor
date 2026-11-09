import { describe, expect, it } from 'vitest';
import { romanizeHindiCommand } from '../src/pc/devanagari.js';
import { PhoneAssistant } from '../src/pc/phone-assistant.js';
import type { PhoneAction } from '../src/pc/adb.js';

// "फ़ोन में अक्षय को इंस्टाग्राम में मैसेज कर में घर पहुँच गया हूँ।"
const SPOKEN =
  'फ़ोन में अक्षय को इंस्टाग्राम में मैसेज कर में घर पहुँच गया हूँ।';

describe('Instagram DM spoken in Hindi', () => {
  it('romanizes names and message text', () => {
    const r = romanizeHindiCommand(SPOKEN);
    expect(r).toContain('akshay ko instagram');
    expect(r).toContain('ghar pahunch gaya hun');
  });
  it('asks to confirm the DM, then sends Roman text', async () => {
    const seen: PhoneAction[] = [];
    const assistant = new PhoneAssistant({
      phone: { act: async (a) => (seen.push(a), { ok: true, code: 'ok', message: 'sent' }) },
      instagram: { get: (n: string) => (n === 'akshay' ? { name: 'akshay', username: 'akshay_ig' } : null) },
    });
    const q = await assistant.handle(SPOKEN);
    expect(q).toContain('akshay_ig');
    expect(seen).toEqual([]);
    await assistant.handle('haan');
    expect(seen[0]).toMatchObject({ action: 'instagram_message', username: 'akshay_ig', confirm: true });
    expect((seen[0] as { text: string }).text).toMatch(/ghar pahunch gaya hun/);
  });
});
