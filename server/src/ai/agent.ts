/**
 * Jarvis's agent (Stage 3): PC / device / message / multi-step requests are DONE, not just talked about.
 *
 *  1. Plan: simple commands are parsed by rules (no model, ~0 ms); everything else is planned by the ONE
 *     speaker model as a small JSON plan (persona.ts plannerPrompt), validated against the tool list below.
 *  2. Act: each step runs with a timeout and (for safe, repeatable tools) one retry.
 *  3. Speak: the reply is built from the REAL tool results ("लाइट चालू कर दी।" only when the Arduino said OK;
 *     a failure says what failed). A tool that did not run is never reported as done.
 *  4. Risky steps (a message to someone, shutdown, restart) never run directly: they become an approval
 *     (dashboard / Telegram /approve) and a spoken draft; they run only after the user's "haan".
 * The kill switch (/stop) is respected by the PC controller and checked here before anything starts.
 */
import { z } from 'zod';
import { ApprovalQueue, type Approval } from '../approvals.js';
import type { PcAction, PcResult } from '../pc/controller.js';
import { LINES, plannerPrompt } from './persona.js';
import type { Intent } from './intent.js';
import type { ChatTurn } from './types.js';

type Lang = 'hi' | 'en';

const Step = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('device'), args: z.object({ target: z.enum(['light', 'fan', 'all']), state: z.enum(['on', 'off']) }) }),
  z.object({ tool: z.literal('open_app'), args: z.object({ name: z.string().trim().min(1).max(60) }) }),
  z.object({ tool: z.literal('close_app'), args: z.object({ name: z.string().trim().min(1).max(60) }) }),
  z.object({ tool: z.literal('open_url'), args: z.object({ url: z.string().trim().url().max(500) }) }),
  z.object({ tool: z.literal('volume'), args: z.object({ direction: z.enum(['up', 'down', 'mute']).optional(), level: z.number().min(0).max(100).optional() }) }),
  z.object({ tool: z.literal('media'), args: z.object({ command: z.enum(['play_pause', 'next', 'prev']) }) }),
  z.object({ tool: z.literal('play'), args: z.object({ where: z.enum(['youtube', 'spotify']).default('youtube'), query: z.string().trim().min(1).max(120) }) }),
  z.object({ tool: z.literal('lock'), args: z.object({}).passthrough().default({}) }),
  z.object({ tool: z.literal('screenshot'), args: z.object({}).passthrough().default({}) }),
  z.object({ tool: z.literal('minimize_all'), args: z.object({}).passthrough().default({}) }),
  z.object({ tool: z.literal('brightness'), args: z.object({ direction: z.enum(['up', 'down']).optional(), level: z.number().min(0).max(100).optional() }) }),
  z.object({ tool: z.literal('shutdown'), args: z.object({}).passthrough().default({}) }),
  z.object({ tool: z.literal('restart'), args: z.object({}).passthrough().default({}) }),
  z.object({ tool: z.literal('reminder'), args: z.object({ title: z.string().trim().min(1).max(120), when: z.string().nullable().optional() }) }),
  z.object({ tool: z.literal('send_message'), args: z.object({ channel: z.enum(['whatsapp', 'telegram_self']).default('whatsapp'), to: z.string().trim().max(60).default(''), text: z.string().trim().min(1).max(1000) }) }),
  z.object({ tool: z.literal('web_search'), args: z.object({ query: z.string().trim().min(1).max(200) }) }),
]);
export type AgentStep = z.infer<typeof Step>;
const Plan = z.object({
  intent: z.enum(['chat', 'action', 'message', 'research', 'multi']).catch('action'),
  steps: z.array(z.unknown()).max(6).default([]),
  // The planner only names WHAT is missing; Jarvis speaks a fixed line for it (no free text from the model).
  ask: z
    .object({ type: z.enum(['who', 'what', 'which_app', 'unknown_contact', 'unclear']).catch('unclear'), name: z.string().max(40).nullable().optional() })
    .nullable()
    .optional()
    .catch(null),
});

const RISKY = new Set(['send_message', 'shutdown', 'restart']);
const RETRYABLE = new Set(['device', 'volume', 'media', 'brightness', 'lock', 'screenshot', 'minimize_all', 'open_app', 'close_app']);

export type ToolRun = { tool: string; ok: boolean; code: string; ms: number; retried: boolean };
export type AgentReply = {
  /** The spoken / shown reply. Empty with handoff set: the chat path should answer instead. */
  text: string;
  tools: ToolRun[];
  /** 'chat' / 'research': not an agent job after all (the plan said so). */
  handoff?: 'chat' | 'research';
  /** A risky step is waiting for the user's "haan". */
  pending?: boolean;
  /** The planner did not answer in time / at all. */
  planFailed?: boolean;
  plannedBy: 'rules' | 'speaker' | 'none';
};

export type ContactRef = { name: string; aliases: string[] };

export interface AgentDeps {
  /** One non-streamed completion by the speaker model with the given system prompt (router.complete). */
  plan: (system: string, turns: ChatTurn[], signal?: AbortSignal) => Promise<string>;
  pc: { execute(a: PcAction): Promise<PcResult> };
  contacts: () => ContactRef[];
  whatsappReady: () => Promise<boolean>;
  /** Sends a text to the owner's own Telegram chat; false when the bot is not linked. */
  telegramSelf: (text: string) => Promise<boolean>;
  copyToClipboard: (text: string) => Promise<boolean>;
  addTask: (title: string, due: Date | null) => void;
  approvals: ApprovalQueue;
  killSwitch?: { isEngaged(): boolean };
  log?: (line: string) => void;
  toolTimeoutMs?: number;
  planTimeoutMs?: number;
  now?: () => Date;
}

type Pending =
  | { kind: 'approval'; approvalId: string; step: AgentStep; lang: Lang; at: number }
  | { kind: 'no_whatsapp'; to: string; text: string; lang: Lang; at: number }
  | { kind: 'confirm_step'; step: AgentStep; lang: Lang; at: number }
  | { kind: 'device_choice'; target: 'light' | 'fan' | 'all'; lang: Lang; at: number };

const PENDING_MS = 5 * 60_000;

// ------------------------------------------------------------------------------------------------------------
// Rules-only plans for the common one-liners (no model call: a device command answers in well under 3 s)
// ------------------------------------------------------------------------------------------------------------

const has = (t: string, re: RegExp) => re.test(t);
/** "on": on, chalu, chalao, chala do, jalao, start, "turn / switch on", चालू, चला, जला, ऑन. */
const ON_RE = /\b(on|chalu|chaalu|chalao|chala|chaala|chala do|jala|jalao|jala do|start|shuru|kholo)\b|चालू|चला|जला|ऑन|शुरू/;
/** "off": off, band, bandh, bujhao, stop, "turn / switch off", बंद, बुझा, ऑफ. */
const OFF_RE = /\b(off|band|bandh|bujha|bujhao|stop|hatao)\b|बंद|बुझा|ऑफ/;
const LIGHT_RE = /\b(light|lights|lite|bulb|lamp|batti|led|tubelight)\b|लाइट|बत्ती|बल्ब/;
const FAN_RE = /\b(fan|fans|pankha|pankhe)\b|पंखा|पंखे|फैन/;

/**
 * Just a device, no on / off ("Fan.", "light", "पंखा"): the agent asks instead of guessing (and never says
 * "I cannot control it"). Returns the device, or null when the message says more than that.
 */
export function bareDevice(message: string): 'light' | 'fan' | 'all' | null {
  const t = ` ${message.toLowerCase().replace(/[,.!?।]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const light = LIGHT_RE.test(t);
  const fan = FAN_RE.test(t);
  if (!light && !fan) return null;
  if (ON_RE.test(t) || OFF_RE.test(t)) return null;
  const rest = t
    .replace(LIGHT_RE, ' ')
    .replace(FAN_RE, ' ')
    .replace(/\b(jarvis|the|a|ka|ki|ke|ko|wala|wali|please|bhai|yaar|sab|all|aur|and|karo|kar|do|de)\b|जार्विस|को|का|की/g, ' ')
    .trim();
  if (rest.split(/\s+/).filter(Boolean).length > 1) return null;
  return light && fan ? 'all' : light ? 'light' : 'fan';
}
export function quickPlan(message: string): AgentStep[] | null {
  const t = ` ${message.toLowerCase().replace(/[,.!?।]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (/\s(aur|and|phir|then)\s/.test(t)) return null; // multi-step: the planner orders it
  const on = has(t, ON_RE);
  const off = has(t, OFF_RE);
  const light = has(t, /\b(light|lights|lite|bulb|lamp|batti|led|tubelight)\b|लाइट|बत्ती|बल्ब/);
  const fan = has(t, /\b(fan|pankha|pankhe)\b|पंखा|पंखे|फैन/);
  const all = has(t, /\b(sab|sabhi|all|everything)\b|सब/);
  if ((light || fan) && on !== off) {
    const target = light && fan ? 'all' : all ? 'all' : light ? 'light' : 'fan';
    return [{ tool: 'device', args: { target, state: on ? 'on' : 'off' } }];
  }
  if (has(t, /\b(volume|awaaz|awaz|aawaz|sound)\b|वॉल्यूम|आवाज़|आवाज/)) {
    if (has(t, /\b(mute|band|bandh|off)\b|बंद/)) return [{ tool: 'volume', args: { direction: 'mute' } }];
    const level = /\b(\d{1,3})\s*(%|percent|pe|par)?\b/.exec(t);
    if (level && Number(level[1]) <= 100) return [{ tool: 'volume', args: { level: Number(level[1]) } }];
    if (has(t, /\b(kam|low|lower|down|dheere|dheema|ghatao|kam karo)\b|कम|धीमी/)) return [{ tool: 'volume', args: { direction: 'down' } }];
    if (has(t, /\b(badhao|zyada|jyada|tez|high|up|louder|increase)\b|बढ़ा|ज़्यादा|तेज़/)) return [{ tool: 'volume', args: { direction: 'up' } }];
  }
  if (has(t, /\b(lock)\b|लॉक/) && has(t, /\b(pc|computer|laptop|screen|system|karo|kar do|my)\b|कर दो|करो/)) return [{ tool: 'lock', args: {} }];
  if (has(t, /\b(screenshot|screen ?shot)\b|स्क्रीनशॉट/)) return [{ tool: 'screenshot', args: {} }];
  return null;
}

// ------------------------------------------------------------------------------------------------------------
// Spoken lines built from real results
// ------------------------------------------------------------------------------------------------------------

const DEVICE_NAME: Record<string, { hi: string; en: string; fem: boolean }> = {
  light: { hi: 'लाइट', en: 'the light', fem: true },
  fan: { hi: 'पंखा', en: 'the fan', fem: false },
  all: { hi: 'लाइट और पंखा', en: 'the light and the fan', fem: false },
};

const FAIL_REASON: Record<string, { hi: string; en: string }> = {
  stopped: { hi: 'Jarvis अभी रुका हुआ है, /resume बोलिए', en: 'Jarvis is stopped, say /resume' },
  no_device: { hi: 'Arduino नहीं मिला, USB देख लीजिए', en: 'the Arduino was not found, check the USB cable' },
  no_reply: { hi: 'Arduino से OK जवाब नहीं आया', en: 'the Arduino did not reply with OK' },
  not_found: { hi: 'वो app नहीं मिला', en: 'that app was not found' },
  not_installed: { hi: 'वो app इस PC पर नहीं है', en: 'that app is not installed' },
  unsupported: { hi: 'ये इस PC पर नहीं हो सकता', en: 'that is not supported on this PC' },
  locked: { hi: 'PC लॉक है', en: 'the PC is locked' },
  focus_failed: { hi: 'WhatsApp सामने नहीं आ पाया', en: 'WhatsApp could not be brought to the front' },
  no_contact: { hi: 'उस नाम का contact नहीं मिला', en: 'that contact is not saved' },
  timeout: { hi: 'जवाब नहीं आया, समय खत्म', en: 'it did not answer in time' },
  invalid: { hi: 'बात साफ़ नहीं थी', en: 'the request was not clear' },
};
const reasonFor = (code: string, lang: Lang) => (FAIL_REASON[code] ?? { hi: 'कुछ गड़बड़ हो गई', en: 'something went wrong' })[lang];

function successLine(step: AgentStep, res: PcResult | null, lang: Lang): string {
  const hi = lang === 'hi';
  switch (step.tool) {
    case 'device': {
      const d = DEVICE_NAME[step.args.target]!;
      if (hi) return `${d.hi} ${step.args.state === 'on' ? 'चालू' : 'बंद'} कर ${d.fem ? 'दी' : 'दिया'}।`;
      return `Turned ${d.en} ${step.args.state}.`;
    }
    case 'open_app':
      return hi ? `${cap(res?.label ?? step.args.name)} खोल दिया।` : `Opened ${cap(res?.label ?? step.args.name)}.`;
    case 'close_app':
      return hi ? `${res?.label ?? step.args.name} बंद कर दिया।` : `Closed ${res?.label ?? step.args.name}.`;
    case 'open_url':
      return hi ? `${res?.label ?? 'लिंक'} खोल दिया।` : `Opened ${res?.label ?? 'the link'}.`;
    case 'volume':
      if (step.args.direction === 'mute') return hi ? 'आवाज़ बंद कर दी।' : 'Muted.';
      if (step.args.level !== undefined) return hi ? `आवाज़ ${step.args.level} पर कर दी।` : `Volume set to ${step.args.level}.`;
      return hi ? (step.args.direction === 'down' ? 'आवाज़ कम कर दी।' : 'आवाज़ बढ़ा दी।') : `Volume ${step.args.direction === 'down' ? 'down' : 'up'}.`;
    case 'media':
      return hi ? 'हो गया।' : 'Done.';
    case 'play':
      return hi ? `${step.args.where === 'spotify' ? 'Spotify' : 'YouTube'} पर ${step.args.query} चला दिया।` : `Playing ${step.args.query} on ${step.args.where === 'spotify' ? 'Spotify' : 'YouTube'}.`;
    case 'lock':
      return hi ? 'PC लॉक कर दिया।' : 'Locked the PC.';
    case 'screenshot':
      return hi ? 'स्क्रीनशॉट ले लिया।' : 'Took a screenshot.';
    case 'minimize_all':
      return hi ? 'सारी windows छोटी कर दीं।' : 'Minimized all windows.';
    case 'brightness':
      return hi ? 'ब्राइटनेस बदल दी।' : 'Brightness changed.';
    case 'shutdown':
      return hi ? 'PC बंद हो रहा है।' : 'Shutting down.';
    case 'restart':
      return hi ? 'PC restart हो रहा है।' : 'Restarting.';
    case 'reminder':
      return hi ? `रिमाइंडर लगा दिया: ${step.args.title}।` : `Reminder set: ${step.args.title}.`;
    case 'send_message':
      return hi ? `${step.args.to || 'आपको'} भेज दिया।` : `Sent to ${step.args.to || 'you'}.`;
    default:
      return hi ? 'हो गया।' : 'Done.';
  }
}

function failLine(step: AgentStep, code: string, lang: Lang): string {
  const what: Record<string, { hi: string; en: string }> = {
    device: { hi: `${DEVICE_NAME[(step.args as { target?: string }).target ?? 'light']?.hi ?? 'डिवाइस'} नहीं बदल पाया`, en: 'Could not switch it' },
    open_app: { hi: 'app नहीं खुल पाया', en: 'Could not open the app' },
    close_app: { hi: 'app बंद नहीं हो पाया', en: 'Could not close the app' },
    volume: { hi: 'आवाज़ नहीं बदल पाया', en: 'Could not change the volume' },
    play: { hi: 'गाना नहीं चला पाया', en: 'Could not play it' },
    send_message: { hi: 'मैसेज नहीं भेज पाया', en: 'Could not send the message' },
    lock: { hi: 'PC लॉक नहीं हो पाया', en: 'Could not lock the PC' },
  };
  const head = (what[step.tool] ?? { hi: 'ये काम नहीं हो पाया', en: 'That did not work' })[lang];
  return lang === 'hi' ? `${head}, क्योंकि ${reasonFor(code, lang)}।` : `${head}: ${reasonFor(code, lang)}.`;
}

function toPcAction(step: AgentStep): PcAction | null {
  switch (step.tool) {
    case 'device':
      return { action: 'device', target: step.args.target, state: step.args.state };
    case 'open_app':
      return { action: 'open_app', name: step.args.name };
    case 'close_app':
      return { action: 'close_app', name: step.args.name };
    case 'open_url':
      return { action: 'open_url', url: step.args.url };
    case 'volume':
      return step.args.level !== undefined ? { action: 'volume', direction: 'up', level: step.args.level } : { action: 'volume', direction: step.args.direction ?? 'up' };
    case 'media':
      return { action: 'media', command: step.args.command };
    case 'play':
      return step.args.where === 'spotify' ? { action: 'spotify_play', query: step.args.query } : { action: 'youtube_play', query: step.args.query };
    case 'lock':
      return { action: 'lock' };
    case 'screenshot':
      return { action: 'screenshot' };
    case 'minimize_all':
      return { action: 'minimize_all' };
    case 'brightness':
      return step.args.level !== undefined ? { action: 'brightness', level: step.args.level } : { action: 'brightness', direction: step.args.direction ?? 'up' };
    case 'shutdown':
      return { action: 'shutdown', confirm: true };
    case 'restart':
      return { action: 'restart', confirm: true };
    default:
      return null;
  }
}

/** The fixed spoken question for what the planner says is missing (never model-written text). */
export function askLine(type: 'who' | 'what' | 'which_app' | 'unknown_contact' | 'unclear', name: string, lang: Lang): string {
  const clean = name.replace(/[^\p{L}\p{M}\p{N} .'-]/gu, '').trim().slice(0, 30);
  switch (type) {
    case 'who':
      return LINES.askWho[lang];
    case 'what':
      return LINES.askWhat[lang];
    case 'which_app':
      return LINES.askApp[lang];
    case 'unknown_contact':
      if (!clean) return LINES.askWho[lang];
      return lang === 'hi' ? `${clean} का नंबर सेव नहीं है। पहले डैशबोर्ड के कॉन्टैक्ट्स में जोड़ दीजिए।` : `${clean} is not in your contacts. Please add them on the dashboard first.`;
    default:
      return LINES.unclear[lang];
  }
}

/** First {...} block of a model reply, parsed; null when there is none. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

const lower = (s: string) => s.toLowerCase().trim();
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
/** The app the planner picked was really said by the user ("chrome kholo"), not guessed ("crow kholo" -> chrome). */
const saidApp = (message: string, name: string) => {
  const m = ` ${message.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const n = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return Boolean(n) && (m.includes(` ${n} `) || n.split(' ').every((w) => w.length > 2 && m.includes(` ${w} `)));
};

export class Agent {
  private pending: Pending | null = null;

  constructor(private readonly deps: AgentDeps) {}

  /**
   * A copy that plans and reports exactly like the real agent but touches nothing: PC actions answer
   * "ok" without running, nothing is sent or copied, approvals go to a throw-away queue (eval harness).
   */
  dryRun(): Agent {
    const calls: PcAction[] = [];
    return new Agent({
      ...this.deps,
      pc: { execute: async (a) => (calls.push(a), { ok: true, code: 'ok', message: 'dry run', label: 'name' in a ? cap(String(a.name)) : undefined }) },
      telegramSelf: async () => true,
      copyToClipboard: async () => true,
      addTask: () => {},
      approvals: new ApprovalQueue(null),
    });
  }

  /** Is a risky step (or the no-WhatsApp choice) waiting for the user's answer? */
  hasPending(): boolean {
    if (this.pending && Date.now() - this.pending.at > PENDING_MS) this.pending = null;
    return this.pending !== null;
  }

  private resolveContact(spoken: string): ContactRef | null {
    const s = lower(spoken).replace(/\s+(ko|se|ji|जी|को)$/u, '');
    if (!s) return null;
    const list = this.deps.contacts();
    return (
      list.find((c) => lower(c.name) === s || c.aliases.some((a) => lower(a) === s)) ??
      list.find((c) => lower(c.name).split(/\s+/)[0] === s.split(/\s+/)[0] && s.length >= 3) ??
      null
    );
  }

  private async withTimeout<T>(work: Promise<T>, ms: number): Promise<T | 'timeout'> {
    let timer: NodeJS.Timeout | undefined;
    const t = new Promise<'timeout'>((r) => (timer = setTimeout(() => r('timeout'), ms)));
    try {
      return await Promise.race([work, t]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Runs one PC step with a timeout and, when safe, one retry. */
  private async runPc(step: AgentStep): Promise<{ res: PcResult; run: ToolRun }> {
    const action = toPcAction(step);
    const t0 = Date.now();
    if (!action) return { res: { ok: false, code: 'invalid', message: 'unknown tool' }, run: { tool: step.tool, ok: false, code: 'invalid', ms: 0, retried: false } };
    const once = async (): Promise<PcResult> => {
      // A device command may have to open the Arduino's port first (once): give it longer.
      const limit = (this.deps.toolTimeoutMs ?? 8000) * (step.tool === 'device' ? 1.75 : 1);
      const out = await this.withTimeout(this.deps.pc.execute(action), limit).catch((e: unknown) => ({ ok: false, code: 'failed', message: e instanceof Error ? e.message : 'failed' }) as PcResult);
      return out === 'timeout' ? { ok: false, code: 'timeout', message: 'timed out' } : out;
    };
    let res = await once();
    let retried = false;
    if (!res.ok && RETRYABLE.has(step.tool) && (res.code === 'failed' || res.code === 'timeout')) {
      retried = true;
      res = await once();
    }
    return { res, run: { tool: step.tool, ok: res.ok, code: res.code, ms: Date.now() - t0, retried } };
  }

  private async planSteps(message: string, history: ChatTurn[], lang: Lang, signal?: AbortSignal): Promise<{ steps: AgentStep[]; ask: string | null; intent: Intent | null }> {
    const ready = await this.deps.whatsappReady().catch(() => false);
    const system = plannerPrompt(this.deps.now?.() ?? new Date(), this.deps.contacts().map((c) => c.name), ready);
    const turns: ChatTurn[] = [...history.slice(-4), { role: 'user', content: message }];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.deps.planTimeoutMs ?? 7000);
    let raw = '';
    try {
      raw = await this.deps.plan(system, turns, signal ? AbortSignal.any([signal, ac.signal]) : ac.signal);
    } finally {
      clearTimeout(timer);
    }
    const parsed = Plan.safeParse(extractJson(raw));
    if (!parsed.success) {
      this.deps.log?.(`agent plan unreadable (${raw.length} chars): ${raw.replace(/\s+/g, ' ').slice(0, 160)}`);
      return { steps: [], ask: null, intent: null };
    }
    const steps = parsed.data.steps.map((s) => Step.safeParse(s)).filter((r) => r.success).map((r) => r.data as AgentStep);
    return { steps, ask: parsed.data.ask ? askLine(parsed.data.ask.type, parsed.data.ask.name ?? '', lang) : null, intent: parsed.data.intent };
  }

  /** A new request classified as action / message / multi. */
  async handle({ message, history, lang, signal }: { message: string; history: ChatTurn[]; lang: Lang; intent: Intent; signal?: AbortSignal }): Promise<AgentReply> {
    if (this.deps.killSwitch?.isEngaged()) return { text: reasonFor('stopped', lang).replace(/^./, (c) => c.toUpperCase()) + (lang === 'hi' ? '।' : '.'), tools: [], plannedBy: 'none' };
    // "Fan." / "light" alone: ask on or off (a one-word Latin message is usually Hindi speech: ask in Hindi).
    const device = bareDevice(message);
    if (device) {
      const askLang: Lang = message.trim().split(/\s+/).length <= 2 ? 'hi' : lang;
      this.pending = { kind: 'device_choice', target: device, lang: askLang, at: Date.now() };
      const d = DEVICE_NAME[device]!;
      return { text: askLang === 'hi' ? `${d.hi} चालू करूँ या बंद?` : `Turn ${d.en} on or off?`, tools: [], pending: true, plannedBy: 'rules' };
    }
    let steps = quickPlan(message);
    let plannedBy: AgentReply['plannedBy'] = 'rules';
    let ask: string | null = null;
    if (!steps) {
      plannedBy = 'speaker';
      let planned;
      try {
        planned = await this.planSteps(message, history, lang, signal);
      } catch {
        return { text: lang === 'hi' ? 'अभी ये काम समझ नहीं पाया, दोबारा बोलिए।' : "I couldn't work that out just now. Please say it again.", tools: [], plannedBy, planFailed: true };
      }
      steps = planned.steps;
      ask = planned.ask;
      if (!steps.length && !ask && (planned.intent === 'chat' || planned.intent === 'research')) return { text: '', tools: [], handoff: planned.intent, plannedBy };
    }
    if (steps.some((s) => s.tool === 'web_search') && steps.every((s) => s.tool === 'web_search')) return { text: '', tools: [], handoff: 'research', plannedBy };
    if (!steps.length) return { text: ask ?? LINES.unclear[lang], tools: [], plannedBy };

    const lines: string[] = [];
    const tools: ToolRun[] = [];
    // An app the user did not actually name ("crow kholo" heard, Chrome planned): ask, never guess.
    const guessed = steps.find((s) => (s.tool === 'open_app' || s.tool === 'close_app') && !saidApp(message, s.args.name));
    if (guessed && steps.length === 1) {
      this.pending = { kind: 'confirm_step', step: guessed, lang, at: Date.now() };
      const name = cap((guessed.args as { name: string }).name);
      return { text: lang === 'hi' ? `क्या ${name} ${guessed.tool === 'open_app' ? 'खोलूँ' : 'बंद करूँ'}?` : `Did you mean ${name}?`, tools, pending: true, plannedBy };
    }
    for (const step of steps) {
      if (signal?.aborted) break;
      if (step.tool === 'web_search') continue; // research inside a multi-step job: answered separately
      if (RISKY.has(step.tool)) {
        // A risky step stops the plan here: it waits for the user's "haan" (earlier steps already ran).
        lines.push(await this.draftRisky(step, lang));
        return { text: lines.join(' '), tools, pending: this.pending !== null, plannedBy };
      }
      if (step.tool === 'reminder') {
        const due = step.args.when ? new Date(step.args.when) : null;
        this.deps.addTask(step.args.title, due && !Number.isNaN(due.getTime()) ? due : null);
        tools.push({ tool: 'reminder', ok: true, code: 'ok', ms: 0, retried: false });
        lines.push(successLine(step, null, lang));
        continue;
      }
      const { res, run } = await this.runPc(step);
      tools.push(run);
      this.deps.log?.(`agent ${step.tool}: ${res.ok ? 'ok' : res.code}`);
      lines.push(res.ok ? successLine(step, res, lang) : failLine(step, res.code, lang));
    }
    return { text: lines.join(' '), tools, plannedBy };
  }

  /** Builds the approval + the spoken draft for a risky step. */
  private async draftRisky(step: AgentStep, lang: Lang): Promise<string> {
    const hi = lang === 'hi';
    if (step.tool === 'send_message') {
      const { channel, text } = step.args;
      if (channel === 'telegram_self') {
        const ok = await this.deps.telegramSelf(text).catch(() => false);
        return ok ? (hi ? 'आपके Telegram पर भेज दिया।' : 'Sent it to your Telegram.') : hi ? 'Telegram से भेज नहीं पाया, bot जुड़ा नहीं है।' : 'Could not send it on Telegram, the bot is not linked.';
      }
      const contact = this.resolveContact(step.args.to);
      if (!contact) return step.args.to.trim() && !/^(dost|friend|usko|unko|use|उसको|उसे)$/i.test(step.args.to.trim()) ? askLine('unknown_contact', step.args.to, lang) : LINES.askWho[lang];
      if (!(await this.deps.whatsappReady().catch(() => false))) {
        this.pending = { kind: 'no_whatsapp', to: contact.name, text, lang, at: Date.now() };
        return hi
          ? `WhatsApp से भेजना अभी सेट नहीं है। मैसेज ये है: "${text}" चाहें तो आपके Telegram पर भेज दूँ, या क्लिपबोर्ड में कॉपी कर दूँ?`
          : `Sending on WhatsApp is not set up yet. The message is: "${text}" Shall I send it to your Telegram, or copy it to the clipboard?`;
      }
      const approval = this.deps.approvals.add({ kind: 'message', title: `WhatsApp to ${contact.name}`, detail: text, source: 'jarvis-agent' });
      const ready: AgentStep = { tool: 'send_message', args: { channel: 'whatsapp', to: contact.name, text } };
      this.pending = { kind: 'approval', approvalId: approval.id, step: ready, lang, at: Date.now() };
      return hi ? `${contact.name} को ये भेजूँ: "${text}" हाँ बोलें तो भेज दूँ।` : `Send this to ${contact.name}: "${text}"? Say yes to send.`;
    }
    const title = step.tool === 'shutdown' ? 'Shut down the PC' : 'Restart the PC';
    const approval = this.deps.approvals.add({ kind: 'pc', title, source: 'jarvis-agent' });
    this.pending = { kind: 'approval', approvalId: approval.id, step, lang, at: Date.now() };
    return hi ? `पक्का ${step.tool === 'shutdown' ? 'PC बंद' : 'PC restart'} करूँ? हाँ बोलें तो कर दूँ।` : `Really ${step.tool === 'shutdown' ? 'shut down' : 'restart'} the PC? Say yes to continue.`;
  }

  /** The user's answer to the pending question (voice / chat "haan", "nahi", "telegram pe", "copy kar do"). */
  async answer(message: string, verdict: 'yes' | 'no' | null): Promise<AgentReply | null> {
    if (!this.hasPending()) return null;
    const p = this.pending!;
    const hi = p.lang === 'hi';
    if (p.kind === 'no_whatsapp') {
      const t = lower(message);
      const wantsTelegram = /telegram|टेलीग्राम/.test(t) || verdict === 'yes';
      const wantsCopy = /copy|clipboard|कॉपी|क्लिपबोर्ड/.test(t);
      if (verdict === 'no' && !wantsCopy) {
        this.pending = null;
        return { text: hi ? 'ठीक है, नहीं भेजा।' : 'Okay, not sent.', tools: [], plannedBy: 'none' };
      }
      if (!wantsTelegram && !wantsCopy) return null; // not an answer to this question
      this.pending = null;
      const draft = `${p.to}: ${p.text}`;
      if (wantsCopy) {
        const ok = await this.deps.copyToClipboard(p.text).catch(() => false);
        return { text: ok ? (hi ? 'मैसेज क्लिपबोर्ड में कॉपी कर दिया।' : 'Copied the message to the clipboard.') : hi ? 'कॉपी नहीं हो पाया।' : 'Could not copy it.', tools: [{ tool: 'clipboard', ok, code: ok ? 'ok' : 'failed', ms: 0, retried: false }], plannedBy: 'none' };
      }
      const ok = await this.deps.telegramSelf(`Draft for ${draft}`).catch(() => false);
      return { text: ok ? (hi ? 'Draft आपके Telegram पर भेज दिया।' : 'Sent the draft to your Telegram.') : hi ? 'Telegram से भेज नहीं पाया, bot जुड़ा नहीं है।' : 'Could not send it on Telegram, the bot is not linked.', tools: [{ tool: 'telegram_self', ok, code: ok ? 'ok' : 'failed', ms: 0, retried: false }], plannedBy: 'none' };
    }
    if (p.kind === 'device_choice') {
      const t = ` ${lower(message).replace(/[,.!?।]+/g, ' ')} `;
      // "light band kar do" names its own device: a new command, not the answer to "पंखा चालू करूँ या बंद?".
      if (LIGHT_RE.test(t) || FAN_RE.test(t)) {
        this.pending = null;
        return null;
      }
      const on = ON_RE.test(t) || verdict === 'yes';
      const off = OFF_RE.test(t);
      if (verdict === 'no' && !off) {
        this.pending = null;
        return { text: hi ? 'ठीक है, कुछ नहीं बदला।' : 'Okay, left it as it is.', tools: [], plannedBy: 'none' };
      }
      if (on === off) return null; // not an answer to "on or off?"
      this.pending = null;
      const step: AgentStep = { tool: 'device', args: { target: p.target, state: off ? 'off' : 'on' } };
      const { res, run } = await this.runPc(step);
      return { text: res.ok ? successLine(step, res, p.lang) : failLine(step, res.code, p.lang), tools: [run], plannedBy: 'rules' };
    }
    if (p.kind === 'confirm_step') {
      if (!verdict) return null;
      this.pending = null;
      if (verdict === 'no') return { text: hi ? 'ठीक है, नहीं किया।' : 'Okay, cancelled.', tools: [], plannedBy: 'none' };
      const { res, run } = await this.runPc(p.step);
      return { text: res.ok ? successLine(p.step, res, p.lang) : failLine(p.step, res.code, p.lang), tools: [run], plannedBy: 'none' };
    }
    if (!verdict) return null;
    const approval = this.deps.approvals.decide(p.approvalId, verdict === 'yes' ? 'approved' : 'rejected');
    // decide() runs onApprovalDecided, which executes and clears pending; this call waits for that result.
    if (!approval) {
      this.pending = null;
      return null;
    }
    const result = await this.settle();
    if (this.pending?.kind === 'approval' && this.pending.approvalId === p.approvalId) this.pending = null;
    return result ?? { text: verdict === 'yes' ? (hi ? 'ये पहले ही तय हो चुका है।' : 'That was already decided.') : hi ? 'ठीक है, नहीं किया।' : 'Okay, cancelled.', tools: [], plannedBy: 'none' };
  }

  private lastDecision: AgentReply | null = null;
  private running: Promise<AgentReply> | null = null;

  /**
   * An approval was decided (voice "haan", dashboard button or Telegram /approve): run or drop the step.
   * Wired to ApprovalQueue's decision hook in app.ts.
   */
  onApprovalDecided(a: Approval): Promise<AgentReply> | null {
    const p = this.pending;
    if (!p || p.kind !== 'approval' || p.approvalId !== a.id) return null;
    this.pending = null;
    const hi = p.lang === 'hi';
    this.running = (async (): Promise<AgentReply> => {
      if (a.status !== 'approved') return { text: hi ? 'ठीक है, नहीं किया।' : 'Okay, cancelled.', tools: [], plannedBy: 'none' };
      if (this.deps.killSwitch?.isEngaged()) return { text: `${reasonFor('stopped', p.lang)}${hi ? '।' : '.'}`, tools: [], plannedBy: 'none' };
      const step = p.step;
      if (step.tool === 'send_message') {
        const t0 = Date.now();
        const sent = await this.withTimeout(this.deps.pc.execute({ action: 'whatsapp_send', to: step.args.to, text: step.args.text, confirm: true }), 30_000).catch(
          () => ({ ok: false, code: 'failed', message: 'failed' }) as PcResult,
        );
        const res: PcResult = sent === 'timeout' ? { ok: false, code: 'timeout', message: 'timed out' } : sent;
        // Never retried: a message that may have gone out must not go twice.
        return { text: res.ok ? successLine(step, res, p.lang) : failLine(step, res.code, p.lang), tools: [{ tool: 'send_message', ok: res.ok, code: res.code, ms: Date.now() - t0, retried: false }], plannedBy: 'none' };
      }
      const { res, run } = await this.runPc(step);
      return { text: res.ok ? successLine(step, res, p.lang) : failLine(step, res.code, p.lang), tools: [run], plannedBy: 'none' };
    })();
    void this.running.then((r) => {
      this.lastDecision = r;
      this.deps.log?.(`agent approval ${a.id}: ${r.tools.map((t) => `${t.tool}=${t.ok ? 'ok' : t.code}`).join(' ') || a.status}`);
    });
    return this.running;
  }

  /** Waits for the step a "haan" started (answer() uses it). */
  async settle(): Promise<AgentReply | null> {
    if (!this.running) return null;
    const r = await this.running;
    this.running = null;
    return r;
  }
}
