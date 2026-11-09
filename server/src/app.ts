import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import ws from '@fastify/websocket';
import Fastify from 'fastify';
import { STANDBY_AFTER_MS, TaskRouter } from './ai/router.js';
import { UsageStore } from './ai/usage.js';
import { usageRoutes } from './routes/usage.js';
import { routerCommand } from './telegram/routerCommands.js';
import { routerRoutes } from './routes/router.js';
import { KillSwitch } from './killswitch.js';
import { ApprovalQueue } from './approvals.js';
import { approvalRoutes } from './routes/approvals.js';
import { approvalCommand } from './telegram/approvalCommands.js';
import { StudioService } from './studio/service.js';
import { studioRoutes } from './routes/studio.js';
import type { TavilyProvider } from './ai/providers/tavily.js';
import type { SupabaseMemory } from './ai/providers/supabase.js';
import { OllamaFallback } from './ai/providers/ollama.js';
import { buildProviders, trackKeyUse, type ProviderMap } from './ai/registry.js';
import { SettingsStore } from './ai/settings.js';
import { KeyStore } from './lib/keystore.js';
import { geminiStartupCheck } from './ai/healthcheck.js';
import { Hub } from './hub.js';
import { EventLog } from './events.js';
import { ToolStore } from './tools.js';
import { toolRoutes } from './routes/tools.js';
import { createInboxProvider } from './inbox/index.js';
import { registerErrorHandling } from './lib/errors.js';
import { chatRoutes } from './routes/chat.js';
import { dataRoutes } from './routes/data.js';
import { fileRoutes } from './routes/files.js';
import { keyRoutes } from './routes/keys.js';
import { voiceRoutes } from './routes/voice.js';
import { sttLiveRoutes } from './routes/stt-live.js';
import { WhisperService } from './stt/whisper.js';
import { Agent } from './ai/agent.js';
import { RouterLog } from './ai/router-log.js';
import { ReplyCache } from './ai/reply-cache.js';
import { localOnly } from './lib/guard.js';
import { pcRoutes } from './routes/pc.js';
import { deviceRoutes } from './routes/devices.js';
import { PcController } from './pc/controller.js';
import { AdbManager } from './pc/adb.js';
import { InstagramHandles } from './pc/instagram.js';
import { PhoneAssistant } from './pc/phone-assistant.js';
import { TelegramRemote } from './telegram/remote.js';
import { ContactStore } from './pc/contacts.js';
import { createAsk } from './telegram/ask.js';
import { createTranscriber } from './telegram/voice.js';
import type { TelegramProvider } from './ai/providers/telegram.js';
import { Config, SERVER_ROOT } from './config.js';
import { openDb } from './db.js';
import { getSystemStats } from './system.js';
import { createWeatherService } from './weather.js';
import { ActivityLog, statusSummary } from './activity.js';
import { contactRoutes } from './routes/contacts.js';
import { activityRoutes, type ChatMirror } from './routes/activity.js';
import { maskNumbersIn } from './pc/contacts.js';
import { parseTaskCommand, describeDue } from './ai/task-intent.js';
import { parseNoteCommand } from './ai/note-intent.js';
import type { ActivitySink, TelegramStatus } from './telegram/remote.js';
import { TelegramAccess } from './telegram/access.js';
import { telegramAccessRoutes } from './routes/telegram-access.js';
import { AgentLog } from './agents/log.js';
import { AgentRunner } from './agents/runner.js';
import { agentRoutes } from './routes/agents.js';
import { agentLibraryRoutes } from './routes/agent-library.js';
import { AgentLibrary } from './agents/library.js';
import { LibraryRunner } from './agents/library-runner.js';
import { LibraryTests } from './agents/library-tests.js';
import { WorkAgents } from './agents/work-agents.js';
import { AgentHealth } from './agents/health.js';

export const VERSION = '1.0.0';
const SYSTEM_PUSH_MS = 2000;


export async function buildApp(config: Config, overrides: { provider?: never } = {}) {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Belt and braces: never let credentials or bodies reach the logs.
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]', 'req.body'],
      transport:
        config.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } } : undefined,
    },
    bodyLimit: 64 * 1024,
    trustProxy: false,
  });

  const db = openDb(config.dbFile);

  // AI stack: encrypted key vault -> provider adapters -> routing settings -> task router.
  // The env fallback comes from the validated config (not raw process.env), so a test or a
  // second app instance never picks up the developer's real key by accident.
  const keyStore = new KeyStore(path.join(config.dataDir, 'keys.json'), config.KEYS_SECRET ?? '', {
    GEMINI_API_KEY: config.GEMINI_API_KEY,
  });
  const providers: ProviderMap = trackKeyUse(buildProviders(config, (id) => keyStore.get(id)), keyStore);
  const settings = new SettingsStore(path.join(config.dataDir, 'settings.json'), (id) => providers[id as keyof ProviderMap]);
  const ollamaUrl = () => keyStore.ollamaUrl ?? config.OLLAMA_URL;
  const offline = config.NODE_ENV === 'test' ? undefined : new OllamaFallback(ollamaUrl, config.OLLAMA_MODEL);
  const killSwitch = new KillSwitch(config.NODE_ENV === 'test' ? null : path.join(config.dataDir, 'kill-switch.json'));
  const approvals = new ApprovalQueue(config.NODE_ENV === 'test' ? null : path.join(config.dataDir, 'approvals.json'));
  const usage = new UsageStore(config.NODE_ENV === 'test' ? null : path.join(config.dataDir, 'usage.json'));
  const router = new TaskRouter({
    speakerPriority: config.SPEAKER_PRIORITY,
    // The next speaker warms up quietly when the first one is silent for 1.5 s (tests keep the strict order).
    standbyAfterMs: config.NODE_ENV === 'test' ? undefined : STANDBY_AFTER_MS,
    killSwitch,
    modeFile: config.NODE_ENV === 'test' ? null : path.join(config.dataDir, 'router-mode.json'),
    usage,
    providers,
    settings: () => settings.get(),
    hasKey: (id) => keyStore.get(id) !== undefined,
    // Offline chat: a local Ollama model answers when Gemini cannot (never in tests).
    offline,
  });
  // "Mock" only until at least one provider has a key.
  const hub = new Hub(router.chain('chat').length === 0);
  // System log (dashboard): newest events are pushed to every open dashboard over /ws.
  const testing = config.NODE_ENV === 'test';
  const events = new EventLog(testing ? null : path.join(config.dataDir, 'events.json'));
  events.onEvent((event) => hub.broadcast({ type: 'log', data: event }));
  // Kill switch: stop everything in flight, log it, tell the owner.
  killSwitch.onChange((s) => {
    if (s.engaged) router.abortAll();
    events.add('warn', s.engaged ? `Kill switch ON (${s.reason})` : 'Kill switch OFF: Jarvis running again');
  });
  // New approvals ping the owner on Telegram; decisions are logged.
  approvals.setOnAdd((a) => {
    events.add('info', `Approval waiting: ${a.id} ${a.title}`);
    void Promise.resolve((providers.telegram as TelegramProvider).send(`📝 Approval chahiye ${a.id}: ${a.title}\n/approve ${a.id}  ya  /reject ${a.id}`)).catch(() => { });
  });
  // Spending-cap alerts (80% / 100%) go to the system log and to Telegram.
  usage.onAlert((message, level) => {
    events.add(level, message);
    void Promise.resolve((providers.telegram as TelegramProvider).send(message)).catch(() => { });
  });
  // Shared activity log (Telegram bot + dashboard + voice), shown live in the dashboard and by the bot's /status.
  const activity = new ActivityLog(testing ? null : config.dataDir);

  const ai = { keyStore, settings, providers, router, ollamaUrl, log: events, allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) };

  // Once listening, time a tiny Gemini call so slow keys/models show up in the console at once.
  if (config.NODE_ENV !== 'test') {
    app.addHook('onListen', async () => {
      const keys = Object.values(keyStore.status()).filter((k) => k.set).length;
      events.add('info', 'JARVIS server started');
      events.add(keys ? 'info' : 'warn', keys ? `API keys loaded (${keys})` : 'No API keys configured');
      void geminiStartupCheck(providers.gemini, keyStore.get('gemini') !== undefined, app.log);
      void (providers.supabase as SupabaseMemory).snapshot(); // load the saved memories now so the first chat already knows them
      router.prewarm(); // open the Gemini / OpenRouter connections now (free calls), not on the first question
      void offline?.warm(); // load the local model now so the first offline answer is fast
    });
  }

  const weather = createWeatherService(config, app.log);
  const inbox = createInboxProvider();

  // Production: serve the built frontend from ../dist (SPA fallback is in the 404 handler).
  const distDir = path.resolve(SERVER_ROOT, '..', 'dist');
  const serveSpa = config.NODE_ENV === 'production' && fs.existsSync(path.join(distDir, 'index.html'));
  registerErrorHandling(app, { spaFallback: serveSpa });

  await app.register(cors, {
    origin: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });
  await app.register(multipart, {
    limits: { fileSize: config.UPLOAD_MAX_MB * 1024 * 1024, files: 1, fields: 5, parts: 6 },
  });
  await app.register(ws, { options: { maxPayload: 65536 } });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    version: VERSION,
    uptimeSec: Math.round(process.uptime()),
    chat: { providers: Object.keys(providers), mock: router.chain('chat').length === 0 },
    wsClients: hub.clientCount,
    time: new Date().toISOString(),
  }));

  app.get('/api/system', async () => getSystemStats());
  app.get('/api/weather', async () => weather.get());

  app.get('/api/inbox', async () => {
    try {
      const messages = await inbox.list(10);
      return {
        provider: inbox.name,
        mock: inbox.mock,
        unreadCount: messages.filter((m) => m.unread).length,
        messages,
      };
    } catch (err) {
      app.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'inbox provider failed');
      return { provider: inbox.name, mock: inbox.mock, unreadCount: 0, messages: [], error: 'Inbox unavailable' };
    }
  });

  await app.register(dataRoutes, { db, log: events, activity, hub });
  await app.register(fileRoutes, { config });
  // Phone connection (adb over USB / Wi-Fi). One manager, shared by the dashboard (Devices option and chat) and the
  // Telegram bot, so all of them use the same active phone.
  const phone = new AdbManager({ dataDir: config.dataDir });
  // ONE contact book (data/contacts.json) for the dashboard, the bot and WhatsApp Desktop.
  const phoneContacts = ContactStore.inDir(config.dataDir);
  const oldInstagram = InstagramHandles.inDir(config.dataDir);
  // Instagram usernames come from the contact book; the old /insta list (data/instagram.json) is only a fallback
  // for a contact without one. /insta now saves into the contact book, so the dashboard sees it at once.
  const phoneInstagram = {
    get: (name: string) => {
      const c = phoneContacts.findOne(name);
      return c?.instagram ? { name: c.name, username: c.instagram } : oldInstagram.get(name);
    },
    set: (name: string, username: string) => {
      const c = phoneContacts.upsertInstagram(name, username);
      return c ? { name: c.name, username: c.instagram } : null;
    },
  };
  const phoneAssistant = new PhoneAssistant({
    phone,
    contacts: phoneContacts,
    instagram: phoneInstagram,
    // A picture from the phone goes to the owner's pinned Telegram chat (false when Telegram is not set up).
    sendPhoto: async (filePath) => {
      const telegram = providers.telegram as TelegramProvider;
      const chat = telegram.pinnedChat();
      if (!chat || !telegram.hasToken()) return false;
      await telegram.sendPhotoTo(chat, filePath);
      return true;
    },
  });
  const pcController = new PcController({ dataDir: config.dataDir, killSwitch, notify: (text) => (providers.telegram as TelegramProvider).send(text) });
  // The agent (ai/agent.ts): PC / device / message requests are done with tools, risky ones after approval.
  const agent = new Agent({
    plan: async (system, turns, signal) => {
      const out = await router.complete(turns, { system, signal, timeoutMs: 7000 });
      if (out.provider === 'offline' || !out.text.trim()) throw new Error('planner offline');
      return out.text;
    },
    pc: pcController,
    contacts: () => phoneContacts.list().map((c) => ({ name: c.name, aliases: c.aliases })),
    whatsappReady: () => pcController.whatsappReady(),
    telegramSelf: async (text) => {
      const telegram = providers.telegram as TelegramProvider;
      if (!telegram.hasToken() || !telegram.pinnedChat()) return false;
      await telegram.send(text);
      return true;
    },
    copyToClipboard: (text) => pcController.copyText(text),
    addTask: (title, due) => {
      db.tasks.create({ title, status: 'pending', due: due?.toISOString() ?? null, priority: 'medium' });
      hub.broadcast({ type: 'tasks:changed' });
    },
    approvals,
    killSwitch,
    log: (line) => events.add('info', line),
  });
  approvals.setOnDecision((a) => {
    events.add('info', `Approval ${a.id} ${a.status}: ${a.title}`);
    void agent.onApprovalDecided(a);
  });
  app.addHook('onClose', async () => pcController.close());
  if (!testing) {
    // Open the Arduino's port now (STATUS only), so the first "light on" does not wait for PowerShell + the board reset.
    app.addHook('onListen', async () => {
      void pcController.warmSerial().then((s) => s && app.log.info({ event: 'arduino_ready', status: s }, 'Arduino serial ready')).catch(() => { });
    });
  }
  const routerLog = new RouterLog(testing ? null : path.join(config.dataDir, 'router-log.jsonl'));
  /** Same stand-alone question again -> the earlier answer at once (data/reply-cache.json). */
  const replyCache = new ReplyCache(testing ? null : path.join(config.dataDir, 'reply-cache.json'));
  // Weekly review: which speaker answered, why, what the post-check found (this PC only; data/router-log.jsonl).
  app.get('/api/router/log', { preHandler: localOnly(config.CORS_ORIGIN.split(',').map((o) => o.trim())) }, async (req) => {
    const limit = Math.min(500, Math.max(1, Number((req.query as { limit?: string }).limit) || 100));
    return { items: routerLog.recent(limit) };
  });
  // Files / Browser / Coder / Library agents: created further down (they need the agent log and the library).
  let workAgents: WorkAgents | null = null;
  let libraryInfo: () => { found: boolean; root: string; apps: number; running: number } | null = () => null;
  await app.register(chatRoutes, {
    // Never in tests: they would touch this PC's files and browser (test/work-agents.test.ts uses fakes).
    work: testing ? undefined : () => workAgents,
    db,
    hub,
    router,
    log: events,
    system: getSystemStats,
    search: (q, signal) => (providers.tavily as TavilyProvider).searchContext(q, signal),
    memory: providers.supabase as SupabaseMemory,
    phone: phoneAssistant,
    // Never in tests: the agent would drive this real PC. Its own tests use a fake PC (test/agent.test.ts).
    agent: testing ? undefined : agent,
    tagger: offline ?? null,
    routerLog, replyCache,
  });
  await app.register(keyRoutes, ai);
  // Video Studio: uploads, projects and FFmpeg exports under data/studio (a temp folder in tests).
  const studio = new StudioService({ root: path.join(config.dataDir, 'studio'), killSwitch });
  killSwitch.onChange((s) => {
    if (s.engaged) studio.cancelRunning();
  });
  await app.register(studioRoutes, { studio, allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });
  await app.register(approvalRoutes, { queue: approvals, allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });
  await app.register(routerRoutes, { router, usage, killSwitch, localModel: async () => (offline ? offline.model() : null), allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });
  await app.register(usageRoutes, { usage, allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });
  // Local speech-to-text (faster-whisper sidecar, server/stt). Not started in tests or with STT_LOCAL=off.
  const whisper = testing || config.STT_LOCAL === 'off' ? undefined : new WhisperService({ root: SERVER_ROOT, port: config.WHISPER_PORT, model: config.WHISPER_MODEL, log: (m) => app.log.info(m) });
  if (whisper) {
    app.addHook('onListen', async () => whisper.start());
    app.addHook('onClose', async () => whisper.stop());
  }
  await app.register(voiceRoutes, {
    router,
    localStt: whisper,
    gpuBusy: () => studio.busy,
    contactNames: () => phoneContacts.list().map((c) => c.name),
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
  });
  await app.register(sttLiveRoutes, { getKey: () => keyStore.get('deepgram'), allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });
  await app.register(toolRoutes, {
    tools: new ToolStore(testing ? null : path.join(SERVER_ROOT, 'tools.json')),
    pc: pcController,
    log: events,
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
  });
  await app.register(pcRoutes, {
    controller: pcController,
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
  });
  // The dashboard's Devices option and phone actions (the manager itself is created above, next to the chat route).
  await app.register(deviceRoutes, {
    adb: phone,
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
    activity,
    contacts: phoneContacts,
  });
  await app.register(contactRoutes, { contacts: phoneContacts, activity, allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });

  // Bot state + chat mirror for the live stream (GET /api/activity/stream).
  const telegramProvider = providers.telegram as TelegramProvider;
  // Owner: TELEGRAM_ALLOWED_CHAT_ID (or the older TELEGRAM_OWNER_ID); without either, the chat pinned by /start.
  const ownerEnv = config.TELEGRAM_ALLOWED_CHAT_ID ?? config.TELEGRAM_OWNER_ID;
  const ownerId = ownerEnv ? Number(ownerEnv) : undefined;
  telegramProvider.setOwner(ownerId ?? null);
  // Agents: one log for Telegram, the dashboard and voice (data/agent-logs.jsonl), and the on/off switches.
  const agentLog = new AgentLog(testing ? null : config.dataDir);
  // Health: can each agent work right now? Light checks only (keys, internet, phone, COM port), never an AI call.
  const agentHealth = new AgentHealth({
    log: agentLog,
    aiKeys: () => router.chain('chat').map((c) => c.label),
    ollama: async () => (offline ? offline.model() : null),
    tavily: () => keyStore.get('tavily') !== undefined,
    contacts: () => phoneContacts.list().length,
    phone: async () => {
      const l = await phone.list();
      return { adb: l.adb, active: l.active };
    },
    telegram: () => telegramStatus(),
    memory: () => (providers.supabase as SupabaseMemory).configured(),
    tasks: () => (db.tasks.list(), true),
    dataDir: testing ? null : config.dataDir,
    arduinoPort: process.env.ARDUINO_PORT,
    library: () => libraryInfo(),
  });
  if (!testing) {
    app.addHook('onListen', async () => agentHealth.start());
    app.addHook('onClose', async () => agentHealth.stop());
  }
  await app.register(agentRoutes, { log: agentLog, health: agentHealth, allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()) });
  // Agent Library: the example agent apps in AGENT_LIBRARY_DIR (default D:\old\AGENTS), launched on demand.
  const agentLibrary = new AgentLibrary(process.env.AGENT_LIBRARY_DIR?.trim() || 'D:\\old\\AGENTS');
  const libraryRunner = new LibraryRunner({
    library: agentLibrary,
    envsDir: path.join(config.dataDir, 'agent-envs'),
    killSwitch,
    python: process.env.AGENT_PYTHON?.trim() || undefined,
    onEvent: (level, text) => events.add(level, text),
  });
  app.addHook('onClose', async () => libraryRunner.stopAll());
  const libraryTests = new LibraryTests({
    library: agentLibrary,
    runner: libraryRunner,
    file: testing ? null : path.join(config.dataDir, 'agent-library-tests.json'),
    python: process.env.AGENT_PYTHON?.trim() || undefined,
    onEvent: (level, text) => events.add(level, text),
  });
  app.addHook('onClose', async () => libraryTests.close());
  // A Smart test round cut by a restart continues by itself (already tested agents are skipped).
  if (!testing) app.addHook('onListen', async () => void (libraryTests.shouldResume() && libraryTests.start({ live: true })));
  libraryInfo = () => {
    const l = agentLibrary.list();
    return { found: l.found, root: l.root, apps: l.apps.length, running: libraryRunner.busyCount() };
  };
  workAgents = new WorkAgents({
    log: agentLog,
    pc: pcController,
    complete: async (system, user, signal) => (await router.complete([{ role: 'user', content: user }], { system, signal, timeoutMs: 45_000, maxTokens: 1600 })).text,
    library: agentLibrary,
    runner: libraryRunner,
    tests: libraryTests,
    extraRoots: (process.env.AGENT_FILE_ROOTS ?? '').split(';').map((s) => s.trim()).filter(Boolean),
    dataDir: testing ? null : config.dataDir,
    python: process.env.AGENT_PYTHON?.trim() || undefined,
    isEnabled: (id) => agentLog.state_(id).enabled,
    killed: () => killSwitch.isEngaged(),
  });
  app.addHook('onClose', async () => workAgents?.close());
  await app.register(agentLibraryRoutes, {
    work: testing ? undefined : workAgents,
    library: agentLibrary,
    runner: libraryRunner,
    tests: libraryTests,
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
    ollamaUrl: config.OLLAMA_URL,
    ollamaModel: config.OLLAMA_MODEL,
  });
  let pendingSummary: () => string | null = () => null;
  // Who else may use the bot, and for what (data/telegram-users.json).
  const telegramAccess = new TelegramAccess(testing ? null : path.join(config.dataDir, 'telegram-users.json'), () => ownerId ?? telegramProvider.pinnedChat());
  await app.register(telegramAccessRoutes, {
    access: telegramAccess,
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
    notify: (chatId, text) => telegramProvider.replyTo(chatId, text),
  });
  let telegramStatus: () => TelegramStatus = () => ({
    configured: telegramProvider.hasToken(),
    linked: Boolean(ownerId ?? telegramProvider.pinnedChat()),
    ownerLocked: Boolean(ownerId),
    connected: false,
    lastOkAt: null,
  });
  const telegramListeners = new Set<(s: TelegramStatus) => void>();
  const chatListeners = new Set<(m: ChatMirror[]) => void>();
  await app.register(activityRoutes, {
    activity,
    contacts: phoneContacts,
    telegram: () => telegramStatus(),
    onTelegram: (l) => (telegramListeners.add(l), () => telegramListeners.delete(l)),
    onChat: (l) => (chatListeners.add(l), () => chatListeners.delete(l)),
    access: telegramAccess,
    agents: agentLog,
    health: agentHealth as unknown as { latest: () => unknown; onChange: (l: (h: unknown) => void) => () => void },
    allowedOrigins: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
  });

  /** Each Telegram message = one activity entry; the message and Jarvis's reply also go to the dashboard chat. */
  const telegramActivity: ActivitySink = {
    start(text) {
      const entry = activity.add({ source: 'telegram', type: 'command', text, status: 'running' });
      const replies: string[] = [];
      let userText = text;
      let failed = false;
      return {
        setText: (t) => {
          userText = t;
          activity.update(entry.id, { text: t });
        },
        setType: (t) => void activity.update(entry.id, { type: t }),
        reply: (t) => {
          replies.push(t);
          if (/^\s*⚠️/.test(t)) failed = true;
          activity.update(entry.id, { result: t });
        },
        image: (file) => activity.attachImage(entry.id, file),
        finish: (status) => {
          activity.update(entry.id, { status: failed ? 'failed' : status });
          const shown = replies.filter((r) => !r.startsWith('🎤 Suna:')).join('\n').slice(0, 1500);
          const mirror: ChatMirror[] = [];
          const user = db.messages.add('user', maskNumbersIn(userText).slice(0, 4000), 'telegram');
          mirror.push({ role: 'user', content: user.content, provider: 'telegram', createdAt: user.createdAt, id: user.id });
          if (shown) {
            const a = db.messages.add('assistant', maskNumbersIn(shown), 'telegram');
            mirror.push({ role: 'assistant', content: a.content, provider: 'telegram', createdAt: a.createdAt, id: a.id });
          }
          for (const l of chatListeners) l(mirror);
        },
      };
    },
    // The newest entry is the /status message itself.
    summary: () => statusSummary(activity.recent(6).slice(1, 6)),
  };

  /** "task add karo ...", "note bana do ki ..." from Telegram: saved here (Tasks / Notes cards update live). */
  const telegramLocal = (raw: string) => {
    const text = raw.trim().replace(/^(?:ye|yeh|ek)\s+(?=task\b|टास्क)/i, '');
    const taskCmd = parseTaskCommand(text.replace(/^(task\s+add\s+kar(?:o|\s*do))\s+(?:ki|ke)\s+/i, '$1: '));
    if (taskCmd) {
      if (/^(?:ye|yeh|ek|kuch|koi|ki)$/i.test(taskCmd.title)) return { type: 'task' as const, reply: 'Kaunsa task? Aise likho: task add karo: doodh lana kal 7 baje' };
      const task = db.tasks.create({ title: taskCmd.title, status: 'pending', due: taskCmd.due?.toISOString() ?? null, priority: taskCmd.priority });
      events.add('info', `Task added from Telegram: ${task.title}`);
      hub.broadcast({ type: 'tasks:changed' });
      return { type: 'task' as const, reply: `✅ Task add ho gaya: ${task.title}${taskCmd.due ? ` (${describeDue(taskCmd.due)})` : ''}. Dashboard ke Tasks me dikh raha hai.` };
    }
    const noteCmd = parseNoteCommand(text);
    if (noteCmd) {
      if (!noteCmd.text) return { type: 'task' as const, reply: 'Note me kya likhna hai? Aise likho: note bana do ki kal 5 baje meeting' };
      const note = db.notes.create(noteCmd.title, noteCmd.text);
      events.add('info', `Note saved from Telegram: ${note.title || 'Untitled'}`);
      hub.broadcast({ type: 'notes:changed' });
      return { type: 'task' as const, reply: `📝 Note save ho gaya: ${note.title || noteCmd.title}` };
    }
    return null;
  };

  // Phone -> PC: the owner's pinned Telegram chat can send commands (never in tests; TELEGRAM_REMOTE=off disables it).
  if (config.NODE_ENV !== 'test' && config.TELEGRAM_REMOTE === 'on') {
    const remote = new TelegramRemote({
      telegram: providers.telegram as TelegramProvider,
      ownerId,
      book: phoneContacts,
      activity: telegramActivity,
      local: telegramLocal,
      access: telegramAccess,
      agents: {
        log: agentLog,
        health: agentHealth,
        runner: new AgentRunner({
          log: agentLog,
          pc: pcController,
          local: telegramLocal,
          memory: providers.supabase as SupabaseMemory,
          pendingText: () => pendingSummary(),
          work: workAgents ?? undefined,
        }),
      },
      killSwitch,
      approvalCtl: (cmd, arg) => approvalCommand(approvals, cmd, arg),
      routerCtl: (cmd, arg) => routerCommand({ router, usage, killSwitch, approvals, localModel: async () => (offline ? offline.model() : null) }, cmd, arg),
      pc: pcController,
      phone,
      contacts: phoneContacts,
      instagram: phoneInstagram,
      // Voice notes: Deepgram hears them (a missing key is reported in the chat), the chat model romanises Hindi.
      transcribe: createTranscriber({
        stt: (audio, mime) => providers.deepgram.stt('voice_stt', audio, mime),
        chat: (turns) => router.chat('chat', turns, {}),
      }),
      // Plain Telegram text: a Files / Browser / Coder / Library job (or its "haan") first, else the chat.
      ask: ((plain: (text: string) => Promise<string>) => async (text: string) => {
        const work = workAgents && !testing ? await workAgents.handle(text, { source: 'telegram' }) : null;
        return work ? work.text : plain(text);
      })(
        createAsk({
          verify: (q, a) => router.verify(q, a),
          chat: (turns, message) => router.chat(router.taskForChat(message), turns, {}),
          memories: () => ((providers.supabase as SupabaseMemory).configured() ? (providers.supabase as SupabaseMemory).snapshot() : []),
          search: (q) => (providers.tavily as TavilyProvider).searchContext(q),
        }),
      ),
      log: app.log,
    });
    telegramStatus = () => remote.status();
    pendingSummary = () => remote.pendingSummary();
    remote.onStatus((st) => telegramListeners.forEach((l) => l(st)));
    if (!ownerId) app.log.warn('TELEGRAM_ALLOWED_CHAT_ID is not set: the owner is the first chat that pressed START (data/telegram.json). Set it in server/.env to fix the owner to your account.');
    app.addHook('onListen', async () => remote.start());
    app.addHook('onClose', async () => remote.stop());
  }
  const allowedOrigins = new Set(config.CORS_ORIGIN.split(',').map((o) => o.trim()));
  app.get('/ws', { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    const sameHost = origin && req.headers.host && new URL(origin).host === req.headers.host;
    if (origin && !allowedOrigins.has(origin) && !sameHost) {
      socket.close(1008, 'origin not allowed');
      return;
    }
    hub.add(socket);
    // Clients only listen; anything they send is ignored.
    socket.on('message', () => { });
  });

  // Push system stats while anyone is listening.
  let pushing = false;
  const pushTimer = setInterval(async () => {
    if (hub.clientCount === 0 || pushing) return;
    pushing = true;
    try {
      hub.broadcast({ type: 'system', data: await getSystemStats() });
    } catch (err) {
      app.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'system stats failed');
    } finally {
      pushing = false;
    }
  }, SYSTEM_PUSH_MS);

  if (serveSpa) {
    await app.register(fastifyStatic, { root: distDir, wildcard: false });
  }

  app.addHook('onClose', async () => {
    clearInterval(pushTimer);
    hub.close();
    db.close();
  });

  return app;
}
