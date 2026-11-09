/**
 * Offline part of the Jarvis eval (Stage 5): the 40 cases' intent and, where rules plan the step, the tool.
 * No network and no models: runs in every `npm test`. The live part (speaker, script, name rule, latency)
 * is `npm run eval` (test/eval/live.mts) against the running server in dry-run mode.
 */
import { describe, expect, it } from 'vitest';
import { classifyIntent } from '../src/ai/intent.js';
import { quickPlan } from '../src/ai/agent.js';
import { replyLanguage } from '../src/ai/language.js';
import { EVAL_CASES } from './eval/cases.js';

describe('eval set (offline): intent, language and rule-planned tools', () => {
  const rows = EVAL_CASES.map((c) => {
    const got = classifyIntent(c.text).intent;
    const lang = replyLanguage(c.text);
    const plan = quickPlan(c.text);
    const ruleTools = plan?.map((s) => s.tool) ?? null;
    // A rule plan must match the expected tools; cases planned by the model are checked live.
    const toolOk = !ruleTools || !c.tools || JSON.stringify(ruleTools) === JSON.stringify(c.tools);
    return { id: c.id, text: c.text, want: c.intent, got, intentOk: got === c.intent, langOk: lang === c.lang, toolOk, ruleTools };
  });

  it('prints the table and passes at least 90%', () => {
    const pass = rows.filter((r) => r.intentOk && r.langOk && r.toolOk).length;
    console.table(rows.map((r) => ({ id: r.id, intent: `${r.want}${r.intentOk ? '' : ` (got ${r.got})`}`, lang: r.langOk ? 'ok' : 'WRONG', tools: r.ruleTools?.join('+') ?? '(model)', pass: r.intentOk && r.langOk && r.toolOk ? 'PASS' : 'FAIL', text: r.text.slice(0, 50) })));
    expect(pass / rows.length).toBeGreaterThanOrEqual(0.9);
  });

  it('every device command is planned by rules (no model call: fast)', () => {
    for (const c of EVAL_CASES.filter((x) => x.tools?.length === 1 && x.tools[0] === 'device')) expect(quickPlan(c.text)?.[0]?.tool).toBe('device');
  });
});
