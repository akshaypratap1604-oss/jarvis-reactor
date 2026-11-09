/**
 * Telegram commands for the model router: /model, /why, /models, /usage. Pure text in, text out
 * (no Telegram code here), so it is easy to test. Never prints keys; only provider names and numbers.
 */
import { ROUTER_MODES, type RouterMode, type TaskRouter } from '../ai/router.js';
import type { UsageStore } from '../ai/usage.js';
import type { ApprovalQueue } from '../approvals.js';
import type { KillSwitch } from '../killswitch.js';

export type RouterCmd = 'model' | 'why' | 'models' | 'usage' | 'report';

export type RouterCommandDeps = {
  router: TaskRouter;
  usage: UsageStore;
  /** Local model name, or null when Ollama is not running / has no model. */
  localModel: () => Promise<string | null>;
  killSwitch?: KillSwitch;
  approvals?: ApprovalQueue;
};

const MODE_HELP: Record<RouterMode, string> = {
  auto: 'auto  -> Jarvis khud chunta hai (default)',
  local: 'local -> auto jaisa: laptop model sirf intent tag karta hai, jawab hamesha speaker model likhta hai',
  fast: 'fast  -> hamesha tez wala chat model',
  strong: 'strong -> mushkil sawal reasoning model ko (Groq/Gemini), Claude ke bina',
  top: 'top   -> mushkil sawal reasoning + Claude ko (agar key lagi hai)',
};

const names = (chain: { id: string }[]) => chain.map((c) => c.id).join(' → ');
const usd = (n: number) => `$${n.toFixed(2)}`;
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export async function routerCommand(deps: RouterCommandDeps, cmd: RouterCmd, arg: string): Promise<string> {
  const { router, usage } = deps;
  switch (cmd) {
    case 'model': {
      const want = arg.trim().toLowerCase();
      if (!want) {
        return [`Abhi mode: ${router.getMode()}`, '', ...ROUTER_MODES.map((m) => MODE_HELP[m]), '', 'Badalne ke liye: /model strong'].join('\n');
      }
      if (!(ROUTER_MODES as readonly string[]).includes(want)) {
        return `"${want}" mode nahi hai. Options: ${ROUTER_MODES.join(', ')}`;
      }
      router.setMode(want as RouterMode);
      const hasClaude = router.chain('reasoning').some((c) => c.id === 'anthropic');
      const note =
        want === 'top' && !hasClaude
          ? '\nClaude abhi connected nahi (ya cap poora), isliye top = strong jaisa chalega.'
          : want === 'local' && !(await deps.localModel())
            ? '\n⚠️ Ollama me abhi koi model nahi mila (wo sirf intent tagging ke liye hai).'
            : '';
      return `✅ Mode: ${want}\n${MODE_HELP[want as RouterMode]}${note}`;
    }
    case 'why': {
      const d = router.lastDecision();
      if (!d) return 'Abhi tak koi jawab nahi diya (restart ke baad). Kuch poochho, phir /why.';
      const when = new Date(d.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const lane = { fast: 'fast lane (band)', cloud: 'cloud', fallback: 'fallback (koi speaker nahi mila)', local: 'local (band)', mock: 'mock' }[d.lane];
      const lines = [`Last jawab (${when}): ${d.provider} · ${d.model}`, `Task: ${d.task} · lane: ${lane} · mode: ${d.mode}`];
      if (d.private) lines.push('🔒 Baat private lagi, isliye free providers skip hue.');
      const priv = d.skipped.filter((s) => s.why === 'private').map((s) => s.id);
      const capped = d.skipped.filter((s) => s.why === 'cap').map((s) => s.id);
      if (priv.length) lines.push(`Skip (private): ${priv.join(', ')}`);
      if (capped.length) lines.push(`Skip (monthly cap poora): ${capped.join(', ')}`);
      return lines.join('\n');
    }
    case 'models': {
      const local = await deps.localModel();
      const snap = usage.snapshot();
      const claude = snap.providers.find((p) => p.id === 'anthropic');
      const claudeOn = router.chain('reasoning').some((c) => c.id === 'anthropic');
      return [
        `Mode: ${router.getMode()}`,
        `Local: ${local ? `✅ ${local}` : '❌ Ollama model nahi mila'}`,
        `Chat order: ${names(router.chain('chat'))} (ek hi speaker; local model kabhi jawab nahi likhta)`,
        `Reasoning order: ${names(router.chain('reasoning'))}`,
        claudeOn
          ? `Claude: ✅ connected (${usd(claude?.costUsd ?? 0)} of ${usd(claude?.capUsd ?? snap.defaultCapUsd)} is mahine)`
          : claude?.capped
            ? 'Claude: ⏸ monthly cap poora, free providers chal rahe hain'
            : 'Claude: ❌ not connected (API Keys → For Better Performance)',
      ].join('\n');
    }
    case 'report': {
      const snap = usage.snapshot();
      const totalCalls = snap.providers.reduce((n, p) => n + p.calls, 0);
      const claude = snap.providers.find((p) => p.id === 'anthropic');
      const local = await deps.localModel();
      return [
        `📊 Jarvis report (${snap.month})`,
        deps.killSwitch?.isEngaged() ? '🛑 Status: STOPPED (kill switch)' : '✅ Status: chal raha hai',
        `Mode: ${router.getMode()} · local: ${local ?? 'nahi'}`,
        `AI calls is mahine: ${totalCalls}${claude ? ` · Claude ~${usd(claude.costUsd)} of ${usd(claude.capUsd ?? snap.defaultCapUsd)}` : ''}`,
        `Approvals pending: ${deps.approvals?.pending().length ?? 0}`,
      ].join('\n');
    }
    case 'usage': {
      const snap = usage.snapshot();
      const rows = snap.providers.filter((p) => p.calls > 0 || p.paid);
      if (!rows.length) return `Is mahine (${snap.month}) abhi koi use nahi hua.`;
      const lines = rows.map((p) => {
        const base = `${p.id}: ${p.calls} calls, ~${k(p.inTokens + p.outTokens)} tokens`;
        return p.paid ? `${base}, ~${usd(p.costUsd)} of ${usd(p.capUsd ?? snap.defaultCapUsd)}${p.capped ? ' (cap poora)' : ''}` : base;
      });
      return [`Use (${snap.month}, andaza, asli bill nahi):`, ...lines].join('\n');
    }
  }
}
