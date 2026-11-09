/**
 * Live speech-to-text: the browser streams microphone audio to /ws/stt, this relays it to Deepgram
 * (the API key never reaches the browser; a browser cannot set an Authorization header on a WebSocket)
 * and sends back small JSON results: { type: 'result', text, final, speechFinal, confidence }.
 *
 * Close codes the client understands: 4001 = no Deepgram key saved, 4002 = Deepgram unreachable / refused.
 * On either one the browser falls back to its built-in recognizer.
 */
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';

const listenUrl = (language: string) =>
  `wss://api.deepgram.com/v1/listen?model=nova-3&language=${language}&interim_results=true&smart_format=true&punctuate=true&endpointing=1200`;
const MAX_QUEUE_BYTES = 512 * 1024; // audio held back while the Deepgram socket is still opening

export interface LiveResult {
  type: 'result';
  text: string;
  final: boolean;
  speechFinal: boolean;
  confidence: number;
}

/** Turns one Deepgram live message into our small result, or null for anything that is not a transcript. */
export function parseDeepgramMessage(raw: string): LiveResult | null {
  let msg: {
    type?: string;
    is_final?: boolean;
    speech_final?: boolean;
    channel?: { alternatives?: { transcript?: string; confidence?: number }[] };
  };
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (msg.type !== 'Results') return null;
  const alt = msg.channel?.alternatives?.[0];
  const text = alt?.transcript?.trim() ?? '';
  if (!text) return null;
  return {
    type: 'result',
    text,
    final: msg.is_final === true,
    speechFinal: msg.speech_final === true,
    confidence: typeof alt?.confidence === 'number' ? alt.confidence : 0,
  };
}

export interface UpstreamSocket {
  readyState: number;
  send(data: Buffer | string): void;
  close(): void;
  on(event: 'open' | 'close' | 'error', cb: () => void): void;
  on(event: 'message', cb: (data: Buffer) => void): void;
}

export interface SttLiveOptions {
  getKey: () => string | undefined;
  allowedOrigins: string[];
  /** Test seam: open the upstream socket. */
  connect?: (url: string, key: string) => UpstreamSocket;
}

const defaultConnect = (url: string, key: string): UpstreamSocket =>
  new WebSocket(url, { headers: { Authorization: `Token ${key}` } }) as unknown as UpstreamSocket;

export async function sttLiveRoutes(app: FastifyInstance, opts: SttLiveOptions): Promise<void> {
  const allowed = new Set(opts.allowedOrigins);
  const connect = opts.connect ?? defaultConnect;

  app.get('/ws/stt', { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    const sameHost = origin && req.headers.host && new URL(origin).host === req.headers.host;
    if (origin && !allowed.has(origin) && !sameHost) {
      socket.close(1008, 'origin not allowed');
      return;
    }
    const key = opts.getKey();
    if (!key) {
      socket.close(4001, 'no deepgram key');
      return;
    }

    // hi = Hindi speaker (also understands the English words mixed in); multi = Hindi + English auto-detect.
    const asked = (req.query as { lang?: string }).lang;
    const upstream = connect(listenUrl(asked === 'hi' || asked === 'en' ? asked : 'multi'), key);
    let queue: Buffer[] = [];
    let queued = 0;
    let closed = false;

    const shutdown = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      try {
        upstream.close();
      } catch {
        // already closed
      }
      try {
        socket.close(code, reason);
      } catch {
        // already closed
      }
    };

    upstream.on('open', () => {
      for (const chunk of queue) upstream.send(chunk);
      queue = [];
      queued = 0;
    });
    upstream.on('message', (data: Buffer) => {
      const result = parseDeepgramMessage(data.toString());
      if (result && !closed) socket.send(JSON.stringify(result));
    });
    upstream.on('error', () => shutdown(4002, 'deepgram unreachable'));
    upstream.on('close', () => shutdown(4002, 'deepgram closed'));

    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (closed || !isBinary) return;
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data);
      else if (queued + data.length <= MAX_QUEUE_BYTES) {
        queue.push(data);
        queued += data.length;
      }
    });
    socket.on('close', () => {
      closed = true;
      try {
        upstream.close();
      } catch {
        // already closed
      }
    });
  });
}
