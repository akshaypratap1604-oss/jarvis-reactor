import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyOrganize, codeRisks, extractCode, findFiles, matchWorkAgent, organizePlan, pageText, rankLibrary, WorkAgents } from '../src/agents/work-agents.js';
import type { LibraryApp } from '../src/agents/library.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-work-'));
const touch = (file: string, ageMin = 10) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  const t = new Date(Date.now() - ageMin * 60_000);
  fs.utimesSync(file, t, t);
};

describe('matchWorkAgent', () => {
  const kind = (t: string) => {
    const m = matchWorkAgent(t);
    return m ? `${m.agent}:${m.kind}` : null;
  };
  it('routes everyday Hinglish to the right agent', () => {
    expect(kind('Jarvis, resume wali pdf dhoondo')).toBe('files:find');
    expect(kind('downloads mein kya hai')).toBe('files:list');
    expect(kind('downloads organize karo')).toBe('files:organize');
    expect(kind('downloads folder kholo')).toBe('files:open');
    expect(kind('github.com kholo')).toBe('browser:open');
    expect(kind('en.wikipedia.org/wiki/India padh ke batao')).toBe('browser:read');
    expect(kind('google pe best laptop 2026 search karo')).toBe('browser:google');
    expect(kind('1 se 100 tak prime numbers ka python code likh ke chalao')).toBe('coder:write');
    expect(kind('pdf se baat karni hai')).toBe('library:launch');
    expect(kind('website scrape karo')).toBe('library:launch');
    expect(kind('travel agent chalao')).toBe('library:launch');
    expect(kind('sab agents band karo')).toBe('library:stop');
    expect(kind('kaun kaun se agents chal rahe hain')).toBe('library:list');
  });
  it('leaves normal chat and other commands alone', () => {
    for (const t of ['hello jarvis', 'aaj ka mausam kaisa hai', 'kesariya chalao', 'fan on karo', 'papa ko call karo', 'mera otp code kya hai', 'media agent band karo', 'python kya hai', 'youtube kholo'])
      expect(kind(t), t).toBeNull();
  });
  it('extracts details', () => {
    expect(matchWorkAgent('resume wali pdf dhoondo')).toMatchObject({ query: 'resume', type: 'pdf' });
    expect(matchWorkAgent('Downloads mein photos dhoondo')).toMatchObject({ folder: 'downloads', type: 'image' });
    expect(matchWorkAgent('fibonacci ka javascript code likho')).toMatchObject({ lang: 'javascript', run: false });
    expect(matchWorkAgent('google pe best laptop search karo')).toMatchObject({ query: 'best laptop' });
  });
});

describe('files helpers', () => {
  it('finds by words and type, newest first, skipping node_modules', () => {
    const root = tmp();
    touch(path.join(root, 'a', 'My Resume 2026.pdf'), 5);
    touch(path.join(root, 'b', 'resume-old.pdf'), 500);
    touch(path.join(root, 'b', 'resume.docx'), 1);
    touch(path.join(root, 'node_modules', 'resume.pdf'), 1);
    const hits = findFiles([root], ['resume'], ['.pdf']);
    expect(hits.map((h) => h.name)).toEqual(['My Resume 2026.pdf', 'resume-old.pdf']);
  });
  it('organises by type, never overwrites, skips fresh and partial downloads', () => {
    const dir = tmp();
    touch(path.join(dir, 'pic.jpg'));
    touch(path.join(dir, 'doc.pdf'));
    touch(path.join(dir, 'setup.exe'));
    touch(path.join(dir, 'weird.xyz'));
    touch(path.join(dir, 'half.crdownload'));
    touch(path.join(dir, 'new.png'), 0);
    touch(path.join(dir, 'Images', 'pic.jpg'));
    const plan = organizePlan(dir);
    expect(plan.map((p) => `${p.file}>${p.group}`).sort()).toEqual(['doc.pdf>Documents', 'pic.jpg>Images', 'setup.exe>Installers', 'weird.xyz>Others']);
    const moved = applyOrganize(dir, plan);
    expect(moved).toHaveLength(4);
    expect(fs.existsSync(path.join(dir, 'Images', 'pic (1).jpg'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'half.crdownload'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'new.png'))).toBe(true);
  });
});

describe('browser + coder helpers', () => {
  it('pageText drops scripts and tags', () => {
    expect(pageText('<html><title>Hi</title><script>x=1</script><p>Hello &amp; welcome</p></html>')).toBe('Hi\nHello & welcome');
  });
  it('extractCode and codeRisks', () => {
    expect(extractCode('here:\n```python\nprint(1)\n```\n')).toBe('print(1)');
    expect(codeRisks('import shutil\nshutil.rmtree("x")')).toContain('files delete karta hai');
    expect(codeRisks('print(sum(range(10)))')).toEqual([]);
  });
});

const app = (over: Partial<LibraryApp>): LibraryApp => ({
  id: 'x', name: 'X', category: 'c', categoryLabel: 'C', description: '', kind: 'streamlit', dir: '/x', rel: 'c/x', entries: ['app.py'],
  providers: ['openai'], envVars: [], models: [], local: false, redirectable: true, readme: null, hasRequirements: true, ...over,
});

describe('rankLibrary', () => {
  const apps = [
    app({ id: 'pdf', name: 'Chat With PDF', rel: 'advanced_llm_apps/chat_with_pdf', description: 'Chat with any PDF using Llama', local: true, providers: ['openai', 'ollama'] }),
    app({ id: 'travel', name: 'AI Travel Agent', rel: 'starter_ai_agents/ai_travel_agent', description: 'Plans trips', providers: ['openai', 'serpapi'] }),
    app({ id: 'fin', name: 'AI Finance Agent Team', rel: 'advanced/ai_finance_agent_team', description: 'Stock market analyst' }),
  ];
  it('picks by meaning, Hinglish synonyms included', () => {
    expect(rankLibrary(apps, 'chat pdf')[0]!.app.id).toBe('pdf');
    expect(rankLibrary(apps, 'safar')[0]!.app.id).toBe('travel');
    expect(rankLibrary(apps, 'paisa stock')[0]!.app.id).toBe('fin');
    expect(rankLibrary(apps, 'quantum chemistry')).toEqual([]);
  });
});

describe('WorkAgents', () => {
  const make = () => {
    const opened: string[] = [];
    const home = tmp();
    touch(path.join(home, 'Downloads', 'a.jpg'));
    touch(path.join(home, 'Downloads', 'b.pdf'));
    touch(path.join(home, 'Documents', 'Akshay Resume.pdf'));
    const w = new WorkAgents({
      pc: { execute: async (a) => (opened.push(a.url), { ok: true }) },
      complete: async (system) => (system.includes('ONE small') ? '```python\nprint(2+2)\n```' : 'Ye page India ke baare mein hai.'),
      home,
      dataDir: null,
      reveal: (p) => opened.push(`reveal:${p}`),
      fetchPage: async () => '<title>India</title><p>India is a country in South Asia with a long history, many languages and the largest population in the world.</p>',
    });
    return { w, opened, home };
  };

  it('finds a file and lists a folder', async () => {
    const { w } = make();
    expect((await w.handle('resume wali pdf dhoondo', { source: 'chat' }))!.text).toContain('Akshay Resume.pdf');
    expect((await w.handle('downloads mein kya hai', { source: 'chat' }))!.text).toMatch(/Downloads mein 2/);
  });

  it('organise asks first, "nahi" keeps everything, "haan" moves', async () => {
    const { w, home } = make();
    const ask = await w.handle('downloads organize karo', { source: 'voice' });
    expect(ask!.text).toMatch(/haan/);
    expect(ask!.pending).toBe(true);
    expect((await w.handle('nahi', { source: 'voice' }))!.text).toMatch(/nahi kiya/);
    expect(fs.existsSync(path.join(home, 'Downloads', 'a.jpg'))).toBe(true);
    await w.handle('downloads organize karo', { source: 'voice' });
    expect((await w.handle('haan', { source: 'voice' }))!.text).toMatch(/2 files/);
    expect(fs.existsSync(path.join(home, 'Downloads', 'Images', 'a.jpg'))).toBe(true);
  });

  it('opens websites and Google, reads a page', async () => {
    const { w, opened } = make();
    await w.handle('github.com kholo', { source: 'chat' });
    await w.handle('google pe best laptop search karo', { source: 'chat' });
    expect(opened).toEqual(['https://github.com', 'https://www.google.com/search?q=best%20laptop']);
    const read = await w.handle('wikipedia.org padh ke batao', { source: 'chat' });
    expect(read!.text).toContain('India');
    expect(read!.steps.map((s) => s.type)).toContain('action');
  });

  it('writes code to Documents\\Jarvis Code and runs it only after "haan"', async () => {
    const { w, home } = make();
    const r = await w.handle('2 plus 2 ka python code likh ke chalao', { source: 'chat' });
    expect(r!.text).toMatch(/Chalaun\?/);
    const files = fs.readdirSync(path.join(home, 'Documents', 'Jarvis Code'));
    expect(files).toHaveLength(1);
    const run = await w.handle('haan', { source: 'chat' });
    expect(run!.text).toMatch(/4/);
  }, 30_000);

  it('"chala do" right after writing code runs it', async () => {
    const { w } = make();
    const r = await w.handle('2 plus 2 ka python code likho', { source: 'chat' });
    expect(r!.text).toMatch(/chala do/);
    const run = await w.handle('chala do', { source: 'chat' });
    expect(run!.agentId).toBe('coder');
    expect(run!.text).toMatch(/✅[\s\S]*4/);
    expect(await w.handle('chala do', { source: 'chat' })).toBeNull(); // only once
  }, 30_000);

  it('a disabled agent says so', async () => {
    const w = new WorkAgents({ pc: { execute: async () => ({ ok: true }) }, isEnabled: () => false });
    expect((await w.handle('github.com kholo', { source: 'chat' }))!.text).toMatch(/band hai/);
  });
});
