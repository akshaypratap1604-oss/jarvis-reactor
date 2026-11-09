/**
 * Tavily web search (https://tavily.com). Not a chat model: when a question needs fresh facts
 * (news, prices, scores, weather, "search karo ..."), the chat route asks Tavily first and gives the
 * short results to the chat model as context, so Jarvis answers from the live web instead of guessing.
 * Without a key, or if Tavily is slow or fails, Jarvis simply answers without it.
 */
import { AiError, BaseProvider, codeFromStatus, type KeyRetriever } from '../types.js';

const API_URL = 'https://api.tavily.com/search';
const TIMEOUT_MS = 5_000; // a slow search must never make Jarvis wait: no results, normal answer
const MAX_CONTEXT_CHARS = 1_400;

type TavilyResponse = { answer?: string; results?: { title?: string; content?: string }[] };

export class TavilyProvider extends BaseProvider {
  constructor(key: KeyRetriever) {
    super('tavily', 'Tavily', [], key);
  }

  override modelFor(): string {
    return 'tavily-search';
  }

  private async request(query: string, maxResults: number, signal?: AbortSignal): Promise<TavilyResponse> {
    const key = this.requireKey();
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: query.slice(0, 380), search_depth: 'basic', max_results: maxResults, include_answer: true }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new AiError('NETWORK', 'Could not reach Tavily.');
    }
    if (!res.ok) throw new AiError(codeFromStatus(res.status), `Tavily returned ${res.status}.`);
    return (await res.json()) as TavilyResponse;
  }

  /** Short text block of web results for the chat model, or null (no key / failure / nothing found). Never throws. */
  async searchContext(query: string, signal?: AbortSignal): Promise<string | null> {
    if (!this.key()) return null;
    try {
      const data = await this.request(query, 3, signal);
      const lines: string[] = [];
      if (data.answer?.trim()) lines.push(`Summary: ${data.answer.trim()}`);
      for (const r of data.results ?? []) {
        const snippet = (r.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 280);
        if (snippet) lines.push(`- ${(r.title ?? '').trim()}: ${snippet}`);
      }
      return lines.length ? lines.join('\n').slice(0, MAX_CONTEXT_CHARS) : null;
    } catch {
      return null;
    }
  }

  override async testConnection(): Promise<void> {
    await this.request('test', 1);
  }
}
