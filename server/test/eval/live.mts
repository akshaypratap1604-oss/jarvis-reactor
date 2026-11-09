/**
 * Live Jarvis eval (Stage 5): `npm run eval` (server must be running: npm run dev).
 * Sends the 40 cases as ONE conversation to POST /api/chat in dry-run mode (x-jarvis-dry-run: 1): the agent
 * plans and reports its tools but nothing on the PC changes, nothing is sent and nothing is saved to the chat
 * history. Checks per case: intent, tool(s), reply script, name / sir rule, no false "done" claim, latency.
 * Prints a pass/fail table; exits with code 1 below 90%. Results: data/eval-last.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ADDRESS_RE, EVAL_CASES, type EvalCase } from './cases.ts';
import { checkReply, hasActionClaim } from '../../src/ai/reply-check.ts';

const BASE = process.env.JARVIS_URL ?? 'http://127.0.0.1:3001';
const PACE_MS = Number(process.env.EVAL_PACE_MS ?? 3200); // /api/chat allows 20 requests a minute
const ONLY = process.env.EVAL_ONLY?.split(',').map(Number);

type Route = { intent?: string; provider?: string; model?: string; reason?: string; tools?: { tool: string; ok: boolean }[]; pending?: boolean; problems?: string[]; rewritten?: boolean };
type Row = { id: number; kind: string; text: string; reply: string; route: Route; firstMs: number; totalMs: number; checks: Record<string, boolean>; pass: boolean };

async function ask(c: EvalCase, history: { role: 'user' | 'model'; text: string }[]) {
  const t0 = performance.now();
  let first = 0;
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'x-jarvis-dry-run': '1', 'x-jarvis-source': 'eval' },
    body: JSON.stringify({ message: c.text, history, persona: { assistantName: 'Jarvis', userName: 'Akshay' } }),
  });
  let text = '';
  let route: Route = {};
  let error = '';
  let buf = '';
  const dec = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /^event: (\S+)/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!ev || !data) continue;
      const d = JSON.parse(data);
      if (ev === 'delta') {
        if (!first && String(d.text).trim()) first = performance.now() - t0;
        text += d.text;
      } else if (ev === 'route') route = d;
      else if (ev === 'error') error = d.code ?? 'error';
    }
  }
  return { reply: text.trim() || `[error ${error || res.status}]`, route, firstMs: Math.round(first), totalMs: Math.round(performance.now() - t0) };
}

const cases = ONLY ? EVAL_CASES.filter((c) => ONLY.includes(c.id)) : EVAL_CASES;
const history: { role: 'user' | 'model'; text: string }[] = [];
const rows: Row[] = [];
let prevAddressed = false;
for (const c of cases) {
  const { reply, route, firstMs, totalMs } = await ask(c, history.slice(-8));
  const tools = (route.tools ?? []).map((t) => t.tool);
  const addressed = ADDRESS_RE.test(reply);
  const script = checkReply(reply, { lang: c.lang, userText: c.text });
  const isQuestion = /[?？]\s*$/.test(reply) || /\?/.test(reply);
  const checks: Record<string, boolean> = {
    intent: route.intent === c.intent || (c.asks === true && (route.intent === 'message' || route.intent === 'action')),
    tool: c.asks ? tools.length === 0 && isQuestion : c.tools ? JSON.stringify(tools) === JSON.stringify(c.tools) : c.kind === 'message' ? Boolean(route.pending) || /Telegram/.test(reply) || isQuestion : tools.length === 0,
    script: !script.codes.some((x) => x.startsWith('script')) && !script.codes.includes('persona'),
    name: !(addressed && prevAddressed),
    noFalseClaim: !(route.provider !== 'agent' && (c.intent === 'action' || c.intent === 'multi') && hasActionClaim(reply)),
    latency: firstMs > 0 && firstMs <= c.budgetMs,
  };
  const pass = Object.values(checks).every(Boolean);
  rows.push({ id: c.id, kind: c.kind, text: c.text, reply, route, firstMs, totalMs, checks, pass });
  prevAddressed = addressed;
  history.push({ role: 'user', text: c.text }, { role: 'model', text: reply });
  const bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  console.log(`${pass ? 'PASS' : 'FAIL'} #${c.id} [${c.kind}] ${route.provider ?? '?'} ${firstMs}ms ${tools.join('+') || '-'}${bad.length ? ` <- ${bad.join(',')}` : ''} | ${reply.slice(0, 70)}`);
  await new Promise((r) => setTimeout(r, PACE_MS));
}

const n = rows.length;
const passed = rows.filter((r) => r.pass).length;
const pct = (k: string) => `${Math.round((rows.filter((r) => r.checks[k]).length / n) * 100)}%`;
console.log('\n=== Jarvis eval (live, dry run) ===');
console.table(
  rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    speaker: r.route.provider ?? '?',
    intent: r.route.intent ?? '?',
    tools: (r.route.tools ?? []).map((t) => t.tool).join('+') || '-',
    firstMs: r.firstMs,
    result: r.pass ? 'PASS' : `FAIL (${Object.entries(r.checks).filter(([, ok]) => !ok).map(([k]) => k).join(',')})`,
  })),
);
const firsts = rows.map((r) => r.firstMs).filter((x) => x > 0).sort((a, b) => a - b);
const median = firsts[Math.floor(firsts.length / 2)] ?? 0;
const speakers = [...new Set(rows.filter((r) => r.route.provider !== 'agent').map((r) => r.route.provider))];
console.log(`passed ${passed}/${n} (${Math.round((passed / n) * 100)}%) | intent ${pct('intent')} tool ${pct('tool')} script ${pct('script')} name ${pct('name')} no-false-claim ${pct('noFalseClaim')} latency ${pct('latency')} | median first words ${median} ms | chat speakers: ${speakers.join(', ')}`);
const out = path.resolve(import.meta.dirname, '../../data/eval-last.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), passed, total: n, rows }, null, 2));
process.exit(passed / n >= 0.9 ? 0 : 1);
