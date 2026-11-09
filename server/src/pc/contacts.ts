/**
 * THE contact book: one list shared by the dashboard (Contacts / Devices / voice), the Telegram bot and
 * WhatsApp Desktop on this PC. Kept only on this PC in data/contacts.json (git-ignored).
 *
 * File format v2: { version: 2, contacts: Contact[] } with E.164 numbers ("+919876543210").
 * v1 files (a plain { "mummy": "919876543210" } map, written by the Telegram /contact command) are
 * converted on first read, and the Instagram usernames from data/instagram.json are merged in once.
 *
 * Older callers keep working: all() / get() / set() still speak "name key -> digits" (no "+").
 * Names are matched loosely, so "mummy", "mumma", "mom" and "maa" all find the same entry.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Words people use for the same person; the first one is how the contact is stored. */
const ALIASES: string[][] = [
  ['mummy', 'mumma', 'mumy', 'mommy', 'mom', 'maa', 'ma', 'mammi', 'mummi', 'mother', 'mata ji', 'mataji'],
  ['papa', 'pappa', 'dad', 'daddy', 'pitaji', 'pita ji', 'father', 'paapa'],
  ['bhai', 'bhaiya', 'bhaiyya', 'brother', 'bro'],
  ['didi', 'di', 'sister', 'behen', 'behan'],
];

export function contactKey(raw: string): string {
  const n = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .replace(/\b(?:mere|meri|mera|my)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const group of ALIASES) if (group.includes(n)) return group[0]!;
  return n.replace(/ ji$/, '').slice(0, 40);
}

/** 10 digits = Indian number (+91 added). Returns digits only with country code, or null. */
export function normalizeNumber(raw: string): string | null {
  const d = raw.replace(/[^\d+]/g, '').replace(/^\+/, '').replace(/^00/, '');
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 10 && /^[6-9]/.test(d)) return `91${d}`;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  if (d.length >= 11 && d.length <= 15) return d;
  return null;
}

/** "+91 98765 43210" -> "+91 98xxxxx210": enough to recognise, not the whole number in a log. Accepts "+" or digits. */
export function maskNumber(num: string): string {
  const d = num.replace(/\D/g, '');
  if (d.length < 10) return 'xxxx';
  return `+${d.slice(0, d.length - 10)} ${d.slice(-10, -8)}xxxxx${d.slice(-3)}`;
}

/** Any phone-like digit run in free text -> masked ("call 9876543210" -> "call +91 98xxxxx210"). */
export function maskNumbersIn(text: string): string {
  return text.replace(/\+?\d[\d\s-]{8,16}\d/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length < 10 || d.length > 15) return m;
    return maskNumber(d.length === 10 ? `91${d}` : d);
  });
}

/** E.164 ("+919876543210"): ten digits get +91; Indian mobiles must be 10 digits starting 6-9. */
export function normalizePhone(raw: string): string | null {
  let n = raw.replace(/[\s\-().]/g, '');
  if (!n) return null;
  if (n.startsWith('00')) n = `+${n.slice(2)}`;
  if (!/^\+?\d+$/.test(n)) return null;
  if (!n.startsWith('+')) {
    if (/^0\d{10}$/.test(n)) n = n.slice(1);
    n = /^\d{10}$/.test(n) ? `+91${n}` : `+${n}`;
  }
  if (!/^\+\d{8,15}$/.test(n)) return null;
  if (n.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(n)) return null;
  return n;
}

export const INSTAGRAM_RE = /^[a-z0-9._]{1,30}$/;
/** "@Rahul.S" / "instagram.com/rahul.s" -> "rahul.s"; null when it is not a username. */
export function normalizeInstagram(raw: string): string | null {
  const u = raw.trim().replace(/^@+/, '').replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '').replace(/\/.*$/, '').toLowerCase();
  return INSTAGRAM_RE.test(u) ? u : null;
}

export type Contact = {
  id: string;
  name: string;
  aliases: string[];
  /** E.164 or "". */
  phone: string;
  /** E.164 or "" (equals phone when whatsappSame). */
  whatsapp: string;
  whatsappSame: boolean;
  /** Without "@", lower case, or "". */
  instagram: string;
};
export type ContactInput = Omit<Contact, 'id' | 'whatsapp'> & { whatsapp?: string };

/** What may be shown in a log or chat: the name and masked numbers only. */
export const describeContact = (c: Pick<Contact, 'name' | 'phone' | 'whatsapp' | 'instagram'>) =>
  [c.name, c.phone ? maskNumber(c.phone) : c.whatsapp ? maskNumber(c.whatsapp) : '', c.instagram ? `@${c.instagram}` : ''].filter(Boolean).join(' ');

/** One person per contact: "Papa, Rahul Sharma" is two people. */
export const hasTwoNames = (name: string) => /[,;/|]/.test(name);

export class ContactError extends Error {}

const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 40);
const lower = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const newId = () => crypto.randomUUID();
const byName = (a: Contact, b: Contact) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** Validates and normalizes user input. Throws ContactError with a short, user-facing message. */
export function cleanContact(input: ContactInput): Omit<Contact, 'id'> {
  const name = cleanName(input.name);
  if (!name) throw new ContactError('Name is required.');
  if (hasTwoNames(name)) throw new ContactError('One contact holds one name: add the other person as a separate contact.');
  const aliases = [...new Set(input.aliases.map((a) => cleanName(a)).filter((a) => a && lower(a) !== lower(name)))].slice(0, 12);
  const phone = input.phone.trim() ? normalizePhone(input.phone) : '';
  if (phone === null) throw new ContactError('Phone number is not valid.');
  const waRaw = input.whatsappSame ? phone : (input.whatsapp ?? '').trim();
  const whatsapp = input.whatsappSame ? phone : waRaw ? normalizePhone(waRaw) : '';
  if (whatsapp === null) throw new ContactError('WhatsApp number is not valid.');
  const instagram = input.instagram.trim() ? normalizeInstagram(input.instagram) : '';
  if (instagram === null) throw new ContactError('Instagram username is not valid.');
  if (!phone && !whatsapp && !instagram) throw new ContactError('Add at least a phone number or an Instagram username.');
  return { name, aliases, phone, whatsapp, whatsappSame: input.whatsappSame, instagram };
}

type Listener = (contacts: Contact[]) => void;

export class ContactStore {
  private cache: { mtimeMs: number; list: Contact[] } | null = null;
  private listeners = new Set<Listener>();

  constructor(
    private readonly file: string,
    /** Old Instagram usernames (data/instagram.json), merged in when a v1 file is converted. */
    private readonly instagramFile: string | null = null,
  ) {}

  static inDir(dataDir: string): ContactStore {
    return new ContactStore(path.join(dataDir, 'contacts.json'), path.join(dataDir, 'instagram.json'));
  }

  // ---------- storage ----------
  private read(): Contact[] {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.file);
    } catch {
      return [];
    }
    if (this.cache && this.cache.mtimeMs === stat.mtimeMs) return this.cache.list;
    let data: unknown;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return this.cache?.list ?? [];
    }
    let list: Contact[];
    if (data && typeof data === 'object' && Array.isArray((data as { contacts?: unknown }).contacts)) {
      list = ((data as { contacts: unknown[] }).contacts.map(revive).filter(Boolean) as Contact[]).sort(byName);
    } else {
      list = this.fromV1(data);
      this.write(list); // converted once
      return list;
    }
    this.cache = { mtimeMs: stat.mtimeMs, list };
    return list;
  }

  /** v1: { "mummy": "919876543210" } plus data/instagram.json { "akshay": "_akshay1604" }. */
  private fromV1(data: unknown): Contact[] {
    const list: Contact[] = [];
    if (data && typeof data === 'object') {
      for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
        const phone = typeof v === 'string' ? normalizePhone(v) ?? (normalizeNumber(v) ? `+${normalizeNumber(v)}` : null) : null;
        const name = contactKey(k);
        if (phone && name) list.push({ id: newId(), name: titleCase(name), aliases: [], phone, whatsapp: phone, whatsappSame: true, instagram: '' });
      }
    }
    if (this.instagramFile) {
      try {
        const handles = JSON.parse(fs.readFileSync(this.instagramFile, 'utf8')) as Record<string, unknown>;
        for (const [k, v] of Object.entries(handles)) {
          const user = typeof v === 'string' ? normalizeInstagram(v) : null;
          if (!user) continue;
          const hit = list.find((c) => contactKey(c.name) === contactKey(k));
          if (hit) hit.instagram ||= user;
          else list.push({ id: newId(), name: titleCase(contactKey(k)), aliases: [], phone: '', whatsapp: '', whatsappSame: true, instagram: user });
        }
      } catch {
        /* no instagram.json */
      }
    }
    return list.sort(byName);
  }

  private write(list: Contact[]): void {
    const sorted = [...list].sort(byName);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, contacts: sorted }, null, 2));
    fs.renameSync(tmp, this.file);
    try {
      this.cache = { mtimeMs: fs.statSync(this.file).mtimeMs, list: sorted };
    } catch {
      this.cache = null;
    }
    for (const l of this.listeners) l(sorted);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---------- the dashboard's API ----------
  list(): Contact[] {
    return this.read();
  }

  byId(id: string): Contact | null {
    return this.read().find((c) => c.id === id) ?? null;
  }

  create(input: ContactInput): Contact {
    const c = { id: newId(), ...cleanContact(input) };
    this.write([...this.read(), c]);
    return c;
  }

  update(id: string, input: ContactInput): Contact | null {
    const list = this.read();
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const next = { id, ...cleanContact(input) };
    const copy = [...list];
    copy[i] = next;
    this.write(copy);
    return next;
  }

  delete(id: string): Contact | null {
    const list = this.read();
    const hit = list.find((c) => c.id === id) ?? null;
    if (hit) this.write(list.filter((c) => c.id !== id));
    return hit;
  }

  /** Many at once (browser migration / Import). Skips entries already saved (same id, name or number). */
  importMany(items: unknown[]): { added: number; skipped: number; invalid: number } {
    const list = [...this.read()];
    let added = 0;
    let skipped = 0;
    let invalid = 0;
    for (const raw of items.slice(0, 500)) {
      const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      let clean: Omit<Contact, 'id'>;
      try {
        clean = cleanContact({
          name: str(r.name),
          aliases: Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === 'string') : str(r.aliases).split(','),
          phone: str(r.phone),
          whatsapp: str(r.whatsapp),
          whatsappSame: r.whatsappSame !== false,
          instagram: str(r.instagram),
        });
      } catch {
        invalid++;
        continue;
      }
      const id = typeof r.id === 'string' && /^[\w-]{4,40}$/.test(r.id) ? r.id : newId();
      const dup = list.some((c) => c.id === id || lower(c.name) === lower(clean.name) || (clean.phone && c.phone === clean.phone));
      if (dup) {
        skipped++;
        continue;
      }
      list.push({ id, ...clean });
      added++;
    }
    if (added) this.write(list);
    return { added, skipped, invalid };
  }

  // ---------- lookups for the bot / PC ----------
  /** The contact for a spoken / typed name: name or alias, with family words ("mom" = "mummy"). */
  findOne(name: string): Contact | null {
    const want = contactKey(name);
    if (!want) return null;
    const list = this.read();
    const keys = (c: Contact) => [c.name, ...c.aliases].map(contactKey);
    return list.find((c) => keys(c).includes(want)) ?? list.find((c) => contactKey(c.name).split(' ')[0] === want) ?? null;
  }

  /** Saves (or replaces) the phone number of a name; creates the contact when it is new. */
  upsertPhone(name: string, raw: string): Contact | null {
    const phone = normalizePhone(raw) ?? (normalizeNumber(raw) ? `+${normalizeNumber(raw)}` : null);
    if (!phone || !contactKey(name)) return null;
    const hit = this.findOne(name);
    if (hit) return this.update(hit.id, { ...hit, phone, whatsapp: hit.whatsappSame ? phone : hit.whatsapp });
    return this.create({ name: titleCase(name.trim()), aliases: [], phone, whatsappSame: true, instagram: '' });
  }

  /** Saves the Instagram username of a name (Telegram /insta); creates the contact when it is new. */
  upsertInstagram(name: string, raw: string): Contact | null {
    const instagram = normalizeInstagram(raw);
    if (!instagram || !contactKey(name)) return null;
    const hit = this.findOne(name);
    if (hit) return this.update(hit.id, { ...hit, instagram });
    return this.create({ name: titleCase(name.trim()), aliases: [], phone: '', whatsappSame: true, instagram });
  }

  // ---------- v1 API (Telegram remote, phone assistant, WhatsApp Desktop) ----------
  /** name key -> digits (WhatsApp number first, else phone); aliases are keys too. */
  all(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const c of this.read()) {
      const num = (c.whatsapp || c.phone).replace(/\D/g, '');
      if (!num) continue;
      for (const n of [c.name, ...c.aliases]) {
        const k = contactKey(n);
        if (k && !(k in out)) out[k] = num;
      }
    }
    return out;
  }

  get(name: string): { name: string; number: string } | null {
    const c = this.findOne(name);
    const number = c ? (c.whatsapp || c.phone).replace(/\D/g, '') : '';
    return c && number ? { name: contactKey(c.name), number } : null;
  }

  set(name: string, rawNumber: string): { name: string; number: string } | null {
    const c = this.upsertPhone(name, rawNumber);
    return c ? { name: contactKey(c.name), number: c.phone.replace(/\D/g, '') } : null;
  }

  remove(name: string): boolean {
    const c = this.findOne(name);
    return Boolean(c && this.delete(c.id));
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (ch) => ch.toUpperCase());

function revive(raw: unknown): Contact | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name).trim();
  if (!name) return null;
  return {
    id: typeof r.id === 'string' && r.id ? r.id : newId(),
    name,
    aliases: Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === 'string') : [],
    phone: str(r.phone),
    whatsapp: str(r.whatsapp) || (r.whatsappSame !== false ? str(r.phone) : ''),
    whatsappSame: r.whatsappSame !== false,
    instagram: str(r.instagram),
  };
}
