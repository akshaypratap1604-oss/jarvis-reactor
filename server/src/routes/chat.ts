import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import type { Hub } from '../hub.js';
import type { TaskRouter } from '../ai/router.js';
import { AiError, describeAiError, isAbortError, type ChatTurn } from '../ai/types.js';
import { CHAT_BODY_LIMIT, ChatRequest, LatencyReport } from '../schemas.js';
import { needsWebSearch, withWebContext } from '../ai/websearch.js';
import type { SupabaseMemory } from '../ai/providers/supabase.js';
import { MEMORY_LINES, isSensitiveFact, memoryReplyIsHindi, parseMemoryCommand, withMemoryContext } from '../ai/memory-intent.js';
import { asksAboutSystem, describeDue, parseTaskCommand } from '../ai/task-intent.js';
import type { EventLog } from '../events.js';
import type { SystemStats } from '../system.js';
import { AddressFilter, addressTerms, addressedRecently, namesSaidByUser, stripAddress } from '../ai/address.js';
import { classifyIntent, looksImperative, mentionsDevice, tagWithLocalModel, yesNo, type IntentResult, type LocalTagger } from '../ai/intent.js';
import { cleanReply, ReplyGuard } from '../ai/reply-check.js';
import { DEVANAGARI_RETRY, LINES, rewritePrompt, systemPrompt } from '../ai/persona.js';
import { replyLanguage } from '../ai/language.js';
import type { Agent, AgentReply } from '../ai/agent.js';
import type { RouterLog, RouterLogEntry } from '../ai/router-log.js';
import type { ReplyCache } from '../ai/reply-cache.js';
import { faqNeedsSystem, matchFaq } from '../ai/faq.js';
import type { WorkAgents } from '../agents/work-agents.js';
import { DEFAULT_OLLAMA_MODEL } from '../ai/providers/ollama.js';

type Deps = { db: Db; hub: Hub; router: TaskRouter; /** System log (dashboard). */ log?: EventLog; /** Live host stats for "check my system". */ system?: () => Promise<SystemStats>; /** Live web results for a question (Tavily); null when there is no key or nothing was found. */ search?: (query: string, signal?: AbortSignal) => Promise<string | null>; /** Long-term memory (Supabase). */ memory?: SupabaseMemory; /** Phone commands (calls, WhatsApp, Instagram, screenshots): the reply to show, or null when the message is not about the phone. */ phone?: { handle: (message: string) => Promise<string | null> }; /** PC / device / message agent (ai/agent.ts). */ agent?: Agent; /** Local model, only to tag unclear intents. */ tagger?: LocalTagger | null; /** data/router-log.jsonl */ routerLog?: RouterLog; /** Replays the earlier answer to the same stand-alone question (ai/reply-cache.ts). */ replyCache?: ReplyCache; /** Files / Browser / Coder / Library agents (agents/work-agents.ts). */ work?: () => Pick<WorkAgents, 'handle'> | null };

/** Conversation turns sent to the model besides the new message (short = smaller prompt = faster first word). */
export const MAX_HISTORY_TURNS = 8;
/** Same rule as the browser's sentence splitter: the first sentence is ready to be spoken. */
const SENTENCE_END = /[.!?\u0964]+["')\]]*\s|\n/;

/** Read with a screen frame: tells the model what the picture is (the text the user said stays as is). */
const SCREEN_NOTE =
  '[Attached: one screenshot of my computer screen, taken just now. Answer about what it shows. It is read aloud, so be brief: say what is on screen, then the key detail I asked about (an error and its likely fix, the main text, or what the page is for).]';

/** The saved memories go in front of the newest user message. */
const withMemory = (turns: ChatTurn[], memories: { content: string }[]): ChatTurn[] =>
  memories.length && turns.length ? [...turns.slice(0, -1), { ...turns[turns.length - 1]!, content: withMemoryContext(turns[turns.length - 1]!.content, memories) }] : turns;

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * POST /api/chat streams the reply as Server-Sent Events:
 *   event: start  data: { provider, model, mock }
 *   event: delta  data: { text }
 *   event: done   data: { message, stopReason }
 *   event: error  data: { message }
 * The client can abort by closing the request; the partial reply is still saved.
 */
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
/** Real numbers for "check my system", put in front of the question (the model has no other way to know them). */
function systemContext(s: SystemStats): string {
  const gpu = s.gpu ? `GPU ${s.gpu.name}${s.gpu.load !== null ? ` at ${Math.round(s.gpu.load)}% load` : ' (load not available)'}` : 'GPU not detected';
  const hours = Math.floor(s.uptimeSec / 3600);
  return [
    `[Live system stats right now: CPU ${Math.round(s.cpu.load)}% (${s.cpu.model ?? `${s.cpu.cores} cores`});`,
    `RAM ${Math.round(s.memory.usedPercent)}% (${gb(s.memory.usedBytes)} of ${gb(s.memory.totalBytes)});`,
    `disk ${Math.round(s.disk.usedPercent)}% used (${gb(s.disk.usedBytes)} of ${gb(s.disk.totalBytes)});`,
    `${gpu};`,
    s.battery ? `battery ${Math.round(s.battery.percent)}%${s.battery.charging ? ' charging' : ''};` : '',
    `up ${hours} h. Use these numbers; say briefly if anything looks high.]`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** The retry after a Roman-letters reply: the newest user turn ends with a strict Devanagari reminder. */
function devanagariOnly(turns: ChatTurn[]): ChatTurn[] {
  const last = turns.map((t) => t.role).lastIndexOf('user');
  return turns.map((t, i) => (i === last ? { ...t, content: `${t.content}\n(जवाब सिर्फ़ देवनागरी लिपि में दो। Roman लिपि में हिंदी का एक भी शब्द नहीं। Python, Wi-Fi जैसे नाम Roman में रह सकते हैं।)` } : t));
}

/** No output for this long while the agent works: say a short "ठीक है, देखता हूँ" so Jarvis never goes silent. */
export const ACK_AFTER_MS = 2000;

/** Spoken lines when cloud providers fail in /api/chat (offline local Ollama fallback or no AI reachable). */
export const OFFLINE_LINES = {
  local: {
    hi: 'इंटरनेट नहीं है, लोकल मॉडल से जवाब दे रहा हूँ।',
    en: 'Internet is not available, answering from the local model.',
  },
  down: {
    hi: 'अभी AI से जवाब नहीं मिल रहा है, कृपया इंटरनेट चेक करें।',
    en: 'I cannot get a reply from AI right now, please check the internet.',
  },
} as const;

export async function chatRoutes(app: FastifyInstance, { db, hub, router, search, memory, log, system, phone, agent, tagger, routerLog, replyCache, work }: Deps) {
  // One dry-run agent for the eval / verify runs: it keeps its own pending questions between requests.
  const dryAgent = agent?.dryRun();
  app.get('/api/chat/history', async () => {
    const primary = router.chain('chat')[0];
    return {
      items: db.messages.recent(),
      provider: primary?.id ?? 'mock',
      model: primary?.model ?? 'mock',
      mock: !primary,
    };
  });

  app.delete('/api/chat/history', async (_req, reply) => {
    db.messages.clear();
    return reply.status(204).send();
  });

  // The user started talking: open the cloud connections now so the question does not pay DNS + TLS.
  app.post('/api/chat/warm', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (_req, reply) => {
    router.prewarm();
    return reply.status(204).send();
  });

  // The browser reports how long each step of a spoken reply took; logged next to chat_timing.
  app.post('/api/latency', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    req.log.info({ event: 'voice_latency', ...LatencyReport.parse(req.body) }, 'voice latency');
    return reply.status(204).send();
  });

  app.post('/api/chat', { bodyLimit: CHAT_BODY_LIMIT, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = ChatRequest.parse(req.body);
    const { message } = body;
    // A screen frame lives only in this request's memory: never saved, logged or written to disk.
    const image = body.image;
    // Eval / dry-run requests stay out of the saved chat history.
    if (req.headers['x-jarvis-dry-run'] !== '1') db.messages.add('user', message);
    // The client sends its own history ({ role: user|model, text }); the last MAX_HISTORY_TURNS plus the
    // new message go to the model. Older clients send none: fall back to the saved history.
    const history: ChatTurn[] = body.history
      ? [
          ...body.history.slice(-MAX_HISTORY_TURNS).map((t): ChatTurn => ({ role: t.role === 'model' ? 'assistant' : 'user', content: t.text })),
          { role: 'user', content: image ? `${message}

${SCREEN_NOTE}` : message },
        ]
      : db.messages.recent().slice(-(MAX_HISTORY_TURNS + 1)).map((m) => ({ role: m.role, content: m.content }));
    const task = router.taskForChat(message);
    const source = String(req.headers['x-jarvis-source'] ?? (body as { source?: string }).source ?? 'chat').slice(0, 20);
    const lang = replyLanguage(message);
    // Eval harness: plan and report tools without running them (nothing on the PC changes, nothing is sent).
    const dryRun = req.headers['x-jarvis-dry-run'] === '1';
    const activeAgent = dryRun ? dryAgent : agent;
    req.log.info({ chars: message.length, task, screen: Boolean(image) }, 'chat request');

    const controller = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) controller.abort();
    });

    reply.hijack();
    reply.raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>),
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.flushHeaders(); // the browser sees the stream open (and shows "thinking") right away
    reply.raw.write(': open\n\n'); // SSE comment: pushes the headers through buffering proxies (Vite dev)
    const write = (chunk: string) => {
      if (!reply.raw.destroyed) reply.raw.write(chunk);
    };

    const speaking = hub.beginSpeaking();
    const t0 = performance.now();
    let firstTokenMs = 0; // latency log: request -> first word of the reply
    let firstSentenceMs = 0; // request -> first sentence complete (what the voice can start with)
    let text = '';
    // "sir" / the user's name: when one of the last 3 replies already used it, it is taken out of this one
    // (only where it addresses the user, at a sentence start or end). Names the user gave himself count too.
    const terms = addressTerms(body.persona?.userName ?? 'Akshay', namesSaidByUser(history.filter((t) => t.role === 'user').map((t) => t.content)));
    const address = new AddressFilter(terms, addressedRecently(history.filter((t) => t.role === 'assistant').map((t) => t.content), terms, 3));
    const clean = (line: string) => (address.active ? stripAddress(line, terms) : line); // fixed replies (memory, tasks, phone)
    let providerTag: string | null = null;
    let started = false;
    let intent: IntentResult = { intent: 'chat', by: 'default', why: 'not classified' };
    const logRoute = (e: Pick<RouterLogEntry, 'route' | 'provider' | 'model' | 'reason'> & Partial<RouterLogEntry>) =>
      routerLog?.add({
        source,
        intent: intent.intent,
        intentBy: `${intent.by}: ${intent.why}`,
        lang,
        devanagariPct: null,
        problems: [],
        rewritten: false,
        tools: [],
        firstMs: firstTokenMs || null,
        totalMs: Math.round(performance.now() - t0),
        user: message,
        reply: text,
        ...e,
      });
    /** A reply made by the agent (not a model): sent at once, saved, logged. */
    const sendFixed = (out: AgentReply, route: RouterLogEntry['route']) => {
      const line = clean(out.text);
      text = line;
      write(sse('start', { provider: 'agent', model: out.plannedBy, mock: false }));
      write(sse('delta', { text: line }));
      write(sse('route', { intent: intent.intent, intentBy: intent.by, route, provider: 'agent', model: out.plannedBy, tools: out.tools.map(({ tool, ok, code }) => ({ tool, ok, code })), pending: Boolean(out.pending), dryRun }));
      const savedReply = dryRun ? null : db.messages.add('assistant', line, 'agent');
      write(sse('done', { message: savedReply, stopReason: 'end' }));
      logRoute({ route, provider: 'agent', model: out.plannedBy, reason: out.pending ? 'risky step waits for approval' : 'agent tools', tools: out.tools.map(({ tool, ok, code, ms }) => ({ tool, ok, code, ms })) });
      req.log.info({ event: 'agent_reply', route, tools: out.tools.map((t) => `${t.tool}:${t.ok ? 'ok' : t.code}`).join(' '), ms: Math.round(performance.now() - t0) }, 'agent reply');
    };
    try {
      // Spoken memory commands ("yaad rakh ...", "bhool jao ...") are handled here, without the chat model.
      const memCmd = memory && !image ? parseMemoryCommand(message) : null;
      if (memory && memCmd) {
        const hi = memoryReplyIsHindi(message);
        const say = (line: { hi: string; en: string }) => (hi ? line.hi : line.en);
        let reply: string;
        try {
          if (!memory.configured()) reply = say(MEMORY_LINES.notConnected);
          else if (memCmd.kind === 'remember') {
            if (isSensitiveFact(memCmd.fact)) reply = say(MEMORY_LINES.sensitive);
            else {
              await memory.remember(memCmd.fact);
              reply = say(MEMORY_LINES.saved);
            }
          } else if (memCmd.kind === 'forget') {
            reply = (await memory.forget(memCmd.target)) > 0 ? say(MEMORY_LINES.forgot) : say(MEMORY_LINES.nothingToForget);
          } else if (memCmd.kind === 'forget_all') {
            await memory.forgetAll();
            reply = say(MEMORY_LINES.forgotAll);
          } else {
            const items = await memory.refresh();
            reply = items.length
              ? (hi ? 'मुझे याद है: ' : 'I remember: ') + items.slice(0, 5).map((m) => m.content).join(hi ? '। ' : '. ')
              : say(MEMORY_LINES.empty);
          }
        } catch (err) {
          req.log.warn({ event: 'memory_failed', code: err instanceof AiError ? err.code : 'SERVER', kind: memCmd.kind }, 'memory command failed');
          reply = say(MEMORY_LINES.failed);
        }
        write(sse('start', { provider: 'memory', model: 'supabase', mock: false }));
        write(sse('delta', { text: clean(reply) }));
        const savedReply = db.messages.add('assistant', clean(reply), 'memory');
        write(sse('done', { message: savedReply, stopReason: 'end' }));
        req.log.info({ event: 'memory_command', kind: memCmd.kind }, 'memory command');
        return;
      }
      // "phone se akshay ko instagram pa message bhej ki ...", "9917793216 ko call kr", "phone ka screenshot bhej":
      // done on the connected phone, not by the chat model (which cannot touch it). Calls and messages ask "haan?" first.
      const phoneReply = phone && !image ? await phone.handle(message) : null;
      if (phoneReply !== null) {
        log?.add('info', `Phone command: ${phoneReply.slice(0, 80)}`);
        write(sse('start', { provider: 'phone', model: 'adb', mock: false }));
        write(sse('delta', { text: clean(phoneReply) }));
        const savedReply = db.messages.add('assistant', clean(phoneReply), 'phone');
        write(sse('done', { message: savedReply, stopReason: 'end' }));
        req.log.info({ event: 'phone_command' }, 'phone command');
        return;
      }
      // Files / Browser / Coder / Library agents ("downloads mein kya hai", "github.com kholo", "pdf se baat karni hai",
      // "prime numbers ka code likh ke chalao") and their "haan / nahi": done by the agent, steps shown as an execution log.
      const workAgents = !image && !dryRun ? work?.() : null;
      const workOut = workAgents ? await workAgents.handle(message, { source: (['voice', 'chat', 'telegram', 'manual'].includes(source) ? source : 'chat') as 'voice' | 'chat', lang, signal: controller.signal }) : null;
      if (workOut) {
        const line = clean(workOut.text);
        text = line;
        intent = { intent: 'action', by: 'rules', why: `${workOut.agentId} agent` };
        write(sse('start', { provider: 'agents', model: workOut.agentId, mock: false }));
        write(sse('steps', { steps: workOut.steps }));
        write(sse('delta', { text: line }));
        write(sse('route', { intent: 'action', intentBy: 'rules', route: 'agent', provider: 'agents', model: workOut.agentId, tools: workOut.steps.filter((s) => s.type === 'action').map((s) => ({ tool: `${s.agent}: ${s.text.slice(0, 60)}`, ok: true, code: 'ok' })), pending: Boolean(workOut.pending), dryRun }));
        const savedReply = db.messages.add('assistant', line, 'agents');
        write(sse('done', { message: savedReply, stopReason: 'end' }));
        logRoute({ route: 'agent', provider: 'agents', model: workOut.agentId, reason: `${workOut.agentId} agent` });
        log?.add('info', `${workOut.agentId} agent: ${line.slice(0, 80)}`);
        return;
      }
      // "add task study at 7 pm": saved straight to the task list (works typed and spoken).
      const taskCmd = image ? null : parseTaskCommand(message);
      if (taskCmd) {
        const task = db.tasks.create({ title: taskCmd.title, status: 'pending', due: taskCmd.due?.toISOString() ?? null, priority: taskCmd.priority });
        const when = taskCmd.due ? ` ${describeDue(taskCmd.due)}` : '';
        const reply = memoryReplyIsHindi(message) ? `टास्क जोड़ दिया: ${task.title}${when}।` : `Task added: ${task.title}${when}.`;
        log?.add('info', `Task added: ${task.title}`);
        hub.broadcast({ type: 'tasks:changed' });
        write(sse('start', { provider: 'tasks', model: 'local', mock: false }));
        write(sse('delta', { text: clean(reply) }));
        const savedReply = db.messages.add('assistant', clean(reply), 'tasks');
        write(sse('done', { message: savedReply, stopReason: 'end' }));
        req.log.info({ event: 'task_command', hasDue: Boolean(taskCmd.due) }, 'task command');
        return;
      }
      // A risky step is waiting ("Rahul को ये भेजूँ: ...?"): "haan" / "nahi" / "telegram pe" answer it.
      if (activeAgent && !image && activeAgent.hasPending()) {
        const answered = await activeAgent.answer(message, yesNo(message));
        if (answered) {
          intent = { intent: 'message', by: 'rules', why: 'answer to a pending confirmation' };
          sendFixed(answered, 'confirm');
          return;
        }
      }
      // Everyday questions ("what can you do", "who are you", "can you open apps", hello, thanks) have built-in
      // answers (ai/faq.ts): instant, and they work with no internet and no AI provider.
      const faqStats = !image && !dryRun && system && faqNeedsSystem(message) ? await system().catch(() => null) : null;
      const faq = image || dryRun ? null : matchFaq(message, { now: new Date(), system: faqStats, userName: body.persona?.userName });
      if (faq) {
        intent = { intent: 'chat', by: 'rules', why: `built-in answer: ${faq.id}` };
        const line = clean(faq.text);
        text = line;
        firstTokenMs = Math.round(performance.now() - t0);
        const deva = (line.match(/\p{Script=Devanagari}/gu) ?? []).length;
        const letters = (line.match(/\p{L}/gu) ?? []).length;
        write(sse('start', { provider: 'faq', model: 'built-in', mock: false }));
        write(sse('delta', { text: line }));
        write(sse('route', { intent: 'chat', intentBy: 'rules', route: 'chat', provider: 'faq', model: 'built-in', reason: `built-in answer: ${faq.id}`, problems: [], rewritten: false, devanagariPct: letters ? Math.round((deva / letters) * 100) : 0, tools: [], dryRun }));
        const savedReply = db.messages.add('assistant', line, 'faq');
        write(sse('done', { message: savedReply, stopReason: 'end' }));
        logRoute({ route: 'chat', provider: 'faq', model: 'built-in', reason: `faq: ${faq.id}` });
        req.log.info({ event: 'chat_faq', id: faq.id, ms: firstTokenMs }, 'chat faq answer');
        return;
      }
      // What does the user want? Actions, messages and multi-step jobs are DONE by the agent (with tools);
      // talk and questions go to the one speaker model.
      intent = image ? { intent: 'chat', by: 'default', why: 'screen question' } : await tagWithLocalModel(message, classifyIntent(message), tagger);
      if (activeAgent && !image && (intent.intent === 'action' || intent.intent === 'message' || intent.intent === 'multi')) {
        // Never silent: a short acknowledgement when the work takes longer than ACK_AFTER_MS.
        const ackTimer = setTimeout(() => write(sse('ack', { text: LINES.ack[lang] })), ACK_AFTER_MS);
        let out: AgentReply;
        try {
          out = await activeAgent.handle({ message, history: history.slice(0, -1), lang, intent: intent.intent, signal: controller.signal });
        } finally {
          clearTimeout(ackTimer);
        }
        // Only the local tagger thought this was a job and the planner could not confirm it: let the speaker answer.
        if (out.planFailed && intent.by !== 'rules') out = { ...out, handoff: 'chat' };
        if (!out.handoff) {
          sendFixed(out, 'agent');
          return;
        }
        intent = { intent: out.handoff, by: intent.by, why: `agent handed back: ${out.handoff}` };
      }
      // Same stand-alone question as before (and nothing about "now", the PC, a job or a follow-up): replay the
      // earlier answer at once, no model call (ai/reply-cache.ts decides what is cacheable).
      const cacheKey =
        replyCache && !image && !dryRun && intent.intent === 'chat' && !looksImperative(message) && !mentionsDevice(message) && !asksAboutSystem(message) && !needsWebSearch(message)
          ? replyCache.keyFor(message, { lang, persona: body.persona, memory: memory?.configured() ? memory.snapshot() : undefined })
          : null;
      const cached = cacheKey ? replyCache!.get(cacheKey) : null;
      if (cached) {
        const line = clean(cached.text);
        text = line;
        const deva = (line.match(/\p{Script=Devanagari}/gu) ?? []).length;
        const letters = (line.match(/\p{L}/gu) ?? []).length;
        firstTokenMs = Math.round(performance.now() - t0);
        write(sse('start', { provider: 'cache', model: 'reply-cache', mock: false }));
        write(sse('delta', { text: line }));
        write(sse('route', { intent: intent.intent, intentBy: intent.by, route: 'chat', provider: 'cache', model: 'reply-cache', reason: `same question before (${cached.hits}x)`, problems: [], rewritten: false, devanagariPct: letters ? Math.round((deva / letters) * 100) : 0, tools: [], dryRun }));
        const savedReply = db.messages.add('assistant', line, 'cache');
        write(sse('done', { message: savedReply, stopReason: 'end' }));
        logRoute({ route: 'chat', provider: 'cache', model: 'reply-cache', reason: `cache hit (${cached.hits}x)` });
        req.log.info({ event: 'chat_cache_hit', hits: cached.hits, ms: firstTokenMs, chars: line.length }, 'chat cache hit');
        return;
      }
      let modelHistory = history;
      if (system && !image && asksAboutSystem(message)) {
        const stats = await system().catch(() => null);
        if (stats) modelHistory = [...history.slice(0, -1), { role: 'user', content: `${systemContext(stats)}\n\n${message}` }];
      }
      // Fresh-facts questions (news, prices, scores, weather): attach live web results, only when a Tavily key is set.
      if (search && !image && (needsWebSearch(message) || intent.intent === 'research')) {
        const researchAck = setTimeout(() => write(sse('ack', { text: LINES.research[lang] })), ACK_AFTER_MS);
        const web = await search(message, controller.signal).finally(() => clearTimeout(researchAck));
        if (web) modelHistory = [...history.slice(0, -1), { role: 'user', content: withWebContext(message, web) }];
        req.log.info({ event: 'web_search', used: Boolean(web), ms: Math.round(performance.now() - t0) }, 'web search');
      }
      // Post-check (ai/reply-check.ts): script, persona, false "done" claims, markdown; one rewrite when broken.
      const guard = new ReplyGuard({
        lang,
        userText: message,
        actionAsked: looksImperative(message) || mentionsDevice(message) || intent.intent === 'action' || intent.intent === 'message' || intent.intent === 'multi',
        terms,
        addressActive: address.active,
        emit: (out) => {
          text += out;
          if (!firstSentenceMs && SENTENCE_END.test(text)) firstSentenceMs = Math.round(performance.now() - t0);
          write(sse('delta', { text: out }));
        },
        rewrite: async (bad, problems, codes) => {
          // Wrong script: the speaker answers the question again, fresh (asked to "rewrite" Roman text it tends to
          // copy it). Other problems (persona, a false "done" claim): the same reply is rewritten.
          const fresh = codes.length === 1 && codes[0] === 'script_hi';
          const fixed = await (fresh
            ? router.complete(devanagariOnly(modelHistory.slice(-5)), {
                system: systemPrompt(new Date(), body.persona) + DEVANAGARI_RETRY,
                timeoutMs: 6000,
                signal: controller.signal,
                persona: body.persona,
              })
            : router.complete([{ role: 'user', content: `User ne kaha: "${message}"\nJarvis ka jawab: "${bad}"` }], {
                system: rewritePrompt(problems, lang),
                timeoutMs: 6000,
                signal: controller.signal,

              })).catch(() => ({ text: '', provider: 'offline' as const, model: 'none' }));
          if (fixed.provider === 'offline' || !fixed.text.trim()) return !bad.trim() ? OFFLINE_LINES.down[lang] : null;
          log?.add('info', `Reply rewrite (${problems.length} problem${problems.length === 1 ? '' : 's'}) by ${fixed.provider}: ${fixed.text.replace(/\s+/g, ' ').slice(0, 90)}`);
          return fixed.text.trim().replace(/^"|"$/g, '');
        },
      });
      let result: Awaited<ReturnType<TaskRouter['chat']>> | null = null;
      try {
        result = await router.chat(
        task,
        memory?.configured() ? withMemory(modelHistory, memory.snapshot()) : modelHistory,
        {
          signal: controller.signal,
          image,
          persona: body.persona,
          // The first provider that actually streams is announced in SSE start.
          onPick: (id, model) => {
            if (started) return;
            started = true;
            providerTag = id === 'mock' ? null : id;
            write(sse('start', { provider: id, model, mock: id === 'mock' }));
          },
          onText: (delta) => {
            if (!firstTokenMs) firstTokenMs = Math.round(performance.now() - t0);
            speaking.tick(delta.length);
            guard.push(delta);
          },
        },
      );
      } catch (err) {
        const isKillSwitch = err instanceof AiError && /kill switch/i.test(err.message);
        const isMissingKey = err instanceof AiError && err.code === 'MISSING_KEY';
        if (isAbortError(err) || image || isKillSwitch || isMissingKey || text.trim()) throw err;
        req.log.warn({ event: 'chat_cloud_offline', code: err instanceof AiError ? err.code : 'SERVER' }, 'cloud providers unreachable, falling back to offline mode');
      }
      if (!result || (result.provider === 'offline' && !text.trim())) {
        let localText = result?.provider === 'offline' ? cleanReply(result.text).trim() : '';
        let localModel = result?.model && result.model !== 'none' ? result.model : DEFAULT_OLLAMA_MODEL;
        if (!localText && tagger && !controller.signal.aborted) {
          try {
            const out = await (tagger as { chat: (turns: ChatTurn[], opts: { signal?: AbortSignal; persona?: { assistantName: string; userName: string } }) => Promise<{ text: string; model?: string }> }).chat(
              modelHistory,
              { signal: controller.signal, persona: body.persona },
            );
            localText = cleanReply(out.text ?? '').trim();
            if (out.model) localModel = out.model;
          } catch {
            localText = '';
          }
        }
        const finalLine = clean(localText ? `${OFFLINE_LINES.local[lang]} ${localText}` : OFFLINE_LINES.down[lang]);
        text = finalLine;
        providerTag = 'offline';
        if (!firstTokenMs) firstTokenMs = Math.round(performance.now() - t0);
        if (!started) {
          started = true;
          write(sse('start', { provider: 'offline', model: localText ? localModel : 'none', mock: false }));
        }
        speaking.tick(finalLine.length);
        write(sse('delta', { text: finalLine }));
        const deva = (finalLine.match(/\p{Script=Devanagari}/gu) ?? []).length;
        const letters = (finalLine.match(/\p{L}/gu) ?? []).length;
        const devanagariPct = letters ? Math.round((deva / letters) * 100) : 0;
        write(sse('route', { intent: intent.intent, intentBy: intent.by, route: intent.intent === 'research' ? 'research' : 'chat', provider: 'offline', model: localText ? localModel : 'none', reason: localText ? 'cloud failed -> local Ollama fallback' : 'cloud and local AI unreachable', problems: [], rewritten: false, devanagariPct, tools: [], dryRun }));
        const savedOffline = !dryRun ? db.messages.add('assistant', finalLine, 'offline') : null;
        write(sse('done', { message: savedOffline, stopReason: 'end' }));
        logRoute({
          route: intent.intent === 'research' ? 'research' : 'chat',
          provider: 'offline',
          model: localText ? localModel : 'none',
          reason: localText ? 'cloud failed -> local Ollama fallback' : 'cloud and local AI unreachable',
          devanagariPct,
        });
        return;
      }
      const checked = await guard.finish();
      if (!text.trim()) {
        const fallbackLine = clean(result.provider === 'offline' ? OFFLINE_LINES.local[lang] : OFFLINE_LINES.down[lang]);
        text = fallbackLine;
        providerTag = 'offline';
        if (!started) {
          started = true;
          write(sse('start', { provider: 'offline', model: result.model || 'none', mock: false }));
        }
        write(sse('delta', { text: fallbackLine }));
      }
      if (!started) {
        providerTag = result.provider === 'mock' ? null : result.provider;
        write(sse('start', { provider: result.provider, model: result.model, mock: result.provider === 'mock' }));
      }
      write(sse('route', { intent: intent.intent, intentBy: intent.by, route: intent.intent === 'research' ? 'research' : 'chat', provider: result.provider, model: result.model, reason: result.reason, problems: checked.check.codes, rewritten: checked.rewritten, devanagariPct: checked.check.devanagariPct, tools: [], dryRun }));
      const saved = text.trim() && !dryRun ? db.messages.add('assistant', text, providerTag) : null;
      // A clean answer from a real model: next time the same question is answered from the cache.
      if (cacheKey && text.trim() && checked.check.codes.length === 0 && result.provider !== 'mock' && result.provider !== 'offline') replyCache!.set(cacheKey, text, message);
      write(sse('done', { message: saved, stopReason: 'end' }));
      // One line per reply: which lane answered and how long the first word took (never the content).
      const totalMs = Math.round(performance.now() - t0);
      // Race steps as "gemini:failed@0>310 openrouter:won@310>1240" (provider:result@start>first word).
      const race = result.trace?.map((s) => `${s.id}:${s.result}@${s.startMs}${s.firstMs !== undefined ? `>${s.firstMs}` : ''}`).join(' ');
      req.log.info(
        { event: 'chat_timing', lane: result.lane, provider: result.provider, firstTokenMs, firstSentenceMs: firstSentenceMs || totalMs, totalMs, historyTurns: history.length - 1, race, chars: text.length, reason: result.reason, rewritten: checked.rewritten, problems: checked.check.codes.join(',') || undefined },
        'chat timing',
      );
      logRoute({
        route: intent.intent === 'research' ? 'research' : 'chat',
        provider: result.provider,
        model: result.model,
        reason: result.reason ?? result.lane,
        devanagariPct: checked.check.devanagariPct,
        problems: [...(checked.firstCheck && !checked.firstCheck.ok ? checked.firstCheck.codes.map((c) => `first:${c}`) : []), ...checked.check.codes],
        rewritten: checked.rewritten,
      });
    } catch (err) {
      if (isAbortError(err)) {
        if (text.trim()) db.messages.add('assistant', text, providerTag);
        req.log.info({ chars: text.length }, 'chat stream aborted by client');
      } else {
        const code = err instanceof AiError ? err.code : 'SERVER';
        req.log.warn({ event: 'chat_failed', code, task }, 'chat stream failed');
        log?.add('warn', `Chat reply failed (${code})`);
        if (text.trim()) db.messages.add('assistant', text, providerTag);
        write(sse('error', { message: describeAiError(err), code }));
      }
    } finally {
      speaking.end();
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });
}
