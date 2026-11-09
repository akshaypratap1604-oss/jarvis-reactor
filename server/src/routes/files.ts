import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import { HttpError, notFound } from '../lib/errors.js';
import { ALLOWED_UPLOAD_EXTENSIONS, isAllowedUpload, resolveInside, sanitizeFilename } from '../lib/sanitize.js';
import { FileNameParam } from '../schemas.js';

async function uniqueName(dir: string, name: string) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 1000; i++) {
    const candidate = i === 0 ? name : `${base} (${i})${ext}`;
    try {
      await fsp.access(path.join(dir, candidate));
    } catch {
      return candidate;
    }
  }
  throw new HttpError(409, 'CONFLICT', 'Too many files with this name');
}

/** Local "drive": lists, uploads and downloads files in DRIVE_DIR (flat, no subfolders). */
export async function fileRoutes(app: FastifyInstance, { config }: { config: Config }) {
  const root = config.driveDir;
  await fsp.mkdir(root, { recursive: true });

  app.get('/api/files', async () => {
    const entries = await fsp.readdir(root, { withFileTypes: true });
    const files = (
      await Promise.all(
        entries
          .filter((e) => e.isFile() && !e.name.startsWith('.') && !e.name.endsWith('.part'))
          .map(async (e) => {
            const st = await fsp.stat(path.join(root, e.name));
            return { name: e.name, size: st.size, mtime: st.mtime.toISOString() };
          }),
      )
    ).sort((a, b) => b.mtime.localeCompare(a.mtime));

    const fsStats = await fsp.statfs(root);
    const totalBytes = fsStats.blocks * fsStats.bsize;
    const freeBytes = fsStats.bavail * fsStats.bsize;
    return {
      files,
      storage: {
        totalBytes,
        usedBytes: Math.max(0, totalBytes - freeBytes),
        freeBytes,
        driveBytes: files.reduce((s, f) => s + f.size, 0),
      },
      limits: { maxUploadBytes: config.UPLOAD_MAX_MB * 1024 * 1024, allowedExtensions: [...ALLOWED_UPLOAD_EXTENSIONS] },
    };
  });

  app.post('/api/files', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!req.isMultipart()) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected multipart/form-data');
    const part = await req.file();
    if (!part) throw new HttpError(400, 'NO_FILE', 'No file field in the upload');

    const clean = sanitizeFilename(part.filename);
    if (!clean) {
      part.file.resume();
      throw new HttpError(400, 'INVALID_FILENAME', 'File name is not allowed');
    }
    if (!isAllowedUpload(clean)) {
      part.file.resume();
      throw new HttpError(415, 'FILE_TYPE_NOT_ALLOWED', `File type ${path.extname(clean) || '(none)'} is not allowed`);
    }

    const finalName = await uniqueName(root, clean);
    const target = resolveInside(root, finalName);
    if (!target) throw new HttpError(400, 'INVALID_FILENAME', 'File name is not allowed');

    // Write to a temp file first so a truncated or failed upload never shows up in the list.
    const temp = `${target}.${process.pid}.${Date.now()}.part`;
    try {
      await pipeline(part.file, fs.createWriteStream(temp, { flags: 'wx' }));
      if (part.file.truncated) {
        throw new HttpError(413, 'FILE_TOO_LARGE', `File exceeds the ${config.UPLOAD_MAX_MB} MB limit`);
      }
      await fsp.rename(temp, target);
    } catch (err) {
      await fsp.rm(temp, { force: true });
      throw err;
    }

    const st = await fsp.stat(target);
    req.log.info({ size: st.size }, 'file uploaded');
    return reply.status(201).send({ name: finalName, size: st.size, mtime: st.mtime.toISOString() });
  });

  app.get('/api/files/:name', async (req, reply) => {
    const { name } = FileNameParam.parse(req.params);
    const full = resolveInside(root, name);
    if (!full) throw new HttpError(400, 'INVALID_FILENAME', 'File name is not allowed');
    const st = await fsp.stat(full).catch(() => null);
    if (!st?.isFile()) throw notFound('File');

    // Always download, never render inline: uploaded content is untrusted.
    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Length', st.size)
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
      .send(fs.createReadStream(full));
  });

  app.delete('/api/files/:name', async (req, reply) => {
    const { name } = FileNameParam.parse(req.params);
    const full = resolveInside(root, name);
    if (!full) throw new HttpError(400, 'INVALID_FILENAME', 'File name is not allowed');
    const st = await fsp.stat(full).catch(() => null);
    if (!st?.isFile()) throw notFound('File');
    await fsp.rm(full);
    return reply.status(204).send();
  });
}
