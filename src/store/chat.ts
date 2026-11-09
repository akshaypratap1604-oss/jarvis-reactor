import { create } from 'zustand';
import { api, ApiError, type ChatHistoryTurn, type ChatImage, type ChatMessage } from '../lib/api';
import { cancelSpeech, createSentenceStream, speakSentence, ttsSupported } from '../lib/speech';
import { sendToJarvis } from '../services/chat.js';
import { useJarvisStore } from './jarvis';
import { beginIfIdle, markFirstChunk, markFirstSentence, resetLatency } from '../lib/latency.js';
import { SCREEN_OFF_LINE, screenIntent } from '../lib/screenIntent';
import { grabFrame, isScreenSharing } from './screen';
import { clearTask, setExecutingTask, taskDone, taskFailed } from './task';
import { handleContactUtterance } from '../voice/contactVoice';
import { isAgentCommand } from '../agents/commandParser';
import { answersConfirm, handleAgentInput, observeCommand } from '../agents/runtime';
import { matchCommand } from '../voice/commands';
import { pcAction } from '../lib/pc';

export type UiMessage = {
  /** Server id once saved; a local key otherwise. */
  key: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  pending?: boolean;
  stopped?: boolean;
  /** AI provider that produced an assistant reply ("via Gemini" tag); users/mock: null. */
  provider?: string | null;
  /** Execution log: what the Files / Browser / Coder / Library agents did for this reply. */
  steps?: { agent: string; type: 'thought' | 'action' | 'result' | 'error'; text: string }[];
};

type ChatState = {
  messages: UiMessage[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  loadError: string | null;
  sendError: string | null;
  streaming: boolean;
  /** True between sending and the first token: drives the typing indicator. */
  waiting: boolean;
  /** The server said "ठीक है, देखता हूँ" for this reply (the call's own filler lines then stay quiet). */
  acked: boolean;
  voiceOn: boolean;
  provider: { name: string; model: string; mock: boolean } | null;
  /** Composer text; lives here so header dictation can write into it. */
  draft: string;
  setDraft: (draft: string) => void;
  loadHistory: () => Promise<void>;
  /**
   * speak: true = always read the reply aloud (voice questions); otherwise the voice toggle decides.
   * screen: true = attach a frame of the shared screen (the "Ask Jarvis about this screen" button);
   * questions like "what's on my screen" attach one on their own.
   */
  send: (text: string, options?: { speak?: boolean; screen?: boolean }) => Promise<void>;
  stop: () => void;
  clear: () => Promise<void>;
  setVoiceOn: (on: boolean) => void;
  /** Messages the Telegram bot got and answered (live stream): shown with a "via telegram" tag. */
  mirror: (messages: { id: number; role: 'user' | 'assistant'; content: string; provider: string; createdAt: string }[]) => void;
};

const VOICE_KEY = 'jarvis-chat-voice-v1';
const readVoice = () => {
  try {
    return localStorage.getItem(VOICE_KEY) !== 'off';
  } catch {
    return true;
  }
};

const fromServer = (m: ChatMessage): UiMessage => ({
  key: `s${m.id}`,
  role: m.role,
  content: m.content,
  provider: m.provider,
  createdAt: m.createdAt,
});

let controller: AbortController | null = null;
let localKey = 0;
const nextKey = () => `l${++localKey}`;

// ---- Conversation memory: the last 20 turns go with every request and survive a refresh ----
const MAX_TURNS = 20;
const HISTORY_KEY = 'jarvis-chat-history-v1';

// Only the last few turns go to the model, which keeps every request light and fast.
const CONTEXT_TURNS = 8; // short prompt = faster first word (the server keeps the same limit)

const historyFor = (messages: UiMessage[]): ChatHistoryTurn[] =>
  messages
    .filter((m) => !m.pending && m.content.trim())
    .slice(-CONTEXT_TURNS)
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', text: m.content }));

function readLocalHistory(): UiMessage[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw
          .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string')
          .slice(-MAX_TURNS)
          .map((m) => ({ key: nextKey(), role: m.role, content: m.content, createdAt: String(m.createdAt ?? ''), provider: m.provider ?? null }))
      : [];
  } catch {
    return [];
  }
}

function saveLocalHistory(messages: UiMessage[]) {
  try {
    const turns = messages
      .filter((m) => !m.pending && m.content.trim())
      .slice(-MAX_TURNS)
      .map(({ role, content, createdAt, provider }) => ({ role, content, createdAt, provider: provider ?? null }));
    localStorage.setItem(HISTORY_KEY, JSON.stringify(turns));
  } catch {
    // Storage blocked or full: the server copy of the history still exists.
  }
}

/** Stops Jarvis talking without cancelling the reply stream (e.g. when the user starts speaking). */
export const silenceJarvis = cancelSpeech;

export const useChatStore = create<ChatState>((set, get) => ({
  messages: readLocalHistory(),
  status: 'idle',
  loadError: null,
  sendError: null,
  streaming: false,
  waiting: false,
  acked: false,
  voiceOn: readVoice(),
  provider: null,
  draft: '',
  setDraft: (draft) => set({ draft }),
  mirror(incoming) {
    const have = new Set(get().messages.map((m) => m.key));
    const add = incoming.map((m) => fromServer({ ...m, provider: m.provider } as ChatMessage)).filter((m) => !have.has(m.key));
    if (!add.length) return;
    // A reply that is still streaming here stays last; the Telegram turn goes just before it.
    set((s) => {
      const live = s.messages.filter((m) => m.pending);
      const done = s.messages.filter((m) => !m.pending);
      return { messages: [...done, ...add, ...live] };
    });
    saveLocalHistory(get().messages);
  },

  async loadHistory() {
    if (get().streaming) return;
    set({ status: get().messages.length ? get().status : 'loading', loadError: null });
    try {
      const history = await api.chat.history();
      const messages = history.items.map(fromServer);
      saveLocalHistory(messages);
      set({
        messages,
        status: 'ready',
        provider: { name: history.provider, model: history.model, mock: history.mock },
      });
      useJarvisStore.getState().setChatMock(history.mock);
    } catch (err) {
      set({ status: 'error', loadError: err instanceof ApiError ? err.message : 'Could not load chat history' });
    }
  },

  async send(raw, options) {
    const text = raw.trim();
    if (!text || get().streaming) return;
    cancelSpeech();
    // "/agent <name> <task>" (and "haan" / "nahi" for a waiting Safety request): the agents run it.
    if (isAgentCommand(text) || answersConfirm(text)) {
      const at = new Date().toISOString();
      set((s) => ({ sendError: null, status: 'ready', messages: [...s.messages, { key: nextKey(), role: 'user', content: text, createdAt: at }] }));
      saveLocalHistory(get().messages);
      void handleAgentInput(text, {
        source: options?.speak ? 'voice' : 'chat',
        say: (line) => {
          set((s) => ({ messages: [...s.messages, { key: nextKey(), role: 'assistant', content: line, createdAt: new Date().toISOString(), provider: 'agents' }] }));
          saveLocalHistory(get().messages);
          if (options?.speak || get().voiceOn) speakSentence(line, { merge: false });
        },
      });
      return;
    }
    if (!options?.speak) observeCommand(text, 'chat'); // the AGENTS tab shows where it went (rules only)
    // Light / fan ("fan on", "lights off", "pankha band karo") go straight to the Arduino. The chat model
    // cannot switch them and would only answer "I'm not able to".
    const deviceCmd = matchCommand(text) as { command: { name: string }; args: { target: 'light' | 'fan' | 'all'; state: 'on' | 'off' } } | null;
    if (deviceCmd?.command.name === 'device') {
      const { target, state } = deviceCmd.args;
      const at = new Date().toISOString();
      set((s) => ({ sendError: null, status: 'ready', messages: [...s.messages, { key: nextKey(), role: 'user', content: text, createdAt: at }] }));
      saveLocalHistory(get().messages);
      const res = (await pcAction({ action: 'device', target, state }, { timeoutMs: 20_000 })) as { ok: boolean; code: string; message?: string };
      const what = target === 'fan' ? 'Fan' : target === 'all' ? 'Light aur fan' : 'Light';
      const line = res.ok
        ? `✅ ${what} ${state === 'on' ? 'on' : 'off'} kar diya.`
        : res.code === 'offline'
          ? `⚠️ ${what} ${state} nahi ho paya: Jarvis server nahi chal raha.`
          : `⚠️ ${what} ${state} nahi ho paya: ${res.code === 'no_device' ? 'Arduino USB se juda nahi mila.' : res.message ?? res.code}`;
      set((s) => ({ messages: [...s.messages, { key: nextKey(), role: 'assistant', content: line, createdAt: new Date().toISOString(), provider: null }] }));
      saveLocalHistory(get().messages);
      if (get().voiceOn) speakSentence(line, { merge: false });
      return;
    }
    // Saved contacts ("papa ko call karo", "Rahul ko WhatsApp bhejo ki ..."): handled in the browser with a
    // confirmation; numbers never go to the AI. Each line is shown (and spoken) as a reply.
    let userShown = false;
    const handled = handleContactUtterance(text, (line) => {
      const at = new Date().toISOString();
      set((s) => ({
        sendError: null,
        status: 'ready',
        messages: [
          ...s.messages,
          ...(userShown ? [] : [{ key: nextKey(), role: 'user' as const, content: text, createdAt: at }]),
          { key: nextKey(), role: 'assistant' as const, content: line, createdAt: at, provider: null },
        ],
      }));
      userShown = true;
      saveLocalHistory(get().messages);
      if (options?.speak || get().voiceOn) speakSentence(line, { merge: false });
    });
    if (handled) return;
    // Screen questions: a frame goes with the question only while SCREEN mode is on. Naming the
    // screen while it is not shared gets a fixed answer instead of a guess.
    const intent = options?.screen ? 'screen' : screenIntent(text);
    const sharing = isScreenSharing();
    if (intent === 'screen' && !sharing) {
      const now = new Date().toISOString();
      set((s) => ({
        sendError: null,
        status: 'ready',
        messages: [
          ...s.messages,
          { key: nextKey(), role: 'user', content: text, createdAt: now },
          { key: nextKey(), role: 'assistant', content: SCREEN_OFF_LINE, createdAt: now, provider: null },
        ],
      }));
      saveLocalHistory(get().messages);
      if (options?.speak || get().voiceOn) speakSentence(SCREEN_OFF_LINE, { merge: false });
      return;
    }
    const looking = Boolean(intent) && sharing;
    beginIfIdle();
    const history = historyFor(get().messages);
    const now = new Date().toISOString();
    const assistantKey = nextKey();
    set((s) => ({
      sendError: null,
      streaming: true,
      waiting: true,
      acked: false,
      status: 'ready',
      messages: [
        ...s.messages,
        { key: nextKey(), role: 'user', content: text, createdAt: now },
        { key: assistantKey, role: 'assistant', content: '', createdAt: now, pending: true },
      ],
    }));

    const patchAssistant = (fn: (m: UiMessage) => UiMessage) =>
      set((s) => ({ messages: s.messages.map((m) => (m.key === assistantKey ? fn(m) : m)) }));

    const jarvis = useJarvisStore.getState();
    controller = new AbortController();
    jarvis.setSpeaking('stream', true);
    // Speak each sentence as soon as it has fully streamed (no waiting for the whole reply).
    const speakReply = Boolean(options?.speak) || get().voiceOn;
    let spoken = 0;
    const sentences = createSentenceStream((sentence) => {
      // The first sentence starts at once (even a two-word "Ho gaya."); later short ones may merge.
      if (!speakReply) return;
      if (spoken === 0) markFirstSentence();
      speakSentence(sentence, { merge: spoken++ > 0 });
    });
    try {
      let image: ChatImage | undefined;
      if (looking) {
        setExecutingTask('Looking at your screen…');
        const frame = await grabFrame();
        if (!frame) throw new ApiError(0, 'NO_FRAME', 'Could not capture the screen. Try again in a moment.');
        image = { mimeType: frame.mimeType, data: frame.data };
      }
      await sendToJarvis(text, {
        signal: controller.signal,
        history,
        image,
        // SSE start announces the provider that is actually answering.
        onProvider: (provider: string) => {
          patchAssistant((m) => ({ ...m, provider }));
          if (provider && !['faq', 'cache', 'agent', 'agents', 'tasks', 'memory', 'phone', 'telegram'].includes(provider)) {
            set((s) => ({ provider: { name: provider, model: s.provider?.model ?? provider, mock: provider === 'mock' } }));
          }
        },
        // Execution log of the work agents (Files / Browser / Coder / Library), shown above the reply.
        onSteps: (steps: NonNullable<UiMessage['steps']>) => {
          if (steps.length) patchAssistant((m) => ({ ...m, steps }));
        },
        // The agent is still working: say a short "ठीक है, देखता हूँ।" (never in the saved reply).
        onAck: (line: string) => {
          if (!line || spoken > 0) return;
          set({ acked: true });
          if (speakReply) speakSentence(line, { merge: false, filler: true });
        },
        onToken: (delta: string) => {
          set({ waiting: false });
          markFirstChunk();
          patchAssistant((m) => ({ ...m, content: m.content + delta }));
          sentences.push(delta);
        },
      });
      patchAssistant((m) => ({ ...m, pending: false }));
      sentences.flush();
      if (looking) taskDone();
    } catch (err) {
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      if (looking) {
        if (aborted) clearTask();
        else taskFailed(err instanceof ApiError ? err.message : 'screen question');
      }
      if (aborted) {
        patchAssistant((m) => ({ ...m, pending: false, stopped: true }));
      } else {
        const message = err instanceof ApiError ? err.message : 'Something went wrong';
        set({ sendError: message });
        // Drop an empty assistant bubble; keep partial text if some arrived.
        set((s) => ({
          messages: s.messages
            .filter((m) => m.key !== assistantKey || m.content)
            .map((m) => (m.key === assistantKey ? { ...m, pending: false, stopped: true } : m)),
        }));
      }
    } finally {
      controller = null;
      set({ streaming: false, waiting: false });
      saveLocalHistory(get().messages);
      useJarvisStore.getState().setSpeaking('stream', false);
      if (!speakReply) resetLatency();
    }
  },

  stop() {
    controller?.abort();
    cancelSpeech();
  },

  async clear() {
    get().stop();
    // The local copy always clears, so "Clear chat" works offline too.
    saveLocalHistory([]);
    set({ messages: [], sendError: null });
    try {
      await api.chat.clear();
    } catch (err) {
      if (!(err instanceof ApiError && err.offline)) {
        set({ sendError: err instanceof ApiError ? err.message : 'Could not clear the saved history' });
      }
    }
  },

  setVoiceOn(on) {
    if (!on) cancelSpeech();
    try {
      localStorage.setItem(VOICE_KEY, on ? 'on' : 'off');
    } catch {
      // Storage blocked: the toggle still works for this session.
    }
    set({ voiceOn: on });
  },
}));

export const speechSupported = ttsSupported;
