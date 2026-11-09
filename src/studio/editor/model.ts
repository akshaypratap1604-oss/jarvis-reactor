/**
 * Editor data model (mirrors server/src/studio/project.ts, version 2) and pure timeline operations.
 * Every operation returns a new Project; the editor keeps old ones for undo/redo.
 */
export type License = 'PERMITTED' | 'CC-CREDIT' | 'ROYALTY-FREE' | 'OWN' | 'UNKNOWN';
export const LICENSES: License[] = ['PERMITTED', 'CC-CREDIT', 'ROYALTY-FREE', 'OWN', 'UNKNOWN'];

export type VideoMode = 'reel' | 'youtube' | 'square' | 'reel720';
export const VIDEO_MODES: Record<VideoMode, { w: number; h: number; label: string }> = {
  reel: { w: 1080, h: 1920, label: 'Reel 9:16 1080×1920' },
  youtube: { w: 1920, h: 1080, label: 'YouTube 16:9 1920×1080' },
  square: { w: 1080, h: 1080, label: 'Square 1:1 1080×1080' },
  reel720: { w: 720, h: 1280, label: 'Reel 9:16 720×1280' },
};
export const FPS = 30;
export const MAX_CROSSFADE = 5;

export type Filters = {
  x: number;
  y: number;
  w: number;
  h: number;
  sizeMode: 'fit' | 'fill' | 'stretch';
  cropL: number;
  cropR: number;
  cropT: number;
  cropB: number;
  opacity: number;
  fadeIn: number;
  fadeOut: number;
  brightness: number;
  contrast: number;
  saturation: number;
  grayscale: boolean;
  blur: number;
  rotate: 0 | 90 | 180 | 270;
  hflip: boolean;
  vflip: boolean;
  volume: number;
  audioFadeIn: number;
  audioFadeOut: number;
};
export const DEFAULT_FILTERS: Filters = {
  x: 0.5,
  y: 0.5,
  w: 1,
  h: 1,
  sizeMode: 'fit',
  cropL: 0,
  cropR: 0,
  cropT: 0,
  cropB: 0,
  opacity: 1,
  fadeIn: 0,
  fadeOut: 0,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  grayscale: false,
  blur: 0,
  rotate: 0,
  hflip: false,
  vflip: false,
  volume: 1,
  audioFadeIn: 0,
  audioFadeOut: 0,
};

export type Track = { id: string; kind: 'video' | 'audio'; name: string; muted: boolean; hidden: boolean; locked: boolean };
type Base = { id: string; trackId: string; start: number; filters: Filters };
export type MediaClip = Base & { type: 'media'; mediaId: string; in: number; out: number; speed: number };
export type TextClip = Base & { type: 'text'; text: string; duration: number; fontSize: number; color: string; box: boolean; boxColor: string; outline: boolean };
export type ColorClip = Base & { type: 'color'; color: string; duration: number };
export type Clip = MediaClip | TextClip | ColorClip;
export type Project = { version: 2; id: string; name: string; mode: VideoMode; tracks: Track[]; clips: Clip[]; updatedAt?: string };

export type MediaItem = {
  id: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  ext: string;
  size: number;
  duration: number;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  license: License;
  addedAt: string;
};
export type ExportItem = { id: string; name: string; projectId: string; duration: number; size: number; encoder: 'h264_nvenc' | 'libx264'; width?: number; height?: number; createdAt: string };
export type ExportJob = { id: string; projectId: string; status: 'running' | 'done' | 'failed' | 'cancelled'; progress: number; total: number; encoder: string | null; exportId: string | null; error: string | null };

export const mediaUrl = (id: string) => `/api/studio/file/media/${id}`;
export const thumbUrl = (id: string) => `/api/studio/thumbs/${id}`;
export const waveUrl = (id: string) => `/api/studio/wave/${id}`;
export const exportUrl = (id: string, download = false) => `/api/studio/file/export/${id}${download ? '?download=1' : ''}`;

export const newId = () => Math.random().toString(36).slice(2, 10);
export const round = (v: number, step = 0.001) => Math.round(v / step) * step;

export function newProject(): Project {
  return {
    version: 2,
    id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: 'Untitled',
    mode: 'reel',
    tracks: [
      { id: newId(), kind: 'video', name: 'V1', muted: false, hidden: false, locked: false },
      { id: newId(), kind: 'video', name: 'V2', muted: false, hidden: false, locked: false },
      { id: newId(), kind: 'audio', name: 'A1', muted: false, hidden: false, locked: false },
    ],
    clips: [],
  };
}

/** Old (version 1) projects or partial data: fill defaults so the editor never sees a missing field. */
export function normalize(p: Project): Project {
  return { ...p, version: 2, clips: p.clips.map((c) => ({ ...c, filters: { ...DEFAULT_FILTERS, ...(c.filters ?? {}) } }) as Clip) };
}

export const clipDur = (c: Clip) => (c.type === 'media' ? (c.out - c.in) / c.speed : c.duration);
export const clipEnd = (c: Clip) => c.start + clipDur(c);
export const projectDur = (p: Project) => p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
export const trackClips = (p: Project, trackId: string) => p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);

/** HH:MM:SS:FF at 30 fps (like Shotcut). */
export function timecode(t: number): string {
  const frames = Math.max(0, Math.round(t * FPS));
  const f = frames % FPS;
  const s = Math.floor(frames / FPS);
  const p2 = (v: number) => String(v).padStart(2, '0');
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}:${p2(f)}`;
}
export const short = (t: number) => {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`;
};

/** True when `c` would overlap another clip on its track. */
export function overlaps(p: Project, c: Clip): boolean {
  const s = c.start;
  const e = clipEnd(c);
  return p.clips.some((o) => o.id !== c.id && o.trackId === c.trackId && o.start < e - 1e-6 && clipEnd(o) > s + 1e-6);
}

/** Immediate previous and next clips on the same track (ordered by start time). */
export function clipNeighbors(p: Project, c: Clip): { prev: Clip | null; next: Clip | null; ovIn: number; ovOut: number } {
  const list = trackClips(p, c.trackId);
  const idx = list.findIndex((x) => x.id === c.id);
  const prev = idx > 0 ? list[idx - 1]! : null;
  const next = idx >= 0 && idx + 1 < list.length ? list[idx + 1]! : null;
  const end = clipEnd(c);
  const ovIn = prev ? Math.max(0, round(Math.min(clipEnd(prev), end) - c.start)) : 0;
  const ovOut = next ? Math.max(0, round(Math.min(end, clipEnd(next)) - next.start)) : 0;
  return { prev, next, ovIn, ovOut };
}

/**
 * Validates a clip move/trim on its track: allows either no overlap or a Shotcut-style crossfade overlap
 * with the immediate previous/next clip (up to MAX_CROSSFADE seconds, never swallowing a clip).
 * Returns null when the overlap is invalid.
 */
export function resolveTrackPlacement(p: Project, movedId: string): { project: Project; crossfaded: boolean } | null {
  const c = p.clips.find((x) => x.id === movedId);
  if (!c) return null;
  const s = c.start;
  const e = clipEnd(c);
  const touching = p.clips.filter((o) => o.id !== c.id && o.trackId === c.trackId && o.start < e - 1e-6 && clipEnd(o) > s + 1e-6);
  if (!touching.length) return { project: p, crossfaded: false };
  const updates = new Map<string, Clip>();
  let nextMoved: Clip = c;
  for (const o of touching) {
    const oEnd = clipEnd(o);
    const isPrev = o.start < s - 0.05 && oEnd < e - 0.05;
    const isNext = s < o.start - 0.05 && e < oEnd - 0.05;
    if (!isPrev && !isNext) return null;
    const ov = round(Math.min(oEnd, e) - Math.max(o.start, s));
    const maxOv = Math.min(MAX_CROSSFADE, clipDur(o) * 0.8, clipDur(c) * 0.8);
    if (ov <= 0 || ov > maxOv + 1e-6) return null;
    if (isPrev) {
      updates.set(o.id, { ...o, filters: { ...o.filters, audioFadeOut: Math.max(o.filters.audioFadeOut, ov) } } as Clip);
      nextMoved = { ...nextMoved, filters: { ...nextMoved.filters, fadeIn: Math.max(nextMoved.filters.fadeIn, ov), audioFadeIn: Math.max(nextMoved.filters.audioFadeIn, ov) } } as Clip;
    } else {
      updates.set(o.id, { ...o, filters: { ...o.filters, fadeIn: Math.max(o.filters.fadeIn, ov), audioFadeIn: Math.max(o.filters.audioFadeIn, ov) } } as Clip);
      nextMoved = { ...nextMoved, filters: { ...nextMoved.filters, audioFadeOut: Math.max(nextMoved.filters.audioFadeOut, ov) } } as Clip;
    }
  }
  updates.set(nextMoved.id, nextMoved);
  return {
    project: { ...p, clips: p.clips.map((x) => updates.get(x.id) ?? x) },
    crossfaded: true,
  };
}

/**
 * Sets or clears a crossfade transition of `duration` seconds between `clipId` and its previous clip on the same track
 * (or with its next clip if `clipId` is the first clip on the track).
 */
export function crossfadeClip(p: Project, clipId: string, duration: number, ripple = true): Project | null {
  const list = (() => {
    const c = p.clips.find((x) => x.id === clipId);
    return c ? trackClips(p, c.trackId) : [];
  })();
  const idx = list.findIndex((x) => x.id === clipId);
  if (idx < 0 || list.length < 2) return null;
  const pairIdx = idx > 0 ? idx : 1;
  const left = list[pairIdx - 1]!;
  const right = list[pairIdx]!;
  const maxD = Math.min(MAX_CROSSFADE, clipDur(left) * 0.8, clipDur(right) * 0.8);
  const d = round(Math.max(0, Math.min(duration, maxD)));
  const newStart = round(Math.max(left.start + 0.05, clipEnd(left) - d));
  const shift = newStart - right.start;
  const oldRightStart = right.start;
  return {
    ...p,
    clips: p.clips.map((x) => {
      if (x.id === left.id) {
        return { ...x, filters: { ...x.filters, audioFadeOut: d } } as Clip;
      }
      if (x.id === right.id) {
        return { ...x, start: newStart, filters: { ...x.filters, fadeIn: d, audioFadeIn: d } } as Clip;
      }
      if (ripple && x.trackId === right.trackId && x.start > oldRightStart + 1e-6) {
        return { ...x, start: round(Math.max(0, x.start + shift)) } as Clip;
      }
      return x;
    }),
  };
}

/** First free start time on a track at or after `from` for a clip of length `dur`. */
export function freeSpot(p: Project, trackId: string, from: number, dur: number, ignoreId?: string): number {
  let s = Math.max(0, from);
  for (const o of trackClips(p, trackId)) {
    if (o.id === ignoreId) continue;
    if (o.start < s + dur - 1e-6 && clipEnd(o) > s + 1e-6) s = clipEnd(o);
  }
  return s;
}

export const replaceClip = (p: Project, c: Clip): Project => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? c : x)) });

/** Splits a clip at timeline time t. Returns null when t is not inside it (with 2 frames of margin). */
export function splitClip(p: Project, id: string, t: number): { project: Project; right: Clip } | null {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return null;
  const off = t - c.start;
  if (off < 2 / FPS || clipDur(c) - off < 2 / FPS) return null;
  let left: Clip;
  let right: Clip;
  if (c.type === 'media') {
    const cut = c.in + off * c.speed;
    left = { ...c, out: cut, filters: { ...c.filters, fadeOut: 0, audioFadeOut: 0 } };
    right = { ...c, id: newId(), start: t, in: cut, filters: { ...c.filters, fadeIn: 0, audioFadeIn: 0 } };
  } else {
    left = { ...c, duration: off, filters: { ...c.filters, fadeOut: 0 } };
    right = { ...c, id: newId(), start: t, duration: c.duration - off, filters: { ...c.filters, fadeIn: 0 } };
  }
  return { project: { ...p, clips: p.clips.flatMap((x) => (x.id === id ? [left, right] : [x])) }, right };
}

/** Removes a clip; with ripple, later clips on the same track move left to close the gap. */
export function removeClip(p: Project, id: string, ripple: boolean): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  const d = clipDur(c);
  return {
    ...p,
    clips: p.clips.filter((x) => x.id !== id).map((x) => (ripple && x.trackId === c.trackId && x.start >= clipEnd(c) - 1e-6 ? { ...x, start: Math.max(0, x.start - d) } : x)),
  };
}

/** Snaps t to the nearest clip edge / playhead / zero within `within` seconds. */
export function snap(p: Project, t: number, within: number, playhead: number, ignoreId?: string): number {
  const points = [0, playhead];
  for (const c of p.clips) {
    if (c.id === ignoreId) continue;
    points.push(c.start, clipEnd(c));
  }
  let best = t;
  let dist = within;
  for (const q of points) {
    const d = Math.abs(q - t);
    if (d < dist) {
      dist = d;
      best = q;
    }
  }
  return best;
}

/** Quick layouts for Size & Position (Template A = top photo + hook band + bottom clip on a 9:16 reel). */
export const POSITION_PRESETS: { label: string; f: Partial<Filters> }[] = [
  { label: 'Full', f: { x: 0.5, y: 0.5, w: 1, h: 1 } },
  { label: 'Top 40%', f: { x: 0.5, y: 0.198, w: 1, h: 0.396, sizeMode: 'fill' } },
  { label: 'Bottom 51%', f: { x: 0.5, y: 0.745, w: 1, h: 0.51, sizeMode: 'fill' } },
  { label: 'Center 50%', f: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } },
  { label: 'Picture-in-picture', f: { x: 0.77, y: 0.18, w: 0.36, h: 0.2, sizeMode: 'fill' } },
];

/** A media clip's picture and sound for the given media. */
export const isVisual = (m: MediaItem | undefined) => Boolean(m && m.kind !== 'audio');
export const canGoOn = (track: Track, m: MediaItem) => (track.kind === 'audio' ? m.kind !== 'image' && m.hasAudio : m.kind !== 'audio');
