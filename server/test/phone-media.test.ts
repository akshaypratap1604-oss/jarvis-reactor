import { describe, expect, it } from 'vitest';
import { romanizeHindiCommand } from '../src/pc/devanagari.js';
import { parsePhoneMedia } from '../src/pc/phone-media.js';
import { PhoneAssistant } from '../src/pc/phone-assistant.js';
import type { PhoneAction } from '../src/pc/adb.js';
import { matchCommand } from '../../src/voice/commands.js';

const hi = (...codes: number[]) => String.fromCharCode(...codes);

describe('phone media commands', () => {
  it('parses reels with like and comment', () => {
    const a = parsePhoneMedia('instagram pa 3 reel dekh kar like kar comment ke sath');
    expect(a).toMatchObject({ action: 'instagram_reels', count: 3, like: true });
    expect((a as { comment?: string[] }).comment?.length).toBeGreaterThan(0);
    expect(parsePhoneMedia('instagram pe teen reels dekh')).toMatchObject({ count: 3, like: false });
    expect(parsePhoneMedia('instagram pa 2 reel like kar')?.action).toBe('instagram_reels');
  });
  it('parses YouTube play on the phone', () => {
    expect(parsePhoneMedia('phone me youtube pe arijit singh play kar')).toEqual({ action: 'youtube_play', query: 'arijit singh' });
    expect(parsePhoneMedia('youtube pe arijit singh play kar')).toBeNull(); // no phone word: that is the PC
    expect(parsePhoneMedia('phone me youtube ye wali play kar')).toBeNull();
  });
  it('asks before liking and commenting, then runs', async () => {
    const seen: PhoneAction[] = [];
    const assistant = new PhoneAssistant({ phone: { act: async (a) => (seen.push(a), { ok: true, code: 'ok', message: 'Watched 3 reels' }) } });
    const q = await assistant.handle('instagram pa 3 reel dekh kar like kar comment ke sath');
    expect(q).toContain('3');
    expect(seen).toHaveLength(0);
    await assistant.handle('haan');
    expect(seen[0]).toMatchObject({ action: 'instagram_reels', count: 3, confirm: true });
  });
  it('understands the Devanagari sentence and leaves it to the server', () => {
    const spoken = [0x907, 0x902, 0x938, 0x94d, 0x91f, 0x93e, 0x917, 0x94d, 0x930, 0x93e, 0x92e].map((c) => hi(c)).join('') + ' पर 3 रील देखकर लाइक कर कमेंट के साथ';
    expect(parsePhoneMedia(romanizeHindiCommand(spoken))).toMatchObject({ action: 'instagram_reels', count: 3, like: true });
    expect(matchCommand(spoken)).toBeNull();
    expect(matchCommand('instagram pa 3 reel dekh kar like kar')).toBeNull();
  });
});
