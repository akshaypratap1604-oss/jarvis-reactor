import { afterEach, describe, expect, it, vi } from 'vitest';
import { SupabaseMemory } from '../src/ai/providers/supabase.js';
import { isSensitiveFact, parseMemoryCommand, withMemoryContext } from '../src/ai/memory-intent.js';

afterEach(() => vi.unstubAllGlobals());

describe('parseMemoryCommand', () => {
  it.each([
    ['yaad rakh main Delhi me rehta hu', 'main Delhi me rehta hu'],
    ['Jarvis, yaad rakhna mujhe chai pasand hai', 'mujhe chai pasand hai'],
    ['remember that my sister is called Riya', 'my sister is called Riya'],
    ['mera favourite singer Arijit hai yaad rakhna', 'mera favourite singer Arijit hai'],
    ['याद रख मैं सुबह जल्दी उठता हूँ', 'मैं सुबह जल्दी उठता हूँ'],
  ])('%s -> remember', (msg, fact) => expect(parseMemoryCommand(msg)).toEqual({ kind: 'remember', fact }));

  it('parses forget, forget everything and recall', () => {
    expect(parseMemoryCommand('bhool jao Delhi wali baat')).toEqual({ kind: 'forget', target: 'Delhi wali baat' });
    expect(parseMemoryCommand('forget that I like chai')).toEqual({ kind: 'forget', target: 'I like chai' });
    expect(parseMemoryCommand('sab yaaddasht bhool jao')).toEqual({ kind: 'forget_all' });
    expect(parseMemoryCommand('forget everything')).toEqual({ kind: 'forget_all' });
    expect(parseMemoryCommand('tumhe mere baare me kya yaad hai')).toEqual({ kind: 'recall' });
    expect(parseMemoryCommand('what do you know about me')).toEqual({ kind: 'recall' });
  });

  it.each(['hello jarvis', 'aaj ka mausam kaisa hai', 'mujhe yaad nahi aa raha wo gana', 'play alan walker', 'what is the capital of France'])(
    '%s is not a memory command',
    (msg) => expect(parseMemoryCommand(msg)).toBeNull(),
  );
});

describe('sensitive facts are never saved', () => {
  it.each(['mera password abc123 hai', 'my otp is 4821', 'meri salary 50000 hai', 'mujhe diabetes hai', 'card number 4111111111111111', 'mera aadhaar number hai'])(
    '%s',
    (f) => expect(isSensitiveFact(f)).toBe(true),
  );
  it.each(['main Delhi me rehta hu', 'mujhe chai pasand hai', 'my sister is called Riya', 'mera favourite singer Arijit hai'])('%s is fine', (f) =>
    expect(isSensitiveFact(f)).toBe(false),
  );
});

describe('SupabaseMemory', () => {
  const makeFetch = () => {
    const rows: { id: number; content: string }[] = [];
    const calls: { method: string; url: string; headers: Record<string, string> }[] = [];
    let next = 1;
    const f = async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ method, url, headers: init.headers as Record<string, string> });
      if (method === 'POST') {
        const row = { id: next++, content: JSON.parse(String(init.body)).content as string };
        rows.unshift(row);
        return new Response(JSON.stringify([row]));
      }
      if (method === 'DELETE') {
        const m = /id=eq\.(\d+)/.exec(url);
        const gt = /id=gt\.0/.test(url);
        for (let i = rows.length - 1; i >= 0; i--) if (gt || (m && rows[i]!.id === Number(m[1]))) rows.splice(i, 1);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(rows));
    };
    return { f, rows, calls };
  };
  const mem = () => new SupabaseMemory(() => 'service-key-123', () => 'https://abc.supabase.co');

  it('saves, lists, forgets by text and clears, with the key sent as apikey only (new sb_ keys)', async () => {
    const { f, rows, calls } = makeFetch();
    vi.stubGlobal('fetch', f);
    const m = mem();
    expect(m.configured()).toBe(true);
    await m.remember('main Delhi me rehta hu');
    await m.remember('mujhe chai pasand hai');
    expect(rows).toHaveLength(2);
    expect(calls[0]!.url).toBe('https://abc.supabase.co/rest/v1/jarvis_memories');
    expect(calls[0]!.headers.apikey).toBe('service-key-123');
    expect(calls[0]!.headers.Authorization).toBeUndefined(); // sb_secret_/opaque keys: apikey only
    expect((await m.refresh()).map((r) => r.content)).toEqual(['mujhe chai pasand hai', 'main Delhi me rehta hu']);
    expect(await m.forget('CHAI')).toBe(1);
    expect(rows.map((r) => r.content)).toEqual(['main Delhi me rehta hu']);
    expect(await m.forget('nothing like this')).toBe(0);
    expect(await m.forgetAll()).toBe(1);
    expect(rows).toHaveLength(0);
  });

  it('is not configured without a key or an https URL, and maps errors', async () => {
    expect(new SupabaseMemory(() => undefined, () => 'https://abc.supabase.co').configured()).toBe(false);
    expect(new SupabaseMemory(() => 'k', () => undefined).configured()).toBe(false);
    expect(new SupabaseMemory(() => 'k', () => 'http://insecure.example').configured()).toBe(false);
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    await expect(mem().testConnection()).rejects.toMatchObject({ code: 'INVALID_KEY' });
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }));
    await expect(mem().testConnection()).rejects.toMatchObject({ code: 'UNSUPPORTED' }); // table not created yet
  });

  it('puts the saved memories in front of the question', () => {
    const out = withMemoryContext('mujhe kya khana chahiye', [{ content: 'mujhe chai pasand hai' }]);
    expect(out).toContain('- mujhe chai pasand hai');
    expect(out.endsWith('mujhe kya khana chahiye')).toBe(true);
    expect(withMemoryContext('hi', [])).toBe('hi');
  });
});
