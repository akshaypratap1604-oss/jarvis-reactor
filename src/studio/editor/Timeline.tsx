import { memo, useCallback, useEffect, useRef, useState, type DragEvent, type PointerEvent as RPointerEvent, type WheelEvent } from 'react';
import { clipDur, clipEnd, clipNeighbors, replaceClip, resolveTrackPlacement, short, snap, thumbUrl, trackClips, waveUrl, type Clip, type MediaItem, type Project, type Track } from './model';

/**
 * Shotcut-style multi-track timeline: ruler, track headers (mute / hide / lock), clips with thumbnails or waveforms.
 * Drag a clip to move it (also onto another track of the same kind), drag its edges to trim, drop files from the
 * Playlist. Snapping to clip edges, the playhead and zero. During a drag the parent shows a live preview (onPreview);
 * on release it commits once for undo (onCommit), or reverts if the clip would overlap another.
 */

type Props = {
  project: Project;
  media: Map<string, MediaItem>;
  time: number;
  zoom: number;
  snapOn: boolean;
  selectedId: string | null;
  onZoom: (z: number) => void;
  onSelect: (clipId: string | null) => void;
  onSeek: (t: number) => void;
  onPreview: (p: Project) => void;
  onCommit: (next: Project, label: string, before: Project) => void;
  onDropMedia: (mediaId: string, trackId: string, t: number) => void;
  onTrack: (track: Track) => void;
  onRemoveTrack: (trackId: string) => void;
  onNotice: (text: string) => void;
};

const HEAD = 118; // px of the track header column
const LANE_H = { video: 58, audio: 46 };
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

type Drag = { mode: 'move' | 'trimL' | 'trimR'; clip: Clip; before: Project; x0: number; moved: boolean };

function Timeline(p: Props) {
  const { project, media, zoom, time } = p;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const projectRef = useRef(project);
  projectRef.current = project;

  const total = project.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  const width = Math.max(800, (total + 15) * zoom);
  const ordered = [...project.tracks.filter((t) => t.kind === 'video').reverse(), ...project.tracks.filter((t) => t.kind === 'audio')];
  const step = STEPS.find((s) => s * zoom >= 70) ?? 600;

  const xToTime = useCallback(
    (clientX: number) => {
      const el = scrollRef.current;
      if (!el) return 0;
      return Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft - HEAD) / zoom);
    },
    [zoom],
  );

  // ---- clip drag (move / trim) ----
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = (e.clientX - d.x0) / zoom;
      if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return;
      d.moved = true;
      const c = d.clip;
      const within = 8 / zoom;
      let next: Clip = c;
      if (d.mode === 'move') {
        let start = Math.max(0, c.start + dx);
        if (p.snapOn) {
          const a = snap(d.before, start, within, time, c.id);
          const b = snap(d.before, start + clipDur(c), within, time, c.id) - clipDur(c);
          start = Math.abs(a - start) <= Math.abs(b - start) ? a : b;
        }
        // Another track of the same kind under the pointer?
        const lane = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-track]');
        const target = lane ? d.before.tracks.find((t) => t.id === lane.dataset.track) : undefined;
        const from = d.before.tracks.find((t) => t.id === c.trackId)!;
        const trackId = target && target.kind === from.kind && !target.locked ? target.id : c.trackId;
        next = { ...c, start: Math.max(0, start), trackId };
      } else if (d.mode === 'trimL') {
        let start = c.start + dx;
        if (p.snapOn) start = snap(d.before, start, within, time, c.id);
        const maxStart = clipEnd(c) - 0.1;
        if (c.type === 'media') {
          const minStart = c.start - c.in / c.speed; // cannot reveal before the file's beginning
          start = Math.min(maxStart, Math.max(Math.max(0, minStart), start));
          next = { ...c, start, in: c.in + (start - c.start) * c.speed };
        } else {
          start = Math.min(maxStart, Math.max(0, start));
          next = { ...c, start, duration: c.duration - (start - c.start) };
        }
      } else {
        let end = clipEnd(c) + dx;
        if (p.snapOn) end = snap(d.before, end, within, time, c.id);
        end = Math.max(c.start + 0.1, end);
        if (c.type === 'media') {
          const m = media.get(c.mediaId);
          const limit = m && m.kind !== 'image' && m.duration > 0 ? m.duration : 36_000;
          next = { ...c, out: Math.min(limit, c.in + (end - c.start) * c.speed) };
        } else {
          next = { ...c, duration: end - c.start };
        }
      }
      p.onPreview(replaceClip(d.before, next));
    };
    const onUp = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d || !d.moved) return;
      const now = projectRef.current;
      const moved = now.clips.find((x) => x.id === d.clip.id);
      if (!moved) return;
      const placed = resolveTrackPlacement(now, moved.id);
      if (!placed) {
        p.onPreview(d.before);
        p.onNotice('That spot overlaps too far or swallows another clip. Overlap two clip edges slightly to crossfade, or drop in an empty space.');
        return;
      }
      p.onCommit(placed.project, placed.crossfaded ? 'Crossfade clips' : d.mode === 'move' ? 'Move clip' : 'Trim clip', d.before);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.clip.id, drag?.mode, zoom, p.snapOn]);

  const startDrag = (e: RPointerEvent, c: Clip, mode: Drag['mode']) => {
    e.stopPropagation();
    p.onSelect(c.id);
    const track = project.tracks.find((t) => t.id === c.trackId);
    if (track?.locked) return p.onNotice(`${track.name} is locked.`);
    setDrag({ mode, clip: c, before: project, x0: e.clientX, moved: false });
  };

  // ---- ruler scrub ----
  const scrub = (e: RPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    p.onSeek(xToTime(e.clientX));
  };
  const scrubMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) p.onSeek(xToTime(e.clientX));
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    p.onZoom(Math.min(400, Math.max(2, zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
  };

  const onDrop = (e: DragEvent<HTMLDivElement>, track: Track) => {
    const id = e.dataTransfer.getData('application/x-jarvis-media');
    if (!id) return;
    e.preventDefault();
    let t = xToTime(e.clientX);
    if (p.snapOn) t = snap(project, t, 10 / zoom, time);
    p.onDropMedia(id, track.id, t);
  };

  const clipBox = (c: Clip, track: Track) => {
    const m = c.type === 'media' ? media.get(c.mediaId) : undefined;
    const left = c.start * zoom;
    const w = Math.max(6, clipDur(c) * zoom);
    const sel = c.id === p.selectedId;
    let bg: React.CSSProperties = {};
    let label = '';
    if (c.type === 'text') {
      bg = { background: 'linear-gradient(#a16207, #713f12)' };
      label = `T  ${c.text}`;
    } else if (c.type === 'color') {
      bg = { background: c.color };
      label = `Colour ${c.color}`;
    } else if (m) {
      label = `${m.name}${c.speed !== 1 ? ` · ${c.speed}x` : ''}`;
      if (track.kind === 'audio' || m.kind === 'audio') {
        const full = (m.duration / c.speed) * zoom;
        bg = {
          backgroundColor: '#14532d',
          backgroundImage: `url(${waveUrl(m.id)})`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${full}px 100%`,
          backgroundPosition: `${-(c.in / c.speed) * zoom}px 0`,
        };
      } else {
        bg = { backgroundColor: '#0c4a6e', backgroundImage: `url(${thumbUrl(m.id)})`, backgroundRepeat: 'repeat-x', backgroundSize: 'auto 100%' };
      }
    } else {
      bg = { background: '#7f1d1d' };
      label = 'Missing file';
    }
    const f = c.filters;
    const { ovIn } = clipNeighbors(project, c);
    const fadeIn = Math.max(f.fadeIn, ovIn);
    return (
      <div
        key={c.id}
        className={`sx-clip ${sel ? 'is-sel' : ''}`}
        style={{ left, width: w, ...bg }}
        title={`${label} · ${short(c.start)} → ${short(clipEnd(c))} (${short(clipDur(c))})${ovIn > 0 ? ` · Crossfade ${ovIn.toFixed(2)}s` : ''}`}
        onPointerDown={(e) => startDrag(e, c, 'move')}
      >
        <span className="sx-clip__label">{label}</span>
        {ovIn > 0 ? (
          <span className="sx-xfade" style={{ width: Math.min(w, ovIn * zoom) }} title={`Crossfade ${ovIn.toFixed(2)} s`}>
            <span>⇄ {ovIn.toFixed(1)}s</span>
          </span>
        ) : fadeIn > 0 ? (
          <span className="sx-fade sx-fade--in" style={{ width: Math.min(w / 2, fadeIn * zoom) }} />
        ) : null}
        {f.fadeOut > 0 ? <span className="sx-fade sx-fade--out" style={{ width: Math.min(w / 2, f.fadeOut * zoom) }} /> : null}
        <span className="sx-clip__edge sx-clip__edge--l" onPointerDown={(e) => startDrag(e, c, 'trimL')} />
        <span className="sx-clip__edge sx-clip__edge--r" onPointerDown={(e) => startDrag(e, c, 'trimR')} />
      </div>
    );
  };

  return (
    <div ref={scrollRef} className="sx-tl" onWheel={onWheel}>
      <div className="sx-tl__inner" style={{ width: width + HEAD }}>
        <div className="sx-ruler" style={{ paddingLeft: HEAD }} onPointerDown={scrub} onPointerMove={scrubMove}>
          <div className="sx-ruler__corner" style={{ width: HEAD }}>
            {short(time)}
          </div>
          {Array.from({ length: Math.ceil(width / (step * zoom)) + 1 }, (_, i) => i * step).map((s) => (
            <span key={s} className="sx-ruler__tick" style={{ left: HEAD + s * zoom }}>
              {short(s)}
            </span>
          ))}
        </div>
        {ordered.map((t) => (
          <div key={t.id} className={`sx-track sx-track--${t.kind}`} style={{ height: LANE_H[t.kind] }}>
            <div className="sx-track__head" style={{ width: HEAD }}>
              <input
                className="sx-track__name"
                value={t.name}
                aria-label="Track name"
                onChange={(e) => p.onTrack({ ...t, name: e.target.value.slice(0, 20) || t.name })}
              />
              <div className="sx-track__btns">
                <button type="button" className={t.muted ? 'is-on' : ''} title={t.muted ? 'Unmute' : 'Mute'} onClick={() => p.onTrack({ ...t, muted: !t.muted })}>
                  {t.muted ? '🔇' : '🔊'}
                </button>
                {t.kind === 'video' ? (
                  <button type="button" className={t.hidden ? 'is-on' : ''} title={t.hidden ? 'Show' : 'Hide'} onClick={() => p.onTrack({ ...t, hidden: !t.hidden })}>
                    {t.hidden ? '🚫' : '👁'}
                  </button>
                ) : null}
                <button type="button" className={t.locked ? 'is-on' : ''} title={t.locked ? 'Unlock' : 'Lock'} onClick={() => p.onTrack({ ...t, locked: !t.locked })}>
                  {t.locked ? '🔒' : '🔓'}
                </button>
                <button type="button" title="Remove track (only when empty)" onClick={() => p.onRemoveTrack(t.id)}>
                  ✕
                </button>
              </div>
            </div>
            <div
              className={`sx-lane ${t.locked ? 'is-locked' : ''}`}
              data-track={t.id}
              onPointerDown={(e) => {
                if (e.target === e.currentTarget) {
                  p.onSelect(null);
                  p.onSeek(xToTime(e.clientX));
                }
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('application/x-jarvis-media')) e.preventDefault();
              }}
              onDrop={(e) => onDrop(e, t)}
            >
              {trackClips(project, t.id).map((c) => clipBox(c, t))}
            </div>
          </div>
        ))}
        <div className="sx-playhead" style={{ left: HEAD + time * zoom }} />
      </div>
    </div>
  );
}

export default memo(Timeline);
