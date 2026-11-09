/**
 * Instagram usernames Jarvis may message: a small name -> username list kept only on this PC
 * (data/instagram.json), the same idea as contacts.ts for WhatsApp numbers.
 */
import fs from 'node:fs';
import path from 'node:path';

export const INSTAGRAM_USERNAME = /^[A-Za-z0-9._]{1,30}$/;

/** "Akshay", "akshay ji" -> "akshay" / "akshay ji": letters and digits only, lower case. */
export const handleKey = (raw: string) => raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** "@_akshay1604" -> "_akshay1604", or null when it cannot be a username. */
export function cleanUsername(raw: string): string | null {
  const name = raw.trim().replace(/^@/, '');
  return INSTAGRAM_USERNAME.test(name) ? name : null;
}

export class InstagramHandles {
  constructor(
    private readonly file: string | null,
    private data: Record<string, string> = {},
  ) {}

  static inDir(dir: string): InstagramHandles {
    const file = path.join(dir, 'instagram.json');
    let data: Record<string, string> = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      data = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string' && INSTAGRAM_USERNAME.test(v))) as Record<string, string>;
    } catch {
      data = {};
    }
    return new InstagramHandles(file, data);
  }

  all(): Record<string, string> {
    return { ...this.data };
  }

  get(name: string): { name: string; username: string } | null {
    const key = handleKey(name);
    const username = this.data[key];
    return key && username ? { name: key, username } : null;
  }

  set(name: string, rawUsername: string): { name: string; username: string } | null {
    const key = handleKey(name);
    const username = cleanUsername(rawUsername);
    if (!key || !username) return null;
    this.data[key] = username;
    if (this.file) {
      try {
        fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
      } catch {
        // Not remembered across restarts; the name still works for this run.
      }
    }
    return { name: key, username };
  }
}
