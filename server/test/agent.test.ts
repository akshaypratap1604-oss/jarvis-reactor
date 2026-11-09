import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { Agent, extractJson, quickPlan, type AgentDeps } from '../src/ai/agent.js';
import { ApprovalQueue } from '../src/approvals.js';
import { classifyIntent, looksImperative, tagWithLocalModel, yesNo } from '../src/ai/intent.js';
import { ReplyGuard, checkReply, cleanReply, devanagariShare, hasActionClaim } from '../src/ai/reply-check.js';
import { ArduinoSerial } from '../src/pc/serial.js';
import { PcController, type PcAction, type PcResult } from '../src/pc/controller.js';
import { FOREIGN_PERSONAS, SYSTEM_PROMPT, plannerPrompt } from '../src/ai/persona.js';

// ---------------------------------------------------------------------------------------------------------------
describe('intent classifier', () => {
  const cases: [string, string][] = [
    ['Hello Jarvis, kaise ho?', 'chat'],
    ['भारत की राजधानी क्या है?', 'chat'],
    ['Mujhe ek chhota sa motivational quote sunao', 'chat'],
    ['मुझे एक छोटी सी कहानी सुनाओ', 'chat'],
    ['Fan on karo', 'action'],
    ['Light band kar do', 'action'],
    ['लाइट चालू करो', 'action'],
    ['Chrome kholo', 'action'],
    ['Volume kam karo', 'action'],
    ['Lock my computer', 'action'],
    ['Kal subah 7 baje ka reminder laga do', 'action'],
    ['Arijit Singh ke gaane chalao', 'action'],
    ['Yaar mere dost ko daant de', 'message'],
    ['Papa ko WhatsApp pe message bhejo ki main late aaunga', 'message'],
    ['Rahul ko call karo', 'message'],
    ['Light on karo aur YouTube pe gaana chalao', 'multi'],
    ['Aaj Delhi ka mausam kaisa hai?', 'research'],
    ['Latest cricket score batao', 'research'],
  ];
  it.each(cases)('%s -> %s', (text, intent) => {
    expect(classifyIntent(text).intent).toBe(intent);
  });

  it('yes / no answers', () => {
    for (const y of ['haan', 'हाँ', 'haan bhej do', 'ok', 'ji haan']) expect(yesNo(y)).toBe('yes');
    for (const n of ['nahi', 'नहीं', 'mat bhejo', 'cancel']) expect(yesNo(n)).toBe('no');
    expect(yesNo('haan par pehle light on karo')).toBeNull();
  });

  it('the local model only breaks a tie, quickly, and never decides plain questions', async () => {
    const tagger = { chat: vi.fn(async () => ({ text: 'action' })) };
    const rules = classifyIntent('kuch to karo');
    expect(looksImperative('kuch to karo')).toBe(true);
    expect((await tagWithLocalModel('kuch to karo', rules, tagger)).intent).toBe('action');
    const q = classifyIntent('Python kya hai?');
    await tagWithLocalModel('Python kya hai?', q, tagger);
    expect(tagger.chat).toHaveBeenCalledTimes(1); // a question is never sent to the tagger
    const slow = { chat: (_t: unknown, o: { signal?: AbortSignal }) => new Promise<{ text: string }>((_r, rej) => o.signal?.addEventListener('abort', () => rej(new Error('aborted')))) };
    const t0 = Date.now();
    expect((await tagWithLocalModel('kuch to karo', rules, slow, 50)).intent).toBe('chat');
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('reply post-check', () => {
  it('measures Devanagari, allowing technical words and names', () => {
    expect(devanagariShare('भारत की राजधानी नई दिल्ली है।')).toBe(1);
    expect(devanagariShare('WhatsApp पर मैसेज भेज दिया, Wi-Fi ठीक है।')).toBe(1);
    expect(devanagariShare('ऑस्ट्रेलिया की राजधानी Canberra है।')).toBe(1);
    expect(devanagariShare('Aaj budhwar hai.')).toBeLessThan(0.2);
  });

  it('flags the wrong script, foreign personas and false "done" claims', () => {
    expect(checkReply('Aaj budhwar hai.', { lang: 'hi' }).codes).toContain('script_hi');
    expect(checkReply('आज बुधवार है।', { lang: 'hi' }).ok).toBe(true);
    expect(checkReply('Canberra is the capital.', { lang: 'en' }).ok).toBe(true);
    expect(checkReply('कैनबरा राजधानी है।', { lang: 'en' }).codes).toContain('script_en');
    expect(checkReply('जी बॉस, बताइए।', { lang: 'hi' }).codes).toContain('persona');
    expect(checkReply('Main IRIS hoon.', { lang: 'en' }).codes).toContain('persona');
    expect(checkReply('I am a large language model.', { lang: 'en' }).codes).toContain('persona');
    expect(checkReply('पंखे चालू कर दिए हैं।', { lang: 'hi', actionAsked: true }).codes).toContain('claim');
    expect(checkReply('Lights are switched off.', { lang: 'en', actionAsked: true }).codes).toContain('claim');
    expect(checkReply('Locking the computer now.', { lang: 'en', actionAsked: true }).codes).toContain('claim');
    expect(checkReply('पंखे चालू कर दिए हैं।', { lang: 'hi', actionAsked: true, toolRan: true }).ok).toBe(true);
    expect(hasActionClaim('भारत की राजधानी नई दिल्ली है।')).toBe(false);
  });

  it('removes markdown and emoji', () => {
    expect(cleanReply('**हाँ** 😀 ये रहा:\n- पहला')).toBe('हाँ ये रहा:\nपहला');
  });

  it('the first sentence is held and checked, then sent; the rest streams on', async () => {
    const out: string[] = [];
    const g = new ReplyGuard({ lang: 'hi', actionAsked: false, terms: ['sir', 'सर'], addressActive: false, emit: (t) => out.push(t), rewrite: async () => 'X' });
    g.push('भारत की राजधानी ');
    expect(out).toEqual([]); // held until the first sentence is complete and checked
    g.push('नई दिल्ली है। वो बहुत');
    expect(out[0]).toBe('भारत की राजधानी नई दिल्ली है। ');
    g.push(' बड़ा शहर है।');
    const r = await g.finish();
    expect(r.rewritten).toBe(false);
    expect(out.join('')).toBe('भारत की राजधानी नई दिल्ली है। वो बहुत बड़ा शहर है।');
  });

  it('a Roman-Hindi reply is rewritten once by the speaker before anything is sent', async () => {
    const out: string[] = [];
    const rewrite = vi.fn(async () => 'आज बुधवार है।');
    const g = new ReplyGuard({ lang: 'hi', actionAsked: false, terms: [], addressActive: false, emit: (t) => out.push(t), rewrite });
    g.push('Aaj budhwar hai. Aur kuch?');
    const r = await g.finish();
    expect(rewrite).toHaveBeenCalledOnce();
    expect(r.rewritten).toBe(true);
    expect(out.join('')).toBe('आज बुधवार है।');
  });

  it('a false "done" claim never goes out, even when the rewrite fails', async () => {
    const out: string[] = [];
    const g = new ReplyGuard({ lang: 'hi', actionAsked: true, terms: [], addressActive: false, emit: (t) => out.push(t), rewrite: async () => null });
    g.push('पंखे चालू कर दिए हैं।');
    await g.finish();
    expect(out.join('')).not.toMatch(/कर दिए/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
type FakePc = { execute: (a: PcAction) => Promise<PcResult>; calls: PcAction[] };
function fakePc(results: Partial<Record<string, PcResult>> = {}): FakePc {
  const calls: PcAction[] = [];
  return {
    calls,
    execute: async (a) => {
      calls.push(a);
      return results[a.action] ?? { ok: true, code: 'ok', message: 'done', label: a.action === 'open_app' ? 'Chrome' : undefined };
    },
  };
}

function makeAgent(over: Partial<AgentDeps> & { planText?: string } = {}) {
  const pc = (over.pc as FakePc) ?? fakePc();
  const approvals = new ApprovalQueue(null);
  const telegram = vi.fn(async () => true);
  const copy = vi.fn(async () => true);
  const tasks: { title: string; due: Date | null }[] = [];
  const plan = vi.fn(async () => over.planText ?? '{"intent":"chat","steps":[]}');
  const agent = new Agent({
    plan,
    pc,
    contacts: () => [{ name: 'Rahul', aliases: ['rahul bhai'] }, { name: 'Papa', aliases: ['dad'] }],
    whatsappReady: async () => true,
    telegramSelf: telegram,
    copyToClipboard: copy,
    addTask: (title, due) => tasks.push({ title, due }),
    approvals,
    toolTimeoutMs: 200,
    ...over,
  });
  approvals.setOnDecision((a) => void agent.onApprovalDecided(a));
  return { agent, pc, approvals, telegram, copy, tasks, plan };
}

describe('agent', () => {
  it('runs a simple device command from rules (no model call) and speaks the real result', async () => {
    const { agent, pc, plan } = makeAgent();
    const r = await agent.handle({ message: 'Fan on karo', history: [], lang: 'hi', intent: 'action' });
    expect(plan).not.toHaveBeenCalled();
    expect(pc.calls).toEqual([{ action: 'device', target: 'fan', state: 'on' }]);
    expect(r.text).toBe('पंखा चालू कर दिया।');
    expect(r.tools[0]).toMatchObject({ tool: 'device', ok: true });
  });

  it('says exactly what failed, never "done", when the tool fails', async () => {
    const { agent } = makeAgent({ pc: fakePc({ device: { ok: false, code: 'no_device', message: 'none' } }) });
    const r = await agent.handle({ message: 'Light band kar do', history: [], lang: 'hi', intent: 'action' });
    expect(r.text).toBe('लाइट नहीं बदल पाया, क्योंकि Arduino नहीं मिला, USB देख लीजिए।');
    expect(r.text).not.toMatch(/कर दी/);
  });

  it('retries a safe tool once after a timeout, and never hangs', async () => {
    let n = 0;
    const pc = { calls: [] as PcAction[], execute: () => (++n === 1 ? new Promise<PcResult>(() => {}) : Promise.resolve({ ok: true, code: 'ok', message: 'ok' })) };
    const { agent } = makeAgent({ pc });
    const t0 = Date.now();
    const r = await agent.handle({ message: 'Volume kam karo', history: [], lang: 'hi', intent: 'action' });
    expect(r.tools[0]).toMatchObject({ ok: true, retried: true });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('plans app / multi-step jobs with the speaker model and runs the steps in order', async () => {
    const { agent, pc } = makeAgent({
      planText: 'Here: {"intent":"multi","steps":[{"tool":"device","args":{"target":"light","state":"on"}},{"tool":"play","args":{"where":"youtube","query":"Arijit Singh"}}],"ask":null}',
    });
    const r = await agent.handle({ message: 'Light on karo aur YouTube pe Arijit Singh chalao', history: [], lang: 'hi', intent: 'multi' });
    expect(pc.calls.map((c) => c.action)).toEqual(['device', 'youtube_play']);
    expect(r.text).toBe('लाइट चालू कर दी। YouTube पर Arijit Singh चला दिया।');
  });

  it('a message to an unknown person asks who and what, and sends nothing', async () => {
    const { agent, pc, approvals } = makeAgent({ planText: '{"intent":"message","steps":[],"ask":{"type":"who"}}' });
    const r = await agent.handle({ message: 'Yaar mere dost ko daant de', history: [], lang: 'hi', intent: 'message' });
    expect(r.text).toBe('किसे भेजूँ, और मैसेज कैसा हो?');
    expect(pc.calls).toEqual([]);
    expect(approvals.pending()).toEqual([]);
  });

  it('a message to a contact becomes a draft + approval, and is sent only after "haan"', async () => {
    const { agent, pc, approvals } = makeAgent({ planText: '{"intent":"message","steps":[{"tool":"send_message","args":{"channel":"whatsapp","to":"Rahul","text":"भाई, काम समय पर करो।"}}]}' });
    const r = await agent.handle({ message: 'Rahul ko daant do ki kaam time pe kare', history: [], lang: 'hi', intent: 'message' });
    expect(r.pending).toBe(true);
    expect(r.text).toBe('Rahul को ये भेजूँ: "भाई, काम समय पर करो।" हाँ बोलें तो भेज दूँ।');
    expect(pc.calls).toEqual([]); // nothing sent yet
    expect(approvals.pending()).toHaveLength(1);
    const done = await agent.answer('haan', 'yes');
    expect(pc.calls).toEqual([{ action: 'whatsapp_send', to: 'Rahul', text: 'भाई, काम समय पर करो।', confirm: true }]);
    expect(done?.text).toBe('Rahul भेज दिया।'.replace('Rahul भेज', 'Rahul भेज'));
    expect(approvals.pending()).toEqual([]);
  });

  it('"nahi" drops the draft; a dashboard / Telegram approval sends it too', async () => {
    const plan = '{"intent":"message","steps":[{"tool":"send_message","args":{"channel":"whatsapp","to":"Papa","text":"मैं देर से आऊँगा।"}}]}';
    const a = makeAgent({ planText: plan });
    await a.agent.handle({ message: 'Papa ko bolo main late aaunga', history: [], lang: 'hi', intent: 'message' });
    const no = await a.agent.answer('nahi', 'no');
    expect(no?.text).toBe('ठीक है, नहीं किया।');
    expect(a.pc.calls).toEqual([]);

    const b = makeAgent({ planText: plan });
    await b.agent.handle({ message: 'Papa ko bolo main late aaunga', history: [], lang: 'hi', intent: 'message' });
    b.approvals.decide(b.approvals.pending()[0]!.id, 'approved'); // dashboard button / Telegram /approve
    await b.agent.settle();
    expect(b.pc.calls[0]).toMatchObject({ action: 'whatsapp_send', to: 'Papa' });
  });

  it('without WhatsApp Desktop it says so and offers Telegram or the clipboard (never claims "sent")', async () => {
    const { agent, pc, telegram, copy } = makeAgent({
      whatsappReady: async () => false,
      planText: '{"intent":"message","steps":[{"tool":"send_message","args":{"channel":"whatsapp","to":"Rahul","text":"भाई, काम समय पर करो।"}}]}',
    });
    const r = await agent.handle({ message: 'Rahul ko daant do', history: [], lang: 'hi', intent: 'message' });
    expect(r.text).toMatch(/WhatsApp से भेजना अभी सेट नहीं है/);
    expect(r.text).toMatch(/Telegram/);
    expect(r.text).not.toMatch(/भेज दिया/);
    const c = await agent.answer('clipboard me copy kar do', null);
    expect(copy).toHaveBeenCalledWith('भाई, काम समय पर करो।');
    expect(c?.text).toBe('मैसेज क्लिपबोर्ड में कॉपी कर दिया।');
    expect(telegram).not.toHaveBeenCalled();
    expect(pc.calls).toEqual([]);
  });

  it('shutdown waits for approval; the kill switch stops everything', async () => {
    const { agent, pc } = makeAgent({ planText: '{"intent":"action","steps":[{"tool":"shutdown","args":{}}]}' });
    const r = await agent.handle({ message: 'PC band kar do', history: [], lang: 'hi', intent: 'action' });
    expect(r.text).toBe('पक्का PC बंद करूँ? हाँ बोलें तो कर दूँ।');
    expect(pc.calls).toEqual([]);

    const stopped = makeAgent({ killSwitch: { isEngaged: () => true } });
    const s = await stopped.agent.handle({ message: 'Fan on karo', history: [], lang: 'hi', intent: 'action' });
    expect(stopped.pc.calls).toEqual([]);
    expect(s.text).toMatch(/रुका हुआ/);
  });

  it('reminders go to the task list; invalid plans never run anything', async () => {
    const { agent, tasks } = makeAgent({ planText: '{"intent":"action","steps":[{"tool":"reminder","args":{"title":"गाड़ी की सर्विस","when":"2026-11-05T07:00:00+05:30"}}]}' });
    const r = await agent.handle({ message: 'Kal subah 7 baje gaadi service ka reminder laga do', history: [], lang: 'hi', intent: 'action' });
    expect(tasks[0]?.title).toBe('गाड़ी की सर्विस');
    expect(r.text).toBe('रिमाइंडर लगा दिया: गाड़ी की सर्विस।');

    const bad = makeAgent({ planText: '{"intent":"action","steps":[{"tool":"format_disk","args":{}}]}' });
    const b = await bad.agent.handle({ message: 'kuch bhi karo', history: [], lang: 'hi', intent: 'action' });
    expect(bad.pc.calls).toEqual([]);
    expect(b.text).toBe('मैं ठीक से समझ नहीं पाया, दोबारा बोलेंगे?');
  });

  it('hands plain questions back to the chat speaker', async () => {
    const { agent } = makeAgent({ planText: '{"intent":"chat","steps":[]}' });
    expect((await agent.handle({ message: 'kuch batao', history: [], lang: 'hi', intent: 'action' })).handoff).toBe('chat');
  });

  it('quick plans and JSON extraction', () => {
    expect(quickPlan('light aur fan on karo')).toBeNull(); // multi: planner orders it
    expect(quickPlan('लाइट बंद करो')).toEqual([{ tool: 'device', args: { target: 'light', state: 'off' } }]);
    expect(quickPlan('volume 40 pe karo')).toEqual([{ tool: 'volume', args: { level: 40 } }]);
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('no json')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('persona: one source of truth', () => {
  it('the speaker prompt names only Jarvis and has the Hindi style rule', () => {
    expect(SYSTEM_PROMPT).toMatch(/Tum Jarvis ho/);
    expect(SYSTEM_PROMPT).toMatch(/Devanagari/);
    for (const name of ['IRIS', 'Boss']) expect(SYSTEM_PROMPT).not.toMatch(new RegExp(`\\b${name}\\b`));
    expect(FOREIGN_PERSONAS).toContain('IRIS');
    // The chat speaker has no tools and must never claim it did something.
    expect(SYSTEM_PROMPT).toMatch(/kabhi daava mat karo/);
  });

  it('the planner prompt lists the contacts by name only and says when WhatsApp is not set up', () => {
    const p = plannerPrompt(new Date('2026-11-04T10:00:00+05:30'), ['Rahul', 'Papa'], false);
    expect(p).toMatch(/Rahul, Papa/);
    expect(p).toMatch(/abhi set up NAHI hai/);
    expect(p).not.toMatch(/\+?\d{10}/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
/** A fake PowerShell serial loop: answers like the real one (first command waits for the Nano's reset). */
function fakeSerialChild(opts: { resetMs?: number; device?: boolean } = {}) {
  const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; exitCode: number | null; killed: boolean; kill: () => void };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.emit('exit', 1);
  };
  let open = false;
  child.stdin.on('data', (buf: Buffer) => {
    for (const line of buf.toString().trim().split('\n')) {
      const [id, cmd] = line.split(' ');
      if (opts.device === false) {
        child.stdout.write(`${id} no_device\n`);
        continue;
      }
      const delay = open ? 5 : (opts.resetMs ?? 300);
      open = true;
      setTimeout(() => child.stdout.write(`${id} ok COM4 OK ${cmd}\n`), delay);
    }
  });
  return child;
}

describe('Arduino serial service (port stays open)', () => {
  it('only the first command waits for the board reset; later ones are near-instant', async () => {
    const spawned: unknown[] = [];
    const link = new ArduinoSerial('', (script) => (spawned.push(script), fakeSerialChild({ resetMs: 300 }) as never));
    const t0 = Date.now();
    expect(await link.send('LIGHT_ON')).toMatchObject({ ok: true, port: 'COM4', reply: 'OK LIGHT_ON' });
    const first = Date.now() - t0;
    const t1 = Date.now();
    expect(await link.send('FAN_OFF')).toMatchObject({ ok: true, reply: 'OK FAN_OFF' });
    const second = Date.now() - t1;
    expect(first).toBeGreaterThanOrEqual(280);
    expect(second).toBeLessThan(100);
    expect(spawned).toHaveLength(1); // one process, port kept open
  });

  it('reports a missing board and never hangs on a stuck loop', async () => {
    const none = new ArduinoSerial('', () => fakeSerialChild({ device: false }) as never);
    expect(await none.send('LIGHT_ON')).toMatchObject({ ok: false, code: 'no_device' });
    const stuck = new EventEmitter() as never as ReturnType<typeof fakeSerialChild>;
    Object.assign(stuck, { stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, killed: false, kill() {} });
    const slow = new ArduinoSerial('', () => stuck as never, 100, 100);
    const t0 = Date.now();
    expect(await slow.send('LIGHT_ON')).toMatchObject({ ok: false, code: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('the PC controller uses the open port first, fails when there is no OK reply without reopening the port, and falls back to the one-shot script on an error', async () => {
    const sends: string[] = [];
    const scripts: string[] = [];
    const runner = { powershell: async (s: string) => (scripts.push(s), 'sent COM4 OK'), launch: () => {}, run: async () => {}, hasProtocol: async () => true };
    const ok = new PcController({ dataDir: '.', platform: 'win32', runner, serial: { send: async (c) => (sends.push(c), { ok: true, code: 'ok' as const, reply: 'OK LIGHT_ON' }), close: () => {} } });
    expect(await ok.execute({ action: 'device', target: 'light', state: 'on' })).toMatchObject({ ok: true });
    expect(sends).toEqual(['LIGHT_ON']);
    expect(scripts).toEqual([]);
    const silent = new PcController({ dataDir: '.', platform: 'win32', runner, serial: { send: async () => ({ ok: false, code: 'no_reply' as const, port: 'COM4', reply: '' }), close: () => {} } });
    expect(await silent.execute({ action: 'device', target: 'light', state: 'on' })).toMatchObject({ ok: false, code: 'no_reply' });
    expect(scripts).toEqual([]); // does not reopen the COM port via one-shot script when the open port simply got no OK
    const broken = new PcController({ dataDir: '.', platform: 'win32', runner, serial: { send: async () => ({ ok: false, code: 'error' as const }), close: () => {} } });
    expect(await broken.execute({ action: 'device', target: 'fan', state: 'off' })).toMatchObject({ ok: true });
    expect(scripts).toHaveLength(1);
  });
});

describe('agent questions are fixed lines, never model-written', () => {
  it('maps the planner codes to the right line and never asks for a number', async () => {
    const unknown = makeAgent({ planText: '{"intent":"message","steps":[],"ask":{"type":"unknown_contact","name":"Papa"}}' });
    expect((await unknown.agent.handle({ message: 'Papa ko bolo', history: [], lang: 'hi', intent: 'message' })).text).toBe('Papa का नंबर सेव नहीं है। पहले डैशबोर्ड के कॉन्टैक्ट्स में जोड़ दीजिए।');
    const app = makeAgent({ planText: '{"intent":"action","steps":[],"ask":{"type":"which_app"}}' });
    expect((await app.agent.handle({ message: 'woh wala app kholo', history: [], lang: 'hi', intent: 'action' })).text).toBe('कौन सा app खोलूँ?');
    const free = makeAgent({ planText: '{"intent":"message","steps":[],"ask":"Mujhe unka number de dijiye (9999999999)"}' });
    const r = await free.agent.handle({ message: 'kisi ko bhejo', history: [], lang: 'hi', intent: 'message' });
    expect(r.text).not.toMatch(/\d{5,}|number/);
  });

  it('a draft to a name that is not saved says so instead of guessing', async () => {
    const { agent, pc } = makeAgent({ planText: '{"intent":"message","steps":[{"tool":"send_message","args":{"channel":"whatsapp","to":"Suresh","text":"नमस्ते"}}]}' });
    const r = await agent.handle({ message: 'Suresh ko namaste bolo', history: [], lang: 'hi', intent: 'message' });
    expect(r.text).toBe('Suresh का नंबर सेव नहीं है। पहले डैशबोर्ड के कॉन्टैक्ट्स में जोड़ दीजिए।');
    expect(pc.calls).toEqual([]);
  });

  it('a Hindi reply may echo the user\'s own Latin words ("lofi music")', () => {
    expect(checkReply('YouTube पर lofi music चला दिया।', { lang: 'hi', userText: 'YouTube pe lofi music chalao' }).ok).toBe(true);
    expect(checkReply('YouTube पर lofi music चला दिया।', { lang: 'hi' }).ok).toBe(false);
  });
});

describe('never guess an app name the user did not say', () => {
  it('"crow kholo" planned as Chrome asks first and opens only after "haan"', async () => {
    const { agent, pc } = makeAgent({ planText: '{"intent":"action","steps":[{"tool":"open_app","args":{"name":"chrome"}}]}' });
    const r = await agent.handle({ message: 'crow kholo jaldi', history: [], lang: 'hi', intent: 'action' });
    expect(r.text).toBe('क्या Chrome खोलूँ?');
    expect(pc.calls).toEqual([]);
    const yes = await agent.answer('haan', 'yes');
    expect(pc.calls).toEqual([{ action: 'open_app', name: 'chrome' }]);
    expect(yes?.text).toBe('Chrome खोल दिया।');
  });

  it('an app the user did say opens at once', async () => {
    const { agent, pc } = makeAgent({ planText: '{"intent":"action","steps":[{"tool":"open_app","args":{"name":"chrome"}}]}' });
    await agent.handle({ message: 'Chrome kholo', history: [], lang: 'hi', intent: 'action' });
    expect(pc.calls).toEqual([{ action: 'open_app', name: 'chrome' }]);
  });
});

describe('script check ignores a quoted message draft', () => {
  it('an English reply may carry a Hindi draft in quotes', () => {
    expect(checkReply('Send this to Mummy: "माँ, मैं देर से आऊँगा।"? Say yes to send.', { lang: 'en' }).ok).toBe(true);
    expect(checkReply('Mummy को ये भेजूँ: "I will be late." हाँ बोलें तो भेज दूँ।', { lang: 'hi', userText: 'Mummy ko bolo ki I will be late' }).ok).toBe(true);
  });
});

describe('device commands: variants, a bare "Fan.", never "I cannot"', () => {
  it('rules plan every on / off variant', () => {
    const cases: [string, string, string][] = [
      ['fan on karo', 'fan', 'on'], ['fan chalao', 'fan', 'on'], ['पंखा चला दो', 'fan', 'on'], ['पंखा चालू करो', 'fan', 'on'],
      ['turn on the fan', 'fan', 'on'], ['switch off the light', 'light', 'off'], ['light band karo', 'light', 'off'], ['light band kar do', 'light', 'off'],
      ['लाइट बंद करो', 'light', 'off'], ['pankha band karo', 'fan', 'off'],
    ];
    for (const [text, target, state] of cases) expect([text, quickPlan(text)]).toEqual([text, [{ tool: 'device', args: { target, state } }]]);
  });

  it('a bare device word is an action and is asked about, then done on the answer', async () => {
    for (const t of ['Fan.', 'fan', 'पंखा', 'Light', 'jarvis fan']) expect([t, classifyIntent(t).intent]).toEqual([t, 'action']);
    const { agent, pc } = makeAgent();
    const r = await agent.handle({ message: 'Fan.', history: [], lang: 'en', intent: 'action' });
    expect(r.text).toBe('पंखा चालू करूँ या बंद?');
    expect(pc.calls).toEqual([]);
    const on = await agent.answer('on', null);
    expect(pc.calls).toEqual([{ action: 'device', target: 'fan', state: 'on' }]);
    expect(on?.text).toBe('पंखा चालू कर दिया।');
    await agent.handle({ message: 'light', history: [], lang: 'en', intent: 'action' });
    expect((await agent.answer('band kar do', null))?.text).toBe('लाइट बंद कर दी।');
  });

  it('a refusal to control a device never goes out', async () => {
    expect(checkReply('I cannot control the fan. You will have to do it manually.', { lang: 'en', actionAsked: true }).codes).toContain('refusal');
    expect(checkReply('मैं पंखा नहीं चला सकता।', { lang: 'hi', actionAsked: true }).codes).toContain('refusal');
    const out: string[] = [];
    const g = new ReplyGuard({ lang: 'en', actionAsked: true, terms: [], addressActive: false, emit: (t) => out.push(t), rewrite: async () => 'I cannot control the fan.' });
    g.push('I cannot control the fan.');
    await g.finish();
    expect(out.join('')).not.toMatch(/cannot/i);
  });
});

describe('a pending "on or off?" never swallows another command', () => {
  it('"light band kar do" after "Fan." is its own command', async () => {
    const { agent, pc } = makeAgent();
    await agent.handle({ message: 'Fan.', history: [], lang: 'en', intent: 'action' });
    expect(await agent.answer('light band kar do', null)).toBeNull();
    expect(agent.hasPending()).toBe(false);
    expect(pc.calls).toEqual([]);
  });
});
