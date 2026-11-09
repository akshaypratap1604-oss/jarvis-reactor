import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { atempo, buildExport, probe, StudioError, wrapText, type MediaForExport } from '../src/studio/ffmpeg.js';
import { ProjectSchema, projectDuration, type Project } from '../src/studio/project.js';
import { StudioService } from '../src/studio/service.js';

const media: Record<string, MediaForExport> = {
  vid001: { id: 'vid001', kind: 'video', file: 'C:/m/vid001.mp4', hasAudio: true, duration: 10 },
  mute01: { id: 'mute01', kind: 'video', file: 'C:/m/mute01.mp4', hasAudio: false, duration: 10 },
  img001: { id: 'img001', kind: 'image', file: 'C:/m/img001.jpg', hasAudio: false, duration: 0 },
  aud001: { id: 'aud001', kind: 'audio', file: 'C:/m/aud001.mp3', hasAudio: true, duration: 60 },
};
const lookup = (id: string) => media[id];
const TRACKS = [
  { id: 'v1', kind: 'video', name: 'V1' },
  { id: 'v2', kind: 'video', name: 'V2' },
  { id: 'a1', kind: 'audio', name: 'A1' },
];
const project = (clips: unknown[], over: Record<string, unknown> = {}): Project => ProjectSchema.parse({ id: 'proj1', name: 'Test', tracks: TRACKS, clips, ...over });
const vclip = (over: Record<string, unknown> = {}) => ({ id: 'c1', type: 'media', trackId: 'v1', mediaId: 'vid001', start: 0, in: 1, out: 3, ...over });
const graph = (args: string[]) => args[args.indexOf('-filter_complex') + 1]!;

describe('helpers', () => {
  it('wraps text on word boundaries', () => {
    expect(wrapText('At 13, she stunned the judges with one note.', 16)).toBe('At 13, she\nstunned the\njudges with one\nnote.');
  });
  it('chains atempo for extreme speeds', () => {
    expect(atempo(1)).toEqual([]);
    expect(atempo(0.25)).toEqual(['atempo=0.5', 'atempo=0.5']);
    expect(atempo(4)).toEqual(['atempo=2', 'atempo=2']);
    expect(atempo(1.5)).toEqual(['atempo=1.5']);
  });
  it('computes the timeline length from the furthest clip end, with speed', () => {
    expect(projectDuration(project([vclip({ start: 2, speed: 2 })]))).toBe(3);
  });
  it('fills in default filters and rejects clips on unknown tracks', () => {
    expect(project([vclip()]).clips[0]!.filters).toMatchObject({ x: 0.5, y: 0.5, w: 1, h: 1, opacity: 1, volume: 1 });
    expect(() => project([vclip({ trackId: 'nope' })])).toThrow();
  });
});

describe('buildExport (multi-track)', () => {
  it('overlays a clip on the canvas at its time and keeps its sound', () => {
    const plan = buildExport(project([vclip({ start: 1.5 })]), lookup, 'out.mp4', 'h264_nvenc');
    expect(plan.total).toBe(3.5);
    expect(plan.args).toEqual(expect.arrayContaining(['-ss', '1', '-t', '2', '-i', 'C:/m/vid001.mp4', '-c:v', 'h264_nvenc']));
    const g = graph(plan.args);
    expect(g).toContain('color=c=black:s=1080x1920');
    expect(g).toContain('setpts=PTS-STARTPTS+1.5/TB');
    expect(g).toContain("overlay=x=main_w*0.5-overlay_w/2:y=main_h*0.5-overlay_h/2:eof_action=pass:enable='between(t,1.5,3.5)'");
    expect(g).toContain('adelay=1500:all=1');
  });

  it('stacks upper video tracks over lower ones', () => {
    const g = graph(buildExport(project([vclip({ id: 'top', trackId: 'v2', mediaId: 'img001', in: 0, out: 3 }), vclip({ id: 'bottom' })]), lookup, 'o.mp4', 'libx264').args);
    // bottom track (v1) is overlaid first, then v2 on top of it
    expect(g.indexOf('[base][c0]')).toBeGreaterThan(-1);
    expect(g.indexOf('[v0][c1]')).toBeGreaterThan(g.indexOf('[base][c0]'));
  });

  it('applies speed, crop, rotation, size, colour, fades and opacity', () => {
    const g = graph(
      buildExport(
        project([
          vclip({
            speed: 2,
            filters: { w: 0.5, h: 0.5, x: 0.25, y: 0.75, sizeMode: 'fill', cropL: 0.1, rotate: 90, hflip: true, brightness: 0.1, grayscale: true, blur: 3, fadeIn: 0.5, fadeOut: 0.5, opacity: 0.8, volume: 0.5, audioFadeOut: 1 },
          }),
        ]),
        lookup,
        'o.mp4',
        'libx264',
      ).args,
    );
    expect(g).toContain('setpts=(PTS-STARTPTS)/2');
    expect(g).toContain('crop=iw*0.9:ih*1:iw*0.1:ih*0');
    expect(g).toContain('transpose=1,hflip');
    expect(g).toContain('scale=540:960:force_original_aspect_ratio=increase,crop=540:960');
    expect(g).toContain('eq=brightness=0.1:contrast=1:saturation=1,hue=s=0,gblur=sigma=3,format=yuva420p');
    expect(g).toContain('fade=t=in:st=0:d=0.5:alpha=1');
    expect(g).toContain('colorchannelmixer=aa=0.8');
    expect(g).toContain('x=main_w*0.25-overlay_w/2');
    expect(g).toContain('atempo=2,volume=0.5,afade=t=out:st=0:d=1');
  });

  it('draws text clips literally and generates colour clips', () => {
    const plan = buildExport(
      project([
        { id: 'bg', type: 'color', trackId: 'v1', start: 0, duration: 2, color: '#112233' },
        { id: 't', type: 'text', trackId: 'v2', start: 0.5, duration: 1.5, text: '0% Autotune, 100% Talent', box: true, boxColor: '#ffffff', color: '#000000' },
      ]),
      lookup,
      'o.mp4',
      'libx264',
    );
    expect(plan.textFiles).toEqual([{ name: 'text0.txt', content: expect.stringContaining('0% Autotune') }]);
    const g = graph(plan.args);
    expect(g).toContain('color=c=0x112233:s=1080x1920');
    expect(g).toContain('textfile=text0.txt:expansion=none');
    expect(g).toContain('boxcolor=0xffffff');
    expect(g).not.toContain('100%');
    expect(g).toContain('anullsrc'); // no sound anywhere
  });

  it('mixes several sounds, skips muted tracks and hidden pictures', () => {
    const p = project(
      [vclip(), { id: 'm', type: 'media', trackId: 'a1', mediaId: 'aud001', start: 0, in: 5, out: 8 }, vclip({ id: 'hid', trackId: 'v2', mediaId: 'mute01', in: 0, out: 1 })],
      { tracks: [TRACKS[0], { ...TRACKS[1], hidden: true }, TRACKS[2]] },
    );
    const g = graph(buildExport(p, lookup, 'o.mp4', 'libx264').args);
    expect(g).toContain('amix=inputs=2:duration=longest:normalize=0');
    expect(g).not.toContain('mute01');
    const muted = project([vclip()], { tracks: [{ ...TRACKS[0], muted: true }, TRACKS[1], TRACKS[2]] });
    expect(graph(buildExport(muted, lookup, 'o.mp4', 'libx264').args)).toContain('anullsrc');
  });

  it('refuses an empty timeline and missing files', () => {
    expect(() => buildExport(project([]), lookup, 'o.mp4', 'libx264')).toThrow(StudioError);
    expect(() => buildExport(project([vclip({ mediaId: 'gone01' })]), lookup, 'o.mp4', 'libx264')).toThrow(/missing/);
  });

  it('crossfades overlapping clips on the same track (picture alpha dissolve and audio crossfade)', () => {
    // c1: 0..3 s, c2: 2.2..4.2 s on track v1 -> 0.8 s overlap
    const p = project([
      vclip({ id: 'c1', start: 0, in: 0, out: 3 }),
      vclip({ id: 'c2', start: 2.2, in: 1, out: 3 }),
    ]);
    const plan = buildExport(p, lookup, 'o.mp4', 'libx264');
    expect(plan.total).toBeCloseTo(4.2, 3);
    const g = graph(plan.args);
    // Outgoing clip c1 fades its audio out over the 0.8 s overlap; incoming clip c2 fades both video alpha and audio in over 0.8 s
    expect(g).toContain('[0:a]asetpts=PTS-STARTPTS,volume=1,afade=t=out:st=2.2:d=0.8');
    expect(g).toContain('fade=t=in:st=0:d=0.8:alpha=1,setpts=PTS-STARTPTS+2.2/TB[c1]');
    expect(g).toContain('[1:a]asetpts=PTS-STARTPTS,volume=1,afade=t=in:st=0:d=0.8');
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const font = ['C:\\Windows\\Fonts\\arialbd.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => fs.existsSync(f));

describe.runIf(hasFfmpeg && font)('real export with ffmpeg', () => {
  it('renders a 3-track project with text, filters, speed and music; makes thumbnails and a waveform', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-studio-'));
    const src = path.join(root, 'src');
    fs.mkdirSync(src);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '4', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', path.join(src, 'clip.mp4')]);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=800x600', '-frames:v', '1', path.join(src, 'photo.png')]);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220', '-t', '6', path.join(src, 'music.mp3')]);
    const studio = new StudioService({ root, fontFile: font });
    const add = async (name: string) => {
      const slot = studio.reserveUpload(name)!;
      fs.copyFileSync(path.join(src, name), slot.dest);
      return studio.addMedia(slot, name, 'OWN');
    };
    const clip = await add('clip.mp4');
    const photo = await add('photo.png');
    const music = await add('music.mp3');
    expect(await studio.thumbs(clip.id)).toMatch(/thumbs-.*\.jpg$/);
    expect(await studio.wave(music.id)).toMatch(/wave-.*\.png$/);
    expect(await studio.wave(photo.id)).toBeNull();

    const job = studio.startExport({
      id: 'real-test',
      name: 'Real test',
      mode: 'reel720',
      tracks: TRACKS,
      clips: [
        { id: 'a', type: 'media', trackId: 'v1', mediaId: clip.id, start: 0, in: 0.5, out: 3.5, speed: 1.5, filters: { y: 0.7, h: 0.6, sizeMode: 'fill', fadeIn: 0.3 } },
        { id: 'b', type: 'media', trackId: 'v2', mediaId: photo.id, start: 0, in: 0, out: 2.5, filters: { y: 0.2, w: 1, h: 0.4, sizeMode: 'fill', opacity: 0.9 } },
        { id: 't', type: 'text', trackId: 'v2', start: 0.2, duration: 1.8, text: '0% Autotune, 100% Talent', fontSize: 48, box: true, boxColor: '#ffffff', color: '#000000', filters: { y: 0.45 } },
        { id: 'm', type: 'media', trackId: 'a1', mediaId: music.id, start: 0.5, in: 1, out: 3, filters: { volume: 0.4, audioFadeOut: 0.5 } },
      ],
    });
    let state = studio.job(job.id)!;
    for (let i = 0; i < 300 && state.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 250));
      state = studio.job(job.id)!;
    }
    expect(state.error).toBeNull();
    expect(state.status).toBe('done');
    const out = studio.getExport(state.exportId!)!;
    const info = await probe('ffprobe', studio.exportPath(out));
    expect(info.width).toBe(720);
    expect(info.height).toBe(1280);
    expect(info.hasAudio).toBe(true);
    expect(Math.abs(info.duration - 2.5)).toBeLessThan(0.3);
  }, 120_000);
});
