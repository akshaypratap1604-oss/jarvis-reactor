/**
 * Video Studio API (local frontend only): media upload and streaming (with byte ranges so the browser can seek),
 * project save/load, and FFmpeg export jobs. Never serves anything outside data/studio.
 */
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { StudioError } from '../studio/ffmpeg.js';
import { CONTENT_TYPES, LICENSES, type StudioService } from '../studio/service.js';
import { originGuard } from './keys.js';

const MAX_UPLOAD = 2 * 1024 * 1024 * 1024; // 2 GB
const Id = z.object({ id: z.string().regex(/^[a-z0-9-]{3,40}$/i) });
const LicenseQuery = z.object({ license: z.enum(LICENSES).default('UNKNOWN') });
const LicenseBody = z.object({ license: z.enum(LICENSES) });

/** Streams a file, honouring a single "Range: bytes=a-b" request (video seeking). */
async function sendFile(req: FastifyRequest, reply: FastifyReply, file: string, type: string, downloadName?: string) {
  let size: number;
  try {
    size = (await fs.promises.stat(file)).size;
  } catch {
    throw new HttpError(404, 'NOT_FOUND', 'File not found.');
  }
  reply.header('Accept-Ranges', 'bytes').header('Cache-Control', 'no-store').type(type);
  if (downloadName) reply.header('Content-Disposition', `attachment; filename="${downloadName.replace(/"/g, '')}"`);
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    }
    start = Math.max(0, start);
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', String(end - start + 1));
    return reply.send(fs.createReadStream(file, { start, end }));
  }
  reply.header('Content-Length', String(size));
  return reply.send(fs.createReadStream(file));
}

const toHttp = (err: unknown) => (err instanceof StudioError ? new HttpError(400, 'STUDIO', err.message) : err);

export async function studioRoutes(app: FastifyInstance, { studio, allowedOrigins }: { studio: StudioService; allowedOrigins: string[] }) {
  const guard = originGuard(allowedOrigins);
  const read = { preHandler: guard, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };
  const stream = { preHandler: guard, config: { rateLimit: { max: 5000, timeWindow: '1 minute' } } };
  const write = { preHandler: guard, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const big = { ...write, bodyLimit: 1024 * 1024 };

  // ---- media ----
  app.get('/api/studio/media', read, async () => ({ items: studio.listMedia() }));

  app.post('/api/studio/media', write, async (req, reply) => {
    const { license } = LicenseQuery.parse(req.query);
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD, files: 1 } });
    if (!file) throw new HttpError(400, 'NO_FILE', 'Choose a file to upload.');
    const slot = studio.reserveUpload(file.filename);
    if (!slot) {
      file.file.resume();
      throw new HttpError(400, 'BAD_TYPE', 'Supported: mp4, mov, webm, mkv, jpg, png, webp, mp3, wav, m4a, aac, ogg.');
    }
    await pipeline(file.file, fs.createWriteStream(slot.dest));
    if (file.file.truncated) {
      fs.rmSync(slot.dest, { force: true });
      throw new HttpError(413, 'TOO_BIG', 'Files up to 2 GB can be uploaded.');
    }
    try {
      const item = await studio.addMedia(slot, file.filename, license);
      req.log.info({ id: item.id, kind: item.kind, size: item.size }, 'studio media added');
      return reply.status(201).send(item);
    } catch (err) {
      throw toHttp(err);
    }
  });

  app.patch('/api/studio/media/:id', write, async (req) => {
    const { id } = Id.parse(req.params);
    const { license } = LicenseBody.parse(req.body);
    const m = studio.setLicense(id, license);
    if (!m) throw new HttpError(404, 'NOT_FOUND', 'No such media.');
    return m;
  });

  app.delete('/api/studio/media/:id', write, async (req, reply) => {
    const { id } = Id.parse(req.params);
    if (!studio.removeMedia(id)) throw new HttpError(404, 'NOT_FOUND', 'No such media.');
    return reply.status(204).send();
  });

  app.get('/api/studio/file/media/:id', stream, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const m = studio.getMedia(id);
    if (!m) throw new HttpError(404, 'NOT_FOUND', 'No such media.');
    return sendFile(req, reply, studio.mediaPath(m), CONTENT_TYPES[m.ext] ?? 'application/octet-stream');
  });

  app.get('/api/studio/thumbs/:id', stream, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const file = await studio.thumbs(id);
    if (!file) throw new HttpError(404, 'NOT_FOUND', 'No thumbnail for this file.');
    return sendFile(req, reply, file, 'image/jpeg');
  });

  app.get('/api/studio/wave/:id', stream, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const file = await studio.wave(id);
    if (!file) throw new HttpError(404, 'NOT_FOUND', 'No sound in this file.');
    return sendFile(req, reply, file, 'image/png');
  });

  // ---- projects ----
  app.get('/api/studio/projects', read, async () => ({ items: studio.listProjects() }));

  app.get('/api/studio/projects/:id', read, async (req) => {
    const { id } = Id.parse(req.params);
    const p = studio.getProject(id);
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'No such project.');
    return p;
  });

  app.put('/api/studio/projects/:id', big, async (req) => {
    const { id } = Id.parse(req.params);
    const body = req.body as { id?: string } | null;
    if (!body || body.id !== id) throw new HttpError(400, 'BAD_ID', 'Project id does not match the URL.');
    return studio.saveProject(body);
  });

  // ---- export ----
  app.post('/api/studio/export', big, async (req, reply) => {
    try {
      const body = req.body as { project?: unknown; crf?: unknown } | null;
      const crf = typeof body?.crf === 'number' && Number.isFinite(body.crf) ? body.crf : undefined;
      return reply.status(202).send(studio.startExport(body?.project, crf));
    } catch (err) {
      throw toHttp(err);
    }
  });

  app.get('/api/studio/export/:id', read, async (req) => {
    const { id } = Id.parse(req.params);
    const job = studio.job(id);
    if (!job) throw new HttpError(404, 'NOT_FOUND', 'No such export job.');
    return job;
  });

  app.post('/api/studio/export/:id/cancel', write, async () => ({ cancelled: studio.cancelRunning() }));

  app.get('/api/studio/exports', read, async () => ({ items: studio.listExports() }));

  app.delete('/api/studio/exports/:id', write, async (req, reply) => {
    const { id } = Id.parse(req.params);
    if (!studio.removeExport(id)) throw new HttpError(404, 'NOT_FOUND', 'No such export.');
    return reply.status(204).send();
  });

  app.get('/api/studio/file/export/:id', stream, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const e = studio.getExport(id);
    if (!e) throw new HttpError(404, 'NOT_FOUND', 'No such export.');
    const dl = (req.query as { download?: string } | undefined)?.download === '1';
    return sendFile(req, reply, studio.exportPath(e), 'video/mp4', dl ? e.name : undefined);
  });
}
