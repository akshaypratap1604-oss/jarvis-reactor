/**
 * Local Whisper (faster-whisper) for speech-to-text. The Python sidecar (server/stt/whisper_server.py) runs
 * from server/stt/.venv on 127.0.0.1:WHISPER_PORT; this class starts it, restarts it if it dies, and talks to
 * it with a random per-launch token (no other local program can use it). Audio never leaves this computer.
 *
 * If the venv is missing the service simply reports `available: false` and the browser recognizer is used.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface WhisperResult {
  text: string;
  language: string;
  languageProb: number;
  avgLogprob: number;
  noSpeechProb: number;
  confidence: number;
  device: 'cuda' | 'cpu';
  ms: number;
}

export interface WhisperStatus {
  available: boolean; // the venv + script exist
  ready: boolean;
  loading: boolean;
  device: 'cuda' | 'cpu' | null;
  model: string;
  error: string | null;
}

export interface LocalStt {
  status(): WhisperStatus;
  transcribe(wav: Buffer, opts: { prompt: string; device: 'auto' | 'cpu'; signal?: AbortSignal }): Promise<WhisperResult>;
}

export interface WhisperServiceOptions {
  root: string; // server/ folder
  port: number;
  model: string;
  log?: (msg: string) => void;
}

const MAX_RESTARTS = 5;
const POLL_MS = 2000;

export function venvPython(sttDir: string): string | null {
  const candidates = [path.join(sttDir, '.venv', 'Scripts', 'python.exe'), path.join(sttDir, '.venv', 'bin', 'python')];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

export class WhisperService implements LocalStt {
  private child: ChildProcess | null = null;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private readonly sttDir: string;
  private readonly python: string | null;
  private restarts = 0;
  private stopped = false;
  private poll: NodeJS.Timeout | undefined;
  private state: WhisperStatus;

  constructor(private readonly opts: WhisperServiceOptions) {
    this.sttDir = path.join(opts.root, 'stt');
    this.python = venvPython(this.sttDir);
    const available = Boolean(this.python) && fs.existsSync(path.join(this.sttDir, 'whisper_server.py'));
    this.state = { available, ready: false, loading: available, device: null, model: opts.model, error: available ? null : 'not installed' };
  }

  status(): WhisperStatus {
    return { ...this.state };
  }

  start(): void {
    if (!this.state.available || this.child || this.stopped) return;
    const log = this.opts.log ?? (() => {});
    const child = spawn(this.python as string, ['-u', path.join(this.sttDir, 'whisper_server.py')], {
      cwd: this.sttDir,
      env: {
        // Only what the sidecar needs: never the API keys or bot token from .env.
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        TEMP: process.env.TEMP ?? '',
        TMP: process.env.TMP ?? '',
        USERPROFILE: process.env.USERPROFILE ?? '',
        HOME: process.env.HOME ?? '',
        LOCALAPPDATA: process.env.LOCALAPPDATA ?? '',
        HF_HUB_DISABLE_TELEMETRY: '1',
        WHISPER_PORT: String(this.opts.port),
        WHISPER_MODEL: this.opts.model,
        // A big model is used on the GPU only; the CPU fallback (GPU busy with a render) stays the fast small one.
        ...(this.opts.model.startsWith('large') ? { WHISPER_CPU_MODEL: 'small' } : {}),
        // Model folder in server/stt/models/<model> (downloaded once): loaded from disk, no Hugging Face client.
        ...(fs.existsSync(path.join(this.sttDir, 'models', this.opts.model, 'model.bin'))
          ? { WHISPER_MODEL_PATH: path.join(this.sttDir, 'models', this.opts.model) }
          : {}),
        WHISPER_TOKEN: this.token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.state = { ...this.state, loading: true, ready: false, error: null };
    const forward = (buf: Buffer) => {
      for (const line of buf.toString('utf8').split(/\r?\n/)) {
        if (line.startsWith('[whisper]')) log(line);
      }
    };
    child.stdout?.on('data', forward);
    child.stderr?.on('data', forward);
    child.on('exit', (code) => {
      this.child = null;
      this.state = { ...this.state, ready: false, loading: false, error: `exited (${code ?? 'signal'})` };
      if (this.stopped) return;
      if (this.restarts++ < MAX_RESTARTS) {
        log(`[whisper] sidecar exited (${code}); restarting`);
        setTimeout(() => this.start(), 2000 * this.restarts);
      }
    });
    clearInterval(this.poll);
    this.poll = setInterval(() => void this.refresh(), POLL_MS);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.poll);
    this.child?.kill();
    this.child = null;
  }

  private async refresh(): Promise<void> {
    if (!this.child) return;
    try {
      const res = await fetch(`http://127.0.0.1:${this.opts.port}/health`, { headers: { 'X-Token': this.token }, signal: AbortSignal.timeout(1500) });
      if (!res.ok) return;
      const h = (await res.json()) as { ready: boolean; loading: boolean; device: 'cuda' | 'cpu' | null; error: string | null };
      this.state = { ...this.state, ready: h.ready, loading: h.loading, device: h.device, error: h.error };
      if (h.ready) this.restarts = 0;
      // Loaded: check less often.
      if (h.ready && !h.loading) {
        clearInterval(this.poll);
        this.poll = setInterval(() => void this.refresh(), POLL_MS * 5);
      }
    } catch {
      // still starting
    }
  }

  async transcribe(wav: Buffer, { prompt, device, signal }: { prompt: string; device: 'auto' | 'cpu'; signal?: AbortSignal }): Promise<WhisperResult> {
    if (!this.state.ready) throw new Error('whisper not ready');
    const res = await fetch(`http://127.0.0.1:${this.opts.port}/transcribe?device=${device}`, {
      method: 'POST',
      headers: { 'X-Token': this.token, 'Content-Type': 'audio/wav', 'X-Prompt': encodeURIComponent(prompt) },
      body: new Uint8Array(wav),
      signal: signal ?? AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`whisper ${res.status}`);
    return (await res.json()) as WhisperResult;
  }
}

/** Names Whisper should spell right: the assistant, the user, the apps and devices Jarvis knows, contacts. */
export const BASE_VOCAB = [
  'Hinglish', 'Spotify', 'YouTube', 'WhatsApp', 'Instagram', 'Telegram', 'Chrome', 'Google', 'VS Code', 'Notepad',
  'Calculator', 'File Explorer', 'Gemini', 'light', 'fan', 'Arduino', 'volume', 'screenshot', 'reminder', 'Video Studio',
];

export function buildPrompt({ assistant, user, contacts = [] }: { assistant?: string; user?: string; contacts?: string[] }): string {
  const clean = (s: string | undefined) => (s ?? '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 40);
  const names = [...new Set([clean(assistant) || 'Jarvis', 'Jarvis', clean(user) || 'Akshay', 'Akshay', ...contacts.map(clean).filter(Boolean).slice(0, 25)])];
  // A natural-looking Hinglish line: Whisper copies the style and the spellings of its prompt.
  return `${names.join(', ')}. Hinglish, Hindi aur English mix. ${BASE_VOCAB.join(', ')}. Hey Jarvis, YouTube pe gaana chalao, light on karo.`;
}

/** App / device words of the prompt: people say these in real commands, so they never mark an echo. */
const BASE_VOCAB_SET = new Set(BASE_VOCAB.flatMap((w) => w.toLowerCase().split(' ')));

/** Mostly words of the initial prompt: Whisper made it up from the prompt, nobody said it. */
export function echoesPrompt(text: string, prompt: string): boolean {
  const ws = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1);
  const heard = ws(text);
  if (!heard.length || heard.length > 8) return false;
  // Only the names and the "Hinglish" hint: the example command at the end ("light on karo") is something
  // people really say, so it must never make a real command look invented.
  const vocab = new Set(ws(prompt.split(/hey jarvis/i)[0] ?? prompt).filter((w) => !BASE_VOCAB_SET.has(w)));
  return heard.filter((w) => vocab.has(w)).length / heard.length >= 0.6;
}

/** Whisper's well-known hallucinations on silence / noise (never real commands). */
const HALLUCINATIONS = [
  /^(thank you|thanks)( for watching)?[.!]*$/i,
  /subtitles? (by|from)/i,
  /^(please )?subscribe/i,
  /amara\.org/i,
  /^(you|bye)[.!]*$/i,
  /^[\s.,!?।-]*$/,
  /धन्यवाद[।.!]*$/,
];

export function looksLikeHallucination(r: Pick<WhisperResult, 'text' | 'noSpeechProb' | 'avgLogprob'>, prompt = ''): boolean {
  const t = r.text.trim();
  if (!t) return true;
  // Whisper itself thinks it was not speech.
  if (r.noSpeechProb > 0.6) return true;
  // On noise Whisper repeats its own prompt ("Hinglish, Hindi aur English mix.", "Akshay. Jarvis.").
  if (prompt && echoesPrompt(t, prompt)) return true;
  return HALLUCINATIONS.some((re) => re.test(t)) && r.noSpeechProb > 0.2;
}
