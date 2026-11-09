import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ChatRequest, IdParam, NoteCreate, NoteQuery, NoteUpdate, TaskCreate, TaskUpdate } from '../src/schemas.js';

describe('TaskCreate', () => {
  it('trims and accepts a title', () => {
    expect(TaskCreate.parse({ title: '  Ship it  ' })).toEqual({ title: 'Ship it', status: 'pending', priority: 'medium' });
  });
  it('rejects empty, whitespace-only and oversized titles', () => {
    expect(TaskCreate.safeParse({ title: '' }).success).toBe(false);
    expect(TaskCreate.safeParse({ title: '   ' }).success).toBe(false);
    expect(TaskCreate.safeParse({ title: 'x'.repeat(201) }).success).toBe(false);
    expect(TaskCreate.safeParse({}).success).toBe(false);
  });
});

describe('Task status and estimate', () => {
  it('defaults status to pending and normalizes estimates', () => {
    expect(TaskCreate.parse({ title: 'A' })).toEqual({ title: 'A', status: 'pending', priority: 'medium' });
    expect(TaskCreate.parse({ title: 'A', status: 'in_progress', estimate: ' 2H ' })).toMatchObject({ estimate: '2h' });
  });
  it('rejects unknown statuses and malformed estimates', () => {
    expect(TaskCreate.safeParse({ title: 'A', status: 'done' }).success).toBe(false);
    expect(TaskCreate.safeParse({ title: 'A', estimate: 'soon' }).success).toBe(false);
    expect(TaskCreate.safeParse({ title: 'A', estimate: '9999h' }).success).toBe(false);
  });
  it('lets an update clear the estimate with null', () => {
    expect(TaskUpdate.parse({ estimate: null })).toEqual({ estimate: null });
  });
});

describe('TaskUpdate', () => {
  it('accepts done or title', () => {
    expect(TaskUpdate.parse({ done: true })).toEqual({ done: true });
    expect(TaskUpdate.parse({ title: 'New' })).toEqual({ title: 'New' });
  });
  it('rejects an empty patch, wrong types and unknown keys', () => {
    expect(TaskUpdate.safeParse({}).success).toBe(false);
    expect(TaskUpdate.safeParse({ done: 'yes' }).success).toBe(false);
    expect(TaskUpdate.safeParse({ done: true, admin: true }).success).toBe(false);
  });
});

describe('NoteCreate / NoteQuery', () => {
  it('needs a title or text, within length limits', () => {
    expect(NoteCreate.parse({ text: 'hello' })).toEqual({ title: '', text: 'hello' });
    expect(NoteCreate.parse({ title: 'Idea' })).toEqual({ title: 'Idea', text: '' });
    expect(NoteCreate.safeParse({ text: '' }).success).toBe(false);
    expect(NoteCreate.safeParse({ title: ' ', text: ' ' }).success).toBe(false);
    expect(NoteCreate.safeParse({ text: 'x'.repeat(4001) }).success).toBe(false);
    expect(NoteCreate.safeParse({ title: 'x'.repeat(121) }).success).toBe(false);
  });
  it('validates note updates', () => {
    expect(NoteUpdate.parse({ title: 'New' })).toEqual({ title: 'New' });
    expect(NoteUpdate.safeParse({}).success).toBe(false);
    expect(NoteUpdate.safeParse({ title: 'a', pinned: true }).success).toBe(false);
  });
  it('bounds the search query', () => {
    expect(NoteQuery.parse({ q: ' milk ' })).toEqual({ q: 'milk' });
    expect(NoteQuery.parse({})).toEqual({});
    expect(NoteQuery.safeParse({ q: 'x'.repeat(101) }).success).toBe(false);
  });
});

describe('IdParam', () => {
  it('coerces numeric strings and rejects junk', () => {
    expect(IdParam.parse({ id: '42' })).toEqual({ id: 42 });
    expect(IdParam.safeParse({ id: '0' }).success).toBe(false);
    expect(IdParam.safeParse({ id: '1.5' }).success).toBe(false);
    expect(IdParam.safeParse({ id: 'abc' }).success).toBe(false);
  });
});

describe('ChatRequest', () => {
  it('requires a non-empty message under 4000 chars', () => {
    expect(ChatRequest.parse({ message: ' hi ' })).toEqual({ message: 'hi' });
    expect(ChatRequest.safeParse({ message: ' ' }).success).toBe(false);
    expect(ChatRequest.safeParse({ message: 'x'.repeat(4001) }).success).toBe(false);
  });
});

describe('loadConfig', () => {
  it('applies defaults and treats an empty API key as unset', () => {
    const cfg = loadConfig({ GEMINI_API_KEY: '' });
    expect(cfg.PORT).toBe(3001);
    expect(cfg.GEMINI_API_KEY).toBeUndefined();
    expect(cfg.GEMINI_TIMEOUT_MS).toBe(30000);
  });
  it('reads GEMINI_TIMEOUT_MS and rejects nonsense', () => {
    expect(loadConfig({ GEMINI_TIMEOUT_MS: '12000' }).GEMINI_TIMEOUT_MS).toBe(12000);
    expect(() => loadConfig({ GEMINI_TIMEOUT_MS: '5' })).toThrow(/GEMINI_TIMEOUT_MS/);
  });
  it('rejects invalid values without echoing them', () => {
    expect(() => loadConfig({ PORT: '99999', GEMINI_API_KEY: 'sk-secret' })).toThrow(/PORT/);
    try {
      loadConfig({ WEATHER_LAT: '123', GEMINI_API_KEY: 'sk-secret' });
    } catch (err) {
      expect(String(err)).not.toContain('sk-secret');
    }
  });
});
