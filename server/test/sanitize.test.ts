import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAllowedUpload, resolveInside, sanitizeFilename } from '../src/lib/sanitize.js';

describe('sanitizeFilename', () => {
  it('keeps ordinary names', () => {
    expect(sanitizeFilename('report.pdf')).toBe('report.pdf');
    expect(sanitizeFilename('My Photo 01.JPG')).toBe('My Photo 01.JPG');
  });

  it('strips directory components (POSIX and Windows)', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\windows\\system32\\cmd.exe')).toBe('cmd.exe');
    expect(sanitizeFilename('C:\\Users\\x\\notes.txt')).toBe('notes.txt');
    expect(sanitizeFilename('/abs/path/file.txt')).toBe('file.txt');
  });

  it('rejects names that are only dots or separators', () => {
    expect(sanitizeFilename('..')).toBeNull();
    expect(sanitizeFilename('.')).toBeNull();
    expect(sanitizeFilename('../')).toBeNull();
    expect(sanitizeFilename('   ')).toBeNull();
    expect(sanitizeFilename('')).toBeNull();
    expect(sanitizeFilename(undefined)).toBeNull();
    expect(sanitizeFilename(42)).toBeNull();
  });

  it('removes leading dots, control chars and reserved characters', () => {
    expect(sanitizeFilename('.env')).toBe('env');
    expect(sanitizeFilename('a\u0000b\u001f.txt')).toBe('ab.txt');
    expect(sanitizeFilename('what?<>:"|*.txt')).toBe('what_______.txt');
    expect(sanitizeFilename('trailing.txt. . ')).toBe('trailing.txt');
  });

  it('defuses Windows device names', () => {
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFilename('lpt1')).toBe('_lpt1');
  });

  it('caps length and keeps the extension', () => {
    const out = sanitizeFilename(`${'a'.repeat(300)}.pdf`)!;
    expect(out.length).toBe(120);
    expect(out.endsWith('.pdf')).toBe(true);
  });
});

describe('resolveInside', () => {
  const root = path.resolve('/tmp/drive');

  it('resolves a clean name to a direct child of root', () => {
    expect(resolveInside(root, 'a.txt')).toBe(path.join(root, 'a.txt'));
  });

  it('refuses traversal and any name that sanitizing would change', () => {
    expect(resolveInside(root, '../secret.txt')).toBeNull();
    expect(resolveInside(root, '..')).toBeNull();
    expect(resolveInside(root, 'sub/a.txt')).toBeNull();
    expect(resolveInside(root, 'sub\\a.txt')).toBeNull();
    expect(resolveInside(root, '%2e%2e%2fsecret')).toBe(path.join(root, '%2e%2e%2fsecret'));
    expect(resolveInside(root, '.hidden')).toBeNull();
  });
});

describe('isAllowedUpload', () => {
  it('allows listed extensions case-insensitively and blocks the rest', () => {
    expect(isAllowedUpload('a.PDF')).toBe(true);
    expect(isAllowedUpload('a.png')).toBe(true);
    expect(isAllowedUpload('a.exe')).toBe(false);
    expect(isAllowedUpload('a.html')).toBe(false);
    expect(isAllowedUpload('a.svg')).toBe(false);
    expect(isAllowedUpload('noext')).toBe(false);
  });
});
