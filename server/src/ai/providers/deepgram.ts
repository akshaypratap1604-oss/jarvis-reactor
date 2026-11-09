/**
 * Deepgram adapter (speech-to-text only). Nova-3 in multilingual mode understands Hindi and English mixed
 * in one sentence, which browser speech recognition often garbles (https://console.deepgram.com/).
 * With a key it is the first choice for POST /api/stt; Gemini stays the fallback.
 */
import type { AiTaskId } from '../models.js';
import { AiError, BaseProvider, codeFromStatus, isAbortError, type KeyRetriever } from '../types.js';

const API_ROOT = 'https://api.deepgram.com/v1';
const TIMEOUT_MS = 15_000;
const MODEL = 'nova-3';

export class DeepgramProvider extends BaseProvider {
  constructor(key: KeyRetriever) {
    super('deepgram', 'Deepgram', ['stt'], key);
  }

  override modelFor(_task: AiTaskId): string {
    return MODEL;
  }

  override async stt(_task: AiTaskId, audio: Buffer, mimeType: string): Promise<string> {
    const key = this.requireKey();
    let res: Response;
    try {
      res = await fetch(`${API_ROOT}/listen?model=${MODEL}&language=multi&smart_format=true&punctuate=true`, {
        method: 'POST',
        headers: { Authorization: `Token ${key}`, 'Content-Type': mimeType || 'audio/webm' },
        body: new Uint8Array(audio),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      if (isAbortError(err) && !(err instanceof Error && err.name === 'TimeoutError')) throw err;
      throw new AiError('NETWORK', 'Could not reach Deepgram.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Deepgram returned ${res.status}.`);
    const data = (await res.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    const text = data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? '';
    if (!text) throw new AiError('SERVER', 'Deepgram heard nothing.');
    return text;
  }

  override async testConnection(): Promise<void> {
    const key = this.requireKey();
    let res: Response;
    try {
      res = await fetch(`${API_ROOT}/auth/token`, { headers: { Authorization: `Token ${key}` }, signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Deepgram.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Deepgram returned ${res.status}.`);
  }
}