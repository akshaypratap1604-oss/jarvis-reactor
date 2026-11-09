/**
 * Video Studio project format, version 2: Shotcut-style multi-track timeline.
 * Video tracks are composited bottom (first in the array) to top; every media clip's sound is mixed in unless its track
 * is muted. Clips: media (video / photo / audio file), text, or a solid colour. Each clip has its own filters.
 * Shared by the save route and the FFmpeg export (the editor UI mirrors it in src/studio/editor/model.ts).
 */
import { z } from 'zod';

export const VIDEO_MODES = {
  reel: [1080, 1920],
  youtube: [1920, 1080],
  square: [1080, 1080],
  reel720: [720, 1280],
} as const;
export type VideoMode = keyof typeof VIDEO_MODES;
export const FPS = 30;
/** Longest export allowed (keeps a slip of the mouse from rendering an hour). */
export const MAX_EXPORT_SECONDS = 1800;

const MediaId = z.string().regex(/^[a-z0-9]{6,32}$/i, 'Bad media id');
const ItemId = z.string().min(1).max(40);
const Hex = z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a colour like #ffffff');
const n = (min: number, max: number, def: number) => z.number().min(min).max(max).default(def);

export const FiltersSchema = z
  .object({
    // Size & position: centre of the clip box and its width/height, all as fractions of the frame; sizeMode = how the
    // picture fits that box (fit = whole picture, fill = cover and crop, stretch).
    x: n(-1, 2, 0.5),
    y: n(-1, 2, 0.5),
    w: n(0.02, 4, 1),
    h: n(0.02, 4, 1),
    sizeMode: z.enum(['fit', 'fill', 'stretch']).default('fit'),
    // Crop (fraction of the source picture removed on each side).
    cropL: n(0, 0.45, 0),
    cropR: n(0, 0.45, 0),
    cropT: n(0, 0.45, 0),
    cropB: n(0, 0.45, 0),
    opacity: n(0, 1, 1),
    fadeIn: n(0, 60, 0),
    fadeOut: n(0, 60, 0),
    brightness: n(-1, 1, 0),
    contrast: n(0, 3, 1),
    saturation: n(0, 3, 1),
    grayscale: z.boolean().default(false),
    blur: n(0, 40, 0),
    rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
    hflip: z.boolean().default(false),
    vflip: z.boolean().default(false),
    volume: n(0, 4, 1),
    audioFadeIn: n(0, 60, 0),
    audioFadeOut: n(0, 60, 0),
  })
  .prefault({});
export type Filters = z.infer<typeof FiltersSchema>;

const base = { id: ItemId, trackId: ItemId, start: z.number().min(0).max(36_000), filters: FiltersSchema };

export const MediaClipSchema = z
  .object({ ...base, type: z.literal('media'), mediaId: MediaId, in: z.number().min(0).max(36_000), out: z.number().positive().max(36_000), speed: n(0.25, 4, 1) })
  .refine((c) => c.out - c.in >= 0.05, 'A clip must be at least 0.05 s long');
export const TextClipSchema = z.object({
  ...base,
  type: z.literal('text'),
  text: z.string().trim().min(1).max(300),
  duration: z.number().min(0.1).max(36_000),
  fontSize: n(12, 300, 72),
  color: Hex.default('#ffffff'),
  box: z.boolean().default(false),
  boxColor: Hex.default('#000000'),
  outline: z.boolean().default(true),
});
export const ColorClipSchema = z.object({ ...base, type: z.literal('color'), color: Hex.default('#000000'), duration: z.number().min(0.1).max(36_000) });
export const ClipSchema = z.discriminatedUnion('type', [MediaClipSchema, TextClipSchema, ColorClipSchema]);

export const TrackSchema = z.object({
  id: ItemId,
  kind: z.enum(['video', 'audio']),
  name: z.string().trim().min(1).max(20),
  muted: z.boolean().default(false),
  hidden: z.boolean().default(false),
  locked: z.boolean().default(false),
});

export const ProjectSchema = z
  .object({
    version: z.literal(2).default(2),
    id: z.string().regex(/^[a-z0-9-]{3,40}$/i, 'Bad project id'),
    name: z.string().trim().min(1).max(80),
    mode: z.enum(['reel', 'youtube', 'square', 'reel720']).default('reel'),
    tracks: z.array(TrackSchema).min(1).max(16),
    clips: z.array(ClipSchema).max(1000),
    updatedAt: z.string().optional(),
  })
  .refine((p) => p.clips.every((c) => p.tracks.some((t) => t.id === c.trackId)), 'A clip points to a track that does not exist');

export type Project = z.infer<typeof ProjectSchema>;
export type Clip = z.infer<typeof ClipSchema>;
export type MediaClip = z.infer<typeof MediaClipSchema>;
export type TextClip = z.infer<typeof TextClipSchema>;
export type Track = z.infer<typeof TrackSchema>;

/** Length of a clip on the timeline (media clips play faster or slower with speed). */
export const clipDuration = (c: Clip) => (c.type === 'media' ? (c.out - c.in) / c.speed : c.duration);
export const projectDuration = (p: Pick<Project, 'clips'>) => p.clips.reduce((m, c) => Math.max(m, c.start + clipDuration(c)), 0);
