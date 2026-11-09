/**
 * ElevenLabs adapter (voice output only). With a key saved, every spoken sentence uses ONE fixed
 * male voice (ELEVENLABS_VOICE_ID), so Jarvis sounds the same in every chat. The flash model is
 * multilingual (Hindi + English) and starts speaking in a fraction of a second.
 * Without a key, or when ElevenLabs fails (quota), the router falls back to Gemini TTS, then the browser voice.
 */
import type { AiTaskId } from '../models.js';
import { AiError, BaseProvider, codeFromStatus, type AudioResult, type KeyRetriever } from '../types.js';

const API_ROOT = 'https://api.elevenlabs.io/v1';
/** "Adam": a deep, calm male premade voice available on every account. Override with ELEVENLABS_VOICE_ID. */
export const DEFAULT_ELEVENLABS_VOICE = 'pNInz6obpgDQGcFmaJgB';
export const DEFAULT_ELEVENLABS_MODEL = 'eleven_flash_v2_5';
const TIMEOUT_MS = 8_000;

export class ElevenLabsProvider extends BaseProvider {
  constructor(
    key: KeyRetriever,
    private readonly voiceId: string = DEFAULT_ELEVENLABS_VOICE,
    private readonly model: string = DEFAULT_ELEVENLABS_MODEL,
  ) {
    super('elevenlabs', 'ElevenLabs', ['tts'], key);
  }

  override modelFor(_task: AiTaskId): string {
    return this.model;
  }

  override async tts(_task: AiTaskId, text: string): Promise<AudioResult> {
    const key = this.requireKey();
    let res: Response;
    try {
      res = await fetch(`${API_ROOT}/text-to-speech/${encodeURIComponent(this.voiceId)}?output_format=mp3_44100_64`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'xi-api-key': key, Accept: 'audio/mpeg' },
        body: JSON.stringify({
          text,
          model_id: this.model,
          voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AiError('NETWORK', 'Could not reach ElevenLabs.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `ElevenLabs returned ${res.status}.`);
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new AiError('SERVER', 'ElevenLabs returned no audio.');
    return { audio, mime: 'audio/mpeg', model: this.model, voice: this.voiceId };
  }

  /** A real (tiny) synthesis: restricted keys often cannot read account info but can still speak. */
  override async testConnection(): Promise<void> {
    await this.tts('voice_tts', 'Hi');
  }
}
