import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import ws from '@fastify/websocket';
import { afterEach, describe, expect, it } from 'vitest';
import { parseDeepgramMessage, sttLiveRoutes, type UpstreamSocket } from '../src/routes/stt-live.js';

class FakeUpstream extends EventEmitter {
  readyState = 0;
  sent: Buffer[] = [];
  send(data: Buffer | string) {
    this.sent.push(Buffer.from(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.emit('open');
  }
}

const dg = (over: Record<string, unknown>) =>
  JSON.stringify({ type: 'Results', is_final: false, speech_final: false, channel: { alternatives: [{ transcript: 'hello', confidence: 0.9 }] }, ...over });

describe('parseDeepgramMessage', () => {
  it('reads interim, final and speech-final transcripts', () => {
    expect(parseDeepgramMessage(dg({}))).toEqual({ type: 'result', text: 'hello', final: false, speechFinal: false, confidence: 0.9 });
    expect(parseDeepgramMessage(dg({ is_final: true, speech_final: true }))).toMatchObject({ final: true, speechFinal: true });
  });
  it('ignores empty transcripts, other message types and junk', () => {
    expect(parseDeepgramMessage(dg({ channel: { alternatives: [{ transcript: '  ' }] } }))).toBeNull();
    expect(parseDeepgramMessage(JSON.stringify({ type: 'Metadata' }))).toBeNull();
    expect(parseDeepgramMessage('not json')).toBeNull();
  });
});

describe('/ws/stt', () => {
  const apps: ReturnType<typeof Fastify>[] = [];
  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();
  });

  async function build(key: string | undefined, upstream = new FakeUpstream()) {
    const app = Fastify({ logger: false });
    await app.register(ws, { options: { maxPayload: 65536 } });
    await app.register(sttLiveRoutes, {
      getKey: () => key,
      allowedOrigins: ['http://localhost:5173'],
      connect: () => upstream as unknown as UpstreamSocket,
    });
    await app.ready();
    apps.push(app);
    return { app, upstream };
  }

  it('closes with 4001 when there is no Deepgram key', async () => {
    const { app } = await build(undefined);
    const socket = await app.injectWS('/ws/stt');
    const code = await new Promise<number>((resolve) => socket.on('close', (c: number) => resolve(c)));
    expect(code).toBe(4001);
  });

  it('queues audio until Deepgram is open, then relays it and sends transcripts back', async () => {
    const { app, upstream } = await build('dg-key');
    const socket = await app.injectWS('/ws/stt');
    socket.send(Buffer.from([1, 2, 3]));
    await new Promise((r) => setTimeout(r, 30));
    expect(upstream.sent).toHaveLength(0);
    upstream.open();
    expect(upstream.sent.map((b) => [...b])).toEqual([[1, 2, 3]]);
    socket.send(Buffer.from([4]));
    await new Promise((r) => setTimeout(r, 30));
    expect(upstream.sent).toHaveLength(2);

    const got = new Promise<string>((resolve) => socket.on('message', (d: Buffer) => resolve(d.toString())));
    upstream.emit('message', Buffer.from(dg({ is_final: true, speech_final: true })));
    expect(JSON.parse(await got)).toMatchObject({ type: 'result', text: 'hello', speechFinal: true });
  });

  it('closes with 4002 when Deepgram fails', async () => {
    const { app, upstream } = await build('dg-key');
    const socket = await app.injectWS('/ws/stt');
    const code = new Promise<number>((resolve) => socket.on('close', (c: number) => resolve(c)));
    upstream.emit('error');
    expect(await code).toBe(4002);
  });
});

void fs, os, path;
