import { useEffect } from 'react';
import type { Activity, ServerContact, TelegramStatus } from './api';
import { useActivityStore } from '../store/activity';
import { useContactsStore } from '../store/contacts';
import { useChatStore } from '../store/chat';
import { useAccessStore } from '../store/telegramAccess';
import type { TgAccess } from './api';
import { useAgentsStore, type AgentEvent, type AgentHealthMap, type ServerAgentState } from '../agents/store';
import { applyHealth } from '../agents/health';

type ChatMirror = { id: number; role: 'user' | 'assistant'; content: string; provider: string; createdAt: string };
const REOPEN_MS = 4000;

/**
 * One EventSource to GET /api/activity/stream for the whole app: the shared activity log (Telegram bot +
 * dashboard + voice), the contact book, the bot's online state and the bot's chat turns, all live.
 * The browser reconnects by itself and sends Last-Event-ID, so the server replays exactly what was missed.
 * If the server refused the stream (backend down behind the dev proxy), it is reopened after a pause.
 */
export function useActivityStream() {
  useEffect(() => {
    if (typeof EventSource === 'undefined') return undefined;
    let es: EventSource | null = null;
    let timer: number | undefined;
    let disposed = false;
    const store = useActivityStore.getState;
    const parse = <T,>(e: Event): T | null => {
      try {
        return JSON.parse((e as MessageEvent<string>).data) as T;
      } catch {
        return null;
      }
    };

    const open = () => {
      if (disposed) return;
      es = new EventSource('/api/activity/stream');
      es.onopen = () => store().setStreaming(true);
      es.addEventListener('snapshot', (e) => {
        const data = parse<{ items: Activity[] }>(e);
        if (data) store().snapshot(data.items);
      });
      es.addEventListener('activity', (e) => {
        const entry = parse<Activity>(e);
        if (entry) store().upsert(entry);
      });
      es.addEventListener('contacts', (e) => {
        const list = parse<ServerContact[]>(e);
        if (list) useContactsStore.getState().setAll(list);
      });
      es.addEventListener('telegram', (e) => {
        const st = parse<TelegramStatus>(e);
        if (st) store().setTelegram(st);
      });
      es.addEventListener('access', (e) => {
        const snap = parse<TgAccess>(e);
        if (snap) useAccessStore.getState().set(snap);
      });
      es.addEventListener('agents', (e) => {
        const states = parse<ServerAgentState[]>(e);
        if (states) useAgentsStore.getState().syncStates(states);
      });
      es.addEventListener('agent-health', (e) => {
        const h = parse<AgentHealthMap>(e);
        if (h) void applyHealth(h);
      });
      es.addEventListener('agent-events', (e) => {
        const list = parse<AgentEvent[]>(e);
        if (list) useAgentsStore.getState().ingest(list);
      });
      es.addEventListener('agent-event', (e) => {
        const ev = parse<AgentEvent>(e);
        if (ev) useAgentsStore.getState().ingest([ev]);
      });
      es.addEventListener('chat', (e) => {
        const turns = parse<ChatMirror[]>(e);
        if (turns) useChatStore.getState().mirror(turns);
      });
      es.onerror = () => {
        store().setStreaming(false);
        if (es?.readyState === EventSource.CLOSED) {
          es = null;
          timer = window.setTimeout(open, REOPEN_MS);
        }
      };
    };

    // Moves contacts an older version saved in this browser to the server (once), then loads the list.
    void useContactsStore.getState().load();
    timer = window.setTimeout(open, 0); // StrictMode mounts twice in dev: do not open-then-close at once
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      es?.close();
      store().setStreaming(false);
    };
  }, []);
}
