import { ApiError, streamChat } from '../lib/api';
import { MOCK_CHAT_REPLIES } from '../data/mock.js';

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

/**
 * Sends a message to Jarvis and resolves with the full reply text.
 *
 * Streams from our backend (POST /api/chat), which calls Gemini (GEMINI_API_KEY in
 * server/.env, or another provider from the API KEYS panel), or returns a labeled mock reply.
 * If the backend is unreachable, it falls back to a local mock reply after ~600ms.
 *
 * TODO: To use a different AI API, replace the body of this function and keep the
 * signature: call onToken for each chunk as it arrives (or once with the full text)
 * and honour `signal` so the Stop button keeps working.
 *
 * @param {string} text
 * @param {{ onToken?: (chunk: string) => void, onProvider?: (id: string) => void, onAck?: (line: string) => void, onSteps?: (steps: { agent: string, type: 'thought' | 'action' | 'result' | 'error', text: string }[]) => void, signal?: AbortSignal, history?: { role: 'user' | 'model', text: string }[], image?: { mimeType: 'image/jpeg', data: string } }} [options]
 * @returns {Promise<string>}
 */
export async function sendToJarvis(text, { onToken, onProvider, onAck, onSteps, signal, history, image } = {}) {
  const message = String(text ?? '').trim();
  if (!message) return '';
  let reply = '';
  const emit = (chunk) => {
    reply += chunk;
    onToken?.(chunk);
  };

  try {
    await streamChat(
      message,
      {
        onDelta: emit,
        onAck: (line) => onAck?.(line),
        onSteps: (steps) => onSteps?.(steps),
        onStart: (info) => {
          if (info?.provider && info.provider !== 'mock') onProvider?.(info.provider);
        },
      },
      signal ?? new AbortController().signal,
      history,
      image,
    );
    return reply;
  } catch (err) {
    // Only fall back when the backend is down and nothing has streamed yet.
    if (!(err instanceof ApiError && err.offline) || reply) throw err;
  }

  await wait(600, signal);
  const fallback = `[OFFLINE MOCK] ${MOCK_CHAT_REPLIES[Math.floor(Math.random() * MOCK_CHAT_REPLIES.length)]}`;
  for (const word of fallback.split(/(?<=\s)/)) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    emit(word);
    await wait(40, signal);
  }
  return reply;
}
