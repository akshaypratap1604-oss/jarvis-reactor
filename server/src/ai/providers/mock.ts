/** Offline mock chat used when no provider has a key. Clearly labeled, streams like the real ones. */
import type { ChatRequestOptions, ChatTurn } from '../types.js';

const MOCK_PREFIX = '[MOCK REPLY - no AI key: set GEMINI_API_KEY in server/.env] ';

function mockReply(input: string) {
  const text = input.toLowerCase();
  if (/\b(hi|hello|hey|namaste)\b/.test(text)) {
    return 'Hello! Main JARVIS hoon. Add GEMINI_API_KEY to server/.env (or paste a key in the API KEYS panel) and I will answer for real.';
  }
  if (text.includes('time')) return `It is ${new Date().toLocaleTimeString()} on the server.`;
  if (text.includes('task')) return 'You can add and tick off tasks in the TASKS panel; they are stored in SQLite.';
  return `I received "${input.slice(0, 80)}". This is a placeholder answer so the dashboard works offline from the AI provider.`;
}

/** Streams a labeled placeholder reply word by word (keeps the UI animation realistic). */
export async function mockChat(history: ChatTurn[], options: ChatRequestOptions): Promise<string> {
  const last = [...history].reverse().find((m) => m.role === 'user');
  const reply = MOCK_PREFIX + mockReply(last?.content ?? '');
  for (const token of reply.split(/(?<=\s)/)) {
    if (options.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    options.onText?.(token);
    await new Promise((r) => setTimeout(r, 35 + Math.random() * 45));
  }
  return reply;
}
