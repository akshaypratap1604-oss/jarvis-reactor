import { useEffect } from 'react';
import { useJarvisStore } from '../store/jarvis';
import { useLogStore } from '../store/log';
import type { LogEvent, SystemStats } from './api';

type ServerEvent =
  | { type: 'hello'; speaking: boolean; audioLevel: number; mock: boolean }
  | { type: 'system'; data: SystemStats }
  | { type: 'speaking:start' }
  | { type: 'speaking:end' }
  | { type: 'audioLevel'; level: number }
  | { type: 'log'; data: LogEvent }
  | { type: 'tasks:changed' }
  | { type: 'notes:changed' };

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 10_000;

/**
 * Keeps one WebSocket to /ws open for the whole app (both views), reconnecting with backoff.
 * Feeds connection status, system stats and speaking/audioLevel into the store.
 */
export function useRealtimeConnection() {
  useEffect(() => {
    const store = useJarvisStore.getState;
    let socket: WebSocket | null = null;
    let retryMs = MIN_RETRY_MS;
    let retryTimer: number | undefined;
    let disposed = false;

    const handle = (event: ServerEvent) => {
      const s = store();
      switch (event.type) {
        case 'hello':
          s.setChatMock(event.mock);
          s.setSpeaking('server', event.speaking);
          break;
        case 'system':
          s.setSystem(event.data);
          break;
        case 'speaking:start':
          s.setSpeaking('server', true);
          break;
        case 'speaking:end':
          s.setSpeaking('server', false);
          break;
        case 'audioLevel':
          if (!s.speakingSources.tts) s.setAudioLevel(event.level);
          break;
        case 'log':
          useLogStore.getState().push(event.data);
          break;
        case 'tasks:changed':
          // A task was added by voice or chat: the TASKS card reloads.
          window.dispatchEvent(new Event('jarvis:tasks-changed'));
          break;
        case 'notes:changed':
          window.dispatchEvent(new Event('jarvis:notes-changed'));
          break;
      }
    };

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
      socket.onopen = () => {
        retryMs = MIN_RETRY_MS;
        store().setConnection('online');
      };
      socket.onmessage = (msg) => {
        try {
          handle(JSON.parse(String(msg.data)) as ServerEvent);
        } catch {
          // Ignore malformed frames.
        }
      };
      socket.onclose = () => {
        socket = null;
        if (disposed) return;
        store().setConnection('offline');
        store().setSpeaking('server', false);
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);
      };
      // onclose always follows onerror; nothing extra to do here.
      socket.onerror = () => {};
    };

    // Deferred one tick: React StrictMode mounts effects twice in dev, and opening then
    // immediately closing a socket mid-handshake logs a browser warning.
    retryTimer = window.setTimeout(connect, 0);
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, []);
}
