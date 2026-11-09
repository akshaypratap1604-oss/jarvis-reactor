import path from 'node:path';

const MAX_NAME_LENGTH = 120;
// Windows reserved device names, matched against the base name without extension.
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/**
 * Turns an untrusted client filename into a safe single path segment.
 * Drops directories, control characters and characters invalid on Windows/macOS/Linux.
 * Returns null when nothing usable is left.
 */
export function sanitizeFilename(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  // Last segment for both separators, so "../../etc/passwd" and "C:\\x\\y.txt" lose their directories.
  let name = input.split(/[\\/]/).pop() ?? '';
  name = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    // No leading dots (hidden files, "..") and no trailing dots or spaces (Windows strips them).
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');

  if (!name) return null;

  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  if (RESERVED.test(base)) name = `_${name}`;

  if (name.length > MAX_NAME_LENGTH) {
    const keepExt = ext.length <= 16 ? ext : '';
    name = name.slice(0, MAX_NAME_LENGTH - keepExt.length) + keepExt;
  }
  return name;
}

/**
 * Resolves a filename inside root. Returns null unless the name is already sanitized
 * and the resolved path is a direct child of root.
 */
export function resolveInside(root: string, name: string): string | null {
  const safe = sanitizeFilename(name);
  if (!safe || safe !== name) return null;
  const rootResolved = path.resolve(root);
  const full = path.resolve(rootResolved, safe);
  const rel = path.relative(rootResolved, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) return null;
  return full;
}

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.txt', '.md', '.csv', '.json', '.log', '.pdf',
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.mp3', '.wav', '.ogg', '.mp4', '.webm',
  '.zip', '.docx', '.xlsx', '.pptx',
]);

export function isAllowedUpload(name: string): boolean {
  return ALLOWED_UPLOAD_EXTENSIONS.has(path.extname(name).toLowerCase());
}
