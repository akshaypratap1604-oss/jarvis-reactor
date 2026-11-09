import { create } from 'zustand';
import { api, ApiError } from '../lib/api';

/**
 * CONTACTS: people Jarvis may call or message. The list lives on this PC's server (server/data/contacts.json,
 * GET/POST/PUT/DELETE /api/contacts), shared with the Telegram bot and WhatsApp Desktop, and kept live here by
 * the activity stream. Older versions kept it in this browser (localStorage CONTACTS_KEY): that copy is moved
 * to the server once and then removed. The AI only ever sees names and aliases, never numbers.
 * The helpers below validate the form before anything is sent; the server checks again.
 */
export type Contact = {
  id: string;
  name: string;
  /** Other names for voice matching ("dad", "pitaji"). */
  aliases: string[];
  /** E.164 style: "+919876543210", or "" when not saved. */
  phone: string;
  /** WhatsApp number (E.164) or "". Equals phone when whatsappSame. */
  whatsapp: string;
  whatsappSame: boolean;
  /** Instagram username without "@", lower case, or "". */
  instagram: string;
};

export type ContactDraft = Omit<Contact, 'id'>;

export const CONTACTS_KEY = 'jarvis.contacts.v1';
export const DEFAULT_COUNTRY_CODE = '91';
export const MAX_CONTACTS = 500;

/**
 * "98765 43210", "098765-43210", "+91 98765 43210", "0091 98765 43210" -> "+919876543210".
 * Ten digits get +91. Returns null when it cannot be a phone number.
 */
export function normalizePhone(raw: string, countryCode = DEFAULT_COUNTRY_CODE): string | null {
  let n = raw.replace(/[\s\-().]/g, '');
  if (!n) return null;
  if (n.startsWith('00')) n = `+${n.slice(2)}`;
  if (!/^\+?\d+$/.test(n)) return null;
  if (!n.startsWith('+')) {
    if (/^0\d{10}$/.test(n)) n = n.slice(1);
    n = /^\d{10}$/.test(n) ? `+${countryCode}${n}` : `+${n}`;
  }
  if (!/^\+\d{8,15}$/.test(n)) return null;
  if (n.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(n)) return null; // Indian mobile: 10 digits, starts 6-9
  return n;
}

/** "+919876543210" -> "+91 98765 43210" for display. */
export function formatPhone(n: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(n);
  return m ? `+91 ${m[1]} ${m[2]}` : n;
}

/** "@Rahul.Sharma_" -> "rahul.sharma_"; null when it is not a valid Instagram username. */
export function normalizeInstagram(raw: string): string | null {
  const u = raw.trim().replace(/^@+/, '').replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '').replace(/\/.*$/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(u) ? u : null;
}

export const splitAliases = (raw: string) =>
  [...new Set(raw.split(',').map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 12).map((a) => a.slice(0, 40));

const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const namesOf = (c: Pick<Contact, 'name' | 'aliases'>) => [c.name, ...c.aliases].map(key).filter(Boolean);

/** One person per contact: "Papa, Rahul Sharma" is two people (other names belong in aliases). */
export const hasTwoNames = (name: string) => /[,;/|]/.test(name);
export const TWO_NAMES = 'Ek contact mein ek hi naam daalo, dusre ke liye alag contact banao. Dusre naam (jaise "dad") Aliases mein likho.';

export type FormInput = { name: string; aliases: string; phone: string; whatsapp: string; whatsappSame: boolean; instagram: string };

/** Validates a form. errors block saving; warnings (duplicates) need a second click. */
export function checkContact(input: FormInput, others: Contact[]): { draft: ContactDraft | null; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) errors.push('Name is required.');
  else if (hasTwoNames(name)) errors.push(TWO_NAMES);
  const aliases = splitAliases(input.aliases).filter((a) => key(a) !== key(name));

  const phone = input.phone.trim() ? normalizePhone(input.phone) : '';
  if (phone === null) errors.push('Phone number is not valid. Use 10 digits (e.g. 98765 43210) or +country code.');
  const waRaw = input.whatsappSame ? input.phone : input.whatsapp;
  const whatsapp = waRaw.trim() ? normalizePhone(waRaw) : '';
  if (!input.whatsappSame && whatsapp === null) errors.push('WhatsApp number is not valid.');
  const instagram = input.instagram.trim() ? normalizeInstagram(input.instagram) : '';
  if (instagram === null) errors.push('Instagram username can only have letters, digits, "." and "_" (30 at most).');
  if (!phone && !whatsapp && !instagram) errors.push('Add at least a phone number or an Instagram username.');

  if (name) {
    const mine = namesOf({ name, aliases });
    const clash = others.find((o) => namesOf(o).some((n) => mine.includes(n)));
    if (clash) warnings.push(`"${clash.name}" already uses this name or alias: voice commands will ask which one you mean.`);
  }
  for (const [label, num] of [['Phone', phone], ['WhatsApp', whatsapp]] as const) {
    if (!num || (label === 'WhatsApp' && num === phone)) continue;
    const same = others.find((o) => o.phone === num || o.whatsapp === num);
    if (same) warnings.push(`${label} number is already saved for "${same.name}".`);
  }
  if (instagram) {
    const same = others.find((o) => o.instagram === instagram);
    if (same) warnings.push(`@${instagram} is already saved for "${same.name}".`);
  }

  if (errors.length || phone === null || whatsapp === null || instagram === null) return { draft: null, errors, warnings: [...new Set(warnings)] };
  return {
    draft: { name, aliases, phone, whatsapp: whatsapp || '', whatsappSame: input.whatsappSame, instagram },
    errors,
    warnings: [...new Set(warnings)],
  };
}

const validId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{4,40}$/.test(v);

/** An old browser-saved entry -> a plain object for the server's import (the server validates it again). */
function legacyEntry(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const name = str(r.name);
  if (!name) return null;
  const aliases = Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === 'string') : splitAliases(str(r.aliases));
  return {
    ...(validId(r.id) ? { id: r.id } : {}),
    name,
    aliases,
    phone: str(r.phone),
    whatsapp: str(r.whatsapp),
    whatsappSame: r.whatsappSame !== false,
    instagram: str(r.instagram),
  };
}

/** Saved names that hold two people ("Papa, Rahul Sharma") or invalid details: shown with a hint to fix them by Edit. */
export const needsFix = (c: Contact) => hasTwoNames(c.name) || (c.phone !== '' && !/^\+\d{8,15}$/.test(c.phone)) || (c.instagram !== '' && !/^[a-z0-9._]{1,30}$/.test(c.instagram));

const byName = (a: Contact, b: Contact) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

type ContactsState = {
  contacts: Contact[];
  loaded: boolean;
  error: string | null;
  /** Fetches the list (and, once, moves contacts saved in this browser by older versions to the server). */
  load: () => Promise<void>;
  /** The live stream (lib/activityStream.ts) pushes the whole list after any change, from anywhere. */
  setAll: (list: Contact[]) => void;
  add: (draft: ContactDraft) => Promise<Contact>;
  update: (id: string, draft: ContactDraft) => Promise<Contact>;
  remove: (id: string) => Promise<void>;
  /** JSON text from exportJson() (or an older export). Already-saved contacts are skipped by the server. */
  importJson: (text: string) => Promise<{ added: number; skipped: number; invalid: number }>;
  exportJson: () => string;
};

let migrating: Promise<void> | null = null;

/**
 * One-time move of contacts that older versions kept in localStorage. The server skips any that already
 * exist (same id, name or number), so running it twice never makes duplicates; the browser copy is removed
 * only after the server accepted the list.
 */
async function migrateLocal(): Promise<void> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(CONTACTS_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  let items: Record<string, unknown>[] = [];
  try {
    const data = JSON.parse(raw) as unknown;
    items = Array.isArray(data) ? data.map(legacyEntry).filter((x): x is Record<string, unknown> => Boolean(x)) : [];
  } catch {
    items = [];
  }
  if (items.length) await api.contacts.import(items);
  try {
    localStorage.removeItem(CONTACTS_KEY);
  } catch {
    /* storage blocked */
  }
}

export const useContactsStore = create<ContactsState>((set, get) => {
  const replace = (c: Contact) => set({ contacts: [...get().contacts.filter((x) => x.id !== c.id), c].sort(byName) });
  return {
    contacts: [],
    loaded: false,
    error: null,
    load: async () => {
      try {
        migrating ??= migrateLocal().catch(() => {
          migrating = null; // try again on the next load; the browser copy is kept until it works
        });
        await migrating;
        const { items } = await api.contacts.list();
        set({ contacts: [...items].sort(byName), loaded: true, error: null });
      } catch (err) {
        set({ loaded: true, error: err instanceof ApiError ? err.message : 'Could not load contacts' });
      }
    },
    setAll: (list) => set({ contacts: [...list].sort(byName), loaded: true, error: null }),
    add: async (draft) => {
      const c = await api.contacts.create(draft);
      replace(c);
      return c;
    },
    update: async (id, draft) => {
      const c = await api.contacts.update(id, draft); // same id: edited in place on the server
      replace(c);
      return c;
    },
    remove: async (id) => {
      await api.contacts.remove(id);
      set({ contacts: get().contacts.filter((c) => c.id !== id) });
    },
    importJson: async (text) => {
      const data = JSON.parse(text) as unknown;
      const items = Array.isArray(data) ? data : Array.isArray((data as { contacts?: unknown })?.contacts) ? (data as { contacts: unknown[] }).contacts : null;
      if (!items) throw new Error('Not a contacts file.');
      const clean = items.map(legacyEntry).filter((x): x is Record<string, unknown> => Boolean(x));
      const res = await api.contacts.import(clean.slice(0, MAX_CONTACTS));
      set({ contacts: [...res.items].sort(byName) });
      return { added: res.added, skipped: res.skipped, invalid: res.invalid + (items.length - clean.length) };
    },
    exportJson: () => JSON.stringify({ app: 'jarvis-contacts', version: 2, exportedAt: new Date().toISOString(), contacts: get().contacts }, null, 2),
  };
});

export const getContacts = () => useContactsStore.getState().contacts;

/** Names and aliases only (no numbers): what the AI may know, so it recognises who is meant. */
export const contactNamesForAi = () => getContacts().slice(0, 100).map((c) => ({ name: c.name, aliases: c.aliases.slice(0, 6) }));
