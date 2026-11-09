import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import Inspector, { QUALITY, type QualityKey, type Tab } from './Inspector';
import Player from './Player';
import Playlist from './Playlist';
import Timeline from './Timeline';
import {
  DEFAULT_FILTERS,
  VIDEO_MODES,
  canGoOn,
  clipDur,
  clipEnd,
  clipNeighbors,
  crossfadeClip,
  exportUrl,
  freeSpot,
  newId,
  newProject,
  normalize,
  overlaps,
  projectDur,
  removeClip,
  replaceClip,
  splitClip,
  trackClips,
  type Clip,
  type ExportItem,
  type ExportJob,
  type License,
  type MediaItem,
  type Project,
  type Track,
  type VideoMode,
} from './model';
import './editor.css';

/**
 * Jarvis Video Studio: a Shotcut-style editor in the dashboard. Multi-track timeline, playlist, filters, live preview,
 * undo/redo, FFmpeg export on this laptop, and exports straight to the approval queue.
 */

type Entry = { p: Project; label: string; key?: string; at: number };

function upload(file: File, license: License, onProgress: (p: number) => void): Promise<MediaItem> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/studio/media?license=${license}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(JSON.parse(xhr.responseText) as MediaItem);
      let msg = `Upload failed (${xhr.status})`;
      try {
        msg = (JSON.parse(xhr.responseText) as { error?: { message?: string } }).error?.message ?? msg;
      } catch {
        /* not JSON */
      }
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error('Backend is offline'));
    const fd = new FormData();
    fd.append('file', file, file.name);
    xhr.send(fd);
  });
}
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

export default function Editor() {
  const [project, setProject] = useState<Project | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string; updatedAt: string }[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [exports, setExports] = useState<ExportItem[]>([]);
  const [selClip, setSelClip] = useState<string | null>(null);
  const [selMedia, setSelMedia] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(40);
  const [snapOn, setSnapOn] = useState(true);
  const [ripple, setRipple] = useState(true);
  const [tab, setTab] = useState<Tab>('filters');
  const [past, setPast] = useState<Entry[]>([]);
  const [future, setFuture] = useState<Entry[]>([]);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [uploads, setUploads] = useState<{ name: string; progress: number; error?: string }[]>([]);
  const [defaultLicense, setDefaultLicense] = useState<License>('OWN');
  const [job, setJob] = useState<ExportJob | null>(null);
  const [quality, setQuality] = useState<QualityKey>('medium');
  const [watch, setWatch] = useState<ExportItem | null>(null);
  const clipboard = useRef<Clip | null>(null);
  const timeRef = useRef(0);
  const projectRef = useRef<Project | null>(null);
  projectRef.current = project;
  const skipSave = useRef(true);

  const mediaById = useMemo(() => new Map(media.map((m) => [m.id, m])), [media]);
  const total = project ? projectDur(project) : 0;

  // ---------- load ----------
  const loadMedia = useCallback(async () => setMedia((await api.studio.media()).items), []);
  const loadExports = useCallback(async () => setExports((await api.studio.exports()).items), []);
  const openProject = useCallback((p: Project) => {
    skipSave.current = true;
    setProject(normalize(p));
    setPast([]);
    setFuture([]);
    setSelClip(null);
    timeRef.current = 0;
    setTime(0);
    setPlaying(false);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [list] = await Promise.all([api.studio.projects(), loadMedia(), loadExports()]);
        setProjects(list.items);
        let opened: Project | null = null;
        for (const item of list.items) {
          const p = await api.studio.project(item.id).catch(() => null);
          if (p && (p as { version?: number }).version === 2) {
            opened = p;
            break;
          }
        }
        openProject(opened ?? newProject());
        setSaveState(opened ? 'saved' : 'idle');
      } catch (e) {
        setNotice(`Studio backend: ${errText(e)}`);
        openProject(newProject());
      }
    })();
  }, [loadMedia, loadExports, openProject]);

  // ---------- autosave ----------
  useEffect(() => {
    if (!project) return;
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    setSaveState('saving');
    const t = window.setTimeout(() => {
      api.studio
        .saveProject(project)
        .then(() => {
          setSaveState('saved');
          setProjects((l) => [{ id: project.id, name: project.name, updatedAt: new Date().toISOString() }, ...l.filter((x) => x.id !== project.id)]);
        })
        .catch((e) => {
          setSaveState('error');
          setSaveError(errText(e));
        });
    }, 900);
    return () => window.clearTimeout(t);
  }, [project]);

  // ---------- history ----------
  /** Applies a change with undo. mergeKey: repeated changes with the same key within 1.5 s become one step (sliders). */
  const commit = useCallback((next: Project, label: string, opts: { key?: string; before?: Project } = {}) => {
    const before = opts.before ?? projectRef.current;
    if (!before) return;
    setPast((ps) => {
      const last = ps[ps.length - 1];
      if (opts.key && last && last.key === opts.key && Date.now() - last.at < 1500) return [...ps.slice(0, -1), { ...last, at: Date.now() }];
      return [...ps.slice(-99), { p: before, label, key: opts.key, at: Date.now() }];
    });
    setFuture([]);
    setProject(next);
  }, []);

  const undo = useCallback(() => {
    const cur = projectRef.current;
    if (!cur || !past.length) return;
    const last = past[past.length - 1]!;
    setPast(past.slice(0, -1));
    setFuture((f) => [{ p: cur, label: last.label, at: Date.now() }, ...f]);
    setProject(last.p);
  }, [past]);

  const redo = useCallback(() => {
    const cur = projectRef.current;
    if (!cur || !future.length) return;
    const [next, ...rest] = future;
    setFuture(rest);
    setPast((ps) => [...ps, { p: cur, label: next!.label, at: Date.now() }]);
    setProject(next!.p);
  }, [future]);

  const jumpHistory = (index: number) => {
    // index: -1 = the opened project; i = after step i of `past`
    const cur = projectRef.current;
    if (!cur) return;
    const all = [...past.map((e) => e.p), cur, ...future.map((e) => e.p)];
    const labels = [...past.map((e) => e.label), ...future.map((e) => e.label)];
    const target = index + 1;
    if (target < 0 || target >= all.length) return;
    setPast(all.slice(0, target).map((p, i) => ({ p, label: labels[i]!, at: 0 })));
    setFuture(all.slice(target + 1).map((p, i) => ({ p, label: labels[target + i]!, at: 0 })));
    setProject(all[target]!);
  };

  // ---------- playback clock ----------
  const seek = useCallback((t: number) => {
    const p = projectRef.current;
    const max = p ? projectDur(p) : 0;
    timeRef.current = Math.max(0, Math.min(t, max));
    setTime(timeRef.current);
  }, []);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const max = projectRef.current ? projectDur(projectRef.current) : 0;
      timeRef.current = Math.min(max, timeRef.current + dt);
      if (now - lastUi > 33 || timeRef.current >= max) {
        lastUi = now;
        setTime(timeRef.current);
      }
      if (timeRef.current >= max) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const toggle = useCallback(() => {
    if (playing) return setPlaying(false);
    const p = projectRef.current;
    if (!p || !projectDur(p)) return;
    if (timeRef.current >= projectDur(p) - 0.05) seek(0);
    setPlaying(true);
  }, [playing, seek]);

  // ---------- editing ----------
  const selected = project?.clips.find((c) => c.id === selClip) ?? null;

  const addMediaClip = useCallback(
    (m: MediaItem, trackId: string | null, at: number | null) => {
      const p = projectRef.current;
      if (!p) return;
      let track = p.tracks.find((t) => t.id === trackId);
      if (!track || !canGoOn(track, m) || track.locked) track = p.tracks.find((t) => !t.locked && canGoOn(t, m));
      if (!track) {
        setNotice(m.kind === 'audio' ? 'Add an audio track first (toolbar: + Audio track).' : 'Add a video track first.');
        return;
      }
      const len = m.kind === 'image' ? 4 : m.duration > 0 ? m.duration : 5;
      const want = at ?? trackClips(p, track.id).reduce((e, c) => Math.max(e, clipEnd(c)), 0);
      const start = freeSpot(p, track.id, want, len);
      const clip: Clip = { id: newId(), type: 'media', trackId: track.id, mediaId: m.id, start, in: 0, out: len, speed: 1, filters: { ...DEFAULT_FILTERS } };
      commit({ ...p, clips: [...p.clips, clip] }, `Add ${m.name}`);
      setSelClip(clip.id);
    },
    [commit],
  );

  /** A video track (top first) that is free at the playhead for `len` seconds, or a new one on top. */
  const freeVideoTrack = (p: Project, len: number, topFirst: boolean): { p: Project; trackId: string } => {
    const vids = p.tracks.filter((t) => t.kind === 'video' && !t.locked);
    for (const t of topFirst ? [...vids].reverse() : vids) {
      if (freeSpot(p, t.id, timeRef.current, len) === timeRef.current) return { p, trackId: t.id };
    }
    const n = p.tracks.filter((t) => t.kind === 'video').length + 1;
    const t: Track = { id: newId(), kind: 'video', name: `V${n}`, muted: false, hidden: false, locked: false };
    const lastVideo = p.tracks.map((x) => x.kind).lastIndexOf('video');
    const tracks = [...p.tracks.slice(0, lastVideo + 1), t, ...p.tracks.slice(lastVideo + 1)];
    return { p: { ...p, tracks }, trackId: t.id };
  };

  const addText = () => {
    const cur = projectRef.current;
    if (!cur) return;
    const { p, trackId } = freeVideoTrack(cur, 3, true);
    const track = { id: trackId };
    const start = timeRef.current;
    const clip: Clip = {
      id: newId(),
      type: 'text',
      trackId: track.id,
      start,
      duration: 3,
      text: 'Your text',
      fontSize: 72,
      color: '#ffffff',
      box: false,
      boxColor: '#000000',
      outline: true,
      filters: { ...DEFAULT_FILTERS, y: 0.45, w: 1, h: 0.2 },
    };
    commit({ ...p, clips: [...p.clips, clip] }, 'Add text', { before: cur });
    setSelClip(clip.id);
    setTab('filters');
  };

  const addColor = () => {
    const cur = projectRef.current;
    if (!cur) return;
    const { p, trackId } = freeVideoTrack(cur, 3, false);
    const clip: Clip = { id: newId(), type: 'color', trackId, start: timeRef.current, duration: 3, color: '#000000', filters: { ...DEFAULT_FILTERS } };
    commit({ ...p, clips: [...p.clips, clip] }, 'Add colour clip', { before: cur });
    setSelClip(clip.id);
  };

  const updateClip = useCallback(
    (next: Clip, label: string, key?: string) => {
      const p = projectRef.current;
      if (!p) return;
      const updated = replaceClip(p, next);
      if (overlaps(updated, next) && !key) setNotice('This change makes the clip overlap the next one on its track.');
      commit(updated, label, { key });
    },
    [commit],
  );

  const applyCrossfade = useCallback(
    (duration: number, key?: string) => {
      const p = projectRef.current;
      if (!p || !selClip) return;
      const next = crossfadeClip(p, selClip, duration, ripple);
      if (!next) {
        setNotice('Put at least two clips on the same track to add a crossfade transition.');
        return;
      }
      commit(next, duration > 0 ? `Crossfade ${duration.toFixed(1)}s` : 'Remove crossfade', { key });
    },
    [commit, selClip, ripple],
  );

  const toggleCrossfade = () => {
    const p = projectRef.current;
    if (!p || !selected) return setNotice('Select a clip on a track with at least two clips to crossfade.');
    const { prev, next, ovIn, ovOut } = clipNeighbors(p, selected);
    if (!prev && !next) return setNotice('Put at least two clips on the same track to add a crossfade transition.');
    const cur = prev ? ovIn : ovOut;
    applyCrossfade(cur > 0.02 ? 0 : 0.5);
  };

  const split = () => {
    const p = projectRef.current;
    if (!p) return;
    const t = timeRef.current;
    const unlocked = new Set(p.tracks.filter((x) => !x.locked).map((x) => x.id));
    const ids = selected && selected.start < t && clipEnd(selected) > t ? [selected.id] : p.clips.filter((c) => unlocked.has(c.trackId) && c.start < t && clipEnd(c) > t).map((c) => c.id);
    if (!ids.length) return setNotice('Put the playhead inside a clip to split it.');
    let next = p;
    let right: Clip | null = null;
    for (const id of ids) {
      const r = splitClip(next, id, t);
      if (r) {
        next = r.project;
        right = r.right;
      }
    }
    if (next === p) return setNotice('Too close to the clip edge to split.');
    commit(next, 'Split');
    if (right) setSelClip(right.id);
  };

  const removeSelected = (rippleIt: boolean) => {
    const p = projectRef.current;
    if (!p || !selected) return;
    const track = p.tracks.find((t) => t.id === selected.trackId);
    if (track?.locked) return setNotice(`${track.name} is locked.`);
    commit(removeClip(p, selected.id, rippleIt), rippleIt ? 'Ripple delete' : 'Lift');
    setSelClip(null);
  };

  const copy = () => {
    if (selected) {
      clipboard.current = selected;
      setNotice('Copied. Ctrl+V pastes at the playhead.');
    }
  };
  const paste = () => {
    const p = projectRef.current;
    const c = clipboard.current;
    if (!p || !c) return;
    const track = p.tracks.find((t) => t.id === c.trackId && !t.locked) ?? p.tracks.find((t) => !t.locked && t.kind === (p.tracks.find((x) => x.id === c.trackId)?.kind ?? 'video'));
    if (!track) return;
    const start = freeSpot(p, track.id, timeRef.current, clipDur(c));
    const clip = { ...c, id: newId(), trackId: track.id, start } as Clip;
    commit({ ...p, clips: [...p.clips, clip] }, 'Paste');
    setSelClip(clip.id);
  };

  const addTrack = (kind: Track['kind']) => {
    const p = projectRef.current;
    if (!p) return;
    const count = p.tracks.filter((t) => t.kind === kind).length + 1;
    const t: Track = { id: newId(), kind, name: `${kind === 'video' ? 'V' : 'A'}${count}`, muted: false, hidden: false, locked: false };
    commit({ ...p, tracks: [...p.tracks, t] }, `Add track ${t.name}`);
  };
  const updateTrack = useCallback(
    (t: Track) => {
      const p = projectRef.current;
      if (p) commit({ ...p, tracks: p.tracks.map((x) => (x.id === t.id ? t : x)) }, `Track ${t.name}`, { key: `track:${t.id}` });
    },
    [commit],
  );
  const removeTrack = useCallback(
    (id: string) => {
      const p = projectRef.current;
      if (!p) return;
      if (p.clips.some((c) => c.trackId === id)) return setNotice('Empty the track first (it still has clips).');
      if (p.tracks.length <= 1) return;
      commit({ ...p, tracks: p.tracks.filter((t) => t.id !== id) }, 'Remove track');
    },
    [commit],
  );

  const onDropMedia = useCallback(
    (mediaId: string, trackId: string, t: number) => {
      const m = media.find((x) => x.id === mediaId);
      if (m) addMediaClip(m, trackId, t);
    },
    [media, addMediaClip],
  );

  // ---------- media ----------
  const onUpload = useCallback(
    async (files: File[]) => {
      setUploads(files.map((f) => ({ name: f.name, progress: 0 })));
      for (const [i, f] of files.entries()) {
        try {
          await upload(f, defaultLicense, (pr) => setUploads((u) => u.map((x, k) => (k === i ? { ...x, progress: pr } : x))));
          setUploads((u) => u.map((x, k) => (k === i ? { ...x, progress: 1 } : x)));
        } catch (e) {
          setUploads((u) => u.map((x, k) => (k === i ? { ...x, error: errText(e) } : x)));
        }
      }
      await loadMedia();
      window.setTimeout(() => setUploads((u) => u.filter((x) => x.error)), 3000);
    },
    [defaultLicense, loadMedia],
  );

  const onDeleteMedia = useCallback(
    async (m: MediaItem) => {
      const p = projectRef.current;
      const used = p?.clips.some((c) => c.type === 'media' && c.mediaId === m.id);
      if (!window.confirm(used ? `"${m.name}" is used on the timeline. Delete the file and its clips?` : `Delete "${m.name}"?`)) return;
      try {
        await api.studio.removeMedia(m.id);
        if (used && p) commit({ ...p, clips: p.clips.filter((c) => !(c.type === 'media' && c.mediaId === m.id)) }, `Delete ${m.name}`);
        await loadMedia();
      } catch (e) {
        setNotice(errText(e));
      }
    },
    [commit, loadMedia],
  );

  const onLicense = useCallback(async (m: MediaItem, l: License) => {
    setMedia((list) => list.map((x) => (x.id === m.id ? { ...x, license: l } : x)));
    await api.studio.setLicense(m.id, l).catch((e) => setNotice(errText(e)));
  }, []);

  // ---------- export ----------
  const usedMedia = useMemo(() => {
    if (!project) return [] as MediaItem[];
    const ids = new Set(project.clips.flatMap((c) => (c.type === 'media' ? [c.mediaId] : [])));
    return [...ids].map((id) => mediaById.get(id)).filter((m): m is MediaItem => Boolean(m));
  }, [project, mediaById]);
  const unknownLicences = usedMedia.filter((m) => m.license === 'UNKNOWN');

  const startExport = async () => {
    const p = projectRef.current;
    if (!p) return;
    setPlaying(false);
    try {
      await api.studio.saveProject(p);
      setJob(await api.studio.startExport(p, QUALITY[quality].crf));
      setTab('export');
    } catch (e) {
      setNotice(`Export: ${errText(e)}`);
    }
  };

  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const t = window.setInterval(() => {
      api.studio
        .job(job.id)
        .then(async (j) => {
          setJob(j);
          if (j.status === 'done') {
            const list = (await api.studio.exports()).items;
            setExports(list);
            const e = list.find((x) => x.id === j.exportId);
            if (e) setWatch(e);
          }
        })
        .catch(() => undefined);
    }, 700);
    return () => window.clearInterval(t);
  }, [job]);

  const sendToApprovals = async (e: ExportItem) => {
    if (unknownLicences.length) {
      setTab('export');
      return setNotice(`Set a licence first for: ${unknownLicences.map((m) => m.name).join(', ')}`);
    }
    try {
      const item = await api.approvals.add({
        kind: 'reel',
        title: `${projectRef.current?.name ?? 'Video'} (${Math.round(e.duration)} s)`.slice(0, 120),
        detail: `Export ${e.id} · ${e.name} · ${e.width ?? '?'}x${e.height ?? '?'} · ${(e.size / 1024 / 1024).toFixed(1)} MB. Media: ${usedMedia.map((m) => `${m.name} (${m.license})`).join(', ')}`.slice(0, 1000),
        source: 'video-studio',
      });
      setNotice(`Sent as ${item.id}. Approve it on the Agents page or with /approve ${item.id} on Telegram.`);
    } catch (err) {
      setNotice(errText(err));
    }
  };

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (ctrl && k === 'z' && !e.shiftKey) return (e.preventDefault(), undo());
      if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) return (e.preventDefault(), redo());
      if (ctrl && k === 'c') return copy();
      if (ctrl && k === 'v') return (e.preventDefault(), paste());
      if (ctrl) return;
      if (e.code === 'Space' || k === 'k') return (e.preventDefault(), toggle());
      if (k === 's') return split();
      if (k === 'x' || e.key === 'Delete' || e.key === 'Backspace') return removeSelected(e.key === 'Delete' || e.key === 'Backspace' ? ripple : true);
      if (k === 'z') return removeSelected(false);
      if (e.key === 'ArrowLeft') return (e.preventDefault(), seek(timeRef.current - (e.shiftKey ? 1 : 1 / 30)));
      if (e.key === 'ArrowRight') return (e.preventDefault(), seek(timeRef.current + (e.shiftKey ? 1 : 1 / 30)));
      if (e.key === 'Home') return seek(0);
      if (e.key === 'End') return seek(total);
      if (e.key === '+' || e.key === '=') return setZoom((z) => Math.min(400, z * 1.25));
      if (e.key === '-') return setZoom((z) => Math.max(2, z / 1.25));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!project) return <p className="sx-hint">Loading Video Studio…</p>;

  const historyLabels = { labels: [...past.map((e) => e.label), ...future.map((e) => e.label)], index: past.length - 1 };

  return (
    <div className="sx">
      {/* ---------- toolbar ---------- */}
      <div className="sx-toolbar">
        <select
          className="sx-input"
          aria-label="Open project"
          value={project.id}
          onChange={async (e) => {
            if (e.target.value === '__new') return openProject(newProject());
            try {
              const p = await api.studio.project(e.target.value);
              if ((p as { version?: number }).version !== 2) return setNotice('This project was made with the old editor and cannot be opened here.');
              openProject(p);
            } catch (err) {
              setNotice(errText(err));
            }
          }}
        >
          {!projects.some((x) => x.id === project.id) ? <option value={project.id}>{project.name} (new)</option> : null}
          {projects.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
          <option value="__new">+ New project</option>
        </select>
        <input className="sx-input sx-name" aria-label="Project name" value={project.name} onChange={(e) => commit({ ...project, name: e.target.value.slice(0, 80) || 'Untitled' }, 'Rename', { key: 'name' })} />
        <select className="sx-input" aria-label="Video mode" value={project.mode} onChange={(e) => commit({ ...project, mode: e.target.value as VideoMode }, 'Video mode')}>
          {(Object.keys(VIDEO_MODES) as VideoMode[]).map((m) => (
            <option key={m} value={m}>
              {VIDEO_MODES[m].label}
            </option>
          ))}
        </select>
        <span className="sx-sep" />
        <button type="button" className="sx-tool" onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)">
          ↶<small>Undo</small>
        </button>
        <button type="button" className="sx-tool" onClick={redo} disabled={!future.length} title="Redo (Ctrl+Y)">
          ↷<small>Redo</small>
        </button>
        <span className="sx-sep" />
        <button type="button" className="sx-tool" onClick={addText} title="Add a text clip at the playhead">
          T<small>Text</small>
        </button>
        <button type="button" className="sx-tool" onClick={addColor} title="Add a colour clip at the playhead">
          ■<small>Colour</small>
        </button>
        <button type="button" className="sx-tool" onClick={() => addTrack('video')} title="Add a video track">
          +V<small>Video track</small>
        </button>
        <button type="button" className="sx-tool" onClick={() => addTrack('audio')} title="Add an audio track">
          +A<small>Audio track</small>
        </button>
        <span style={{ flex: 1 }} />
        <span className="sx-hint" role="status">
          {saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : saveState === 'error' ? `Not saved: ${saveError}` : ''}
        </span>
        <button type="button" className="sx-btn sx-btn--primary" onClick={() => void startExport()} disabled={!project.clips.length || job?.status === 'running'}>
          {job?.status === 'running' ? `Exporting ${Math.round(job.progress * 100)}%` : 'Export'}
        </button>
      </div>
      {notice ? (
        <div className="sx-notice" role="status">
          {notice}
          <button type="button" className="sx-link" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      ) : null}

      {/* ---------- docks + player ---------- */}
      <div className="sx-top">
        <Inspector
          tab={tab}
          onTab={setTab}
          clip={selected}
          selectedMedia={selMedia ? (mediaById.get(selMedia) ?? null) : null}
          media={mediaById}
          project={project}
          getTime={() => timeRef.current}
          onClip={updateClip}
          onCrossfade={applyCrossfade}
          onLicense={onLicense}
          job={job}
          exports={exports}
          quality={quality}
          onQuality={setQuality}
          onExport={() => void startExport()}
          onCancelExport={() => job && void api.studio.cancelExport(job.id)}
          onWatch={setWatch}
          onApprovals={(e) => void sendToApprovals(e)}
          onDeleteExport={async (e) => {
            if (!window.confirm(`Delete export ${e.name}?`)) return;
            await api.studio.removeExport(e.id).catch((err) => setNotice(errText(err)));
            if (watch?.id === e.id) setWatch(null);
            void loadExports();
          }}
          unknownLicences={unknownLicences}
          history={historyLabels}
          onHistory={jumpHistory}
        />
        <Playlist
          media={media}
          selectedId={selMedia}
          uploads={uploads}
          defaultLicense={defaultLicense}
          onDefaultLicense={setDefaultLicense}
          onSelect={(m) => {
            setSelMedia(m.id);
            setSelClip(null);
            setTab('properties');
          }}
          onAppend={(m) => addMediaClip(m, null, null)}
          onUpload={(f) => void onUpload(f)}
          onDelete={(m) => void onDeleteMedia(m)}
        />
        {watch ? (
          <div className="sx-player sx-watch">
            <div className="sx-panel__head">
              <strong>Export: {watch.name}</strong>
              <span style={{ flex: 1 }} />
              <a className="sx-chip" href={exportUrl(watch.id, true)}>
                Download
              </a>
              <button type="button" className="sx-chip" onClick={() => void sendToApprovals(watch)}>
                Send to approvals
              </button>
              <button type="button" className="sx-chip" onClick={() => setWatch(null)}>
                Back to editing
              </button>
            </div>
            <video src={exportUrl(watch.id)} controls autoPlay className="sx-watch__video" />
          </div>
        ) : (
          <Player
            project={project}
            media={mediaById}
            time={time}
            playing={playing}
            total={total}
            selectedId={selClip}
            onSelect={(id) => {
              setSelClip(id);
              setSelMedia(null);
            }}
            onSeek={seek}
            onToggle={toggle}
          />
        )}
      </div>

      {/* ---------- timeline ---------- */}
      <div className="sx-tlbar">
        <strong>Timeline</strong>
        <button type="button" className="sx-tool sx-tool--sm" onClick={copy} disabled={!selected} title="Copy (Ctrl+C)">
          ⧉<small>Copy</small>
        </button>
        <button type="button" className="sx-tool sx-tool--sm" onClick={paste} title="Paste at playhead (Ctrl+V)">
          📋<small>Paste</small>
        </button>
        <button type="button" className="sx-tool sx-tool--sm" onClick={() => selMedia && mediaById.get(selMedia) && addMediaClip(mediaById.get(selMedia)!, null, null)} disabled={!selMedia} title="Append the selected playlist item">
          ＋<small>Append</small>
        </button>
        <button type="button" className="sx-tool sx-tool--sm" onClick={() => removeSelected(true)} disabled={!selected} title="Ripple delete (X): remove and close the gap">
          ⌫<small>Ripple del</small>
        </button>
        <button type="button" className="sx-tool sx-tool--sm" onClick={() => removeSelected(false)} disabled={!selected} title="Lift (Z): remove and leave a gap">
          ⇧<small>Lift</small>
        </button>
        <button type="button" className="sx-tool sx-tool--sm" onClick={split} title="Split at playhead (S)">
          ✂<small>Split</small>
        </button>
        <button type="button" className="sx-tool sx-tool--sm" onClick={toggleCrossfade} disabled={!selected} title="Crossfade with adjacent clip on the same track (0.5 s)">
          ⇄<small>Crossfade</small>
        </button>
        <span className="sx-sep" />
        <label className={`sx-toggle ${snapOn ? 'is-on' : ''}`} title="Snap to clip edges and the playhead">
          <input type="checkbox" checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} /> Snap
        </label>
        <label className={`sx-toggle ${ripple ? 'is-on' : ''}`} title="Delete key closes the gap (ripple)">
          <input type="checkbox" checked={ripple} onChange={(e) => setRipple(e.target.checked)} /> Ripple
        </label>
        <span style={{ flex: 1 }} />
        <span className="sx-hint">Space play · S split · X ripple del · Z lift · Ctrl+Z/Y · Ctrl+wheel zoom</span>
        <button type="button" className="sx-tool sx-tool--sm" onClick={() => setZoom((z) => Math.max(2, z / 1.25))} title="Zoom out (-)">
          −
        </button>
        <input type="range" min={2} max={400} step={1} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Timeline zoom" />
        <button type="button" className="sx-tool sx-tool--sm" onClick={() => setZoom((z) => Math.min(400, z * 1.25))} title="Zoom in (+)">
          +
        </button>
        <button
          type="button"
          className="sx-tool sx-tool--sm"
          title="Zoom to fit"
          onClick={() => {
            const w = (document.querySelector('.sx-tl') as HTMLElement | null)?.clientWidth ?? 1000;
            setZoom(Math.max(2, Math.min(400, (w - 140) / Math.max(5, total))));
          }}
        >
          ⤢
        </button>
      </div>
      <Timeline
        project={project}
        media={mediaById}
        time={time}
        zoom={zoom}
        snapOn={snapOn}
        selectedId={selClip}
        onZoom={setZoom}
        onSelect={(id) => {
          setSelClip(id);
          if (id) setSelMedia(null);
        }}
        onSeek={seek}
        onPreview={setProject}
        onCommit={(next, label, before) => commit(next, label, { before })}
        onDropMedia={onDropMedia}
        onTrack={updateTrack}
        onRemoveTrack={removeTrack}
        onNotice={setNotice}
      />
    </div>
  );
}
