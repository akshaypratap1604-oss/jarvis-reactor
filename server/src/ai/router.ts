/**
 * Task router. Maps tasks (chat, reasoning, voice, image) onto provider adapters with an
 * ordered fallback chain, telling callers which provider answered. The chain is the saved
 * routing table filtered at call time to providers that have a key and support the task.
 */
import fs from 'node:fs';
import path from 'node:path';
import { replyLanguage } from './language.js';
import { LINES } from './persona.js';
import { isPrivateConversation, trustedForPrivate } from './privacy.js';
import type { UsageStore } from './usage.js';
import { STOPPED_TEXT } from '../killswitch.js';
import { mockChat } from './providers/mock.js';
import type { AiProviderId, AiTaskId } from './models.js';
import type { AiSettings } from './settings.js';
import type { ProviderMap } from './registry.js';
import { supportsTask } from './registry.js';
import { AiError, isAbortError, type AudioResult, type ChatRequestOptions, type ChatTurn, type ImageResult } from './types.js';

/** 'mock' is not a real provider id but is a valid chat outcome when no key is set. */
export type AnyProviderId = AiProviderId | 'mock' | 'ollama' | 'offline';
/**
 * How the reply was produced: fast = small talk answered by the warm local model; cloud = Gemini;
 * fallback = local model after the cloud failed or was too slow; local = no cloud key; mock = nothing configured.
 */
export type ChatLane = 'fast' | 'cloud' | 'fallback' | 'local' | 'mock';
export type ChatOutcome = { text: string; provider: AnyProviderId; model: string; task: AiTaskId; lane: ChatLane; trace?: RaceStep[]; /** Why this speaker answered (router log). */ reason?: string };
export type VoiceTextOutcome = { text: string; provider: AiProviderId };

/**
 * Owner override from Telegram (/model): auto = Jarvis decides, local = only the laptop model, fast = always the
 * quick chat model, strong = always the reasoning model but never Claude, top = reasoning with Claude when it is connected.
 */
export const ROUTER_MODES = ['auto', 'local', 'fast', 'strong', 'top'] as const;
export type RouterMode = (typeof ROUTER_MODES)[number];

/** Result of a second-opinion check (see TaskRouter.verify). */
export type Verdict = { ok: boolean; issues: string[]; by: string };

const clip = (s: string) => (s.length > 2000 ? `${s.slice(0, 2000)}…` : s);
export const verifyPrompt = (question: string, answer: string) =>
  [
    'You are a strict fact-checker for an AI assistant. Check the ANSWER to the QUESTION for factual errors, made-up numbers or unsafe advice.',
    'Reply with ONLY a JSON object: {"ok": true or false, "issues": ["short issue", ...]}.',
    'Use ok=true when you find no clear problem. Keep each issue under 20 words, in the language of the question.',
    `QUESTION: ${clip(question)}`,
    `ANSWER: ${clip(answer)}`,
  ].join('\n');

/** Pulls {ok, issues} out of a model reply (models sometimes wrap the JSON in text). */
export function parseVerdict(text: string): { ok: boolean; issues: string[] } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const raw = JSON.parse(m[0]) as { ok?: unknown; issues?: unknown };
    if (typeof raw.ok !== 'boolean') return null;
    const issues = Array.isArray(raw.issues) ? raw.issues.filter((i): i is string => typeof i === 'string').slice(0, 3) : [];
    return { ok: raw.ok, issues };
  } catch {
    return null;
  }
}

/** Why the last reply came from where it did (for /why). Never contains prompts or keys. */
export type RoutingDecision = {
  at: number;
  task: AiTaskId;
  mode: RouterMode;
  provider: AnyProviderId;
  model: string;
  lane: ChatLane;
  private: boolean;
  skipped: { id: string; why: 'private' | 'cap' }[];
  /** Why this speaker answered, e.g. "gemini (speaker tier 1)" or "gemini failed: RATE_LIMIT -> groq (tier 2)". */
  reason?: string;
};

const REASON_HINTS =
  /\b(explain|analyze|analyse|why|how come|prove|derive|debug|trace|compare|evaluate|review|architect|design|refactor|optimi[sz]e|algorithm)\b/i;
const CODE_HINTS = /(```|;\s*$|\b(function|def|class|const|let|var|import|select|insert|update)\b|\t|=>|\{\s*$)/m;

/** Cheap heuristic behind the AUTO toggle: hard-looking prompts go to the reasoning provider. */
export function looksLikeReasoning(message: string): boolean {
  const text = message.trim();
  if (text.length >= 240) return true;
  if (CODE_HINTS.test(text)) return true;
  return REASON_HINTS.test(text);
}

/** Local, key-less chat used when the cloud provider cannot answer (see providers/ollama.ts). */
export type OfflineChat = {
  model(): Promise<string | null>;
  chat(turns: ChatTurn[], options: ChatRequestOptions): Promise<{ text: string; model: string }>;
  /** True when the model is already in memory (answers in a few hundred ms). Optional: no fast lane without it. */
  ready?(): Promise<boolean>;
  /** Start loading the model in the background if it is not in memory. Must not block or throw. */
  ensureWarm?(): void;
};

/**
 * Hedged race step: when no racer has produced a first word after this long, the next provider starts
 * as well (Gemini -> OpenRouter -> local model). 1.2 s = a little over a healthy cloud's first word.
 */
const DEFAULT_HEDGE_MS = 1200;
/** The optional Claude top tier leads hard prompts: give it longer to speak before a faster provider starts beside it. */
const TOP_TIER_HEDGE_MS = 4000;
/** A provider that failed or was overtaken starts last for this long (it is still tried, only later). */
const CLOUD_COOLDOWN_MS = 20_000;
/** A rejected or missing key will not fix itself in seconds. */
const KEY_PROBLEM_COOLDOWN_MS = 5 * 60_000;
/**
 * A 429 (free-tier quota) means the next requests fail too: waiting 20 s and asking again cost 1-3.5 s on
 * almost every reply (router-log 2026-11-03..08: 84 RATE_LIMIT + 82 silent-Gemini fallbacks out of 245 Groq
 * replies). The wait grows while 429s keep coming (per-minute -> per-day quota) and resets after a success.
 */
const RATE_LIMIT_COOLDOWNS_MS = [65_000, 3 * 60_000, 10 * 60_000, 30 * 60_000];
/**
 * Node's fetch closes an idle HTTPS connection after ~4 s, so a question asked a while after the last one
 * pays DNS + TLS again. prewarm() re-opens it; more often than this is pointless.
 */
const WARM_EVERY_MS = 3000;

/**
 * ONE speaker writes every user-facing reply. Tiers in priority order (comma separated); providers joined
 * with "|" are the same quality tier and may race each other. Different tiers never race: the next tier is
 * asked only when the one before failed or stayed silent for TIER_FIRST_WORD_MS. Without a key a tier is skipped.
 * Groq leads since 2026-11-09: its gpt-oss-120b answered 8 of 10 fact questions right with the first word in
 * ~0.6 s, while free-tier Gemini failed or stayed silent on about half of the replies (429 / no first word in
 * 3.5 s, router-log 2026-11-03..08). Gemini warms up in standby behind it. Gemini first again: in server/.env
 * set SPEAKER_PRIORITY=anthropic,gemini,groq,openrouter and restart the server.
 */
export const DEFAULT_SPEAKER_PRIORITY = 'anthropic,groq,gemini,openrouter';
/**
 * A speaker tier that has not said its first word in this long is given up for the next tier.
 * 2.8 s (was 3.5 s): Gemini's p90 first word when it answered was 3.0 s, and the next tier has usually been
 * warming in standby since STANDBY_AFTER_MS, so giving up a little earlier costs almost nothing.
 */
export const TIER_FIRST_WORD_MS = 2800;
/**
 * Production only (app.ts): when the current tier has said nothing after this long, the NEXT tier starts quietly
 * ("standby"). Its words are buffered and never shown unless the current tier gives up, so there is still one
 * speaker per reply, but a silent or rate-limited Gemini no longer costs its whole wait plus Groq's first word.
 */
export const STANDBY_AFTER_MS = 1500;
/** Reasoning models (/model strong / top, hard prompts) think first: their tier waits longer for a first word. */
export const REASONING_FIRST_WORD_MS = 9000;

export function parseSpeakerPriority(spec: string | undefined): string[][] {
  const tiers = (spec ?? DEFAULT_SPEAKER_PRIORITY)
    .split(',')
    .map((t) => t.split('|').map((p) => p.trim().toLowerCase()).filter(Boolean))
    .filter((t) => t.length);
  return tiers.length ? tiers : parseSpeakerPriority(DEFAULT_SPEAKER_PRIORITY);
}

export class TaskRouter {
  private slowUntil = new Map<string, number>();
  /** Timeouts in a row per provider (a cooldown starts at two). */
  private slowStreak = new Map<string, number>(); // provider id -> until when it starts last (failed / overtaken)
  /** 429s in a row per provider (picks the RATE_LIMIT_COOLDOWNS_MS step; a reply from it resets it). */
  private rateStreak = new Map<string, number>();

  /** Providers allowed to see a conversation that looks private (see privacy.ts). */
  private readonly trusted: ReadonlySet<string>;

  constructor(private deps: { providers: ProviderMap; settings: () => AiSettings; hasKey: (id: AiProviderId) => boolean; offline?: OfflineChat; hedgeMs?: number; /** SPEAKER_PRIORITY (see parseSpeakerPriority). */ speakerPriority?: string; /** First-word timeout per speaker tier (tests use a short one). */ tierFirstWordMs?: number; /** Start the next tier quietly after this long without a first word (STANDBY_AFTER_MS in app.ts; unset = off). */ standbyAfterMs?: number; privateTrusted?: ReadonlySet<string>; usage?: UsageStore; killSwitch?: { isEngaged(): boolean }; /** File that remembers the /model mode across restarts (null/absent = memory only). */ modeFile?: string | null }) {
    this.trusted = deps.privateTrusted ?? trustedForPrivate();
    this.loadMode();
  }

  /** After a failure the provider is asked last for a while: longer for key problems and for repeated 429s. */
  private coolDown(id: string, why: unknown): void {
    const code = why instanceof AiError ? why.code : '';
    let ms = code === 'INVALID_KEY' || code === 'MISSING_KEY' ? KEY_PROBLEM_COOLDOWN_MS : CLOUD_COOLDOWN_MS;
    if (code === 'RATE_LIMIT') {
      const n = this.rateStreak.get(id) ?? 0;
      ms = RATE_LIMIT_COOLDOWNS_MS[Math.min(n, RATE_LIMIT_COOLDOWNS_MS.length - 1)] ?? CLOUD_COOLDOWN_MS;
      this.rateStreak.set(id, n + 1);
    }
    this.slowUntil.set(id, Date.now() + ms);
  }

  /** Offline fallback: null when it is not configured or has no model; errors other than "client left" are swallowed. */
  private async tryOffline(task: AiTaskId, history: ChatTurn[], options: ChatRequestOptions & { onPick?: (provider: AnyProviderId, model: string, mock: boolean) => void }, lane: ChatLane): Promise<ChatOutcome | null> {
    const offline = this.deps.offline;
    if (!offline) return null;
    const model = await offline.model();
    if (!model) return null;
    let streamed = false;
    try {
      const result = await offline.chat(history, {
        signal: options.signal,
        persona: options.persona,
        onText: (delta) => {
          if (!streamed) {
            streamed = true;
            options.onPick?.('ollama', model, false);
          }
          options.onText?.(delta);
        },
      });
      if (!streamed) options.onPick?.('ollama', result.model, false);
      return { text: result.text, provider: 'ollama', model: result.model, task, lane };
    } catch (err) {
      if (options.signal?.aborted || isAbortError(err)) throw err;
      if (streamed) throw err; // partial reply already shown
      return null;
    }
  }

  private settingsData(): AiSettings {
    return this.deps.settings();
  }

  private mode: RouterMode = 'auto';
  private last: RoutingDecision | null = null;
  private history: RoutingDecision[] = [];
  private inflight = new Set<AbortController>();

  /** Cancels every chat that is running right now (the kill switch calls this). */
  abortAll(): void {
    for (const ctl of this.inflight) ctl.abort();
    this.inflight.clear();
  }

  getMode(): RouterMode {
    return this.mode;
  }

  setMode(mode: RouterMode): void {
    this.mode = mode;
    const file = this.deps.modeFile;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ mode }), 'utf8');
    } catch {
      /* the mode then lasts until the next restart */
    }
  }

  private loadMode(): void {
    const file = this.deps.modeFile;
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { mode?: string };
      if ((ROUTER_MODES as readonly string[]).includes(raw.mode ?? '')) this.mode = raw.mode as RouterMode;
    } catch {
      /* first run */
    }
  }

  /**
   * Second opinion for an answer that matters (money, health, legal, posting): a DIFFERENT provider than the one that
   * answered checks it and returns the problems it finds. Never throws; null = nobody could check (no other provider,
   * private chat without a trusted one, errors), so a missing check never blocks an answer.
   */
  async verify(question: string, answer: string): Promise<Verdict | null> {
    const turns: ChatTurn[] = [{ role: 'user', content: verifyPrompt(question, answer) }];
    const isPrivate = isPrivateConversation([{ role: 'user', content: question }, { role: 'assistant', content: answer }]);
    const answeredBy = this.last?.provider;
    const candidates = this.chain('reasoning')
      .filter((c) => c.id !== answeredBy && (!isPrivate || this.trusted.has(c.id)))
      .slice(0, 2);
    for (const c of candidates) {
      try {
        const text = await this.deps.providers[c.id].chat('reasoning', turns, { signal: AbortSignal.timeout(20_000) });
        this.deps.usage?.record(c.id, c.model, turns[0]!.content, text);
        const verdict = parseVerdict(text);
        if (verdict) return { ...verdict, by: c.id };
      } catch {
        /* try the next one */
      }
    }
    return null;
  }

  lastDecision(): RoutingDecision | null {
    return this.last;
  }

  /** The newest routing decisions first (the last 20 are kept in memory). */
  recentDecisions(limit = 8): RoutingDecision[] {
    return this.history.slice(-limit).reverse();
  }

  taskForChat(message: string): AiTaskId {
    if (this.mode === 'fast') return 'chat';
    // strong / top: the reasoning models for prompts that need them ("explain", "compare", "debug"...). Everyday
    // messages ("Fan.", "kaise ho") stay with the chat speaker: reasoning models think for seconds before a word.
    if (this.mode === 'strong' || this.mode === 'top') return looksLikeReasoning(message) ? 'reasoning' : 'chat';
    return this.settingsData().chatAuto && looksLikeReasoning(message) ? 'reasoning' : 'chat';
  }

  /** Ordered provider ids for a task: primary first, fallbacks after, filtered by key + capability. */
  chain(task: AiTaskId): { id: AiProviderId; label: string; model: string }[] {
    const providers = this.deps.providers;
    const route = this.settingsData().routing[task];
    const ordered: AiProviderId[] = [];
    if (route) {
      ordered.push(route.primary as AiProviderId, ...route.fallbacks.map((f) => f as AiProviderId));
    }
    // Groq is the fastest first word: with a key it leads the chat chain (Gemini hedges behind it after hedgeMs)
    // and sits right after the primary for reasoning. OpenRouter is the last cloud fallback for both.
    if (task === 'chat') ordered.unshift('groq');
    if (task === 'reasoning') ordered.splice(1, 0, 'groq');
    // Optional top tier (For Better Performance): with a Claude key it leads hard-looking prompts. Without a key it is skipped below.
    if (task === 'reasoning') ordered.unshift('anthropic');
    if (task === 'chat' || task === 'reasoning') ordered.push('openrouter');
    // Optional extra free providers: last in line, tried only when the ones above are silent or failed. A provider without a key is skipped below.
    if (task === 'chat' || task === 'reasoning') ordered.push('mistral', 'nvidia', 'cerebras', 'github', 'zai');
    // ElevenLabs gives Jarvis one fixed voice everywhere: with a key it is the first choice for speech.
    if (task === 'voice_tts') ordered.unshift('elevenlabs');
    // Deepgram hears Hindi + English mixed far better than most: with a key it is the first choice for speech-to-text.
    if (task === 'voice_stt') ordered.unshift('deepgram');
    const out: { id: AiProviderId; label: string; model: string }[] = [];
    for (const id of ordered) {
      if (!id || out.some((p) => p.id === id)) continue;
      const provider = providers[id];
      if (!provider || !supportsTask(provider, task)) continue;
      if (!this.deps.hasKey(id)) continue;
      if (this.deps.usage?.isCapped(id)) continue; // paid provider over its monthly cap: the free ones take over
      out.push({ id, label: provider.label, model: provider.modelFor(task) });
    }
    return out;
  }

  private warmedAt = 0;

  /**
   * Opens the connections a chat request will need (each cloud provider + the local model), at most once
   * per WARM_EVERY_MS. Called when the user starts talking, so the TLS handshake is done before the question
   * arrives. Fire and forget: never waits, never throws.
   */
  prewarm(): void {
    const now = Date.now();
    if (now - this.warmedAt < WARM_EVERY_MS) return;
    this.warmedAt = now;
    this.deps.offline?.ensureWarm?.();
    for (const c of this.chain('chat')) void this.deps.providers[c.id].warm?.().catch(() => {});
  }

  /** Streaming chat (see chatInner); remembers how the reply was routed for /why. */
  async chat(
    task: AiTaskId,
    history: ChatTurn[],
    options: ChatRequestOptions & { onPick?: (provider: AnyProviderId, model: string, mock: boolean) => void },
  ): Promise<ChatOutcome> {
    if (this.deps.killSwitch?.isEngaged()) throw new AiError('SERVER', STOPPED_TEXT);
    const ctl = new AbortController();
    this.inflight.add(ctl);
    let outcome: ChatOutcome;
    try {
      outcome = await this.chatInner(task, history, { ...options, signal: options.signal ? AbortSignal.any([options.signal, ctl.signal]) : ctl.signal });
    } finally {
      this.inflight.delete(ctl);
    }
    const isPrivate = isPrivateConversation(history);
    const skipped: RoutingDecision['skipped'] = [];
    if (isPrivate) for (const c of this.chain(outcome.task)) if (!this.trusted.has(c.id)) skipped.push({ id: c.id, why: 'private' });
    for (const id of Object.keys(this.deps.providers)) {
      if (this.deps.hasKey(id as AiProviderId) && this.deps.usage?.isCapped(id)) skipped.push({ id, why: 'cap' });
    }
    this.last = { at: Date.now(), task: outcome.task, mode: this.mode, provider: outcome.provider, model: outcome.model, lane: outcome.lane, private: isPrivate, skipped, reason: outcome.reason };
    this.history.push(this.last);
    if (this.history.length > 20) this.history.shift();
    return outcome;
  }

  /**
   * One short internal completion by the SAME speaker tiers (agent plan, reply rewrite): its own system prompt,
   * no streaming, a hard timeout, and not recorded as "the reply" for /why. Never hangs.
   */
  async complete(turns: ChatTurn[], options: { system: string; signal?: AbortSignal; timeoutMs?: number; persona?: ChatRequestOptions['persona']; maxTokens?: number }): Promise<{ text: string; provider: AnyProviderId; reason?: string }> {
    if (this.deps.killSwitch?.isEngaged()) throw new AiError('SERVER', STOPPED_TEXT);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), options.timeoutMs ?? 8000);
    this.inflight.add(ac);
    try {
      const out = await this.chatInner('chat', turns, {
        system: options.system,
        noLanguageHint: true,
        maxTokens: options.maxTokens ?? 500,
        persona: options.persona,
        signal: options.signal ? AbortSignal.any([options.signal, ac.signal]) : ac.signal,
      });
      return { text: out.text, provider: out.provider, reason: out.reason };
    } finally {
      clearTimeout(timer);
      this.inflight.delete(ac);
    }
  }

  /** Streaming chat: one speaker in priority order (see chatInner). */
  private async chatInner(
    task: AiTaskId,
    history: ChatTurn[],
    options: ChatRequestOptions & { onPick?: (provider: AnyProviderId, model: string, mock: boolean) => void },
  ): Promise<ChatOutcome> {
    const fullChain = this.chain(task);
    // Private-looking conversations skip the free fallbacks that may log or train on prompts (privacy.ts).
    const isPrivate = isPrivateConversation(history);
    let chain = isPrivate ? fullChain.filter((c) => this.trusted.has(c.id)) : fullChain;
    // Owner override (/model): strong = never Claude. "local" no longer hands the reply to the laptop model:
    // the local model never writes a user-facing reply (it only tags intents), so local mode uses the speakers.
    if (this.mode === 'strong') chain = chain.filter((c) => c.id !== 'anthropic');
    // A screen frame: only Gemini reads images here, so no race, no fast lane and no local model.
    if (options.image) {
      const gemini = fullChain.find((c) => c.id === 'gemini');
      if (!gemini) throw new AiError('MISSING_KEY', 'Looking at the screen needs a Gemini key.');
      options.onPick?.('gemini', gemini.model, false);
      const text = await this.deps.providers.gemini.chat(task, history, options);
      return { text, provider: 'gemini', model: gemini.model, task, lane: 'cloud' };
    }
    const offline = this.deps.offline;
    offline?.ensureWarm?.(); // keeps the local model loaded, so the fast lane and the fallback stay fast
    if (!chain.length) {
      if (isPrivate && fullChain.length) {
        throw new AiError('MISSING_KEY', 'This looks private, so Jarvis keeps it off the free cloud models. Add a Groq or Claude key to answer it.');
      }
      options.onPick?.('mock', 'mock', true); // Empty chain = no keys anywhere: labeled mock reply.
      const text = await mockChat(history, options);
      return { text, provider: 'mock', model: 'mock', task, lane: 'mock' };
    }
    // ONE speaker: tiers in SPEAKER_PRIORITY order, one after another (never raced against each other), so the
    // reply always has the same quality and style. Inside a tier (providers joined by "|") a hedged race is fine.
    // The local model is NEVER a speaker (it only tags intents: ai/intent.ts).
    const now = Date.now();
    const cooled = (id: string) => now < (this.slowUntil.get(id) ?? 0);
    const allowed = new Map(chain.map((c) => [c.id as string, c]));
    const tiers = parseSpeakerPriority(this.deps.speakerPriority)
      .map((tier) => tier.map((id) => allowed.get(id)).filter((c): c is (typeof chain)[number] => Boolean(c)))
      .filter((tier) => tier.length);
    // A provider in the chain but not in the priority list (e.g. a free extra) is a last tier of its own.
    for (const c of chain) if (!tiers.some((t) => t.some((m) => m.id === c.id))) tiers.push([c]);
    // A tier whose providers all failed a moment ago is tried after the others (it is still tried).
    const ordered = [...tiers.filter((t) => !t.every((m) => cooled(m.id))), ...tiers.filter((t) => t.every((m) => cooled(m.id)))];
    // Reasoning models think before their first word: give them longer than a chat model.
    const firstWordMs = this.deps.tierFirstWordMs ?? (task === 'reasoning' ? REASONING_FIRST_WORD_MS : TIER_FIRST_WORD_MS);
    const notes: string[] = [];
    const errors: unknown[] = [];
    // One tier's run: its race, its own first-word clock (from its own start) and a sink that either streams to
    // the client (live) or buffers (standby: started early in case the tier before it gives up).
    type Tier = (typeof ordered)[number];
    type TierRun = {
      tier: Tier;
      startedAt: number;
      tierAc: AbortController;
      tierErrors: unknown[];
      spoke: boolean;
      live: boolean;
      promote: () => void;
      promise: Promise<RaceWin>;
    };
    const startTier = (tier: Tier, live: boolean): TierRun => {
      let picked: [AnyProviderId, string, boolean] | null = null;
      const buffered: string[] = [];
      const run: TierRun = {
        tier,
        startedAt: Date.now(),
        tierAc: new AbortController(),
        tierErrors: [],
        spoke: false,
        live,
        promote: () => {
          if (run.live) return;
          run.live = true;
          if (picked) options.onPick?.(...picked);
          for (const delta of buffered.splice(0)) options.onText?.(delta);
        },
        promise: Promise.resolve() as unknown as Promise<RaceWin>,
      };
      const racers: Racer[] = tier.map((c) => ({
        id: c.id,
        model: c.model,
        lane: 'cloud' as const,
        run: (o: ChatRequestOptions) => this.deps.providers[c.id].chat(task, history, o).then((text) => ({ text, model: c.model })),
      }));
      run.promise = race(
        racers,
        this.deps.hedgeMs ?? (tier[0]?.id === 'anthropic' ? TOP_TIER_HEDGE_MS : DEFAULT_HEDGE_MS),
        {
          ...options,
          signal: options.signal ? AbortSignal.any([options.signal, run.tierAc.signal]) : run.tierAc.signal,
          onPick: (id, model, mock) => {
            run.spoke = true;
            picked = [id, model, mock];
            if (run.live) options.onPick?.(id, model, mock);
          },
          onText: (delta) => {
            if (run.live) options.onText?.(delta);
            else buffered.push(delta);
          },
        },
        (id, why) => {
          if (why === 'overtaken') return;
          run.tierErrors.push(why);
          this.coolDown(id, why);
        },
      );
      run.promise.catch(() => {}); // a standby that is never used gets aborted: not an unhandled rejection
      return run;
    };
    // At most one standby run (the next tier, started after STANDBY_AFTER_MS of silence). Kept behind functions
    // so TypeScript does not narrow it across the awaits.
    let standbyRun: TierRun | undefined;
    const takeStandby = (tier: Tier): TierRun | undefined => {
      const r = standbyRun;
      if (r && r.tier === tier) {
        standbyRun = undefined;
        return r;
      }
      return undefined;
    };
    const dropStandby = (): void => {
      standbyRun?.tierAc.abort();
      standbyRun = undefined;
    };
    const standbyAfterMs = this.deps.standbyAfterMs;
    for (let i = 0; i < ordered.length; i++) {
      const tier = ordered[i]!;
      const label = tier.map((m) => m.id).join('|');
      const rank = tiers.indexOf(tier) + 1; // its place in SPEAKER_PRIORITY (not in today's cooled-down order)
      let run = takeStandby(tier);
      const fromStandby = Boolean(run);
      if (run) run.promote(); // its buffered first words reach the client at once
      else {
        dropStandby();
        run = startTier(tier, true);
      }
      const current = run;
      const timer = setTimeout(() => {
        if (!current.spoke) current.tierAc.abort();
      }, Math.max(0, firstWordMs - (Date.now() - current.startedAt)));
      const nextTier = ordered[i + 1];
      const standbyTimer =
        standbyAfterMs !== undefined && nextTier
          ? setTimeout(() => {
              if (!current.spoke && !standbyRun && !options.signal?.aborted) standbyRun = startTier(nextTier, false);
            }, Math.max(0, standbyAfterMs - (Date.now() - current.startedAt)))
          : undefined;
      const tierErrors = current.tierErrors;
      try {
        const won = await current.promise;
        clearTimeout(timer);
        clearTimeout(standbyTimer);
        dropStandby();
        this.slowStreak.delete(won.id);
        this.rateStreak.delete(won.id);
        if (won.id !== 'ollama' && won.id !== 'mock') this.deps.usage?.record(won.id, won.model, history.map((t) => t.content).join('\n'), won.text);
        const reason = `${notes.length ? `${notes.join('; ')} -> ` : ''}${won.id} (speaker tier ${rank}: ${label}${rank > 1 && !notes.length ? ', tier 1 cooling down' : ''}${fromStandby ? ', ready in standby' : ''})`;
        return { text: won.text, provider: won.id, model: won.model, task, lane: won.lane, trace: won.trace, reason };
      } catch (err) {
        clearTimeout(timer);
        clearTimeout(standbyTimer);
        if (err instanceof MidStreamError) {
          dropStandby();
          throw err.inner; // partial reply already shown: report what broke it
        }
        if (options.signal?.aborted) {
          dropStandby();
          throw err; // the client left
        }
        const timedOut = current.tierAc.signal.aborted; // our own first-word timeout, not the client
        if (!timedOut && !(err instanceof NoWinnerError)) {
          dropStandby();
          throw err;
        }
        errors.push(...tierErrors.filter((e) => !isAbortError(e)));
        const realErrors = tierErrors.filter((e) => !isAbortError(e));
        const why = timedOut && !realErrors.length ? `no first word in ${firstWordMs} ms` : describeFailure(realErrors[0] ?? tierErrors[0]);
        // One slow reply does not change the speaker for the next ones (consistency); two in a row do.
        if (timedOut) {
          for (const m of tier) {
            const n = (this.slowStreak.get(m.id) ?? 0) + 1;
            this.slowStreak.set(m.id, n);
            if (n >= 2) this.slowUntil.set(m.id, Date.now() + CLOUD_COOLDOWN_MS);
          }
        }
        notes.push(`${label} failed: ${why}`);
      }
    }
    dropStandby();
    // Every cloud speaker failed. The local model never answers instead (its replies were the wrong voice).
    const lastUser = [...history].reverse().find((t) => t.role === 'user')?.content ?? '';
    const lang = replyLanguage(lastUser);
    // A real provider error (bad key, rate limit, network) says more than a generic line: the client shows it.
    const firstError = errors.find((e) => e instanceof AiError);
    if (firstError) throw firstError;
    // Nobody failed, every tier just stayed silent: say so honestly.
    options.onPick?.('offline', 'none', false);
    const line = LINES.offline[lang];
    options.onText?.(line);
    return { text: line, provider: 'offline', model: 'none', task, lane: 'fallback', reason: `${notes.join('; ') || 'no speaker'} -> offline line` };
  }

  async transcribe(audio: Buffer, mimeType: string): Promise<VoiceTextOutcome> {
    for (const candidate of this.chain('voice_stt')) {
      try {
        const text = await this.deps.providers[candidate.id].stt('voice_stt', audio, mimeType);
        return { text, provider: candidate.id };
      } catch {
        // try next provider
      }
    }
    throw new AiError('MISSING_KEY', 'No speech-to-text provider has an API key.');
  }

  async synthesize(text: string): Promise<AudioResult & { provider: AiProviderId }> {
    let firstError: unknown = null;
    for (const candidate of this.chain('voice_tts')) {
      try {
        const audio = await this.deps.providers[candidate.id].tts('voice_tts', text);
        return { ...audio, provider: candidate.id };
      } catch (err) {
        firstError ??= err; // try next provider, but remember why the first one failed (e.g. quota)
      }
    }
    if (firstError instanceof AiError) throw firstError;
    throw new AiError('MISSING_KEY', 'No speech-synthesis provider has an API key.');
  }

  async generateImage(prompt: string): Promise<ImageResult & { provider: AiProviderId }> {
    for (const candidate of this.chain('image')) {
      try {
        const image = await this.deps.providers[candidate.id].image('image', prompt);
        return { ...image, provider: candidate.id };
      } catch {
        // try next provider
      }
    }
    throw new AiError('MISSING_KEY', 'No image provider has an API key.');
  }
}

/** Short reason for the router log: "RATE_LIMIT", "NETWORK"... (never a prompt or a key). */
function describeFailure(err: unknown): string {
  if (err instanceof AiError) return err.code;
  if (isAbortError(err)) return 'aborted';
  return 'error';
}

/** One step of a hedged race, for the server's latency log (ms since the request reached the router). */
export type RaceStep = { id: AnyProviderId; startMs: number; firstMs?: number; result: 'won' | 'failed' | 'overtaken' | 'aborted' };
type Racer = { id: AnyProviderId; model: string; lane: ChatLane; run: (o: ChatRequestOptions) => Promise<{ text: string; model: string }> };
type PickOptions = ChatRequestOptions & { onPick?: (provider: AnyProviderId, model: string, mock: boolean) => void };
/** What a won race hands back. */
type RaceWin = { text: string; id: AnyProviderId; model: string; lane: ChatLane; trace: RaceStep[] };

/** The winner broke off after it had already started speaking. */
class MidStreamError extends Error {
  constructor(readonly inner: unknown) {
    super('The reply broke off mid-stream.');
  }
}
/** Every racer failed before saying a word. */
class NoWinnerError extends Error {}

/**
 * Starts racers[0] now and each next one after hedgeMs without a first word (or right away when the
 * previous one fails). The first racer to stream text wins: only its text reaches options.onText, and
 * every other racer is aborted. onLoser(id, error | 'overtaken') reports failures and racers that a
 * later one overtook. Rejects with NoWinnerError (all failed), MidStreamError, or the abort error.
 */
function race(racers: Racer[], hedgeMs: number, options: PickOptions, onLoser: (id: AnyProviderId, why: unknown) => void) {
  return new Promise<RaceWin>((resolve, reject) => {
    const t0 = Date.now();
    type Run = { racer: Racer; ac: AbortController; step: RaceStep; done: boolean };
    const runs: Run[] = [];
    let winner: Run | null = null;
    let next = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onClientAbort);
    };
    const onClientAbort = () => {
      runs.forEach((r) => r.ac.abort());
      if (!winner) {
        settle();
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }
    };
    options.signal?.addEventListener('abort', onClientAbort, { once: true });
    const crown = (run: Run) => {
      winner = run;
      clearTimeout(timer);
      run.step.result = 'won';
      run.step.firstMs ??= Date.now() - t0;
      for (const other of runs) {
        if (other === run || other.done) continue;
        other.ac.abort();
        // Only a racer that started earlier and still lost was really slow; later ones were just backups.
        if (other.step.startMs < run.step.startMs) {
          other.step.result = 'overtaken';
          onLoser(other.racer.id, 'overtaken');
        }
      }
      options.onPick?.(run.racer.id, run.racer.model, false);
    };
    const start = () => {
      clearTimeout(timer);
      if (winner || next >= racers.length || options.signal?.aborted) return;
      const racer = racers[next++];
      const run: Run = { racer, ac: new AbortController(), step: { id: racer.id, startMs: Date.now() - t0, result: 'aborted' }, done: false };
      runs.push(run);
      if (next < racers.length) timer = setTimeout(start, hedgeMs);
      racer
        .run({
          signal: run.ac.signal,
          persona: options.persona,
          // Planner / rewrite calls carry their own system prompt and output length (router.complete).
          system: options.system,
          noLanguageHint: options.noLanguageHint,
          maxTokens: options.maxTokens,
          onText: (delta) => {
            if (options.signal?.aborted && !winner) return;
            if (!winner) crown(run);
            if (winner === run) options.onText?.(delta);
          },
        })
        .then(
          (out) => {
            run.done = true;
            if (options.signal?.aborted && !winner) return;
            if (!winner) crown(run); // answered without streaming
            if (winner !== run) return;
            settle();
            resolve({ text: out.text, id: racer.id, model: out.model || racer.model, lane: racer.lane, trace: runs.map((r) => r.step) });
          },
          (err) => {
            run.done = true;
            if (winner === run) {
              settle();
              reject(new MidStreamError(err));
              return;
            }
            if (winner) return; // a loser we aborted
            if (options.signal?.aborted) {
              settle();
              reject(err);
              return;
            }
            run.step.result = 'failed';
            onLoser(racer.id, err);
            if (next < racers.length) start(); // failed fast: the next one starts now, not after hedgeMs
            else if (runs.every((r) => r.done)) {
              settle();
              reject(new NoWinnerError('No provider answered.'));
            }
          },
        );
    };
    if (!racers.length) {
      settle();
      reject(new NoWinnerError('No provider to ask.'));
      return;
    }
    start();
  });
}
