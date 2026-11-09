/**
 * Telegram bot adapter (outgoing messages only). Jarvis can send a message to the owner's phone ("download ho gaya").
 * The bot token comes from @BotFather. The chat to message is the one that pressed START on the bot first; it is
 * found once through getUpdates and then pinned in data/telegram.json, so nobody who finds the bot later can
 * redirect messages. Nothing is ever read from Telegram as a command.
 */
import fs from 'node:fs';
import path from 'node:path';
import { AiError, BaseProvider, codeFromStatus, type KeyRetriever } from '../types.js';

const API_ROOT = 'https://api.telegram.org';
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 1000;

type TgResponse<T> = { ok: boolean; result?: T; description?: string; error_code?: number };
type Update = { message?: { chat?: { id?: number; type?: string }; from?: { is_bot?: boolean } } };

/** One incoming Telegram update, reduced to what remote control needs. A voice note has text '' and `voice` set. */
export type IncomingMessage = {
  updateId: number;
  chatId: number;
  chatType: string;
  fromBot: boolean;
  /** Telegram user id of the sender (checked against TELEGRAM_OWNER_ID). */
  fromId?: number;
  /** Sender's display name / @username (shown on access requests; never used for decisions). */
  fromName?: string;
  fromUsername?: string;
  text: string;
  voice?: { fileId: string; duration: number; mime: string };
  /** A press on an inline button (Approve / Deny on an access request). text is ''. */
  callback?: { id: string; data: string };
};
export type InlineButton = { text: string; data: string };
type RawMessage = {
  text?: string;
  chat?: { id?: number; type?: string };
  from?: { is_bot?: boolean; id?: number; first_name?: string; last_name?: string; username?: string };
  voice?: { file_id?: string; duration?: number; mime_type?: string };
  audio?: { file_id?: string; duration?: number; mime_type?: string };
};
const MAX_VOICE_BYTES = 10 * 1024 * 1024;

export class TelegramProvider extends BaseProvider {
  private chatId: number | null = null;
  /** TELEGRAM_OWNER_ID from .env: the only account the bot talks to (its private chat id is the same number). */
  private ownerId: number | null = null;

  /** Locks the bot to one Telegram account; replies and notifications always go to that chat. */
  setOwner(id: number | null): void {
    this.ownerId = id;
    if (id) this.chatId = id;
  }

  owner(): number | null {
    return this.ownerId;
  }

  constructor(
    key: KeyRetriever,
    private readonly dataDir: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    super('telegram', 'Telegram', [], key);
  }

  private get file(): string {
    return path.join(this.dataDir, 'telegram.json');
  }

  private async api<T>(token: string, method: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${API_ROOT}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Telegram.');
    }
    const data = (await res.json().catch(() => ({}))) as TgResponse<T>;
    if (!res.ok || !data.ok) throw new AiError(codeFromStatus(data.error_code ?? res.status), `Telegram: ${data.description ?? res.status}`);
    return data.result as T;
  }

  /** The pinned chat, or the first private chat that pressed START on the bot (then pinned for good). */
  private async linkedChat(token: string): Promise<number> {
    if (this.ownerId) return this.ownerId;
    if (this.chatId) return this.chatId;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { chatId?: number };
      if (typeof saved.chatId === 'number') return (this.chatId = saved.chatId);
    } catch {
      /* not linked yet */
    }
    const updates = await this.api<Update[]>(token, 'getUpdates', { limit: 20 });
    const first = updates.find((u) => u.message?.chat?.type === 'private' && u.message.from?.is_bot === false);
    const id = first?.message?.chat?.id;
    if (typeof id !== 'number') throw new AiError('SERVER', 'Open your bot in Telegram and press START, then try again.');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ chatId: id }));
    return (this.chatId = id);
  }

  /** Sends one message to the owner's phone. */
  async send(text: string): Promise<void> {
    const token = this.requireKey();
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (!clean) throw new AiError('SERVER', 'Nothing to send.');
    await this.api(token, 'sendMessage', { chat_id: await this.linkedChat(token), text: clean });
  }

  /** True when a bot token is saved. */
  hasToken(): boolean {
    return Boolean(this.key());
  }

  /** The pinned owner chat, WITHOUT contacting Telegram (null until the owner pressed START and a message was sent). */
  pinnedChat(): number | null {
    if (this.ownerId) return this.ownerId;
    if (this.chatId) return this.chatId;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { chatId?: number };
      if (typeof saved.chatId === 'number') return (this.chatId = saved.chatId);
    } catch {
      /* not linked yet */
    }
    return null;
  }

  /** Long-poll for new messages. offset -1 returns only the newest one (used to skip the backlog). */
  async poll(offset: number, timeoutSec: number): Promise<{ next: number; messages: IncomingMessage[] }> {
    const token = this.requireKey();
    const raw = await this.api<{ update_id: number; message?: RawMessage; callback_query?: { id: string; data?: string; from?: RawMessage['from']; message?: { chat?: { id?: number; type?: string } } } }[]>(
      token,
      'getUpdates',
      { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] },
      (timeoutSec + 10) * 1000,
    );
    let next = offset < 0 ? 0 : offset;
    const messages: IncomingMessage[] = [];
    for (const u of raw) {
      next = Math.max(next, u.update_id + 1);
      const cb = u.callback_query;
      if (cb && typeof cb.message?.chat?.id === 'number' && typeof cb.from?.id === 'number' && cb.data) {
        messages.push({
          updateId: u.update_id,
          chatId: cb.message.chat.id,
          chatType: cb.message.chat.type ?? '',
          fromBot: cb.from.is_bot === true,
          fromId: cb.from.id,
          text: '',
          callback: { id: cb.id, data: cb.data.slice(0, 64) },
        });
        continue;
      }
      const m = u.message;
      if (!m || typeof m.chat?.id !== 'number') continue;
      const base = { updateId: u.update_id, chatId: m.chat.id, chatType: m.chat.type ?? '', fromBot: m.from?.is_bot === true, ...(typeof m.from?.id === 'number' ? { fromId: m.from.id } : {}), fromName: [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || undefined, fromUsername: m.from?.username };
      const sound = m.voice ?? m.audio;
      if (typeof m.text === 'string') messages.push({ ...base, text: m.text });
      else if (sound?.file_id) {
        messages.push({ ...base, text: '', voice: { fileId: sound.file_id, duration: sound.duration ?? 0, mime: sound.mime_type ?? 'audio/ogg' } });
      }
    }
    return { next, messages };
  }

  /** Downloads a file the owner sent (a voice note) through getFile. */
  async downloadFile(fileId: string): Promise<Buffer> {
    const token = this.requireKey();
    const info = await this.api<{ file_path?: string; file_size?: number }>(token, 'getFile', { file_id: fileId });
    if (!info.file_path) throw new AiError('SERVER', 'Telegram did not give the file.');
    if ((info.file_size ?? 0) > MAX_VOICE_BYTES) throw new AiError('SERVER', 'Voice note is too long.');
    let res: Response;
    try {
      res = await this.fetchFn(`${API_ROOT}/file/bot${token}/${info.file_path}`, { signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Telegram.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Telegram: ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_VOICE_BYTES) throw new AiError('SERVER', 'Voice note is too long.');
    return data;
  }

  /** Replies in a specific chat (long text is cut to Telegram's limit). */
  async replyTo(chatId: number, text: string): Promise<void> {
    const token = this.requireKey();
    const clean = text.trim().slice(0, 3500);
    if (!clean) return;
    await this.api(token, 'sendMessage', { chat_id: chatId, text: clean });
  }

  /** A message with one row of inline buttons (callback_data <= 64 bytes). */
  async sendButtons(chatId: number, text: string, buttons: InlineButton[][]): Promise<void> {
    const token = this.requireKey();
    await this.api(token, 'sendMessage', {
      chat_id: chatId,
      text: text.trim().slice(0, 3500),
      reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data.slice(0, 64) }))) },
    });
  }

  /** Stops the button's loading spinner (and shows a short toast). */
  async answerCallback(id: string, text?: string): Promise<void> {
    const token = this.requireKey();
    await this.api(token, 'answerCallbackQuery', { callback_query_id: id, ...(text ? { text: text.slice(0, 190) } : {}) });
  }

  /** Sends an image file (for example a screenshot) to a chat. */
  async sendPhotoTo(chatId: number, filePath: string): Promise<void> {
    const token = this.requireKey();
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('photo', new Blob([new Uint8Array(fs.readFileSync(filePath))]), path.basename(filePath));
    let res: Response;
    try {
      res = await this.fetchFn(`${API_ROOT}/bot${token}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Telegram.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Telegram: ${res.status}`);
  }

  override async testConnection(): Promise<void> {
    const token = this.requireKey();
    await this.api(token, 'getMe');
    await this.send('Jarvis connected ✅');
  }
}