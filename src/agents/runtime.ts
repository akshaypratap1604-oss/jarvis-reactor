/**
 * Runs agents. Flow: input (voice / chat / Telegram / manual) -> Router (unless "/agent <name>" picked one)
 * -> agent -> Safety (risky jobs wait for Allow / "haan") -> result -> Jarvis says it (ctx.say).
 * Every step is an event in the agent store (AGENTS tab, live).
 *
 * No extra AI calls: the Router is rule-based; agents that need the AI (search, memory, reminder) hand the
 * question to the normal Jarvis chat, which already does web search, memory and tasks on the server.
 */
import { api } from '../lib/api';
import { pcAction } from '../lib/pc';
import { useChatStore } from '../store/chat';
import { getContacts } from '../store/contacts';
import { getSettings } from '../store/settings';
import { actionFor, parseContactIntent } from '../voice/contactVoice';
import { findContacts } from '../voice/contactMatch';
import { agentById, type AgentId } from './catalog';
import { AGENT_LINES, parseAgentCommand } from './commandParser';
import { classify, isRisky } from './router';
import { useAgentsStore, type EventSource } from './store';

export type AgentContext = { source: EventSource; say: (line: string) => void };

type Step = {
  thought: (t: string) => void;
  action: (t: string) => void;
  result: (t: string) => void;
  error: (t: string) => void;
  /** Safety: run `then` only after Allow / "haan". Resolves when the job is decided. */
  confirm: (what: string, then: () => Promise<void>) => void;
};

const CONFIRM_MS = 2 * 60_000;
const runners = new Map<string, { run: () => Promise<void>; deny: () => void; timer: number }>();
const st = () => useAgentsStore.getState();
const nameOf = (id: AgentId) => agentById(id)?.name ?? id;

const YES = /^(?:haan|haa|han|ha|hn|yes|yeah|yep|ok|okay|allow|confirm|kar do|bhej do|theek hai|thik hai|bilkul|हाँ|हां|जी|ठीक है|कर दो|भेज दो)(?:\s+(?:ji|जी|please|kar do|bhej do))?[.! ]*$/i;
const NO = /^(?:no|nope|nahi|nahin|na|mat|deny|cancel|ruko|rehne do|नहीं|ना|मत|रहने दो)\b/i;

/** True when a Safety request is waiting and this text answers it ("haan" / "nahi"). */
export function answersConfirm(text: string): boolean {
  const t = text.trim();
  return st().confirms.length > 0 && (YES.test(t) || NO.test(t));
}

// ---------- Safety ----------
export function allowConfirm(id: string) {
  const r = runners.get(id);
  const req = st().confirms.find((c) => c.id === id);
  if (!r || !req) return;
  window.clearTimeout(r.timer);
  runners.delete(id);
  st().dropConfirm(id);
  st().log({ agentId: 'safety', type: 'action', text: `Allowed: ${req.text}`, source: req.source });
  if (!st().confirms.length) st().setStatus('safety', 'idle');
  void r.run();
}

export function denyConfirm(id: string, why = 'Denied') {
  const r = runners.get(id);
  const req = st().confirms.find((c) => c.id === id);
  if (!req) return;
  if (r) window.clearTimeout(r.timer);
  runners.delete(id);
  st().dropConfirm(id);
  st().log({ agentId: 'safety', type: 'result', text: `${why}: ${req.text}`, source: req.source });
  st().setStatus(req.agentId, 'idle');
  if (!st().confirms.length) st().setStatus('safety', 'idle');
  r?.deny();
}

function makeStep(agentId: AgentId, ctx: AgentContext): Step {
  const log = (type: 'thought' | 'action' | 'result' | 'error', text: string) => st().log({ agentId, type, text, source: ctx.source });
  return {
    thought: (t) => log('thought', t),
    action: (t) => {
      st().setStatus(agentId, 'working');
      log('action', t);
    },
    result: (t) => {
      log('result', t);
      ctx.say(t);
    },
    error: (t) => {
      st().setStatus(agentId, 'error');
      log('error', t);
      ctx.say(t);
    },
    confirm: (what, then) => {
      const req = st().addConfirm({ agentId, text: what, source: ctx.source, expiresAt: Date.now() + CONFIRM_MS });
      st().setStatus(agentId, 'waiting-confirm');
      st().setStatus('safety', 'waiting-confirm');
      st().log({ agentId: 'safety', type: 'thought', text: `Risky kaam, confirm chahiye: ${what}`, source: ctx.source });
      const timer = window.setTimeout(() => denyConfirm(req.id, 'Time out (2 min)'), CONFIRM_MS);
      runners.set(req.id, {
        run: async () => {
          try {
            await then();
          } finally {
            if (st().agents[agentId].status !== 'error') st().setStatus(agentId, 'idle');
          }
        },
        deny: () => ctx.say('Theek hai, nahi kiya.'),
        timer,
      });
      ctx.say(`${what}? "haan" bolo ya AGENTS tab mein Allow dabao.`);
    },
  };
}

// ---------- helpers ----------
/** Hands a question to the normal Jarvis chat (web search / memory / tasks on the server) and returns the reply. */
async function askChat(text: string, ctx: AgentContext): Promise<string> {
  const chat = useChatStore.getState();
  await chat.send(text, { speak: ctx.source === 'voice' });
  const last = [...useChatStore.getState().messages].reverse().find((m) => m.role === 'assistant');
  return last?.content ?? '';
}

const stripWords = (s: string, re: RegExp) => s.replace(re, ' ').replace(/\s+/g, ' ').trim();

/**
 * Files / Browser / Coder / Library run on the server (work-agents.ts), which logs their steps to the same agent
 * log (they show up here through the activity stream). This only hands the task over and says the answer.
 */
function serverAgent(agent: 'files' | 'browser' | 'coder' | 'library') {
  return async (task: string, step: Step, ctx: AgentContext) => {
    try {
      const res = await fetch('/api/agents/work', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent, text: task, source: ctx.source === 'voice' ? 'voice' : ctx.source === 'manual' ? 'manual' : 'chat' }),
      });
      const body = (await res.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
      if (!res.ok) return step.error(body.error?.message ?? `Server ne mana kiya (${res.status}).`);
      ctx.say(body.text ?? 'Ho gaya.');
    } catch {
      step.error('Jarvis server nahi chal raha.');
    }
  };
}

// ---------- agents ----------
const HANDLERS: Record<AgentId, (task: string, step: Step, ctx: AgentContext) => Promise<void>> = {
  files: serverAgent('files'),
  browser: serverAgent('browser'),
  coder: serverAgent('coder'),
  library: serverAgent('library'),
  async router(task, step, ctx) {
    const c = classify(task);
    step.thought(c.reason);
    if (c.agentId === 'chat') {
      step.action('Jarvis AI se poocha');
      const reply = await askChat(task, { ...ctx, say: () => {} });
      step.thought(`Jawab chat mein: ${reply.slice(0, 120)}`);
      return;
    }
    step.action(`${nameOf(c.agentId)} agent ko bheja`);
    await runAgent(c.agentId, task, ctx, { viaRouter: true });
  },

  async safety(_task, step) {
    const list = st().confirms;
    step.result(list.length ? `Pending: ${list.map((c, i) => `${i + 1}. ${c.text}`).join(' | ')}` : 'Koi confirm pending nahi hai.');
  },

  async search(task, step, ctx) {
    step.thought('Live sawaal: Jarvis chat (web search key ho to live results).');
    step.action(`Search: ${task}`);
    const reply = await askChat(task, { ...ctx, say: () => {} });
    if (reply) step.thought(`Jawab mila: ${reply.slice(0, 160)}`);
    else step.error('Jawab nahi mil paya.');
  },

  async media(task, step) {
    const youtube = /\b(?:youtube|yt)\b|यूट्यूब/i.test(task);
    const query = stripWords(task, /\b(?:chalao|chala\s*do|chalado|bajao|baja\s*do|sunao|play|laga\s*do|lagao|on|pe|par|per|me|mein|song|gaana|gana|music|spotify|youtube|yt|please)\b|चलाओ|बजाओ|सुनाओ|गाना|पर|पे/gi);
    if (!query) return step.error('Kaunsa gaana? Jaise: /agent media Kesariya chalao');
    step.thought(`${youtube ? 'YouTube' : 'Spotify'} pe "${query}"`);
    step.action(`${youtube ? 'youtube_play' : 'spotify_play'}: ${query}`);
    const r = await pcAction({ action: youtube ? 'youtube_play' : 'spotify_play', query }, { timeoutMs: 30_000 });
    if (r.ok) step.result(`${youtube ? 'YouTube' : 'Spotify'} pe ${query} chala diya.`);
    else step.error(r.code === 'offline' ? 'Jarvis server nahi chal raha, isliye gaana nahi chala.' : `Nahi chal paya: ${r.message}`);
  },

  async home(task, step) {
    const target = /\b(?:fan|pankha|pankhe)\b|पंखा/i.test(task) ? 'fan' : /\b(?:all|sab|sabhi)\b/i.test(task) ? 'all' : /\b(?:light|lights|bulb|batti)\b|लाइट|बत्ती/i.test(task) ? 'light' : null;
    const state = /\b(?:off|band|bujha\w*|stop)\b|बंद/i.test(task) ? 'off' : /\b(?:on|chalu|jala\w*|chala\w*|start)\b|चालू|जला/i.test(task) ? 'on' : null;
    if (!target || !state) return step.error('Aise bolo: /agent home light on, ya /agent home fan band karo');
    step.action(`Arduino: ${target} ${state}`);
    const r = await pcAction({ action: 'device', target, state });
    if (r.ok) step.result(`${target === 'fan' ? 'Fan' : target === 'all' ? 'Sab' : 'Light'} ${state === 'on' ? 'on' : 'band'} kar di.`);
    else step.error(r.code === 'offline' ? 'Jarvis server nahi chal raha.' : `Arduino abhi connect nahi hua ya jawab nahi diya: ${r.message}`);
  },

  async comms(task, step, ctx) {
    const intent = parseContactIntent(task);
    if (!intent) return step.error('Samajh nahi aaya. Jaise: /agent comms papa ko call karo');
    const found = findContacts(intent.spoken, getContacts());
    if (!found.length) return step.error(`${intent.spoken} contacts mein save nahi hai, ${getSettings().userName}. Dashboard ke Contacts mein add karo.`);
    if (found.length > 1) return step.error(`Kaun sa ${intent.spoken}? ${found.slice(0, 3).map((c) => c.name).join(' ya ')}. Poora naam likho.`);
    const c = found[0]!;
    const needText = intent.kind === 'wa_msg' || intent.kind === 'ig_msg';
    if (needText && !intent.text) return step.error(`${c.name} ko kya bhejna hai? Jaise: ${c.name} ko whatsapp bhejo ki main late hoon`);
    const action = actionFor(intent, c);
    const what = {
      call: `${c.name} ko call karun`,
      wa_call: `${c.name} ko WhatsApp call karun`,
      wa_msg: `${c.name} ko WhatsApp par "${intent.text}" bhejun`,
      ig_msg: `${c.name} ko Instagram par "${intent.text}" bhejun`,
    }[intent.kind];
    step.thought(`Contact mila: ${c.name}`);
    // Safety: a call or a message to a person always needs Allow / "haan".
    step.confirm(what, async () => {
      step.action(what.replace(/karun|bhejun/, '').trim());
      const r = await api.devices.act(action, ctx.source === 'voice' ? 'voice' : 'dashboard').catch(() => null);
      if (!r) step.error('Phone se baat nahi ho paayi.');
      else if (r.code === 'no_device') step.error('Phone connected nahi hai. Devices mein phone jodo.');
      else if (!r.ok) step.error(`Nahi ho paya: ${r.message}`);
      else step.result(intent.kind === 'call' || intent.kind === 'wa_call' ? `Calling ${c.name}.` : `${c.name} ko bhej diya.`);
    });
  },

  async memory(task, step, ctx) {
    const note = task.match(/^(?:note|notes|नोट)\s*[:,-]?\s*(.+)$/i);
    if (note) {
      const text = note[1]!.trim();
      step.action('Note save');
      try {
        const n = await api.notes.create({ title: text.split(/\s+/).slice(0, 6).join(' ').slice(0, 60), text });
        window.dispatchEvent(new Event('jarvis:notes-changed'));
        return step.result(`Note save ho gaya: ${n.title}`);
      } catch {
        return step.error('Note save nahi ho paya (server band hai?).');
      }
    }
    const recall = /\b(?:kya\s+yaad\s+hai|what\s+do\s+you\s+remember|sab\s+yaad)\b|क्या\s*याद/i.test(task);
    const forget = /\b(?:bhool\s+ja\w*|forget)\b|भूल\s*जा/i.test(task);
    const ask = recall || forget || /\b(?:yaad\s+rakh\w*|remember)\b|याद\s*रख/i.test(task) ? task : `yaad rakh ki ${task}`;
    step.action(recall ? 'Yaadein padh raha hoon' : forget ? 'Bhool raha hoon' : 'Yaad rakh raha hoon');
    const reply = await askChat(ask, { ...ctx, say: () => {} });
    if (reply) step.thought(reply.slice(0, 160));
    else step.error('Memory se jawab nahi mila.');
  },

  async reminder(task, step, ctx) {
    if (/\b(?:briefing|daily\s+brief)\b/i.test(task)) return step.error('Daily briefing abhi connect nahi hua.');
    step.thought('Reminder Tasks mein time ke saath banega. Bajne wala alarm abhi connect nahi hua.');
    const text = /\b(?:add\s+task|task\s+add|remind|alarm)\b/i.test(task) ? task.replace(/\b(?:alarm|remind\s+me|reminder)\b/gi, 'add task') : `add task ${task}`;
    step.action(`Task: ${task}`);
    const reply = await askChat(text, { ...ctx, say: () => {} });
    if (/task/i.test(reply) || /टास्क/.test(reply)) step.thought(reply.slice(0, 160));
    else step.error('Reminder nahi ban paya. Jaise: /agent reminder kal 7 baje doodh lana');
  },

  async vision(task, step) {
    if (/\b(?:screenshot|screen\s*shot|ss)\b|स्क्रीनशॉट/i.test(task)) {
      step.action('PC screenshot');
      const r = await pcAction({ action: 'screenshot' });
      if (r.ok) step.result(`Screenshot le liya${r.path ? `: ${String(r.path).split(/[\\/]/).pop()}` : ''}.`);
      else step.error(r.code === 'offline' ? 'Jarvis server nahi chal raha.' : `Screenshot nahi ho paya: ${r.message}`);
      return;
    }
    if (/\b(?:camera|webcam)\b|कैमरा/i.test(task)) {
      step.action('Dashboard camera');
      window.dispatchEvent(new Event('jarvis:camera-start'));
      return step.result('Dashboard ka camera panel khol diya (Dashboard view mein dikhega).');
    }
    step.error('Vision agent abhi connect nahi hua: khud dekhkar batana aur gesture samajhna baad mein aayega. Abhi "screenshot" ya "camera" chalta hai.');
  },
};

/** Runs one agent on one task (Safety included). */
export async function runAgent(agentId: AgentId, task: string, ctx: AgentContext, opts: { viaRouter?: boolean } = {}) {
  const def = agentById(agentId);
  if (!def) return;
  if (!st().agents[agentId].enabled) {
    st().log({ agentId, type: 'error', text: AGENT_LINES.disabled(def.name), source: ctx.source });
    ctx.say(AGENT_LINES.disabled(def.name));
    return;
  }
  if (!opts.viaRouter) st().log({ agentId, type: 'input', text: task, source: ctx.source });
  else st().log({ agentId, type: 'input', text: `(Router se) ${task}`, source: ctx.source });
  st().setStatus(agentId, 'thinking');
  const step = makeStep(agentId, ctx);
  const go = async () => {
    try {
      await HANDLERS[agentId](task, step, ctx);
    } catch (err) {
      step.error(`Kuch gadbad: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      const s = st().agents[agentId].status;
      if (s === 'thinking' || s === 'working') st().setStatus(agentId, 'idle');
    }
  };
  // Generic Safety: delete / shutdown / restart style jobs wait for Allow (comms asks with its own details).
  if (agentId !== 'comms' && agentId !== 'safety' && agentId !== 'router' && isRisky(task)) {
    step.confirm(`"${task}" (${def.name})`, go);
    return;
  }
  await go();
}

/**
 * Entry point for chat, voice and (Phase 2) Telegram. Returns true when the text was handled here:
 * an "/agent ..." command, or "haan" / "nahi" for a waiting Safety request.
 */
export async function handleAgentInput(text: string, ctx: AgentContext): Promise<boolean> {
  const t = text.trim();
  if (answersConfirm(t)) {
    const req = st().confirms.at(-1)!;
    if (YES.test(t)) allowConfirm(req.id);
    else denyConfirm(req.id);
    return true;
  }
  const parsed = parseAgentCommand(t);
  if (!parsed) return false;
  if (parsed.kind === 'list') {
    ctx.say(AGENT_LINES.list());
    return true;
  }
  if (parsed.kind === 'unknown') {
    const line = AGENT_LINES.unknown(parsed.name, parsed.suggestions);
    st().log({ agentId: 'router', type: 'error', text: line, source: ctx.source });
    ctx.say(line);
    return true;
  }
  const def = agentById(parsed.agentId)!;
  if (parsed.kind === 'help') {
    ctx.say(st().agents[def.id].enabled ? AGENT_LINES.help(def) : AGENT_LINES.disabled(def.name));
    return true;
  }
  void runAgent(def.id, parsed.task, ctx); // Router bypassed; Safety still applies inside
  return true;
}

let observeTimer: number | undefined;
/**
 * Normal (non-/agent) commands keep their existing handlers; the Router only notes where each one goes,
 * so the AGENTS tab shows the traffic. Costs nothing (rules only).
 */
export function observeCommand(text: string, source: EventSource) {
  const t = text.trim();
  if (!t || t.length > 500) return;
  const c = classify(t);
  st().log({ agentId: 'router', type: 'input', text: t, source });
  st().log({ agentId: 'router', type: 'thought', text: c.agentId === 'chat' ? 'Jarvis AI (chat)' : `${nameOf(c.agentId)} agent`, source });
  if (c.agentId !== 'chat' && st().agents[c.agentId].status === 'idle') {
    const id = c.agentId;
    st().setStatus(id, 'working');
    window.clearTimeout(observeTimer);
    observeTimer = window.setTimeout(() => {
      if (st().agents[id].status === 'working') st().setStatus(id, 'idle');
    }, 2500);
  }
}
