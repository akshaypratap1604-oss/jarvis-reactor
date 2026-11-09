/**
 * Approval queue: anything risky Jarvis wants to do (post a reel, send a message, spend money) waits here until the owner
 * approves or rejects it, from Telegram (/approvals, /approve A1, /reject A1) or the dashboard. The queue only records the
 * decision; whoever created the item watches for it (onDecision) and then acts. Stored in data/approvals.json.
 */
import fs from 'node:fs';
import path from 'node:path';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type Approval = { id: string; kind: string; title: string; detail: string; source: string; status: ApprovalStatus; createdAt: string; decidedAt: string | null };
export type NewApproval = { kind: string; title: string; detail?: string; source?: string };

const MAX_KEPT = 200;

export class ApprovalQueue {
  private items: Approval[] = [];
  private next = 1;
  private onAdd: (a: Approval) => void = () => {};
  private onDecision: (a: Approval) => void = () => {};

  constructor(private readonly file: string | null) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { items?: Approval[]; next?: number };
      if (Array.isArray(raw.items)) this.items = raw.items.filter((i) => i && typeof i.id === 'string' && typeof i.title === 'string');
      this.next = Math.max(Number(raw.next) || 1, ...this.items.map((i) => Number(i.id.slice(1)) + 1 || 1));
    } catch {
      /* first run */
    }
  }

  /** Called when a new item is waiting (Telegram ping). */
  setOnAdd(fn: (a: Approval) => void): void {
    this.onAdd = fn;
  }

  /** Called after the owner decides (the creator acts on it here). */
  setOnDecision(fn: (a: Approval) => void): void {
    this.onDecision = fn;
  }

  add(input: NewApproval): Approval {
    const item: Approval = {
      id: `A${this.next++}`,
      kind: input.kind.slice(0, 40),
      title: input.title.slice(0, 120),
      detail: (input.detail ?? '').slice(0, 1000),
      source: (input.source ?? 'jarvis').slice(0, 40),
      status: 'pending',
      createdAt: new Date().toISOString(),
      decidedAt: null,
    };
    this.items.push(item);
    if (this.items.length > MAX_KEPT) this.items.splice(0, this.items.length - MAX_KEPT);
    this.save();
    this.onAdd(item);
    return item;
  }

  /** Pending first (oldest first), then decided ones, newest first. */
  list(): Approval[] {
    const pending = this.items.filter((i) => i.status === 'pending');
    const done = this.items.filter((i) => i.status !== 'pending').reverse();
    return [...pending, ...done];
  }

  pending(): Approval[] {
    return this.items.filter((i) => i.status === 'pending');
  }

  get(id: string): Approval | null {
    return this.items.find((i) => i.id.toLowerCase() === id.trim().toLowerCase()) ?? null;
  }

  /** null = unknown id; an item that is already decided is returned unchanged. */
  decide(id: string, status: 'approved' | 'rejected'): Approval | null {
    const item = this.get(id);
    if (!item) return null;
    if (item.status !== 'pending') return item;
    item.status = status;
    item.decidedAt = new Date().toISOString();
    this.save();
    this.onDecision(item);
    return item;
  }

  private save(): void {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ items: this.items, next: this.next }, null, 2), 'utf8');
    } catch {
      /* best effort */
    }
  }
}
