/** Telegram text for /approvals, /approve <id>, /reject <id>. Deciding is owner-only (checked by the caller). */
import type { Approval, ApprovalQueue } from '../approvals.js';

export type ApprovalCmd = 'list' | 'approve' | 'reject';

const line = (a: Approval) => `${a.id} · ${a.kind} · ${a.title}${a.detail ? `\n   ${a.detail.slice(0, 140)}` : ''}`;

export function approvalCommand(queue: ApprovalQueue, cmd: ApprovalCmd, arg: string): string {
  if (cmd === 'list') {
    const pending = queue.pending();
    if (!pending.length) return 'Koi approval pending nahi. ✅';
    return [`📝 ${pending.length} approval pending:`, ...pending.map(line), '', 'Jawab do: /approve A1  ya  /reject A1'].join('\n');
  }
  const id = arg.trim().split(/\s+/)[0] ?? '';
  if (!id) return `Kaunsa? Jaise: /${cmd} A1`;
  const before = queue.get(id);
  if (!before) return `"${id}" naam ka koi approval nahi mila. /approvals se list dekho.`;
  if (before.status !== 'pending') return `${before.id} pehle hi ${before.status === 'approved' ? 'approve' : 'reject'} ho chuka hai.`;
  const item = queue.decide(id, cmd === 'approve' ? 'approved' : 'rejected')!;
  return item.status === 'approved' ? `✅ ${item.id} approve ho gaya: ${item.title}` : `🚫 ${item.id} reject ho gaya: ${item.title}`;
}
