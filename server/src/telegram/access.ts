/**
 * Who may use the Telegram bot, and for what. Kept in data/telegram-users.json (git-ignored).
 *
 *  - The OWNER (TELEGRAM_ALLOWED_CHAT_ID, else TELEGRAM_OWNER_ID, else the chat pinned by /start) is always
 *    admin with every permission, and can never be blocked or removed.
 *  - Everyone else needs an entry: role + permissions, optional expiry, blocked flag.
 *  - Unknown senders only create an access REQUEST (shown on the dashboard, sent to the owner with
 *    Approve / Deny buttons). Too many messages from one unknown id = auto-block.
 *  - Every decision goes to the access log: who, which command (never the message text), allowed or not.
 */
import fs from 'node:fs';
import path from 'node:path';

export const PERMISSIONS = ['chat', 'search', 'media', 'reminder', 'home', 'comms', 'agents-view', 'pc', 'phone', 'coding'] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type Role = 'admin' | 'trusted' | 'guest';
/** These let someone act on your PC / phone / contacts / code: never on by default, warned about in the UI. */
export const SENSITIVE: Permission[] = ['pc', 'phone', 'comms', 'coding'];
export const ROLE_DEFAULTS: Record<Role, Permission[]> = {
  admin: [...PERMISSIONS],
  trusted: ['chat', 'search', 'media', 'reminder', 'agents-view'],
  guest: ['chat', 'search'],
};

export type TelegramUser = {
  id: number;
  name: string;
  username: string;
  role: Role;
  permissions: Permission[];
  addedAt: string;
  expiresAt: string | null;
  blocked: boolean;
  lastActive: string | null;
};
export type AccessRequest = { id: number; name: string; username: string; firstMessage: string; at: string; count: number };
export type AccessLogEntry = { at: string; userId: number; name: string; command: string; allowed: boolean; reason?: string };
export type Identity =
  | { kind: 'owner'; user: TelegramUser }
  | { kind: 'user'; user: TelegramUser }
  | { kind: 'blocked'; user: TelegramUser }
  | { kind: 'expired'; user: TelegramUser }
  | { kind: 'unknown' };
export type Sender = { id: number; name?: string; username?: string };

const MAX_LOG = 300;
const SPAM_WINDOW_MS = 10 * 60_000;
const SPAM_LIMIT = 5; // messages from one unknown id inside the window -> auto-block
const REQUEST_TEXT_MAX = 120;

const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** Numbers, tokens and keys never go into the request preview. */
export const maskText = (s: string) =>
  s
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[secret]')
    .replace(/\b(?:sk|ghp|github_pat|AIza|xox[abp])[-_A-Za-z0-9]{12,}\b/g, '[secret]')
    .replace(/\+?\d[\d\s-]{8,16}\d/g, '[number]');

type FileShape = { users: TelegramUser[]; requests: AccessRequest[]; log: AccessLogEntry[] };

export class TelegramAccess {
  private users: TelegramUser[] = [];
  private requests: AccessRequest[] = [];
  private log: AccessLogEntry[] = [];
  /** Unknown ids: message times inside the spam window. */
  private hits = new Map<number, number[]>();
  private listeners = new Set<() => void>();
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly file: string | null,
    /** Owner id: from .env, or (fallback) the chat pinned by /start. Read on every call. */
    private readonly ownerId: () => number | null,
    private readonly now: () => number = Date.now,
  ) {
    if (!file) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<FileShape>;
      this.users = (data.users ?? []).filter((u) => u && Number.isSafeInteger(u.id)).map(normalizeUser);
      this.requests = (data.requests ?? []).filter((r) => r && Number.isSafeInteger(r.id));
      this.log = (data.log ?? []).slice(-MAX_LOG);
    } catch {
      /* first run */
    }
  }

  static inDir(dir: string, ownerId: () => number | null): TelegramAccess {
    return new TelegramAccess(path.join(dir, 'telegram-users.json'), ownerId);
  }

  // ---------- reading ----------
  owner(): number | null {
    return this.ownerId();
  }

  private ownerUser(): TelegramUser | null {
    const id = this.ownerId();
    if (!id) return null;
    const saved = this.users.find((u) => u.id === id);
    return {
      id,
      name: saved?.name || 'Owner',
      username: saved?.username ?? '',
      role: 'admin',
      permissions: [...PERMISSIONS],
      addedAt: saved?.addedAt ?? new Date(0).toISOString(),
      expiresAt: null,
      blocked: false,
      lastActive: saved?.lastActive ?? null,
    };
  }

  identify(id: number): Identity {
    const owner = this.ownerUser();
    if (owner && id === owner.id) return { kind: 'owner', user: owner };
    const u = this.users.find((x) => x.id === id);
    if (!u) return { kind: 'unknown' };
    if (u.blocked) return { kind: 'blocked', user: u };
    if (u.expiresAt && new Date(u.expiresAt).getTime() <= this.now()) return { kind: 'expired', user: u };
    return { kind: 'user', user: u };
  }

  can(id: number, perm: Permission | null): boolean {
    const who = this.identify(id);
    if (who.kind === 'owner') return true;
    if (who.kind !== 'user') return false;
    return perm === null || who.user.permissions.includes(perm);
  }

  snapshot() {
    const owner = this.ownerUser();
    return {
      ownerId: owner?.id ?? null,
      users: [...(owner ? [owner] : []), ...this.users.filter((u) => u.id !== owner?.id)],
      requests: [...this.requests].sort((a, b) => (a.at < b.at ? 1 : -1)),
      log: this.log.slice(-150).reverse(),
      permissions: PERMISSIONS,
      sensitive: SENSITIVE,
      roleDefaults: ROLE_DEFAULTS,
    };
  }

  // ---------- the bot ----------
  /** Notes activity (lastActive) and keeps the saved name / username fresh. */
  touch(sender: Sender): void {
    const u = this.users.find((x) => x.id === sender.id);
    const at = new Date(this.now()).toISOString();
    if (u) {
      u.lastActive = at;
      if (sender.name) u.name = u.name || clean(sender.name, 60);
      if (sender.username) u.username = clean(sender.username, 40);
    } else if (sender.id === this.ownerId()) {
      // Remember the owner's name for the table (the owner row itself is always generated).
      this.users.push({ ...normalizeUser({ id: sender.id, name: clean(sender.name, 60) || 'Owner', username: clean(sender.username, 40), role: 'admin' }), lastActive: at });
    }
    this.save(false);
  }

  /**
   * An unknown sender wrote. Returns:
   *  'new'     first time: tell them a request was sent, notify the owner;
   *  'repeat'  already pending (no new notification);
   *  'blocked' too many messages: they were auto-blocked now.
   */
  request(sender: Sender, firstMessage: string): 'new' | 'repeat' | 'blocked' {
    const t = this.now();
    const times = (this.hits.get(sender.id) ?? []).filter((x) => t - x < SPAM_WINDOW_MS);
    times.push(t);
    this.hits.set(sender.id, times);
    if (times.length > SPAM_LIMIT) {
      this.hits.delete(sender.id);
      this.requests = this.requests.filter((r) => r.id !== sender.id);
      this.upsertUser({ id: sender.id, name: clean(sender.name, 60) || `User ${sender.id}`, username: clean(sender.username, 40), role: 'guest', permissions: [], blocked: true });
      this.record(sender.id, 'access request', false, 'auto-blocked (too many messages)');
      return 'blocked';
    }
    const existing = this.requests.find((r) => r.id === sender.id);
    if (existing) {
      existing.count += 1;
      this.save();
      return 'repeat';
    }
    this.requests.push({
      id: sender.id,
      name: clean(sender.name, 60) || `User ${sender.id}`,
      username: clean(sender.username, 40),
      firstMessage: maskText(clean(firstMessage, REQUEST_TEXT_MAX)) || '(no text)',
      at: new Date(t).toISOString(),
      count: 1,
    });
    this.record(sender.id, 'unauthorized attempt', false);
    return 'new';
  }

  /** One line in the access log: the command NAME only, never the message. */
  record(userId: number, command: string, allowed: boolean, reason?: string): void {
    const who = this.identify(userId);
    const name = who.kind === 'unknown' ? '' : who.user.name;
    this.log.push({ at: new Date(this.now()).toISOString(), userId, name, command: maskText(command).slice(0, 40), allowed, ...(reason ? { reason } : {}) });
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    this.save();
  }

  // ---------- the dashboard / owner ----------
  approve(id: number, role: Exclude<Role, 'admin'> = 'guest'): TelegramUser | null {
    const req = this.requests.find((r) => r.id === id);
    const known = this.users.find((u) => u.id === id);
    if (!req && !known) return null;
    this.requests = this.requests.filter((r) => r.id !== id);
    const user = this.upsertUser({ id, name: req?.name ?? known!.name, username: req?.username ?? known!.username, role, permissions: [...ROLE_DEFAULTS[role]], blocked: false });
    this.record(id, `approved as ${role}`, true);
    return user;
  }

  deny(id: number): boolean {
    const had = this.requests.some((r) => r.id === id);
    this.requests = this.requests.filter((r) => r.id !== id);
    if (had) this.record(id, 'request denied', false);
    return had;
  }

  block(id: number): TelegramUser | null {
    if (id === this.ownerId()) throw new AccessError('The owner cannot be blocked.');
    const req = this.requests.find((r) => r.id === id);
    this.requests = this.requests.filter((r) => r.id !== id);
    const u = this.upsertUser({ id, name: req?.name ?? this.users.find((x) => x.id === id)?.name ?? `User ${id}`, username: req?.username ?? '', blocked: true });
    this.record(id, 'blocked', false);
    return u;
  }

  addUser(input: { id: number; name: string; username?: string; role: Exclude<Role, 'admin'>; expiresAt?: string | null }): TelegramUser {
    if (input.id === this.ownerId()) throw new AccessError('That is the owner: always admin already.');
    this.requests = this.requests.filter((r) => r.id !== input.id);
    const u = this.upsertUser({
      id: input.id,
      name: clean(input.name, 60) || `User ${input.id}`,
      username: clean(input.username ?? '', 40).replace(/^@/, ''),
      role: input.role,
      permissions: [...ROLE_DEFAULTS[input.role]],
      expiresAt: input.expiresAt ?? null,
      blocked: false,
    });
    this.record(u.id, `added as ${u.role}`, true);
    return u;
  }

  update(id: number, patch: Partial<Pick<TelegramUser, 'name' | 'role' | 'permissions' | 'expiresAt' | 'blocked'>>): TelegramUser | null {
    if (id === this.ownerId()) throw new AccessError('The owner is always admin and cannot be changed.');
    const u = this.users.find((x) => x.id === id);
    if (!u) return null;
    if (patch.role === ('admin' as Role)) throw new AccessError('Only the owner is admin.');
    if (patch.role && patch.role !== u.role && !patch.permissions) u.permissions = [...ROLE_DEFAULTS[patch.role]];
    if (patch.role) u.role = patch.role;
    if (patch.permissions) u.permissions = PERMISSIONS.filter((p) => patch.permissions!.includes(p));
    if (patch.name !== undefined) u.name = clean(patch.name, 60) || u.name;
    if (patch.expiresAt !== undefined) u.expiresAt = patch.expiresAt;
    if (patch.blocked !== undefined) {
      u.blocked = patch.blocked;
      this.record(id, patch.blocked ? 'blocked' : 'unblocked', !patch.blocked);
    }
    this.save();
    return u;
  }

  remove(id: number): boolean {
    if (id === this.ownerId()) throw new AccessError('The owner cannot be removed.');
    const before = this.users.length;
    this.users = this.users.filter((u) => u.id !== id);
    if (this.users.length !== before) this.record(id, 'removed', false);
    return this.users.length !== before;
  }

  /** Emergency: everyone except the owner is blocked, pending requests are dropped. */
  blockAll(): number {
    const owner = this.ownerId();
    let n = 0;
    for (const u of this.users) {
      if (u.id !== owner && !u.blocked) {
        u.blocked = true;
        n++;
      }
    }
    this.requests = [];
    this.record(owner ?? 0, `emergency: blocked ${n} users`, true);
    return n;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---------- storage ----------
  private upsertUser(patch: Partial<TelegramUser> & { id: number }): TelegramUser {
    let u = this.users.find((x) => x.id === patch.id);
    if (!u) {
      u = normalizeUser({ ...patch, addedAt: new Date(this.now()).toISOString() });
      this.users.push(u);
    } else Object.assign(u, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    this.save();
    return u;
  }

  private save(notify = true): void {
    if (notify) for (const l of this.listeners) l();
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.file!), { recursive: true });
        const tmp = `${this.file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ users: this.users, requests: this.requests, log: this.log } satisfies FileShape, null, 2));
        fs.renameSync(tmp, this.file!);
      } catch {
        /* disk full / read-only: the in-memory state still works */
      }
    }, 300);
    this.saveTimer.unref?.();
  }
}

export class AccessError extends Error {}

function normalizeUser(u: Partial<TelegramUser> & { id: number }): TelegramUser {
  const role: Role = u.role === 'admin' || u.role === 'trusted' || u.role === 'guest' ? u.role : 'guest';
  return {
    id: u.id,
    name: clean(u.name, 60) || `User ${u.id}`,
    username: clean(u.username, 40),
    role,
    permissions: Array.isArray(u.permissions) ? PERMISSIONS.filter((p) => u.permissions!.includes(p)) : [...ROLE_DEFAULTS[role]],
    addedAt: u.addedAt ?? new Date().toISOString(),
    expiresAt: u.expiresAt ?? null,
    blocked: u.blocked === true,
    lastActive: u.lastActive ?? null,
  };
}
