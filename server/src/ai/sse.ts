/** Tiny SSE frame parser for fetch-based AI streams (OpenAI shape, Gemini alt=sse, HF router). */

export type SseFrame = { event?: string; data: string };

/**
 * Parses a byte stream of Server-Sent Events and yields frames as they complete.
 * Handles both named SSE (`event: x`) and the data-only streams used by AI APIs.
 */
export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseFrame, void, unknown> {
  // Cast: Node's DOM type for TextDecoderStream differs from the lib DOM one on BufferSource.
  const reader = body
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  let buffer = '';
  try {
    while (true) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        let event: string | undefined;
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (event || data) yield { event, data };
      }
    }
  } finally {
    reader.releaseLock();
  }
}
