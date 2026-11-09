/**
 * FFmpeg side of the Video Studio: probing uploads, thumbnails/waveforms, and turning a multi-track project into one
 * ffmpeg command. buildExport() is pure (no files, no processes) so the filter graph can be unit-tested.
 *
 * Graph: a black canvas the length of the timeline; every video-track clip (bottom track first) is trimmed, sped up or
 * down, cropped, rotated, scaled into its box, colour-corrected, faded (alpha) and overlaid at its position and time;
 * text clips are drawn with drawtext from small text files (no quoting problems, "%" stays literal) using a font copied
 * into the job folder; colour clips are generated. Every clip's sound (unless its track is muted) is trimmed, sped,
 * faded, delayed to its start and mixed.
 */
import { spawn } from 'node:child_process';
import { FPS, MAX_EXPORT_SECONDS, VIDEO_MODES, clipDuration, projectDuration, type Clip, type Filters, type Project } from './project.js';

export type MediaKind = 'video' | 'image' | 'audio';
export type MediaForExport = { id: string; kind: MediaKind; file: string; hasAudio: boolean; duration: number };
export type Encoder = 'h264_nvenc' | 'libx264';
export type MediaInfo = { duration: number; width: number | null; height: number | null; hasVideo: boolean; hasAudio: boolean };

export class StudioError extends Error {}

const num = (v: number) => String(Math.round(v * 1000) / 1000);
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
const hex = (c: string) => `0x${c.replace('#', '')}`;

/** Splits text into lines of at most `max` characters (words are not cut unless one word is longer). */
export function wrapText(text: string, max: number): string {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= max) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines.join('\n').trim();
}

/** atempo only takes 0.5..2 per stage on older builds: chain stages for 0.25x or 4x. */
export function atempo(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s < 0.5) {
    out.push('atempo=0.5');
    s /= 0.5;
  }
  while (s > 2) {
    out.push('atempo=2');
    s /= 2;
  }
  if (Math.abs(s - 1) > 1e-6) out.push(`atempo=${num(s)}`);
  return out;
}

/** Picture filters that are the same for media and colour clips (after scaling). */
function lookFilters(f: Filters, dur: number, ovIn = 0): string[] {
  const out: string[] = [];
  if (f.brightness !== 0 || f.contrast !== 1 || f.saturation !== 1) out.push(`eq=brightness=${num(f.brightness)}:contrast=${num(f.contrast)}:saturation=${num(f.saturation)}`);
  if (f.grayscale) out.push('hue=s=0');
  if (f.blur > 0) out.push(`gblur=sigma=${num(f.blur)}`);
  out.push('format=yuva420p');
  const fadeIn = Math.max(f.fadeIn, ovIn);
  if (fadeIn > 0) out.push(`fade=t=in:st=0:d=${num(Math.min(fadeIn, dur))}:alpha=1`);
  if (f.fadeOut > 0) out.push(`fade=t=out:st=${num(Math.max(0, dur - f.fadeOut))}:d=${num(Math.min(f.fadeOut, dur))}:alpha=1`);
  if (f.opacity < 1) out.push(`colorchannelmixer=aa=${num(f.opacity)}`);
  return out;
}

/** Overlap in seconds with the previous and next clip on the same track (Shotcut-style crossfade). */
function trackOverlaps(p: Project, c: Clip): { ovIn: number; ovOut: number } {
  const list = p.clips.filter((x) => x.trackId === c.trackId).sort((a, b) => a.start - b.start);
  const idx = list.findIndex((x) => x.id === c.id);
  const prev = idx > 0 ? list[idx - 1] : undefined;
  const next = idx >= 0 && idx + 1 < list.length ? list[idx + 1] : undefined;
  const end = c.start + clipDuration(c);
  const ovIn = prev ? Math.max(0, Math.min(prev.start + clipDuration(prev), end) - c.start) : 0;
  const ovOut = next ? Math.max(0, Math.min(end, next.start + clipDuration(next)) - next.start) : 0;
  return { ovIn, ovOut };
}

export type ExportPlan = { args: string[]; textFiles: { name: string; content: string }[]; total: number; width: number; height: number };
export type ExportOptions = { crf?: number; fontFile?: string };

export function buildExport(p: Project, media: (id: string) => MediaForExport | undefined, out: string, encoder: Encoder, opts: ExportOptions = {}): ExportPlan {
  const total = projectDuration(p);
  if (total <= 0) throw new StudioError('The timeline is empty: add a clip first.');
  if (total > MAX_EXPORT_SECONDS) throw new StudioError(`The video is ${Math.round(total)} s; the limit is ${MAX_EXPORT_SECONDS} s.`);
  const [W, H] = VIDEO_MODES[p.mode];
  const font = opts.fontFile ?? 'font.ttf';
  const args = ['-hide_banner', '-nostdin', '-y'];
  const filters: string[] = [`color=c=black:s=${W}x${H}:r=${FPS}:d=${num(total)},format=yuv420p[base]`];
  const textFiles: ExportPlan['textFiles'] = [];
  const trackById = new Map(p.tracks.map((t) => [t.id, t]));
  const byStart = (a: Clip, b: Clip) => a.start - b.start;

  // One input per media clip that contributes picture and/or sound.
  const inputOf = new Map<string, number>();
  let inputs = 0;
  for (const c of [...p.clips].sort(byStart)) {
    if (c.type !== 'media') continue;
    const t = trackById.get(c.trackId)!;
    const m = media(c.mediaId);
    if (!m) throw new StudioError(`A clip at ${num(c.start)} s uses a file that is missing from the playlist.`);
    const wantsVideo = t.kind === 'video' && !t.hidden && m.kind !== 'audio';
    const wantsAudio = !t.muted && m.hasAudio && m.kind !== 'image';
    if (!wantsVideo && !wantsAudio) continue;
    if (m.kind === 'image') args.push('-loop', '1', '-framerate', String(FPS), '-t', num(clipDuration(c)), '-i', m.file);
    else args.push('-ss', num(c.in), '-t', num(c.out - c.in), '-i', m.file);
    inputOf.set(c.id, inputs++);
  }

  // ---- picture: bottom video track first ----
  let cur = 'base';
  let n = 0;
  for (const track of p.tracks.filter((t) => t.kind === 'video' && !t.hidden)) {
    for (const c of p.clips.filter((x) => x.trackId === track.id).sort(byStart)) {
      const f = c.filters;
      const dur = clipDuration(c);
      const start = c.start;
      const end = start + dur;
      const { ovIn } = trackOverlaps(p, c);
      const window = `enable='between(t,${num(start)},${num(end)})'`;
      if (c.type === 'text') {
        const name = `text${textFiles.length}.txt`;
        const perLine = Math.max(6, Math.floor((W * 0.9 * f.w) / (c.fontSize * 0.56)));
        textFiles.push({ name, content: wrapText(c.text, perLine) });
        const fadeIn = Math.max(f.fadeIn, ovIn);
        const fi = fadeIn > 0 ? num(fadeIn) : '0.001';
        const fo = f.fadeOut > 0 ? num(f.fadeOut) : '0.001';
        const alpha = `alpha='${num(f.opacity)}*min(1,min((t-${num(start)})/${fi},(${num(end)}-t)/${fo}))'`;
        const box = c.box ? `:box=1:boxcolor=${hex(c.boxColor)}:boxborderw=${Math.round(c.fontSize * 0.35)}` : '';
        const outline = c.outline && !c.box ? `:borderw=${Math.max(2, Math.round(c.fontSize / 18))}:bordercolor=black` : '';
        filters.push(
          `[${cur}]drawtext=fontfile=${font}:textfile=${name}:expansion=none:text_align=C:fontsize=${Math.round(c.fontSize)}:fontcolor=${hex(c.color)}:line_spacing=${Math.round(c.fontSize * 0.2)}:x=w*${num(f.x)}-text_w/2:y=h*${num(f.y)}-text_h/2${box}${outline}:${alpha}:${window}[v${n}]`,
        );
        cur = `v${n++}`;
        continue;
      }
      const bw = even(W * f.w);
      const bh = even(H * f.h);
      let src: string;
      if (c.type === 'color') {
        src = `color=c=${hex(c.color)}:s=${bw}x${bh}:r=${FPS}:d=${num(dur)}`;
      } else {
        const m = media(c.mediaId)!;
        if (m.kind === 'audio') continue; // a music file on a video track: its sound is still mixed below
        const k = inputOf.get(c.id)!;
        const chain: string[] = [];
        chain.push(m.kind === 'image' ? 'setpts=PTS-STARTPTS' : `setpts=(PTS-STARTPTS)/${num(c.speed)}`, `fps=${FPS}`, `trim=0:${num(dur)}`, 'setpts=PTS-STARTPTS');
        if (f.cropL || f.cropR || f.cropT || f.cropB) chain.push(`crop=iw*${num(1 - f.cropL - f.cropR)}:ih*${num(1 - f.cropT - f.cropB)}:iw*${num(f.cropL)}:ih*${num(f.cropT)}`);
        if (f.rotate === 90) chain.push('transpose=1');
        else if (f.rotate === 270) chain.push('transpose=2');
        else if (f.rotate === 180) chain.push('hflip', 'vflip');
        if (f.hflip) chain.push('hflip');
        if (f.vflip) chain.push('vflip');
        if (f.sizeMode === 'stretch') chain.push(`scale=${bw}:${bh}`);
        else if (f.sizeMode === 'fill') chain.push(`scale=${bw}:${bh}:force_original_aspect_ratio=increase`, `crop=${bw}:${bh}`);
        else chain.push(`scale=${bw}:${bh}:force_original_aspect_ratio=decrease:force_divisible_by=2`);
        chain.push('setsar=1');
        src = `[${k}:v]${chain.join(',')}`;
      }
      const look = [...lookFilters(f, dur, ovIn), `setpts=PTS-STARTPTS+${num(start)}/TB`];
      filters.push(`${src},${look.join(',')}[c${n}]`);
      filters.push(`[${cur}][c${n}]overlay=x=main_w*${num(f.x)}-overlay_w/2:y=main_h*${num(f.y)}-overlay_h/2:eof_action=pass:${window}[v${n}]`);
      cur = `v${n++}`;
    }
  }
  filters.push(`[${cur}]format=yuv420p[vout]`);

  // ---- sound: every unmuted media clip with audio ----
  const sounds: string[] = [];
  for (const c of [...p.clips].sort(byStart)) {
    if (c.type !== 'media') continue;
    const t = trackById.get(c.trackId)!;
    const m = media(c.mediaId)!;
    if (t.muted || !m.hasAudio || m.kind === 'image' || !inputOf.has(c.id)) continue;
    const f = c.filters;
    const dur = clipDuration(c);
    const { ovIn, ovOut } = trackOverlaps(p, c);
    const audioFadeIn = Math.max(f.audioFadeIn, ovIn);
    const audioFadeOut = Math.max(f.audioFadeOut, ovOut);
    const ms = Math.round(c.start * 1000);
    const chain = ['asetpts=PTS-STARTPTS', ...atempo(c.speed), `volume=${num(f.volume)}`];
    if (audioFadeIn > 0) chain.push(`afade=t=in:st=0:d=${num(Math.min(audioFadeIn, dur))}`);
    if (audioFadeOut > 0) chain.push(`afade=t=out:st=${num(Math.max(0, dur - audioFadeOut))}:d=${num(Math.min(audioFadeOut, dur))}`);
    chain.push('aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', `adelay=${ms}:all=1`);
    filters.push(`[${inputOf.get(c.id)}:a]${chain.join(',')}[a${sounds.length}]`);
    sounds.push(`[a${sounds.length}]`);
  }
  if (!sounds.length) filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${num(total)}[aout]`);
  else if (sounds.length === 1) filters.push(`${sounds[0]}apad,atrim=0:${num(total)}[aout]`);
  else filters.push(`${sounds.join('')}amix=inputs=${sounds.length}:duration=longest:normalize=0,apad,atrim=0:${num(total)}[aout]`);

  const crf = Math.round(Math.min(35, Math.max(14, opts.crf ?? 21)));
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-map', '[aout]');
  if (encoder === 'h264_nvenc') args.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(crf + 2), '-b:v', '0');
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf));
  args.push('-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', num(total), '-progress', 'pipe:1', '-nostats', out);
  return { args, textFiles, total, width: W, height: H };
}

/** A strip of 10 frames (60 px high) for timeline clips and the playlist. */
export function thumbArgs(file: string, kind: MediaKind, duration: number, out: string): string[] {
  if (kind === 'image') return ['-v', 'error', '-y', '-i', file, '-vf', 'scale=-2:60', '-frames:v', '1', out];
  const rate = Math.max(0.01, 10 / Math.max(duration, 0.5));
  return ['-v', 'error', '-y', '-i', file, '-vf', `fps=${num(rate)},scale=-2:60,tile=10x1`, '-frames:v', '1', out];
}

/** The sound of a file drawn as a waveform picture (for audio clips on the timeline). */
export function waveArgs(file: string, out: string): string[] {
  return ['-v', 'error', '-y', '-i', file, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x80:colors=0x9be7a8', '-frames:v', '1', out];
}

/** Runs ffmpeg; onProgress gets seconds rendered so far. Resolves with the exit code and the end of stderr. */
export function runFfmpeg(
  bin: string,
  args: string[],
  opts: { cwd: string; onProgress?: (seconds: number) => void; onSpawn?: (kill: () => void) => void },
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { cwd: opts.cwd, windowsHide: true });
    opts.onSpawn?.(() => proc.kill());
    let stderr = '';
    let buf = '';
    proc.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m) opts.onProgress?.(Number(m[1]) / 1_000_000);
      }
    });
    proc.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    proc.on('error', (err) => resolve({ code: -1, stderr: err.message }));
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** Duration, size and streams of a media file (ffprobe). Throws StudioError when it is not a readable media file. */
export function probe(bin: string, file: string): Promise<MediaInfo> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
    proc.on('error', () => reject(new StudioError('ffprobe is not installed.')));
    proc.on('close', (code) => {
      if (code !== 0) return reject(new StudioError('This file could not be read as video, photo or audio.'));
      try {
        const j = JSON.parse(out) as { streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[]; format?: { duration?: string } };
        const streams = j.streams ?? [];
        const vid = streams.find((s) => s.codec_type === 'video');
        const duration = Number(j.format?.duration ?? vid?.duration ?? 0);
        resolve({
          duration: Number.isFinite(duration) ? duration : 0,
          width: vid?.width ?? null,
          height: vid?.height ?? null,
          hasVideo: Boolean(vid),
          hasAudio: streams.some((s) => s.codec_type === 'audio'),
        });
      } catch {
        reject(new StudioError('This file could not be read as video, photo or audio.'));
      }
    });
  });
}
