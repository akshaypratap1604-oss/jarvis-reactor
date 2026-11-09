/**
 * Video Studio storage + export jobs. Everything lives under data/studio/: media/ (uploads), projects/ (JSON),
 * exports/ (finished MP4s), jobs/ (temporary ffmpeg folders), and two small index files. One export runs at a time.
 * NVENC (RTX GPU) is tried first; if it fails once, libx264 is used from then on.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildExport, probe, runFfmpeg, StudioError, thumbArgs, waveArgs, type Encoder, type MediaKind } from './ffmpeg.js';
import { ProjectSchema, type Project } from './project.js';

export const LICENSES = ['PERMITTED', 'CC-CREDIT', 'ROYALTY-FREE', 'OWN', 'UNKNOWN'] as const;
export type License = (typeof LICENSES)[number];

export type MediaItem = {
  id: string;
  name: string;
  kind: MediaKind;
  ext: string;
  size: number;
  duration: number;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  license: License;
  addedAt: string;
};
export type ExportItem = { id: string; name: string; projectId: string; duration: number; size: number; encoder: Encoder; width?: number; height?: number; createdAt: string };
export type JobState = { id: string; projectId: string; status: 'running' | 'done' | 'failed' | 'cancelled'; progress: number; total: number; encoder: Encoder | null; exportId: string | null; error: string | null; startedAt: string; width?: number; height?: number };

const EXT_KIND: Record<string, MediaKind> = {
  '.mp4': 'video', '.mov': 'video', '.m4v': 'video', '.webm': 'video', '.mkv': 'video',
  '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.webp': 'image',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio', '.ogg': 'audio',
};
export const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
};
export const kindForExt = (ext: string): MediaKind | null => EXT_KIND[ext.toLowerCase()] ?? null;

const newId = () => crypto.randomBytes(6).toString('hex');
const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};
const writeJson = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
};
const safeName = (s: string) => s.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'video';

export type StudioDeps = {
  root: string;
  ffmpeg?: string;
  ffprobe?: string;
  /** TTF used for text (copied into each job folder). */
  fontFile?: string;
  killSwitch?: { isEngaged(): boolean };
};

export class StudioService {
  readonly dirs: { media: string; projects: string; exports: string; jobs: string; cache: string };
  private previews = new Map<string, Promise<string | null>>();
  private media: MediaItem[];
  private exportsList: ExportItem[];
  private jobs = new Map<string, JobState>();
  private running: { id: string; kill: () => void } | null = null;
  private encoder: Encoder = 'h264_nvenc';
  private readonly ffmpeg: string;
  private readonly ffprobe: string;
  private readonly fontFile: string;

  constructor(private readonly deps: StudioDeps) {
    const r = deps.root;
    this.dirs = { media: path.join(r, 'media'), projects: path.join(r, 'projects'), exports: path.join(r, 'exports'), jobs: path.join(r, 'jobs'), cache: path.join(r, 'cache') };
    for (const d of Object.values(this.dirs)) fs.mkdirSync(d, { recursive: true });
    this.media = readJson<MediaItem[]>(path.join(r, 'media.json'), []);
    this.exportsList = readJson<ExportItem[]>(path.join(r, 'exports.json'), []);
    this.ffmpeg = deps.ffmpeg ?? 'ffmpeg';
    this.ffprobe = deps.ffprobe ?? 'ffprobe';
    this.fontFile = deps.fontFile ?? 'C:\\Windows\\Fonts\\arialbd.ttf';
  }

  // ---------- media ----------
  listMedia(): MediaItem[] {
    return [...this.media].reverse();
  }

  getMedia(id: string): MediaItem | undefined {
    return this.media.find((m) => m.id === id);
  }

  mediaPath(m: MediaItem): string {
    return path.join(this.dirs.media, `${m.id}${m.ext}`);
  }

  /** A fresh id + destination for an upload with this file name; null when the type is not supported. */
  reserveUpload(fileName: string): { id: string; ext: string; kind: MediaKind; dest: string } | null {
    const ext = path.extname(fileName).toLowerCase();
    const kind = kindForExt(ext);
    if (!kind) return null;
    const id = newId();
    return { id, ext, kind, dest: path.join(this.dirs.media, `${id}${ext}`) };
  }

  /** Probes a file already written to `dest` and records it. Deletes it again when it is not readable media. */
  async addMedia(r: { id: string; ext: string; kind: MediaKind; dest: string }, originalName: string, license: License): Promise<MediaItem> {
    let info = { duration: 0, width: null as number | null, height: null as number | null, hasVideo: r.kind !== 'audio', hasAudio: false };
    try {
      info = await probe(this.ffprobe, r.dest);
    } catch (err) {
      fs.rmSync(r.dest, { force: true });
      throw err;
    }
    if (r.kind === 'video' && !info.hasVideo) {
      fs.rmSync(r.dest, { force: true });
      throw new StudioError('This video file has no picture.');
    }
    const item: MediaItem = {
      id: r.id,
      name: path.basename(originalName).slice(0, 120),
      kind: r.kind,
      ext: r.ext,
      size: fs.statSync(r.dest).size,
      duration: r.kind === 'image' ? 0 : Math.round(info.duration * 1000) / 1000,
      width: info.width,
      height: info.height,
      hasAudio: info.hasAudio,
      license,
      addedAt: new Date().toISOString(),
    };
    this.media.push(item);
    this.saveMedia();
    return item;
  }

  setLicense(id: string, license: License): MediaItem | null {
    const m = this.getMedia(id);
    if (!m) return null;
    m.license = license;
    this.saveMedia();
    return m;
  }

  /** Thumbnail strip (10 frames) for a video or photo; made once with ffmpeg and cached. null = not possible. */
  thumbs(id: string): Promise<string | null> {
    const m = this.getMedia(id);
    if (!m || m.kind === 'audio') return Promise.resolve(null);
    return this.cached(`thumbs-${id}.jpg`, (out) => thumbArgs(this.mediaPath(m), m.kind, m.duration, out));
  }

  /** Waveform picture of a file's sound; made once and cached. null = the file has no sound. */
  wave(id: string): Promise<string | null> {
    const m = this.getMedia(id);
    if (!m || m.kind === 'image' || !m.hasAudio) return Promise.resolve(null);
    return this.cached(`wave-${id}.png`, (out) => waveArgs(this.mediaPath(m), out));
  }

  private cached(name: string, makeArgs: (out: string) => string[]): Promise<string | null> {
    const out = path.join(this.dirs.cache, name);
    if (fs.existsSync(out)) return Promise.resolve(out);
    const running = this.previews.get(name);
    if (running) return running;
    const job = runFfmpeg(this.ffmpeg, makeArgs(out), { cwd: this.dirs.cache })
      .then((r) => (r.code === 0 && fs.existsSync(out) ? out : null))
      .finally(() => this.previews.delete(name));
    this.previews.set(name, job);
    return job;
  }

  removeMedia(id: string): boolean {
    const m = this.getMedia(id);
    if (!m) return false;
    fs.rmSync(this.mediaPath(m), { force: true });
    fs.rmSync(path.join(this.dirs.cache, `thumbs-${id}.jpg`), { force: true });
    fs.rmSync(path.join(this.dirs.cache, `wave-${id}.png`), { force: true });
    this.media = this.media.filter((x) => x.id !== id);
    this.saveMedia();
    return true;
  }

  private saveMedia() {
    writeJson(path.join(this.deps.root, 'media.json'), this.media);
  }

  // ---------- projects ----------
  listProjects(): { id: string; name: string; updatedAt: string }[] {
    return fs
      .readdirSync(this.dirs.projects)
      .filter((f) => f.endsWith('.json'))
      .map((f) => readJson<Project | null>(path.join(this.dirs.projects, f), null))
      .filter((p): p is Project => Boolean(p && p.id))
      .map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt ?? '' }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getProject(id: string): Project | null {
    const raw = readJson<unknown>(path.join(this.dirs.projects, `${safeName(id)}.json`), null);
    const parsed = ProjectSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  saveProject(input: unknown): Project {
    const p = ProjectSchema.parse(input);
    const saved = { ...p, updatedAt: new Date().toISOString() };
    writeJson(path.join(this.dirs.projects, `${safeName(p.id)}.json`), saved);
    return saved;
  }

  // ---------- exports ----------
  listExports(): ExportItem[] {
    return [...this.exportsList].reverse();
  }

  getExport(id: string): ExportItem | undefined {
    return this.exportsList.find((e) => e.id === id);
  }

  exportPath(e: ExportItem): string {
    return path.join(this.dirs.exports, `${e.id}.mp4`);
  }

  removeExport(id: string): boolean {
    const e = this.getExport(id);
    if (!e) return false;
    fs.rmSync(this.exportPath(e), { force: true });
    this.exportsList = this.exportsList.filter((x) => x.id !== id);
    writeJson(path.join(this.deps.root, 'exports.json'), this.exportsList);
    return true;
  }

  job(id: string): JobState | null {
    return this.jobs.get(id) ?? null;
  }

  /** An export is rendering (FFmpeg may be using the GPU encoder). */
  get busy(): boolean {
    return this.running !== null;
  }

  /** Stops the running export (kill switch, or the Cancel button). */
  cancelRunning(): boolean {
    if (!this.running) return false;
    const job = this.jobs.get(this.running.id);
    if (job) job.status = 'cancelled';
    this.running.kill();
    return true;
  }

  /** Starts an export in the background and returns the job right away (poll job(id)). */
  startExport(input: unknown, crf?: number): JobState {
    if (this.deps.killSwitch?.isEngaged()) throw new StudioError('Jarvis is stopped (kill switch). Resume first.');
    if (this.running) throw new StudioError('Another export is still running. Wait for it or cancel it.');
    const parsed = ProjectSchema.safeParse(input);
    if (!parsed.success) throw new StudioError(`Project is not valid: ${parsed.error.issues[0]?.message ?? 'unknown problem'}`);
    const project = parsed.data;
    const lookup = (id: string) => {
      const m = this.getMedia(id);
      return m ? { id: m.id, kind: m.kind, file: this.mediaPath(m), hasAudio: m.hasAudio, duration: m.duration } : undefined;
    };
    // Validate the graph before starting (missing media, too long, ...): throws StudioError for the caller.
    const check = buildExport(project, lookup, 'out.mp4', this.encoder, { crf });
    const job: JobState = { id: newId(), projectId: project.id, status: 'running', progress: 0, total: check.total, encoder: null, exportId: null, error: null, startedAt: new Date().toISOString() };
    this.jobs.set(job.id, job);
    this.running = { id: job.id, kill: () => {} };
    void this.runJob(job, project, lookup, crf).finally(() => {
      this.running = null;
    });
    return job;
  }

  private async runJob(job: JobState, project: Project, lookup: Parameters<typeof buildExport>[1], crf?: number) {
    const dir = path.join(this.dirs.jobs, job.id);
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (project.clips.some((c) => c.type === 'text')) {
        if (!fs.existsSync(this.fontFile)) throw new StudioError(`Font not found: ${this.fontFile}`);
        fs.copyFileSync(this.fontFile, path.join(dir, 'font.ttf'));
      }
      const attempt = async (encoder: Encoder) => {
        const plan = buildExport(project, lookup, 'out.mp4', encoder, { crf });
        job.width = plan.width;
        job.height = plan.height;
        for (const t of plan.textFiles) fs.writeFileSync(path.join(dir, t.name), t.content, 'utf8');
        job.encoder = encoder;
        job.progress = 0;
        return runFfmpeg(this.ffmpeg, plan.args, {
          cwd: dir,
          onProgress: (s) => {
            job.progress = Math.min(0.999, s / Math.max(plan.total, 0.1));
          },
          onSpawn: (kill) => {
            if (this.running?.id === job.id) this.running.kill = kill;
          },
        });
      };
      let res = await attempt(this.encoder);
      if (res.code !== 0 && job.status !== 'cancelled' && this.encoder === 'h264_nvenc') {
        this.encoder = 'libx264'; // the GPU encoder failed once: use the CPU from now on
        res = await attempt('libx264');
      }
      if (job.status === 'cancelled') return;
      if (res.code !== 0) throw new StudioError(`ffmpeg failed: ${res.stderr.split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 400)}`);
      const id = newId();
      const target = path.join(this.dirs.exports, `${id}.mp4`);
      fs.renameSync(path.join(dir, 'out.mp4'), target);
      const item: ExportItem = { id, name: `${safeName(project.name)}.mp4`, projectId: project.id, duration: job.total, size: fs.statSync(target).size, encoder: job.encoder ?? this.encoder, width: job.width, height: job.height, createdAt: new Date().toISOString() };
      this.exportsList.push(item);
      writeJson(path.join(this.deps.root, 'exports.json'), this.exportsList);
      job.exportId = id;
      job.progress = 1;
      job.status = 'done';
    } catch (err) {
      if (job.status !== 'cancelled') {
        job.status = 'failed';
        job.error = err instanceof Error ? err.message : 'Export failed';
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
