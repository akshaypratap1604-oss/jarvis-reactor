/**
 * Agent Library (localhost only):
 *   GET  /api/agents/library?refresh=1        { root, found, scannedAt, apps, runs, llm }
 *   GET  /api/agents/library/:id/readme       { text }
 *   POST /api/agents/library/:id/launch       { entry?, llm? } -> run state (install + start in the background)
 *   POST /api/agents/library/:id/stop         -> run state
 *   GET  /api/agents/library/:id/logs?limit=  { state, lines }
 *   GET  /api/agents/library/runs             { runs }
 *   POST /api/agents/library/aliases          { models: ["gpt-4o", ...] } -> Ollama aliases of the local model
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, notFound } from '../lib/errors.js';
import { localOnly } from '../lib/guard.js';
import type { AgentLibrary } from '../agents/library.js';
import type { LibraryRunner } from '../agents/library-runner.js';
import type { LibraryTests } from '../agents/library-tests.js';
import type { WorkAgents } from '../agents/work-agents.js';

const Id = z.string().regex(/^[a-z0-9-]{1,120}$/);
const ModelName = z.string().regex(/^[a-z0-9][a-z0-9._:-]{1,60}$/i);

export async function agentLibraryRoutes(
  app: FastifyInstance,
  { library, runner, tests, work, allowedOrigins, ollamaUrl, ollamaModel }: { library: AgentLibrary; runner: LibraryRunner; tests?: LibraryTests; work?: WorkAgents; allowedOrigins: string[]; ollamaUrl: string; ollamaModel: string },
) {
  const guarded = { preHandler: localOnly(allowedOrigins), config: { rateLimit: { max: 240, timeWindow: '1 minute' } } };

  /** The dashboard's "/agent files ..." etc.: { agent, text, source } -> { agentId, text, steps } (the steps are also in the agent log). */
  app.post('/api/agents/work', { preHandler: localOnly(allowedOrigins), config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    if (!work) throw notFound('Work agents');
    const body = z.object({ agent: z.enum(['files', 'browser', 'coder', 'library']).optional(), text: z.string().trim().min(1).max(1000), source: z.enum(['voice', 'chat', 'manual']).default('chat') }).parse(req.body);
    const out = await work.handle(body.text, { source: body.source }, body.agent);
    return out ?? { agentId: body.agent ?? null, text: 'Samajh nahi aaya. Agent ka example dekho (AGENTS tab).', steps: [] };
  });
  const appId = (req: { params: unknown }) => {
    const p = Id.safeParse((req.params as { id?: string }).id);
    if (!p.success || !library.get(p.data)) throw notFound('Agent');
    return p.data;
  };
  const llmInfo = () => {
    const omni = runner.llm('omniroute');
    const ollama = runner.llm('ollama');
    return { default: runner.llm().mode, omniroute: { available: omni.available, note: omni.note }, ollama: { available: true, note: ollama.note } };
  };

  app.get('/api/agents/library', guarded, async (req) => {
    const refresh = (req.query as { refresh?: string }).refresh === '1';
    // dir / readme paths stay on the server.
    const { root, found, scannedAt, apps } = library.list(refresh);
    return {
      root,
      found,
      scannedAt,
      apps: apps.map(({ dir: _d, readme, ...a }) => ({ ...a, hasReadme: Boolean(readme) || a.kind === 'skill', installed: runner.isInstalled(a.id) })),
      runs: runner.states(),
      llm: llmInfo(),
      tests: tests?.all() ?? {},
      testJob: tests?.status() ?? null,
    };
  });

  app.get('/api/agents/library/tests', guarded, async () => ({ tests: tests?.all() ?? {}, job: tests?.status() ?? null, summary: tests?.summary() ?? '' }));

  /** { live: true } = quick check of all + live test of the local, no-key Streamlit agents (background). */
  app.post('/api/agents/library/tests/run', guarded, async (req) => {
    if (!tests) throw notFound('Tests');
    const body = z.object({ live: z.boolean().default(true), retest: z.boolean().default(false), ids: z.array(Id).max(200).optional() }).parse(req.body ?? {});
    return { job: tests.start(body) };
  });

  app.post('/api/agents/library/tests/stop', guarded, async () => {
    tests?.stop();
    return { job: tests?.status() ?? null };
  });

  app.get('/api/agents/library/runs', guarded, async () => ({ runs: runner.states() }));

  app.get('/api/agents/library/:id/readme', guarded, async (req) => {
    const text = library.readme(appId(req));
    if (!text) throw notFound('README');
    return { text };
  });

  app.post('/api/agents/library/:id/launch', guarded, async (req) => {
    const id = appId(req);
    const body = z.object({ entry: z.string().max(200).optional(), llm: z.enum(['omniroute', 'ollama']).optional() }).parse(req.body ?? {});
    try {
      return runner.launch(id, body);
    } catch (err) {
      throw new HttpError(409, 'CANNOT_LAUNCH', err instanceof Error ? err.message : 'Cannot launch');
    }
  });

  app.post('/api/agents/library/:id/stop', guarded, async (req) => {
    const s = runner.stop(appId(req));
    if (!s) throw notFound('Running agent');
    return s;
  });

  app.get('/api/agents/library/:id/logs', guarded, async (req) => {
    const id = appId(req);
    const limit = z.coerce.number().int().min(1).max(400).default(200).parse((req.query as { limit?: string }).limit);
    return { state: runner.state(id), lines: runner.logs(id, limit) };
  });

  /** Apps that hard-code "gpt-4o" etc. work with Ollama direct once those names are aliases of the local model. */
  app.post('/api/agents/library/aliases', guarded, async (req) => {
    const { models } = z.object({ models: z.array(ModelName).min(1).max(20) }).parse(req.body);
    const base = ollamaUrl.replace(/\/+$/, '');
    // Agents call tools (web search, stock data): pick an installed model that supports tool calling.
    // gemma3 does not; llama3.2 / qwen2.5 do. AGENT_LIBRARY_MODEL in server/.env overrides.
    let source = ollamaModel;
    try {
      const tags = (await (await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) })).json()) as { models?: { name: string }[] };
      const have = new Set((tags.models ?? []).map((m) => m.name));
      const want = [process.env.AGENT_LIBRARY_MODEL?.trim(), 'llama3.2:latest', 'qwen2.5:7b', 'qwen2.5:3b', 'llama3.1:latest', ollamaModel].filter(Boolean) as string[];
      source = want.find((m) => have.has(m) || have.has(`${m}:latest`)) ?? ollamaModel;
    } catch {
      /* Ollama not answering: the copy below reports it */
    }
    const results: { model: string; ok: boolean; message: string }[] = [];
    for (const model of models) {
      try {
        const r = await fetch(`${base}/api/copy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, destination: model }), signal: AbortSignal.timeout(20_000) });
        results.push({ model, ok: r.ok, message: r.ok ? `${model} -> ${source}` : `Ollama said ${r.status}` });
      } catch (err) {
        results.push({ model, ok: false, message: err instanceof Error ? err.message : 'Ollama not reachable' });
      }
    }
    return { source, results };
  });
}
