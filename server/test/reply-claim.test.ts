import { describe, expect, it } from 'vitest';
import { checkReply } from '../src/ai/reply-check.js';

const claim = (text: string, opts: { lang?: 'hi' | 'en'; actionAsked?: boolean; toolRan?: boolean } = {}) =>
  checkReply(text, { lang: opts.lang ?? 'hi', actionAsked: opts.actionAsked, toolRan: opts.toolRan }).codes.includes('claim');

describe('false "done" claims from the chat model (no tool ran)', () => {
  it('catches "it has been sent" even when the user did not ask for anything (router-log 2026-11-08)', () => {
    expect(claim('हां मैडम, अक्षय को WhatsApp पर संदेश भेज दिया गया है।')).toBe(true);
    expect(claim('मैंने लाइट बंद कर दी।')).toBe(true);
    expect(claim("I've turned on the fan.", { lang: 'en' })).toBe(true);
  });

  it('does not flag a story or a compliment', () => {
    expect(claim('उसने दरवाज़ा बंद कर दिया और चला गया।')).toBe(false);
    expect(claim('Well done, Akshay!', { lang: 'en' })).toBe(false);
    expect(claim('राजा ने सबको खाना खिला दिया।')).toBe(false);
  });

  it('still flags any claim when an action was asked, and none when a tool really ran', () => {
    expect(claim('पंखा चालू कर दिया।', { actionAsked: true })).toBe(true);
    expect(claim('पंखा चालू कर दिया।', { actionAsked: true, toolRan: true })).toBe(false);
    expect(claim('मैंने लाइट बंद कर दी।', { toolRan: true })).toBe(false);
  });
});
