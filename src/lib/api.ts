/** Typed client for the Jarvis backend. All calls go through the Vite proxy (dev) or same origin (prod). */
import { getSettings } from '../store/settings';
import { contactNamesForAi } from '../store/contacts';

export type TaskStatus = 'pending' | 'in_progress' | 'completed';
export type TaskPriority = 'high' | 'medium' | 'low';
export type Task = {
  id: number;
  title: string;
  done: boolean;
  status: TaskStatus;
  estimate: string | null;
  /** ISO date-time, or null for no due date. */
  due: string | null;
  priority: TaskPriority;
  createdAt: string;
};
export type Note = { id: number; title: string; text: string; createdAt: string; updatedAt: string };
export type ChatMessage = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  provider: string | null;
  createdAt: string;
};

export type Health = {
  status: 'ok';
  version: string;
  uptimeSec: number;
  chat: { providers: string[]; mock: boolean };
  wsClients: number;
  time: string;
};

export type SystemStats = {
  cpu: { load: number; cores: number; model: string | null; ghz: number | null };
  /** load is null when the GPU driver does not report it. */
  gpu: { name: string; load: number | null; memUsedMb: number | null; memTotalMb: number | null } | null;
  memory: { usedPercent: number; usedBytes: number; totalBytes: number };
  disk: { usedPercent: number; usedBytes: number; totalBytes: number };
  battery: { percent: number; charging: boolean } | null;
  network: { rxBytesPerSec: number; txBytesPerSec: number };
  uptimeSec: number;
  sampledAt: string;
};

export type Weather = {
  available: boolean;
  stale: boolean;
  location: string;
  temperatureC: number | null;
  condition: string;
  humidity: number | null;
  windKph: number | null;
  pressureHpa: number | null;
  visibilityKm: number | null;
  isDay: boolean;
  updatedAt: string | null;
  reason?: string;
};

export type InboxMessage = {
  id: string;
  from: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  unread: boolean;
};
export type Inbox = { provider: string; mock: boolean; unreadCount: number; messages: InboxMessage[]; error?: string };

export type LogEvent = { id: number; at: string; level: 'info' | 'warn' | 'error'; source: 'server' | 'ui'; message: string };
export type ToolOpen = { app: string } | { url: string } | { power: 'shutdown' };
export type ToolIcon = 'globe' | 'calculator' | 'music' | 'code' | 'file' | 'power' | 'app';
export type Tool = { id: string; label: string; icon: ToolIcon; open: ToolOpen };
export type ToolResult = { id: string; ok: boolean; code: string; message: string; needsConfirm?: boolean };

// Devices (phones over adb): the dashboard's Devices option.
export type PhoneDevice = { serial: string; state: 'device' | 'unauthorized' | 'offline' | 'other'; model: string | null; transport: 'usb' | 'wifi'; active: boolean };
export type DeviceListing = { adb: boolean; devices: PhoneDevice[]; active: string | null };
export type PhoneKey = 'home' | 'back' | 'recent' | 'power' | 'volume_up' | 'volume_down';
export type PhoneAction =
  | { action: 'call'; number: string; confirm?: boolean }
  | { action: 'end_call' }
  | { action: 'whatsapp_message'; number: string; text: string; confirm?: boolean }
  | { action: 'whatsapp_call'; number: string; confirm?: boolean }
  | { action: 'open_app'; name: string }
  | { action: 'open_url'; url: string }
  | { action: 'key'; key: PhoneKey }
  | { action: 'instagram_message'; username: string; text: string; confirm?: boolean }
  | { action: 'screenshot' };
/** A saved contact (server: data/contacts.json, shared with the Telegram bot). Numbers are E.164. */
export type ServerContact = { id: string; name: string; aliases: string[]; phone: string; whatsapp: string; whatsappSame: boolean; instagram: string };
export type ContactBody = Omit<ServerContact, 'id'>;
export type ImportResult = { added: number; skipped: number; invalid: number; items: ServerContact[] };

/** Shared activity log (Telegram bot + dashboard + voice). Numbers in text are already masked by the server. */
export type ActivitySource = 'telegram' | 'dashboard' | 'voice';
export type ActivityType = 'task' | 'command' | 'message' | 'call' | 'status';
export type ActivityStatus = 'pending' | 'running' | 'done' | 'failed';
export type Activity = { id: number; at: string; updatedAt: string; source: ActivitySource; type: ActivityType; text: string; status: ActivityStatus; result?: string; image?: boolean };
/** TELEGRAM ACCESS (server/data/telegram-users.json). */
export type TgPermission = 'chat' | 'search' | 'media' | 'reminder' | 'home' | 'comms' | 'agents-view' | 'pc' | 'phone' | 'coding';
export type TgRole = 'admin' | 'trusted' | 'guest';
export type TgUser = { id: number; name: string; username: string; role: TgRole; permissions: TgPermission[]; addedAt: string; expiresAt: string | null; blocked: boolean; lastActive: string | null };
export type TgRequest = { id: number; name: string; username: string; firstMessage: string; at: string; count: number };
export type TgLog = { at: string; userId: number; name: string; command: string; allowed: boolean; reason?: string };
export type TgAccess = { ownerId: number | null; users: TgUser[]; requests: TgRequest[]; log: TgLog[]; permissions: TgPermission[]; sensitive: TgPermission[]; roleDefaults: Record<TgRole, TgPermission[]> };

export type TelegramStatus = { configured: boolean; linked: boolean; ownerLocked: boolean; connected: boolean; lastOkAt: string | null };

export type PhoneResult = { ok: boolean; code: string; message: string; needsConfirm?: boolean; address?: string; path?: string };

export type DriveFile = { name: string; size: number; mtime: string };
export type DriveListing = {
  files: DriveFile[];
  storage: { totalBytes: number; usedBytes: number; freeBytes: number; driveBytes: number };
  limits: { maxUploadBytes: number; allowedExtensions: string[] };
};

export type ChatHistory = { items: ChatMessage[]; provider: string; model: string; mock: boolean };

// ---- AI provider key (encrypted server-side vault). Gemini is the only provider. ----
export type AiProviderId = 'gemini' | 'openrouter' | 'groq' | 'anthropic' | 'mistral' | 'nvidia' | 'cerebras' | 'github' | 'zai' | 'deepgram' | 'telegram' | 'elevenlabs' | 'tavily' | 'supabase';
export type AiTaskId = 'chat' | 'reasoning' | 'voice_stt' | 'voice_tts' | 'image';
export type RouteConfig = { primary: AiProviderId; fallbacks: AiProviderId[] };
export type AiRoutingSettings = { updatedAt: string; chatAuto: boolean; routing: Record<AiTaskId, RouteConfig> };
export type KeyStatusEntry = { set: boolean; last4: string | null; source: 'saved' | 'env' | 'none' };
export type VaultId = AiProviderId | 'openai' | 'huggingface';
export type KeyTestResult = { ok: boolean; message: string; at: string };
/** One row of the API Key Manager: metadata only, `masked` is "AIza…9f3k". */
export type KeyInfo = {
  provider: VaultId;
  configured: boolean;
  source: 'saved' | 'env' | 'none';
  masked: string | null;
  enabled: boolean;
  status: 'active' | 'inactive' | 'failed' | 'not_configured';
  addedAt: string | null;
  lastUsedAt: string | null;
  lastTest: KeyTestResult | null;
};
export type KeyListing = { keys: KeyInfo[]; others: KeyInfo[]; /** Optional paid keys (For Better Performance). */ better?: KeyInfo[]; /** More optional free providers. */ free?: KeyInfo[]; ollama: { url: string }; encryption: string };
/** Monthly usage + cap (estimates). */
export type UsageRow = { id: string; paid: boolean; calls: number; inTokens: number; outTokens: number; costUsd: number; capUsd: number | null; pct: number | null; capped: boolean };
export type UsageSnapshot = { month: string; estimated: true; defaultCapUsd: number; providers: UsageRow[] };
/** Model router state for the Agents page. */
export type RouterMode = 'auto' | 'local' | 'fast' | 'strong' | 'top';
export type RoutingDecision = {
  at: number;
  task: AiTaskId;
  mode: RouterMode;
  provider: string;
  model: string;
  lane: 'fast' | 'cloud' | 'fallback' | 'local' | 'mock';
  private: boolean;
  skipped: { id: string; why: 'private' | 'cap' }[];
};
export type RouterState = {
  mode: RouterMode;
  modes: RouterMode[];
  chains: { chat: string[]; reasoning: string[] };
  local: string | null;
  claude: 'connected' | 'capped' | 'not_connected';
  recent: RoutingDecision[];
  usage: UsageSnapshot;
  stopped: { engaged: boolean; reason: string; at: string | null };
};
/** Approval queue item (risky actions wait here for the owner). */
export type Approval = { id: string; kind: string; title: string; detail: string; source: string; status: 'pending' | 'approved' | 'rejected'; createdAt: string; decidedAt: string | null };
export type KeyStatusResponse = { providers: Record<AiProviderId, KeyStatusEntry>; routing: AiRoutingSettings['routing']; chatAuto: boolean };

export const AI_PROVIDERS: { id: AiProviderId; label: string; keyUrl: string; envVar: string }[] = [
  { id: 'gemini', label: 'Gemini (Google)', keyUrl: 'https://aistudio.google.com/apikey', envVar: 'GEMINI_API_KEY' },
  { id: 'openrouter', label: 'OpenRouter (chat backup)', keyUrl: 'https://openrouter.ai/keys', envVar: 'OPENROUTER_API_KEY' },
  { id: 'groq', label: 'Groq (fastest chat)', keyUrl: 'https://console.groq.com/keys', envVar: 'GROQ_API_KEY' },
  { id: 'telegram', label: 'Telegram bot (phone messages)', keyUrl: 'https://t.me/BotFather', envVar: 'TELEGRAM_BOT_TOKEN' },
  { id: 'deepgram', label: 'Deepgram (Hindi+English hearing)', keyUrl: 'https://console.deepgram.com/', envVar: 'DEEPGRAM_API_KEY' },
  { id: 'elevenlabs', label: 'ElevenLabs (one male voice)', keyUrl: 'https://elevenlabs.io/app/settings/api-keys', envVar: 'ELEVENLABS_API_KEY' },
  { id: 'tavily', label: 'Tavily (web search)', keyUrl: 'https://app.tavily.com/home', envVar: 'TAVILY_API_KEY' },
  { id: 'supabase', label: 'Supabase (long-term memory, service key)', keyUrl: 'https://supabase.com/dashboard/project/_/settings/api-keys', envVar: 'SUPABASE_SERVICE_KEY' },
];

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
  get offline() {
    return this.status === 0;
  }
}

const DEFAULT_TIMEOUT_MS = 10_000;

async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = await res.json();
    if (body?.error?.message) return new ApiError(res.status, body.error.code ?? 'ERROR', body.error.message);
  } catch {
    // Non-JSON body: the Vite proxy returns HTML/text when the backend is down.
  }
  // The API always answers with a JSON error envelope, so a 5xx without one came from
  // the dev proxy (or a gateway) because the backend is unreachable.
  if (res.status >= 500) return new ApiError(0, 'OFFLINE', 'Backend is offline');
  return new ApiError(res.status, 'HTTP_ERROR', `Request failed (${res.status})`);
}

async function request<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...rest } = init;
  const signals = [AbortSignal.timeout(timeoutMs), rest.signal].filter(Boolean) as AbortSignal[];
  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      signal: AbortSignal.any(signals),
      headers: rest.body && !(rest.body instanceof FormData) ? { 'Content-Type': 'application/json', ...rest.headers } : rest.headers,
    });
  } catch (err) {
    if (rest.signal?.aborted) throw err;
    throw new ApiError(0, 'OFFLINE', 'Backend is offline');
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const json = (body: unknown) => JSON.stringify(body);
/** Names from Personalization (store/settings.ts) for the AI's system prompt. */
const personaForChat = () => {
  const { assistantName, userName } = getSettings();
  // Contact names and aliases only (never numbers): the AI recognises who is meant; calls run locally.
  return { assistantName, userName, contacts: contactNamesForAi() };
};

export const api = {
  health: (signal?: AbortSignal) => request<Health>('/api/health', { signal, timeoutMs: 4000 }),
  system: (signal?: AbortSignal) => request<SystemStats>('/api/system', { signal }),
  weather: (signal?: AbortSignal) => request<Weather>('/api/weather', { signal }),
  inbox: (signal?: AbortSignal) => request<Inbox>('/api/inbox', { signal }),
  devices: {
    list: (signal?: AbortSignal) => request<DeviceListing>('/api/devices', { signal, timeoutMs: 20_000 }),
    select: (serial: string) => request<DeviceListing>('/api/devices/select', { method: 'POST', body: json({ serial }), timeoutMs: 20_000 }),
    connect: (address: string) => request<PhoneResult>('/api/devices/connect', { method: 'POST', body: json({ address }), timeoutMs: 20_000 }),
    disconnect: (serial: string) => request<PhoneResult>('/api/devices/disconnect', { method: 'POST', body: json({ serial }) }),
    wireless: (serial: string) => request<PhoneResult>('/api/devices/wireless', { method: 'POST', body: json({ serial }), timeoutMs: 40_000 }),
    /** source: who asked, for the shared activity log ("voice" from the voice flow, else the dashboard). */
    act: (action: PhoneAction, source: 'dashboard' | 'voice' = 'dashboard') =>
      request<PhoneResult>('/api/devices/action', { method: 'POST', body: json(action), timeoutMs: 40_000, headers: { 'X-Jarvis-Source': source } }),
  },
  contacts: {
    list: (signal?: AbortSignal) => request<{ items: ServerContact[] }>('/api/contacts', { signal }),
    create: (body: ContactBody) => request<ServerContact>('/api/contacts', { method: 'POST', body: json(body) }),
    update: (id: string, body: ContactBody) => request<ServerContact>(`/api/contacts/${encodeURIComponent(id)}`, { method: 'PUT', body: json(body) }),
    remove: (id: string) => request<void>(`/api/contacts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    import: (contacts: unknown[]) => request<ImportResult>('/api/contacts/import', { method: 'POST', body: json({ contacts }), timeoutMs: 20_000 }),
  },
  telegramAccess: {
    get: (signal?: AbortSignal) => request<TgAccess>('/api/telegram/access', { signal }),
    add: (body: { id: number; name: string; username?: string; role: 'trusted' | 'guest'; expires: '1d' | '1w' | 'never' }) =>
      request<TgUser>('/api/telegram/access/users', { method: 'POST', body: json(body) }),
    update: (id: number, patch: Partial<Pick<TgUser, 'role' | 'permissions' | 'blocked' | 'expiresAt' | 'name'>>) =>
      request<TgUser>(`/api/telegram/access/users/${id}`, { method: 'PATCH', body: json(patch) }),
    remove: (id: number) => request<void>(`/api/telegram/access/users/${id}`, { method: 'DELETE' }),
    approve: (id: number, role: 'trusted' | 'guest') => request<TgUser>(`/api/telegram/access/requests/${id}/approve`, { method: 'POST', body: json({ role }) }),
    deny: (id: number) => request<{ ok: boolean }>(`/api/telegram/access/requests/${id}/deny`, { method: 'POST', body: json({}) }),
    block: (id: number) => request<TgUser>(`/api/telegram/access/requests/${id}/block`, { method: 'POST', body: json({}) }),
    blockAll: () => request<{ blocked: number }>('/api/telegram/access/block-all', { method: 'POST', body: json({}) }),
  },
  activity: {
    list: (signal?: AbortSignal) => request<{ items: Activity[]; telegram: TelegramStatus }>('/api/activity', { signal }),
    imageUrl: (id: number) => `/api/activity/${id}/image`,
  },

  tasks: {
    list: (signal?: AbortSignal) => request<{ items: Task[] }>('/api/tasks', { signal }),
    create: (input: { title: string; status?: TaskStatus; estimate?: string | null; due?: string | null; priority?: TaskPriority }) =>
      request<Task>('/api/tasks', { method: 'POST', body: json(input) }),
    update: (id: number, patch: Partial<Pick<Task, 'title' | 'done' | 'status' | 'estimate' | 'due' | 'priority'>>) =>
      request<Task>(`/api/tasks/${id}`, { method: 'PATCH', body: json(patch) }),
    remove: (id: number) => request<void>(`/api/tasks/${id}`, { method: 'DELETE' }),
  },

  notes: {
    list: (q?: string, signal?: AbortSignal) =>
      request<{ items: Note[] }>(q ? `/api/notes?q=${encodeURIComponent(q)}` : '/api/notes', { signal }),
    create: (input: { title: string; text: string }) => request<Note>('/api/notes', { method: 'POST', body: json(input) }),
    update: (id: number, patch: { title?: string; text?: string }) =>
      request<Note>(`/api/notes/${id}`, { method: 'PATCH', body: json(patch) }),
    remove: (id: number) => request<void>(`/api/notes/${id}`, { method: 'DELETE' }),
  },

  tools: {
    list: (signal?: AbortSignal) => request<{ tools: Tool[] }>('/api/tools', { signal }),
    open: (id: string, confirm = false) => request<ToolResult>('/api/tools/open', { method: 'POST', body: json({ id, confirm }), timeoutMs: 20_000 }),
    save: (tools: Tool[]) => request<{ tools: Tool[] }>('/api/tools', { method: 'PUT', body: json({ tools }) }),
  },

  events: {
    list: (limit = 50, signal?: AbortSignal) => request<{ events: LogEvent[] }>(`/api/events?limit=${limit}`, { signal }),
    add: (level: LogEvent['level'], message: string) => request<void>('/api/events', { method: 'POST', body: json({ level, message }) }),
  },

  files: {
    list: (signal?: AbortSignal) => request<DriveListing>('/api/files', { signal }),
    downloadUrl: (name: string) => `/api/files/${encodeURIComponent(name)}`,
    remove: (name: string) => request<void>(`/api/files/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    /** Uses XHR because fetch cannot report upload progress. */
    upload(file: File, onProgress?: (fraction: number) => void): { promise: Promise<DriveFile>; abort: () => void } {
      const xhr = new XMLHttpRequest();
      const promise = new Promise<DriveFile>((resolve, reject) => {
        xhr.open('POST', '/api/files');
        xhr.responseType = 'json';
        xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response as DriveFile);
          const body = xhr.response as { error?: { code?: string; message?: string } } | null;
          if (!body?.error && xhr.status >= 500) return reject(new ApiError(0, 'OFFLINE', 'Backend is offline'));
          reject(new ApiError(xhr.status, body?.error?.code ?? 'HTTP_ERROR', body?.error?.message ?? `Upload failed (${xhr.status})`));
        };
        xhr.onerror = () => reject(new ApiError(0, 'OFFLINE', 'Backend is offline'));
        xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
        const form = new FormData();
        form.append('file', file, file.name);
        xhr.send(form);
      });
      return { promise, abort: () => xhr.abort() };
    },
  },

  chat: {
    history: (signal?: AbortSignal) => request<ChatHistory>('/api/chat/history', { signal }),
    clear: () => request<void>('/api/chat/history', { method: 'DELETE' }),
  },

  router: {
    get: (signal?: AbortSignal) => request<RouterState>('/api/router', { signal }),
    setMode: (mode: RouterMode) => request<RouterState>('/api/router/mode', { method: 'PUT', body: json({ mode }) }),
    setStopped: (engaged: boolean) => request<RouterState>('/api/router/stop', { method: 'PUT', body: json({ engaged }) }),
  },
  studio: {
    media: () => request<{ items: import('../studio/editor/model').MediaItem[] }>('/api/studio/media'),
    setLicense: (id: string, license: import('../studio/editor/model').License) =>
      request<import('../studio/editor/model').MediaItem>(`/api/studio/media/${id}`, { method: 'PATCH', body: json({ license }) }),
    removeMedia: (id: string) => request<void>(`/api/studio/media/${id}`, { method: 'DELETE' }),
    projects: () => request<{ items: { id: string; name: string; updatedAt: string }[] }>('/api/studio/projects'),
    project: (id: string) => request<import('../studio/editor/model').Project>(`/api/studio/projects/${id}`),
    saveProject: (p: import('../studio/editor/model').Project) =>
      request<import('../studio/editor/model').Project>(`/api/studio/projects/${p.id}`, { method: 'PUT', body: json(p) }),
    startExport: (p: import('../studio/editor/model').Project, crf?: number) =>
      request<import('../studio/editor/model').ExportJob>('/api/studio/export', { method: 'POST', body: json({ project: p, crf }) }),
    job: (id: string) => request<import('../studio/editor/model').ExportJob>(`/api/studio/export/${id}`),
    cancelExport: (id: string) => request<{ cancelled: boolean }>(`/api/studio/export/${id}/cancel`, { method: 'POST' }),
    exports: () => request<{ items: import('../studio/editor/model').ExportItem[] }>('/api/studio/exports'),
    removeExport: (id: string) => request<void>(`/api/studio/exports/${id}`, { method: 'DELETE' }),
  },
  approvals: {
    list: (signal?: AbortSignal) => request<{ items: Approval[]; pending: number }>('/api/approvals', { signal }),
    add: (item: { kind: string; title: string; detail?: string; source?: string }) => request<Approval>('/api/approvals', { method: 'POST', body: json(item) }),
    decide: (id: string, verb: 'approve' | 'reject') => request<Approval>(`/api/approvals/${encodeURIComponent(id)}/${verb}`, { method: 'POST' }),
  },
  usage: {
    get: (signal?: AbortSignal) => request<UsageSnapshot>('/api/usage', { signal }),
    setCap: (provider: 'anthropic', capUsd: number) => request<UsageSnapshot>(`/api/usage/cap/${provider}`, { method: 'PUT', body: json({ capUsd }) }),
  },
  keys: {
    status: (signal?: AbortSignal) => request<KeyStatusResponse>('/api/keys/status', { signal }),
    save: (provider: AiProviderId, key: string) =>
      request<{ provider: string; status: KeyStatusEntry }>(`/api/keys/${provider}`, { method: 'PUT', body: json({ key }) }),
    remove: (provider: AiProviderId) => request<void>(`/api/keys/${provider}`, { method: 'DELETE' }),
    test: (provider: AiProviderId) =>
      request<{ provider: AiProviderId; ok: boolean; code?: string }>(`/api/keys/${provider}/test`, { method: 'POST' }),
    // API Key Manager: the server only ever returns masked keys and metadata.
    list: (signal?: AbortSignal) => request<KeyListing>('/api/keys', { signal }),
    add: (provider: VaultId, key: string) => request<KeyInfo>(`/api/keys/${provider}`, { method: 'POST', body: json({ key }) }),
    setEnabled: (provider: VaultId, enabled: boolean) =>
      request<KeyInfo>(`/api/keys/${provider}`, { method: 'PATCH', body: json({ enabled }) }),
    delete: (provider: VaultId) => request<void>(`/api/keys/${provider}`, { method: 'DELETE' }),
    testOne: (provider: VaultId) =>
      request<{ provider: VaultId; ok: boolean; message: string; at: string | null; info: KeyInfo }>(`/api/keys/${provider}/test`, { method: 'POST', timeoutMs: 20_000 }),
    testAll: () =>
      request<KeyListing & { results: { provider: VaultId; ok: boolean; message: string }[]; ollamaTest: { ok: boolean; message: string } }>(
        '/api/keys/test-all',
        { method: 'POST', timeoutMs: 30_000 },
      ),
    setOllamaUrl: (url: string) => request<KeyListing>('/api/keys/ollama', { method: 'PUT', body: json({ url }) }),
    testOllama: () => request<{ ok: boolean; message: string }>('/api/keys/ollama/test', { method: 'POST' }),
    routing: () => request<AiRoutingSettings>('/api/settings/routing'),
    saveRouting: (patch: { chatAuto?: boolean; routing?: Partial<Record<AiTaskId, RouteConfig>> }) =>
      request<AiRoutingSettings>('/api/settings/routing', { method: 'PUT', body: json(patch) }),
  },
};

/** One step a server agent took (Files / Browser / Coder / Library): shown as the reply's execution log. */
export type AgentStepLine = { agent: string; type: 'thought' | 'action' | 'result' | 'error'; text: string };

export type ChatStreamHandlers = {
  /** What the agents did for this reply (before the reply text). */
  onSteps?: (steps: AgentStepLine[]) => void;
  onStart?: (info: { provider: string; model: string; mock: boolean }) => void;
  onDelta: (text: string) => void;
  onDone?: (info: { message: ChatMessage | null; stopReason: string }) => void;
  /** The agent is still working (> 2 s): a short line to say meanwhile ("ठीक है, देखता हूँ।"). */
  onAck?: (text: string) => void;
};

/** POST /api/chat and consume the SSE stream. Rejects with ApiError on failure, AbortError when aborted. */
/** One conversation turn sent with a chat request (the server uses the last 20). */
export type ChatHistoryTurn = { role: 'user' | 'model'; text: string };
/** A screen frame sent with one question (base64 without the data: prefix). */
export type ChatImage = { mimeType: 'image/jpeg'; data: string };

export async function streamChat(
  message: string,
  handlers: ChatStreamHandlers,
  signal: AbortSignal,
  history?: ChatHistoryTurn[],
  image?: ChatImage,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      // Personalization: the server puts these names into the AI's system prompt.
      body: json({ message, persona: personaForChat(), ...(history ? { history } : {}), ...(image ? { image } : {}) }),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new ApiError(0, 'OFFLINE', 'Backend is offline');
  }
  if (!res.ok || !res.body) throw await toApiError(res);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        let event = 'message';
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        const payload = data ? JSON.parse(data) : {};
        if (event === 'start') handlers.onStart?.(payload);
        else if (event === 'delta') handlers.onDelta(String(payload.text ?? ''));
        else if (event === 'ack') handlers.onAck?.(String(payload.text ?? ''));
        else if (event === 'steps') handlers.onSteps?.(Array.isArray(payload.steps) ? (payload.steps as AgentStepLine[]) : []);
        else if (event === 'done') {
          finished = true;
          handlers.onDone?.(payload);
        } else if (event === 'error') throw new ApiError(502, 'CHAT_ERROR', String(payload.message ?? 'Chat failed'));
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!finished && !signal.aborted) throw new ApiError(0, 'STREAM_INTERRUPTED', 'The reply was interrupted');
}

export const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};