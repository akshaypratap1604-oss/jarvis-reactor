import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ReplyCache, isCacheableQuestion, isReplayableReply, normalizeQuestion } from '../src/ai/reply-cache.js';

const ctx = { lang: 'en' };

describe('normalizeQuestion', () => {
  it('lower-cases, drops punctuation, "hey jarvis" and "please"', () => {
    expect(normalizeQuestion('Hey Jarvis, What is the capital of France?')).toBe('what is the capital of france');
    expect(normalizeQuestion('  Python kya hai yaar!! ')).toBe('python kya hai');
    expect(normalizeQuestion('जार्विस भारत की राजधानी क्या है?')).toBe('भारत की राजधानी क्या है');
  });
});

describe('isCacheableQuestion', () => {
  it.each([
    'what is the capital of france',
    'python kya hai',
    'भारत की राजधानी क्या है',
    'how does a refrigerator work',
  ])('caches the stand-alone question "%s"', (q) => expect(isCacheableQuestion(normalizeQuestion(q))).toBe(true));

  it.each([
    ['too short', 'hello jarvis'],
    ['time', 'what time is it'],
    ['today', 'what is special about today'],
    ['weather', 'how is the weather in delhi'],
    ['hindi now', 'अभी कितने बजे हैं'],
    ['hinglish now', 'aaj ka mausam kaisa hai'],
    ['pc', 'how much battery is left'],
    ['follow-up', 'and what about that one'],
    ['hinglish follow-up', 'aur iska matlab kya hai'],
    ['personal', 'what should i eat tonight'],
    ['personal hi', 'मुझे क्या करना चाहिए'],
    ['variety', 'tell me a joke about cats'],
    ['reminder', 'remind me to call mom'],
  ])('never caches: %s ("%s")', (_why, q) => expect(isCacheableQuestion(normalizeQuestion(q))).toBe(false));
});

describe('isReplayableReply', () => {
  it('accepts a plain answer', () => expect(isReplayableReply('Paris is the capital of France.')).toBe(true));
  it.each(['I am sorry, I could not do that.', 'मैं ठीक से सुन नहीं पाया, दोबारा बोलेंगे?', 'Which city do you mean?', 'ok', 'Error: failed to load.'])(
    'rejects "%s"',
    (r) => expect(isReplayableReply(r)).toBe(false),
  );
});

describe('ReplyCache', () => {
  it('replays a stored answer for the same question in other words of case and punctuation', () => {
    const c = new ReplyCache(null);
    const key = c.keyFor('What is the capital of France?', ctx)!;
    expect(key).toBeTruthy();
    expect(c.get(key)).toBeNull();
    expect(c.set(key, 'Paris.', 'What is the capital of France?')).toBe(true);
    const again = c.keyFor('hey jarvis what is the capital of france', ctx)!;
    expect(again).toBe(key);
    expect(c.get(again)?.text).toBe('Paris.');
    expect(c.get(again)?.hits).toBe(2);
  });

  it('returns no key for questions that must not be cached', () => {
    const c = new ReplyCache(null);
    expect(c.keyFor('what time is it now', ctx)).toBeNull();
    expect(c.keyFor('hi', ctx)).toBeNull();
  });

  it('keeps answers apart by language, persona and memory', () => {
    const c = new ReplyCache(null);
    const q = 'what is the capital of france';
    const base = c.keyFor(q, ctx);
    expect(c.keyFor(q, { lang: 'hi' })).not.toBe(base);
    expect(c.keyFor(q, { ...ctx, persona: { userName: 'Ravi' } })).not.toBe(base);
    expect(c.keyFor(q, { ...ctx, memory: [{ content: 'likes tea' }] })).not.toBe(base);
    expect(c.keyFor(q, { ...ctx, memory: [{ content: 'likes tea' }] })).toBe(c.keyFor(q, { ...ctx, memory: [{ content: 'likes tea' }] }));
  });

  it('does not store a bad reply', () => {
    const c = new ReplyCache(null);
    const key = c.keyFor('what is the capital of france', ctx)!;
    expect(c.set(key, 'Sorry, I am not sure.', 'what is the capital of france')).toBe(false);
    expect(c.get(key)).toBeNull();
  });

  it('forgets an answer after the time limit', () => {
    let now = 1_000;
    const c = new ReplyCache(null, { ttlMs: 100, now: () => now });
    const key = c.keyFor('what is the capital of france', ctx)!;
    c.set(key, 'Paris.', 'what is the capital of france');
    now += 99;
    expect(c.get(key)?.text).toBe('Paris.');
    now += 200;
    expect(c.get(key)).toBeNull();
    expect(c.size).toBe(0);
  });

  it('drops the least recently used entry when full', () => {
    const c = new ReplyCache(null, { max: 2 });
    const k = (q: string) => c.keyFor(q, ctx)!;
    c.set(k('what is the capital of france'), 'Paris.', 'a');
    c.set(k('what is the capital of japan'), 'Tokyo.', 'b');
    c.get(k('what is the capital of france')); // france is now the newest
    c.set(k('what is the capital of italy'), 'Rome.', 'c');
    expect(c.get(k('what is the capital of japan'))).toBeNull();
    expect(c.get(k('what is the capital of france'))?.text).toBe('Paris.');
    expect(c.get(k('what is the capital of italy'))?.text).toBe('Rome.');
  });

  it('survives a restart through its file', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reply-cache-')), 'reply-cache.json');
    const a = new ReplyCache(file);
    const key = a.keyFor('what is the capital of france', ctx)!;
    a.set(key, 'Paris.', 'what is the capital of france');
    a.flush();
    const b = new ReplyCache(file);
    expect(b.get(key)?.text).toBe('Paris.');
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});