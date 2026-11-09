/**
 * WhisperRecognition: a drop-in stand-in for the browser's SpeechRecognition that hears through the local
 * Whisper model on this PC (server /api/stt?engine=local -> faster-whisper, CUDA or CPU).
 *
 * The mic (echo cancellation + noise suppression + auto gain) is watched by a small voice-activity detector:
 * speech starts when the level rises well above the room's noise floor, and ends after
 * STT_CONFIG.VAD_END_SILENCE_MS (~700 ms) of quiet. That one sentence is sent as a 16 kHz WAV and the reply
 * comes back as a normal final `onresult` event (with confidence + language), so the call loop needs no
 * special case. While Whisper works, an interim "…" result keeps the call's silence timers happy.
 *
 * If Whisper is not running / fails / is too slow, it raises onerror({ error: 'whisper-unavailable' }) and
 * the call falls back to Deepgram or the browser recognizer by itself.
 */
import { STT_CONFIG as CFG } from '../config/callConfig';
import { getSettings } from '../store/settings';

const RATE = 16000;
const FRAME = 512; // 32 ms at 16 kHz

export const WHISPER_SUPPORTED =
  typeof window !== 'undefined' && typeof AudioContext !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof fetch === 'function';

/** GET /api/stt/status -> is local Whisper loaded? (cached for a few seconds) */
let statusCache = { at: 0, value: null };
export async function whisperStatus() {
  if (Date.now() - statusCache.at < 5000 && statusCache.value) return statusCache.value;
  try {
    const res = await fetch('/api/stt/status', { signal: AbortSignal.timeout(2000) });
    const value = res.ok ? await res.json() : null;
    statusCache = { at: Date.now(), value };
    return value;
  } catch {
    statusCache = { at: Date.now(), value: null };
    return null;
  }
}

function encodeWav(samples) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

const result = (transcript, confidence, isFinal) => Object.assign([{ transcript, confidence }], { isFinal });

/** Sends one recorded sentence to the local Whisper and returns the server's JSON. */
export async function transcribeWav(blob, signal) {
  const { assistantName, userName } = getSettings();
  const form = new FormData();
  form.append('audio', blob, 'speech.wav');
  const q = new URLSearchParams({ engine: 'local', assistant: assistantName || 'Jarvis', user: userName || '' });
  const res = await fetch(`/api/stt?${q}`, { method: 'POST', body: form, signal });
  if (!res.ok) throw Object.assign(new Error(`stt ${res.status}`), { status: res.status });
  return res.json();
}

export class WhisperRecognition {
  constructor() {
    this.lang = 'hi-IN';
    this.continuous = true;
    this.interimResults = true;
    this.maxAlternatives = 1;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.recognizer = 'whisper';
    this._aborted = false;
    this._ended = false;
    this._stream = null;
    this._ctx = null;
    this._node = null;
    this._inflight = null;
  }

  start() {
    void this._run();
  }

  abort() {
    this._aborted = true;
    this._inflight?.abort();
    this._teardown();
    this._finish();
  }

  stop() {
    this.abort();
  }

  async _run() {
    try {
      this._stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (err) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
      this._fail(denied ? 'not-allowed' : 'audio-capture');
      return;
    }
    if (this._aborted) {
      this._teardown();
      return;
    }

    let ctx;
    try {
      ctx = new AudioContext({ sampleRate: RATE }); // Chrome resamples the mic to 16 kHz for us
    } catch {
      this._fail('whisper-unavailable');
      return;
    }
    this._ctx = ctx;
    const src = ctx.createMediaStreamSource(this._stream);
    // ScriptProcessor: tiny, no extra module file; 512-sample frames (32 ms) are plenty for a VAD.
    const node = ctx.createScriptProcessor(FRAME, 1, 1);
    this._node = node;
    const sink = ctx.createGain();
    sink.gain.value = 0; // keep the graph running without playing the mic back
    src.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);

    const frameMs = (FRAME / RATE) * 1000;
    const prerollFrames = Math.ceil(CFG.VAD_PREROLL_MS / frameMs);
    const endFrames = Math.ceil(CFG.VAD_END_SILENCE_MS / frameMs);
    const maxFrames = Math.ceil(CFG.VAD_MAX_SPEECH_MS / frameMs);
    const minFrames = Math.ceil(CFG.VAD_MIN_SPEECH_MS / frameMs);
    let floor = 0.005;
    let pre = []; // recent frames before speech
    let chunks = []; // frames of the current sentence
    let speaking = false;
    let loudRun = 0; // consecutive loud frames (speech start needs 3 = ~100 ms)
    let quietRun = 0;
    let voiced = 0; // loud frames in the sentence
    let peak = 0; // loudest frame of the sentence (RMS)

    node.onaudioprocess = (e) => {
      if (this._aborted) return;
      const input = e.inputBuffer.getChannelData(0);
      const frame = new Float32Array(input);
      let sum = 0;
      for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / frame.length);
      const thr = Math.max(CFG.VAD_MIN_LEVEL, floor * CFG.VAD_FLOOR_FACTOR);
      const loud = rms > thr;
      if (!speaking) {
        floor = floor * 0.97 + Math.min(rms, thr) * 0.03; // the floor only learns from quiet frames
        pre.push(frame);
        if (pre.length > prerollFrames) pre.shift();
        loudRun = loud ? loudRun + 1 : 0;
        if (loudRun >= 3) {
          speaking = true;
          chunks = [...pre];
          pre = [];
          quietRun = 0;
          voiced = loudRun;
          this.onresult?.({ results: [result('…', 0, false)], recognizer: 'whisper' }); // "the user is talking"
        }
        return;
      }
      chunks.push(frame);
      if (loud) {
        voiced++;
        if (rms > peak) peak = rms;
        quietRun = 0;
      } else quietRun++;
      if (quietRun >= endFrames || chunks.length >= maxFrames) {
        speaking = false;
        loudRun = 0;
        const sentence = chunks;
        chunks = [];
        // Too short, or never really loud (background TV / noise): not sent to Whisper at all.
        const loudEnough = peak >= CFG.VAD_SEND_LEVEL;
        peak = 0;
        if (voiced >= minFrames && loudEnough) void this._send(sentence);
        else this.onresult?.({ results: [result('', 0, false)], recognizer: 'whisper' });
      }
    };
  }

  async _send(frames) {
    const total = frames.reduce((n, f) => n + f.length, 0);
    const samples = new Float32Array(total);
    let o = 0;
    for (const f of frames) {
      samples.set(f, o);
      o += f.length;
    }
    const ac = new AbortController();
    this._inflight = ac;
    const timer = setTimeout(() => ac.abort(), CFG.REQUEST_TIMEOUT_MS);
    const started = performance.now();
    try {
      const r = await transcribeWav(encodeWav(samples), ac.signal);
      if (this._aborted) return;
      const text = (r?.text ?? '').trim();
      const meta = {
        recognizer: 'whisper',
        language: r?.language ?? null,
        device: r?.device ?? null,
        ms: Math.round(performance.now() - started),
        serverMs: r?.ms ?? null,
        dropped: Boolean(r?.dropped),
        audioMs: Math.round((total / RATE) * 1000),
      };
      if (!text) {
        this.onresult?.({ results: [result('', 0, false)], ...meta, empty: true });
        return;
      }
      this.onresult?.({ results: [result(text, r.confidence ?? 0, true)], ...meta });
    } catch (err) {
      if (this._aborted) return;
      console.info(`[jarvis-voice] whisper request failed (${err?.status ?? err?.name ?? 'error'}): using the browser recognizer`);
      this._fail('whisper-unavailable');
    } finally {
      clearTimeout(timer);
      if (this._inflight === ac) this._inflight = null;
    }
  }

  _fail(error) {
    if (this._ended) return;
    this._teardown();
    this.onerror?.({ error });
    this._finish();
  }

  _teardown() {
    try {
      if (this._node) this._node.onaudioprocess = null;
      this._node?.disconnect();
    } catch {
      // already gone
    }
    this._node = null;
    try {
      this._stream?.getTracks().forEach((t) => t.stop());
    } catch {
      // already stopped
    }
    this._stream = null;
    this._ctx?.close().catch(() => {});
    this._ctx = null;
  }

  _finish() {
    if (this._ended) return;
    this._ended = true;
    setTimeout(() => this.onend?.(), 0);
  }
}
