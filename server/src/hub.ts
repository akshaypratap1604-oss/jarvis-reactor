import type { WebSocket } from 'ws';

export type HubEvent =
  | { type: 'hello'; speaking: boolean; audioLevel: number; mock: boolean }
  | { type: 'system'; data: unknown }
  | { type: 'speaking:start' }
  | { type: 'speaking:end' }
  | { type: 'audioLevel'; level: number }
  | { type: 'log'; data: unknown }
  | { type: 'tasks:changed' }
  | { type: 'notes:changed' };

// Characters per second that counts as "full volume" for the token-rate audio proxy.
const FULL_SCALE_CPS = 160;
const LEVEL_TICK_MS = 80;
const RATE_WINDOW_MS = 400;
const ATTACK = 0.45;
const RELEASE = 0.12;

/**
 * Tracks connected WebSocket clients and the global "speaking" state.
 * There is no real audio on the server, so audioLevel is a smoothed 0..1 value
 * derived from how fast reply text is streaming.
 */
export class Hub {
  private clients = new Set<WebSocket>();
  private activeStreams = 0;
  private samples: { at: number; chars: number }[] = [];
  private level = 0;
  private levelTimer: NodeJS.Timeout | null = null;

  constructor(private readonly mock: boolean) {}

  get speaking() {
    return this.activeStreams > 0;
  }

  get clientCount() {
    return this.clients.size;
  }

  add(socket: WebSocket) {
    this.clients.add(socket);
    this.sendTo(socket, { type: 'hello', speaking: this.speaking, audioLevel: this.level, mock: this.mock });
    socket.on('close', () => this.clients.delete(socket));
    socket.on('error', () => this.clients.delete(socket));
  }

  broadcast(event: HubEvent) {
    const payload = JSON.stringify(event);
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) socket.send(payload);
    }
  }

  private sendTo(socket: WebSocket, event: HubEvent) {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }

  /** Call when a reply starts streaming. Returns handlers for that one stream. */
  beginSpeaking() {
    this.activeStreams += 1;
    if (this.activeStreams === 1) {
      this.broadcast({ type: 'speaking:start' });
      this.startLevelTimer();
    }
    let ended = false;
    return {
      tick: (chars: number) => {
        if (!ended && chars > 0) this.samples.push({ at: Date.now(), chars });
      },
      end: () => {
        if (ended) return;
        ended = true;
        this.activeStreams = Math.max(0, this.activeStreams - 1);
        if (this.activeStreams === 0) {
          this.stopLevelTimer();
          this.broadcast({ type: 'speaking:end' });
        }
      },
    };
  }

  private startLevelTimer() {
    if (this.levelTimer) return;
    this.levelTimer = setInterval(() => {
      const now = Date.now();
      this.samples = this.samples.filter((s) => now - s.at <= RATE_WINDOW_MS);
      const chars = this.samples.reduce((sum, s) => sum + s.chars, 0);
      const target = Math.min(1, chars / ((RATE_WINDOW_MS / 1000) * FULL_SCALE_CPS));
      const k = target > this.level ? ATTACK : RELEASE;
      this.level += (target - this.level) * k;
      this.broadcast({ type: 'audioLevel', level: Math.round(this.level * 100) / 100 });
    }, LEVEL_TICK_MS);
  }

  private stopLevelTimer() {
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    this.samples = [];
    this.level = 0;
    this.broadcast({ type: 'audioLevel', level: 0 });
  }

  close() {
    this.stopLevelTimer();
    for (const socket of this.clients) socket.close(1001, 'server shutting down');
    this.clients.clear();
  }
}
