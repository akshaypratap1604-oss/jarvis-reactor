/**
 * Runs "/agent <name> <task>" on the server (Telegram). Every step is an agent event with source "telegram"
 * and the user's name, so the dashboard's AGENTS tab shows it live.
 *
 * An agent either answers itself ({ reply }) or hands the task back to the bot as a normal command
 * ({ delegate }), e.g. comms -> "papa ko call karo". Delegated text goes through the bot's own permission
 * gate and confirm flow, so Safety (owner confirms calls / messages / shutdown) still applies.
 * No extra AI calls: the router is rule-based; search / chat go to the bot's normal AI answer.
 */
import type { PcAction, PcResult } from '../pc/controller.js';
import type { Permission } from '../telegram/access.js';
import type { AgentLog, AgentEventType } from './log.js';
import { AGENT_LINES, agentById, classify, isRisky, type AgentId } from './shared.js';

export type RunOutcome = { reply: string } | { delegate: string };
export type Who = { user: string };

/** The permission a Telegram user needs to use each agent. */
export const AGENT_PERMISSION: Record<AgentId, Permission> = {
  router: 'chat',
  safety: 'agents-view',
  reminder: 'reminder',
  search: 'search',
  media: 'media',
  comms: 'comms',
  home: 'home',
  memory: 'chat',
  vision: 'pc',
  files: 'pc',
  browser: 'pc',
  coder: 'coding',
  library: 'pc',
};

export interface RunnerDeps {
  log: AgentLog;
  pc: { execute: (a: PcAction) => Promise<PcResult> };
  /** Tasks / notes saved on the PC (the bot's local handler). */
  local?: (text: string) => { reply: string } | null;
  memory?: { configured: () => boolean; remember: (fact: string) => Promise<unknown>; snapshot: () => { content: string }[] };
  /** Waiting confirm requests, for "/agent safety". */
  pendingText?: () => string | null;
  /** Files / Browser / Coder / Library (work-agents.ts): they log their own steps. */
  work?: { handle: (text: string, ctx: { source: 'telegram'; user?: string }, force?: 'files' | 'browser' | 'coder' | 'library') => Promise<{ text: string } | null> };
}

const strip = (s: string, re: RegExp) => s.replace(re, ' ').replace(/\s+/g, ' ').trim();

export class AgentRunner {
  constructor(private readonly deps: RunnerDeps) {}

  private step(agentId: AgentId, who: Who) {
    const log = (type: AgentEventType, text: string) => this.deps.log.add({ agentId, type, text, source: 'telegram', user: who.user });
    return {
      input: (t: string) => log('input', t),
      thought: (t: string) => log('thought', t),
      action: (t: string) => {
        this.deps.log.setStatus(agentId, 'working');
        log('action', t);
      },
      result: (t: string): RunOutcome => {
        log('result', t);
        this.deps.log.setStatus(agentId, 'idle');
        return { reply: t };
      },
      error: (t: string): RunOutcome => {
        log('error', t);
        this.deps.log.setStatus(agentId, 'error');
        return { reply: `⚠️ ${t}` };
      },
      delegate: (text: string, why: string): RunOutcome => {
        log('action', `${why}: ${text}`);
        this.deps.log.setStatus(agentId, 'idle');
        return { delegate: text };
      },
    };
  }

  /** Which agent the Router would pick (for the permission check before running). */
  route(task: string): AgentId | 'chat' {
    return classify(task).agentId;
  }

  /** Logs the bot's final answer to a delegated task as the agent's result. */
  finish(agentId: AgentId, who: Who, reply: string) {
    const failed = /^\s*⚠️/.test(reply) || /permission nahi|nahi ho paya|nahi mil paya/i.test(reply);
    this.deps.log.add({ agentId, type: failed ? 'error' : 'result', text: reply, source: 'telegram', user: who.user });
    this.deps.log.setStatus(agentId, failed ? 'error' : 'idle');
  }

  async run(agentId: AgentId, task: string, who: Who, viaRouter = false): Promise<RunOutcome> {
    const def = agentById(agentId)!;
    const s = this.step(agentId, who);
    if (!this.deps.log.state_(agentId).enabled) {
      this.deps.log.add({ agentId, type: 'error', text: AGENT_LINES.disabled(def.name), source: 'telegram', user: who.user });
      return { reply: AGENT_LINES.disabled(def.name) };
    }
    s.input(viaRouter ? `(Router se) ${task}` : task);
    this.deps.log.setStatus(agentId, 'thinking');
    try {
      return await this.handle(agentId, task, who, s);
    } catch (err) {
      return s.error(`Kuch gadbad: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }

  private async handle(agentId: AgentId, task: string, who: Who, s: ReturnType<AgentRunner['step']>): Promise<RunOutcome> {
    switch (agentId) {
      case 'router': {
        const c = classify(task);
        s.thought(c.reason);
        if (c.agentId === 'chat') return s.delegate(task, 'Jarvis AI ko');
        s.action(`${agentById(c.agentId)!.name} agent ko bheja`);
        this.deps.log.setStatus('router', 'idle');
        return this.run(c.agentId, task, who, true);
      }
      case 'safety': {
        const p = this.deps.pendingText?.();
        return s.result(p ? `Confirm pending: ${p}` : 'Koi confirm pending nahi hai.');
      }
      case 'search':
        s.thought('Live sawaal: Jarvis AI (web search key ho to live results).');
        return s.delegate(task, 'AI se poocha');
      case 'comms':
        s.thought('Contacts se call / message: bot ka confirm step lagega.');
        return s.delegate(task, 'Phone command');
      case 'media': {
        const youtube = /\b(?:youtube|yt)\b|यूट्यूब/i.test(task);
        const query = strip(task, /\b(?:chalao|chala\s*do|chalado|bajao|baja\s*do|sunao|play|laga\s*do|lagao|on|pe|par|per|me|mein|song|gaana|gana|music|spotify|youtube|yt|please)\b|चलाओ|बजाओ|सुनाओ|गाना|पर|पे/gi);
        if (!query) return s.error('Kaunsa gaana? Jaise: /agent media Kesariya chalao');
        s.action(`${youtube ? 'YouTube' : 'Spotify'}: ${query}`);
        const r = await this.deps.pc.execute(youtube ? { action: 'youtube_play', query } : { action: 'spotify_play', query });
        return r.ok ? s.result(`✅ ${youtube ? 'YouTube' : 'Spotify'} pe ${query} chala diya.`) : s.error(`Nahi chal paya: ${r.message}`);
      }
      case 'home': {
        const target = /\b(?:fan|pankha|pankhe)\b|पंखा/i.test(task) ? 'fan' : /\b(?:all|sab|sabhi)\b/i.test(task) ? 'all' : /\b(?:light|lights|bulb|batti)\b|लाइट|बत्ती/i.test(task) ? 'light' : null;
        const state = /\b(?:off|band|bujha\w*|stop)\b|बंद/i.test(task) ? 'off' : /\b(?:on|chalu|jala\w*|chala\w*|start)\b|चालू|जला/i.test(task) ? 'on' : null;
        if (!target || !state) return s.error('Aise likho: /agent home light on, ya /agent home fan band karo');
        s.action(`Arduino: ${target} ${state}`);
        const r = await this.deps.pc.execute({ action: 'device', target, state });
        return r.ok ? s.result(`✅ ${target === 'fan' ? 'Fan' : target === 'all' ? 'Sab' : 'Light'} ${state === 'on' ? 'on' : 'band'}.`) : s.error(`Arduino abhi connect nahi hua ya jawab nahi diya: ${r.message}`);
      }
      case 'reminder': {
        if (/\b(?:briefing|daily\s+brief)\b/i.test(task)) return s.error('Daily briefing abhi connect nahi hua.');
        s.thought('Reminder Tasks mein time ke saath banega (bajne wala alarm abhi connect nahi hua).');
        const text = /\b(?:add\s+task|task\s+add)\b/i.test(task) ? task : `add task ${task.replace(/\b(?:alarm|remind\s+me|reminder)\b/gi, '').trim()}`;
        s.action(`Task: ${task}`);
        const r = this.deps.local?.(text);
        return r ? s.result(r.reply) : s.error('Reminder samajh nahi aaya. Jaise: /agent reminder kal 7 baje doodh lana');
      }
      case 'memory': {
        const note = task.match(/^(?:note|notes|नोट)\s*[:,-]?\s*(.+)$/i);
        if (note) {
          s.action('Note save');
          const r = this.deps.local?.(`note bana do ki ${note[1]!.trim()}`);
          return r ? s.result(r.reply) : s.error('Note save nahi ho paya.');
        }
        const mem = this.deps.memory;
        if (!mem?.configured()) return s.error('Memory (Supabase) abhi connect nahi hua. Note ke liye: /agent memory note: ...');
        if (/\b(?:kya\s+yaad\s+hai|what\s+do\s+you\s+remember|sab\s+yaad)\b|क्या\s*याद/i.test(task)) {
          const items = mem.snapshot();
          return s.result(items.length ? `Mujhe yaad hai: ${items.slice(0, 5).map((m) => m.content).join(' | ')}` : 'Abhi kuch yaad nahi hai.');
        }
        if (isRisky(task)) return s.error('Bhoolne / mitane wala kaam dashboard se karo.');
        const fact = task.replace(/^\s*(?:yaad\s+rakh(?:o|na)?\s*(?:ki)?|remember\s*(?:that)?)\s*/i, '').trim();
        s.action('Yaad rakh raha hoon');
        await mem.remember(fact);
        return s.result(`✅ Yaad rakh liya: ${fact.slice(0, 120)}`);
      }
      case 'vision':
        if (/\b(?:screenshot|screen\s*shot|ss)\b|स्क्रीनशॉट/i.test(task)) return s.delegate('/pc screenshot', 'PC screenshot');
        return s.error('Vision agent abhi connect nahi hua: Telegram se sirf "screenshot" chalta hai.');
      case 'files':
      case 'browser':
      case 'coder':
      case 'library': {
        if (!this.deps.work) return s.error(`${agentById(agentId)!.name} agent abhi connect nahi hua.`);
        // The work agent logs its own steps (same agent log); only the final line is returned here.
        this.deps.log.setStatus(agentId, 'idle');
        const out = await this.deps.work.handle(task, { source: 'telegram', user: who.user }, agentId);
        return { reply: out?.text ?? 'Samajh nahi aaya.' };
      }
    }
  }
}
