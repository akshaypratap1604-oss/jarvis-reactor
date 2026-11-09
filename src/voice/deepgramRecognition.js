/**
 * DeepgramRecognition: a drop-in stand-in for the browser's SpeechRecognition that hears through Deepgram
 * (Hindi + English mixed in one sentence). It records the microphone, streams it to our server's /ws/stt
 * relay and turns the replies into the same `onresult` events the call loop already understands.
 *
 * If Deepgram cannot be used (no key saved, no internet, relay refused) it raises
 * onerror({ error: 'dg-unavailable' }) and the call falls back to the browser recognizer by itself.
 */

export const DEEPGRAM_SUPPORTED =
  typeof window !== 'undefined' &&
  typeof WebSocket !== 'undefined' &&
  typeof MediaRecorder !== 'undefined' &&
  !!navigator.mediaDevices?.getUserMedia;

const CHUNK_MS = 100;

function pickMime() {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      // try the next one
    }
  }
  return '';
}

const piece = (transcript, confidence, isFinal) => Object.assign([{ transcript, confidence }], { isFinal });

export class DeepgramRecognition {
  constructor() {
    this.lang = 'en-IN';
    this.continuous = true;
    this.interimResults = true;
    this.maxAlternatives = 1;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this._aborted = false;
    this._ended = false;
    this._gotAudio = false; // the relay accepted us (socket opened)
    this._stream = null;
    this._recorder = null;
    this._ws = null;
    this._finals = []; // finalized pieces of the sentence being spoken: [{ text, confidence }]
  }

  start() {
    void this._run();
  }

  abort() {
    this._aborted = true;
    this._teardown();
    this._finish();
  }

  stop() {
    this.abort();
  }

  async _run() {
    try {
      this._stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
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

    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try {
      ws = new WebSocket(`${scheme}://${location.host}/ws/stt?lang=${this.lang === 'hi-IN' ? 'hi' : 'multi'}`);
    } catch {
      this._fail('dg-unavailable');
      return;
    }
    ws.binaryType = 'arraybuffer';
    this._ws = ws;

    ws.onopen = () => {
      if (this._aborted) return;
      this._gotAudio = true;
      try {
        const mimeType = pickMime();
        const rec = new MediaRecorder(this._stream, mimeType ? { mimeType } : undefined);
        rec.ondataavailable = (e) => {
          if (e.data?.size && ws.readyState === WebSocket.OPEN) ws.send(e.data);
        };
        rec.start(CHUNK_MS);
        this._recorder = rec;
      } catch {
        this._fail('dg-unavailable');
      }
    };

    ws.onmessage = (e) => {
      if (this._aborted || typeof e.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg?.type === 'result') this._onResult(msg);
    };

    ws.onerror = () => {
      /* onclose follows */
    };

    ws.onclose = (e) => {
      if (this._aborted || this._ended) return;
      // 4001 = no key, 4002 = Deepgram refused; never opened = relay unreachable.
      if (e.code === 4001 || e.code === 4002 || !this._gotAudio) this._fail('dg-unavailable');
      else {
        this._teardown();
        this._finish(); // the call loop restarts listening
      }
    };
  }

  _onResult({ text, final, speechFinal, confidence }) {
    if (final) this._finals.push({ text, confidence: confidence || 0 });
    if (speechFinal && this._finals.length) {
      // The user stopped talking (Deepgram endpointing): hand the whole sentence over as final.
      const full = this._finals.map((f) => f.text).join(' ');
      const conf = Math.min(...this._finals.map((f) => f.confidence || 1));
      this._finals = [];
      this.onresult?.({ results: [piece(full, conf, true)] });
      return;
    }
    // Still talking: everything so far is a partial.
    const parts = this._finals.map((f) => f.text);
    if (!final) parts.push(text);
    this.onresult?.({ results: [piece(parts.join(' '), confidence || 0, false)] });
  }

  _fail(error) {
    if (this._ended) return;
    this._teardown();
    this.onerror?.({ error });
    this._finish();
  }

  _teardown() {
    try {
      if (this._recorder && this._recorder.state !== 'inactive') this._recorder.stop();
    } catch {
      // already stopped
    }
    this._recorder = null;
    try {
      this._stream?.getTracks().forEach((t) => t.stop());
    } catch {
      // already stopped
    }
    this._stream = null;
    const ws = this._ws;
    this._ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // already closed
      }
    }
  }

  _finish() {
    if (this._ended) return;
    this._ended = true;
    setTimeout(() => this.onend?.(), 0);
  }
}
