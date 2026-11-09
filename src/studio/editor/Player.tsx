import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { VIDEO_MODES, clipEnd, clipNeighbors, mediaUrl, timecode, type Clip, type MediaItem, type Project, type TextClip } from './model';

/**
 * Live preview: every visible clip under the playhead is drawn as a layer (video / photo / text / colour) with its
 * filters done in CSS, video tracks stacked bottom to top, so playback is real time. The export (FFmpeg) uses the same
 * numbers, so what you see is what you get (colour and blur are close, not pixel-identical). Sound comes from the
 * media elements, routed through Web Audio for the peak meter.
 */

type Props = {
  project: Project;
  media: Map<string, MediaItem>;
  time: number;
  playing: boolean;
  total: number;
  selectedId: string | null;
  onSelect: (clipId: string) => void;
  onSeek: (t: number) => void;
  onToggle: () => void;
};

const PRELOAD = 1.5; // seconds before a clip starts that its element is mounted (so it is ready)

const fadeFactor = (t: number, start: number, end: number, fi: number, fo: number) =>
  Math.max(0, Math.min(1, fi > 0 ? (t - start) / fi : 1, fo > 0 ? (end - t) / fo : 1));

function cssFilter(f: Clip['filters'], scale: number): string {
  const parts: string[] = [];
  if (f.brightness !== 0) parts.push(`brightness(${1 + f.brightness})`);
  if (f.contrast !== 1) parts.push(`contrast(${f.contrast})`);
  if (f.saturation !== 1) parts.push(`saturate(${f.saturation})`);
  if (f.grayscale) parts.push('grayscale(1)');
  if (f.blur > 0) parts.push(`blur(${(f.blur * scale).toFixed(1)}px)`);
  return parts.join(' ') || 'none';
}

/** Web Audio graph shared by all media elements: master -> speakers, and master -> L/R analysers for the meter. */
class Meter {
  ctx: AudioContext;
  master: GainNode;
  left: AnalyserNode;
  right: AnalyserNode;
  private wired = new WeakSet<HTMLMediaElement>();
  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    const split = this.ctx.createChannelSplitter(2);
    this.left = this.ctx.createAnalyser();
    this.right = this.ctx.createAnalyser();
    this.left.fftSize = this.right.fftSize = 1024;
    this.master.connect(this.ctx.destination);
    this.master.connect(split);
    split.connect(this.left, 0);
    split.connect(this.right, 1);
  }
  wire(el: HTMLMediaElement) {
    if (this.wired.has(el)) return;
    try {
      this.ctx.createMediaElementSource(el).connect(this.master);
      this.wired.add(el);
    } catch {
      /* already wired elsewhere: it still plays */
    }
  }
  peakDb(a: AnalyserNode, buf: Float32Array) {
    a.getFloatTimeDomainData(buf as never);
    let p = 0;
    for (let i = 0; i < buf.length; i++) p = Math.max(p, Math.abs(buf[i]!));
    return p > 0 ? 20 * Math.log10(p) : -90;
  }
}

function Player({ project, media, time, playing, total, selectedId, onSelect, onSeek, onToggle }: Props) {
  const { w: W, h: H } = VIDEO_MODES[project.mode];
  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 400, h: 600 });
  const els = useRef(new Map<string, HTMLMediaElement>());
  const meter = useRef<Meter | null>(null);
  const barL = useRef<HTMLDivElement>(null);
  const barR = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const s = Math.max(0.05, Math.min(box.w / W, box.h / H));
  const fw = Math.round(W * s);
  const fh = Math.round(H * s);
  const tracks = useMemo(() => new Map(project.tracks.map((t, i) => [t.id, { ...t, index: i }])), [project.tracks]);

  // Clips whose element should exist now (media: a little before they start, so they are loaded).
  const live = [...project.clips]
    .sort((a, b) => a.start - b.start)
    .filter((c) => {
      const t = tracks.get(c.trackId);
      if (!t) return false;
      const end = clipEnd(c);
      if (c.type === 'media') return time >= c.start - PRELOAD && time < end;
      return t.kind === 'video' && !t.hidden && time >= c.start && time < end;
    });

  // Keep every media element in step with the timeline.
  useEffect(() => {
    if (playing && !meter.current) {
      try {
        meter.current = new Meter();
      } catch {
        meter.current = null;
      }
    }
    if (playing && meter.current?.ctx.state === 'suspended') void meter.current.ctx.resume();
    for (const c of live) {
      if (c.type !== 'media') continue;
      const el = els.current.get(c.id);
      if (!el) continue;
      if (meter.current) meter.current.wire(el);
      const track = tracks.get(c.trackId)!;
      const end = clipEnd(c);
      const active = time >= c.start && time < end;
      const desired = c.in + Math.max(0, time - c.start) * c.speed;
      const f = c.filters;
      const { ovIn, ovOut } = clipNeighbors(project, c);
      const fade = fadeFactor(time, c.start, end, Math.max(f.audioFadeIn, ovIn), Math.max(f.audioFadeOut, ovOut));
      el.volume = track.muted ? 0 : Math.max(0, Math.min(1, f.volume * fade));
      if (el.playbackRate !== c.speed) el.playbackRate = c.speed;
      if (playing && active) {
        if (Math.abs(el.currentTime - desired) > 0.3) el.currentTime = desired;
        if (el.paused) void el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - desired) > 0.04) el.currentTime = desired;
      }
    }
  });

  // Peak meter (only while playing).
  useEffect(() => {
    if (!playing) {
      if (barL.current) barL.current.style.height = '0%';
      if (barR.current) barR.current.style.height = '0%';
      return;
    }
    let raf = 0;
    const buf = new Float32Array(1024);
    const tick = () => {
      const m = meter.current;
      if (m) {
        const pct = (db: number) => `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100)).toFixed(0)}%`;
        if (barL.current) barL.current.style.height = pct(m.peakDb(m.left, buf));
        if (barR.current) barR.current.style.height = pct(m.peakDb(m.right, buf));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const layer = (c: Clip, order: number) => {
    const t = tracks.get(c.trackId)!;
    const f = c.filters;
    const end = clipEnd(c);
    const { ovIn } = clipNeighbors(project, c);
    const visible = t.kind === 'video' && !t.hidden && time >= c.start && time < end;
    const opacity = f.opacity * fadeFactor(time, c.start, end, Math.max(f.fadeIn, ovIn), f.fadeOut);
    const boxStyle: CSSProperties = {
      position: 'absolute',
      left: `${f.x * 100}%`,
      top: `${f.y * 100}%`,
      width: `${f.w * 100}%`,
      height: `${f.h * 100}%`,
      transform: 'translate(-50%, -50%)',
      overflow: f.sizeMode === 'fit' ? 'visible' : 'hidden',
      opacity,
      zIndex: t.index * 100 + order + 1,
      outline: c.id === selectedId ? '1px dashed rgba(94,231,255,0.9)' : undefined,
      display: visible ? 'block' : 'none',
    };
    if (c.type === 'color') return <div key={c.id} style={{ ...boxStyle, background: c.color, filter: cssFilter(f, s) }} onPointerDown={() => onSelect(c.id)} />;
    if (c.type === 'text') return <TextLayer key={c.id} c={c} s={s} style={boxStyle} onSelect={onSelect} />;
    const m = media.get(c.mediaId);
    if (!m) return null;
    const sideways = f.rotate === 90 || f.rotate === 270;
    const bw = f.w * fw;
    const bh = f.h * fh;
    const inner: CSSProperties & Record<string, string | number> = {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: sideways ? bh : bw,
      height: sideways ? bw : bh,
      transform: `translate(-50%, -50%) rotate(${f.rotate}deg) scale(${f.hflip ? -1 : 1}, ${f.vflip ? -1 : 1})`,
      objectFit: f.sizeMode === 'fit' ? 'contain' : f.sizeMode === 'fill' ? 'cover' : 'fill',
      filter: cssFilter(f, s),
      objectViewBox: f.cropL || f.cropR || f.cropT || f.cropB ? `inset(${f.cropT * 100}% ${f.cropR * 100}% ${f.cropB * 100}% ${f.cropL * 100}%)` : 'none',
    };
    if (m.kind === 'audio' || t.kind === 'audio') {
      // Sound only: an invisible element.
      return <audio key={c.id} ref={(el) => (el ? els.current.set(c.id, el) : els.current.delete(c.id))} src={mediaUrl(m.id)} preload="auto" />;
    }
    return (
      <div key={c.id} style={boxStyle} onPointerDown={() => onSelect(c.id)}>
        {m.kind === 'image' ? (
          <img src={mediaUrl(m.id)} alt="" style={inner} draggable={false} />
        ) : (
          <video ref={(el) => (el ? els.current.set(c.id, el) : els.current.delete(c.id))} src={mediaUrl(m.id)} style={inner} preload="auto" playsInline />
        )}
      </div>
    );
  };

  return (
    <div className="sx-player">
      <div className="sx-player__stage">
        <div ref={wrapRef} className="sx-player__wrap">
          <div className="sx-frame" style={{ width: fw, height: fh }}>
            {live.map((c, idx) => layer(c, idx))}
            {!project.clips.length ? <span className="sx-frame__empty">Drag a file from the Playlist onto the timeline</span> : null}
          </div>
        </div>
        <div className="sx-meter" title="Audio peak meter (L / R)">
          <div className="sx-meter__bar">
            <div ref={barL} />
          </div>
          <div className="sx-meter__bar">
            <div ref={barR} />
          </div>
          <span>L R</span>
        </div>
      </div>
      <div className="sx-transport">
        <span className="sx-tc">{timecode(time)}</span>
        <span className="sx-tc sx-tc--dim">/ {timecode(total)}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="sx-tbtn" title="Start (Home)" onClick={() => onSeek(0)}>
          ⏮
        </button>
        <button type="button" className="sx-tbtn" title="Back 1 s (Shift+←)" onClick={() => onSeek(time - 1)}>
          ⏪
        </button>
        <button type="button" className="sx-tbtn" title="Previous frame (←)" onClick={() => onSeek(time - 1 / 30)}>
          ◀
        </button>
        <button type="button" className="sx-tbtn sx-tbtn--play" title="Play / pause (Space)" onClick={onToggle} disabled={!total}>
          {playing ? '⏸' : '▶'}
        </button>
        <button type="button" className="sx-tbtn" title="Next frame (→)" onClick={() => onSeek(time + 1 / 30)}>
          ▶|
        </button>
        <button type="button" className="sx-tbtn" title="Forward 1 s (Shift+→)" onClick={() => onSeek(time + 1)}>
          ⏩
        </button>
        <button type="button" className="sx-tbtn" title="End (End)" onClick={() => onSeek(total)}>
          ⏭
        </button>
        <span style={{ flex: 1 }} />
        <span className="sx-tc sx-tc--dim">
          {W}×{H} · 30 fps
        </span>
      </div>
    </div>
  );
}

function TextLayer({ c, s, style, onSelect }: { c: TextClip; s: number; style: CSSProperties; onSelect: (id: string) => void }) {
  const fs = c.fontSize * s;
  const outline = c.outline && !c.box ? `0 0 ${Math.max(1, fs / 18)}px #000, 0 0 ${Math.max(1, fs / 18)}px #000, 0 0 ${Math.max(1, fs / 18)}px #000` : undefined;
  return (
    <div
      style={{ ...style, overflow: 'visible', height: 'auto', display: style.display === 'none' ? 'none' : 'flex', justifyContent: 'center', pointerEvents: 'auto' }}
      onPointerDown={() => onSelect(c.id)}
    >
      <span
        style={{
          maxWidth: '90%',
          fontFamily: 'Arial, Helvetica, sans-serif',
          fontWeight: 700,
          fontSize: fs,
          lineHeight: 1.2,
          color: c.color,
          textAlign: 'center',
          whiteSpace: 'pre-wrap',
          background: c.box ? c.boxColor : undefined,
          padding: c.box ? `${fs * 0.3}px ${fs * 0.35}px` : undefined,
          textShadow: outline,
        }}
      >
        {c.text}
      </span>
    </div>
  );
}

export default memo(Player);
