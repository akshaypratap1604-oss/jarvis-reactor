import { describe, expect, it, vi } from 'vitest';
import { createTranscriber, tidy } from '../src/telegram/voice.js';
import { TelegramRemote, type RemoteDeps } from '../src/telegram/remote.js';
import type { PcAction, PcResult } from '../src/pc/controller.js';

describe('createTranscriber', () => {
  it('keeps Roman text as it is (tidied)', async () => {
    const chat = vi.fn();
    const t = createTranscriber({ stt: async () => 'Volume, 40 kar do.', chat });
    expect(await t(Buffer.from('x'), 'audio/ogg')).toBe('Volume 40 kar do');
    expect(chat).not.toHaveBeenCalled();
  });
  it('romanises Devanagari through the chat model', async () => {
    const t = createTranscriber({
      stt: async () => 'मम्मी को व्हाट्सएप पे मैसेज कर दो कि मैं घर पहुंच गया।',
      chat: async () => ({ text: 'mummy ko WhatsApp pe message kar do ki main ghar pahunch gaya' }),
    });
    expect(await t(Buffer.from('x'), 'audio/ogg')).toBe('mummy ko WhatsApp pe message kar do ki main ghar pahunch gaya');
  });
  it('falls back to what was heard when the model answers instead of rewriting', async () => {
    const t = createTranscriber({ stt: async () => 'हाँ', chat: async () => ({ text: 'हाँ जी' }) });
    expect(await t(Buffer.from('x'), 'audio/ogg')).toBe('हाँ');
  });
  it('tidy strips quotes, commas and the final full stop', () => {
    expect(tidy('"Haan, bhej do."')).toBe('Haan bhej do');
  });
});

describe('TelegramRemote voice notes', () => {
  function setup(heard: string | Error, result: (a: PcAction) => PcResult = () => ({ ok: true, code: 'ok', message: 'done' })) {
    const replies: string[] = [];
    const executed: PcAction[] = [];
    const deps: RemoteDeps = {
      telegram: {
        hasToken: () => true,
        pinnedChat: () => 1,
        poll: vi.fn(async () => ({ next: 0, messages: [] })),
        replyTo: async (_c: number, t: string) => void replies.push(t),
        sendPhotoTo: async () => {},
        downloadFile: async () => Buffer.from('ogg'),
      },
      transcribe: async () => {
        if (heard instanceof Error) throw heard;
        return heard;
      },
      pc: { execute: async (a: PcAction) => (executed.push(a), result(a)) },
      ask: async (t) => `AI: ${t}`,
      log: { info: () => {}, warn: () => {} },
      now: () => 1000,
    };
    const remote = new TelegramRemote(deps);
    const voice = () => remote.handle({ updateId: 1, chatId: 1, chatType: 'private', fromBot: false, text: '', voice: { fileId: 'f', duration: 3, mime: 'audio/ogg' } }, 1);
    const typed = (text: string) => remote.handle({ updateId: 2, chatId: 1, chatType: 'private', fromBot: false, text }, 1);
    return { voice, typed, replies, executed };
  }

  it('shows what it heard and runs it like a typed command', async () => {
    const t = setup('volume 40 kar do');
    await t.voice();
    expect(t.replies[0]).toBe('🎤 Suna: "volume 40 kar do"');
    expect(t.executed[0]).toMatchObject({ action: 'volume', level: 40 });
  });
  it('a spoken "haan" confirms a waiting WhatsApp message', async () => {
    const t = setup('Haan', (a) =>
      a.action === 'whatsapp_send' && !a.confirm
        ? { ok: false, code: 'needs_confirm', message: 'c', label: 'mummy (+91 93xxxxx261)' }
        : { ok: true, code: 'ok', message: 'sent', label: 'mummy' },
    );
    await t.typed('mummy ko message kar do ki main ghar pahunch gaya');
    await t.voice();
    expect(t.executed.at(-1)).toMatchObject({ action: 'whatsapp_send', to: 'mummy', text: 'main ghar pahunch gaya', confirm: true });
  });
  it('a missing Deepgram key is explained, not hidden', async () => {
    const err = Object.assign(new Error('no key'), { code: 'MISSING_KEY' });
    const t = setup(err);
    await t.voice();
    expect(t.replies[0]).toContain('Deepgram key');
    expect(t.executed).toHaveLength(0);
  });
});
