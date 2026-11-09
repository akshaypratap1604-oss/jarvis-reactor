import { describe, expect, it } from 'vitest';
import { parseRemoteMessage } from '../src/telegram/remote.js';

const names = ['mummy', 'papa'];
const p = (t: string) => parseRemoteMessage(t, names);

describe('/contact', () => {
  it('takes name then number', () => {
    expect(p('/contact mummy 9917793216')).toEqual({ kind: 'contact_save', name: 'mummy', number: '9917793216' });
  });
  it('takes number then name', () => {
    expect(p('/contact 9917793216 mummy')).toEqual({ kind: 'contact_save', name: 'mummy', number: '9917793216' });
  });
  it('saves, then runs the command stuck on behind (what was typed in the chat)', () => {
    expect(p('/contact mummy 9917793216 mummy ko whatsapp pe screenshot bhej do"')).toEqual({
      kind: 'contact_save',
      name: 'mummy',
      number: '9917793216',
      then: 'mummy ko whatsapp pe screenshot bhej do',
    });
  });
  it('explains itself when the number is missing', () => {
    expect(p('/contact mummy').kind).toBe('say');
  });
});

describe('/pc: "ma" means "in", not mummy (bug: a YouTube request was sent to mummy on WhatsApp)', () => {
  it('the exact message from the chat plays YouTube instead', () => {
    expect(p('/pc ma youtube ma video play kr de alan Walker ki')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'alan walker' } });
  });
  it('"ma" / "di" never start a WhatsApp message', () => {
    expect(p('/pc ma screenshot')).not.toMatchObject({ action: { action: 'whatsapp_send' } });
    expect(p('/pc di hello')).not.toMatchObject({ action: { action: 'whatsapp_send' } });
  });
  it('longer nicknames still find the contact', () => {
    expect(p('/pc maa screenshot')).toMatchObject({ action: { action: 'whatsapp_send', screenshot: true } });
  });
  it('a name saved as exactly "ma" still works', () => {
    expect(parseRemoteMessage('/pc ma screenshot', ['ma'])).toMatchObject({ action: { action: 'whatsapp_send', to: 'ma' } });
  });
  it('loose YouTube sentences without /pc', () => {
    expect(p('youtube pe alan walker ka gana play kr do')).toMatchObject({ kind: 'pc', action: { action: 'youtube_play', query: expect.stringContaining('alan walker') } });
    expect(p('youtube ma faded 1.5x 1080p chala do')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'faded', speed: 1.5, quality: 1080 } });
  });
});

describe('brightness and the full /pc list (from the chat screenshot)', () => {
  it('"/pc brightness set 40%" sets 40', () => {
    expect(p('/pc brightness set 40%')).toEqual({ kind: 'pc', action: { action: 'brightness', level: 40 } });
    expect(p('/brightness 70')).toEqual({ kind: 'pc', action: { action: 'brightness', level: 70 } });
    expect(p('brightness 30 kar do')).toEqual({ kind: 'pc', action: { action: 'brightness', level: 30 } });
    expect(p('50% brightness')).toEqual({ kind: 'pc', action: { action: 'brightness', level: 50 } });
  });
  it('up / down / full', () => {
    expect(p('/pc brightness up')).toEqual({ kind: 'pc', action: { action: 'brightness', direction: 'up' } });
    expect(p('brightness kam karo')).toEqual({ kind: 'pc', action: { action: 'brightness', direction: 'down' } });
    expect(p('brightness full kar do')).toEqual({ kind: 'pc', action: { action: 'brightness', level: 100 } });
  });
  it('a question about brightness is not an order', () => {
    expect(p('kya brightness kam karne se battery bachti hai?').kind).toBe('ask');
  });
  it('"/pc ki sari command baata" shows every PC command', () => {
    const r = p('/pc ki sari command baata');
    expect(r.kind).toBe('say');
    expect((r as { text: string }).text).toContain('Brightness');
    expect((r as { text: string }).text).toContain('youtube');
    expect(p('/pc help')).toEqual(r);
    expect(p('/pc')).toEqual(r);
  });
});

describe('/pc', () => {
  it('screenshot of the PC', () => {
    expect(p('/pc screenshot')).toEqual({ kind: 'pc', action: { action: 'screenshot' } });
  });
  it('saved name + screenshot goes to WhatsApp (asks first)', () => {
    expect(p('/pc mummy screenshot')).toEqual({ kind: 'pc', action: { action: 'whatsapp_send', to: 'mummy', screenshot: true }, dangerous: true });
    expect(p('/pc mummy ko whatsapp pe screenshot bhej do')).toMatchObject({ kind: 'pc', action: { action: 'whatsapp_send', to: 'mummy', screenshot: true } });
  });
  it('saved name + words is a WhatsApp text', () => {
    expect(p('/pc papa main late aaunga')).toEqual({ kind: 'pc', action: { action: 'whatsapp_send', to: 'papa', text: 'main late aaunga' }, dangerous: true });
    expect(p('/pc mummy ki main aa raha hu')).toMatchObject({ action: { text: 'main aa raha hu' } });
  });
  it('normal PC commands work after /pc', () => {
    expect(p('/pc open chrome')).toEqual({ kind: 'pc', action: { action: 'open_app', name: 'chrome' } });
    expect(p('/pc lock')).toMatchObject({ action: { action: 'lock' } });
    expect(p('/pc volume kam karo')).toMatchObject({ action: { action: 'volume', direction: 'down' } });
  });
  it('shutdown through /pc still needs confirmation', () => {
    expect(p('/pc shutdown')).toMatchObject({ dangerous: true });
  });
  it('/pc alone shows help', () => {
    expect(p('/pc').kind).toBe('say');
  });
});

describe('/phone', () => {
  it('call a saved name or a number', () => {
    expect(p('/phone mummy call')).toEqual({ kind: 'phone_call', via: 'phone', to: 'mummy' });
    expect(p('/phone call mummy')).toEqual({ kind: 'phone_call', via: 'phone', to: 'mummy' });
    expect(p('/phone 9917793216 call')).toEqual({ kind: 'phone_call', via: 'phone', to: '9917793216' });
  });
  it('WhatsApp call', () => {
    expect(p('/phone whatsapp call mummy')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: 'mummy' });
    expect(p('/phone mummy ko whatsapp pe call kr')).toEqual({ kind: 'phone_call', via: 'whatsapp', to: 'mummy' });
  });
  it('apps, screenshot, end call', () => {
    expect(p('/phone open instagram')).toEqual({ kind: 'phone', action: { action: 'open_app', name: 'instagram' } });
    expect(p('/phone instagram khol')).toEqual({ kind: 'phone', action: { action: 'open_app', name: 'instagram' } });
    expect(p('/phone screenshot')).toEqual({ kind: 'phone', action: { action: 'screenshot' } });
    expect(p('/phone end')).toEqual({ kind: 'phone', action: { action: 'end_call' } });
    expect(p('/phone call kaat do')).toEqual({ kind: 'phone', action: { action: 'end_call' } });
  });
  it('Instagram DM', () => {
    expect(p('/phone insta akshay hello')).toEqual({ kind: 'insta_message', to: 'akshay', text: 'hello' });
  });
  it('does not pretend to send WhatsApp text from the phone', () => {
    expect(p('/phone mummy ko message bhej do')).toMatchObject({ kind: 'say' });
  });
});
