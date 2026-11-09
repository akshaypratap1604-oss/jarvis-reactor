import { memo, useState, type ReactNode } from 'react';
import {
  DEFAULT_FILTERS,
  LICENSES,
  MAX_CROSSFADE,
  POSITION_PRESETS,
  clipDur,
  clipNeighbors,
  exportUrl,
  short,
  trackClips,
  type Clip,
  type ExportItem,
  type ExportJob,
  type Filters,
  type License,
  type MediaItem,
  type Project,
} from './model';

/** Left panel: Filters, Properties, Export and History tabs (like Shotcut's docks). */

export type Tab = 'filters' | 'properties' | 'export' | 'history';
export type QualityKey = 'high' | 'medium' | 'small';
export const QUALITY: Record<QualityKey, { label: string; crf: number }> = {
  high: { label: 'High (bigger file)', crf: 18 },
  medium: { label: 'Medium (recommended)', crf: 21 },
  small: { label: 'Small file', crf: 26 },
};

type Props = {
  tab: Tab;
  onTab: (t: Tab) => void;
  clip: Clip | null;
  selectedMedia: MediaItem | null;
  media: Map<string, MediaItem>;
  project: Project;
  getTime: () => number;
  /** Change the selected clip. mergeKey: consecutive changes with the same key become one undo step (sliders). */
  onClip: (next: Clip, label: string, mergeKey?: string) => void;
  onCrossfade: (duration: number, mergeKey?: string) => void;
  onLicense: (m: MediaItem, l: License) => void;
  // export
  job: ExportJob | null;
  exports: ExportItem[];
  quality: QualityKey;
  onQuality: (q: QualityKey) => void;
  onExport: () => void;
  onCancelExport: () => void;
  onWatch: (e: ExportItem) => void;
  onApprovals: (e: ExportItem) => void;
  onDeleteExport: (e: ExportItem) => void;
  unknownLicences: MediaItem[];
  // history
  history: { labels: string[]; index: number };
  onHistory: (index: number) => void;
};

function Num({ label, value, min, max, step, onChange, suffix }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <label className="sx-num">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number(value.toFixed(3))}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      {suffix ? <em>{suffix}</em> : null}
    </label>
  );
}

function Section({ title, children, onReset }: { title: string; children: ReactNode; onReset?: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="sx-sec">
      <header>
        <button type="button" className="sx-sec__toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? '▾' : '▸'} {title}
        </button>
        {onReset ? (
          <button type="button" className="sx-link" onClick={onReset} title="Reset this filter">
            ↺
          </button>
        ) : null}
      </header>
      {open ? <div className="sx-sec__body">{children}</div> : null}
    </section>
  );
}

function Inspector(p: Props) {
  const { clip, media } = p;
  const m = clip?.type === 'media' ? media.get(clip.mediaId) : undefined;
  const visual = clip && (clip.type !== 'media' || (m && m.kind !== 'audio'));
  const track = clip ? p.project.tracks.find((t) => t.id === clip.trackId) : undefined;
  const onVideoTrack = track?.kind === 'video';
  const hasSound = clip?.type === 'media' && m?.hasAudio && m.kind !== 'image';
  const neighbors = clip ? clipNeighbors(p.project, clip) : { prev: null, next: null, ovIn: 0, ovOut: 0 };
  const sameTrackClips = clip ? trackClips(p.project, clip.trackId) : [];
  const xfadePartner = neighbors.prev ?? neighbors.next;
  const xfadeValue = neighbors.prev ? neighbors.ovIn : neighbors.ovOut;
  const xfadeMax = clip && xfadePartner ? Math.max(0.1, Number(Math.min(MAX_CROSSFADE, clipDur(clip) * 0.8, clipDur(xfadePartner) * 0.8).toFixed(2))) : 0;

  const setF = (patch: Partial<Filters>, label: string, key: string) => {
    if (!clip) return;
    p.onClip({ ...clip, filters: { ...clip.filters, ...patch } } as Clip, label, `${clip.id}:${key}`);
  };
  const reset = (keys: (keyof Filters)[], label: string) => {
    if (!clip) return;
    const patch: Partial<Filters> = {};
    for (const k of keys) (patch as Record<string, unknown>)[k] = DEFAULT_FILTERS[k];
    p.onClip({ ...clip, filters: { ...clip.filters, ...patch } } as Clip, label);
  };

  const tabs: [Tab, string][] = [
    ['filters', 'Filters'],
    ['properties', 'Properties'],
    ['export', 'Export'],
    ['history', 'History'],
  ];

  return (
    <aside className="sx-dock">
      <nav className="sx-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={p.tab === id} className={p.tab === id ? 'is-on' : ''} onClick={() => p.onTab(id)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="sx-dock__body">
        {p.tab === 'filters' ? (
          !clip ? (
            <p className="sx-hint">Select a clip on the timeline to add filters.</p>
          ) : (
            <>
              <p className="sx-dock__title">{clip.type === 'media' ? (m?.name ?? 'Missing file') : clip.type === 'text' ? 'Text clip' : 'Colour clip'}</p>
              {clip.type === 'text' ? (
                <Section title="Text">
                  <textarea
                    className="sx-input"
                    rows={3}
                    value={clip.text}
                    onChange={(e) => p.onClip({ ...clip, text: e.target.value.slice(0, 300) || ' ' }, 'Edit text', `${clip.id}:text`)}
                  />
                  <Num label="Font size" value={clip.fontSize} min={12} max={300} step={1} onChange={(v) => p.onClip({ ...clip, fontSize: v }, 'Font size', `${clip.id}:fs`)} />
                  <label className="sx-row">
                    Colour <input type="color" value={clip.color} onChange={(e) => p.onClip({ ...clip, color: e.target.value }, 'Text colour', `${clip.id}:col`)} />
                    <input type="checkbox" checked={clip.outline} onChange={(e) => p.onClip({ ...clip, outline: e.target.checked }, 'Text outline')} /> Outline
                  </label>
                  <label className="sx-row">
                    <input type="checkbox" checked={clip.box} onChange={(e) => p.onClip({ ...clip, box: e.target.checked }, 'Text box')} /> Background box
                    <input type="color" value={clip.boxColor} onChange={(e) => p.onClip({ ...clip, boxColor: e.target.value }, 'Box colour', `${clip.id}:boxcol`)} />
                  </label>
                </Section>
              ) : null}
              {clip.type === 'color' ? (
                <Section title="Colour">
                  <label className="sx-row">
                    Colour <input type="color" value={clip.color} onChange={(e) => p.onClip({ ...clip, color: e.target.value }, 'Colour', `${clip.id}:col`)} />
                  </label>
                </Section>
              ) : null}
              {visual && onVideoTrack ? (
                <>
                  <Section title="Size & Position" onReset={() => reset(['x', 'y', 'w', 'h', 'sizeMode'], 'Reset size & position')}>
                    <div className="sx-row sx-wrap">
                      {POSITION_PRESETS.map((pr) => (
                        <button key={pr.label} type="button" className="sx-chip" onClick={() => p.onClip({ ...clip, filters: { ...clip.filters, ...pr.f } } as Clip, `Position: ${pr.label}`)}>
                          {pr.label}
                        </button>
                      ))}
                    </div>
                    <Num label="X (centre)" value={clip.filters.x} min={-0.5} max={1.5} step={0.005} onChange={(v) => setF({ x: v }, 'Position X', 'x')} />
                    <Num label="Y (centre)" value={clip.filters.y} min={-0.5} max={1.5} step={0.005} onChange={(v) => setF({ y: v }, 'Position Y', 'y')} />
                    <Num label="Width" value={clip.filters.w} min={0.02} max={3} step={0.005} onChange={(v) => setF({ w: v }, 'Width', 'w')} />
                    <Num label="Height" value={clip.filters.h} min={0.02} max={3} step={0.005} onChange={(v) => setF({ h: v }, 'Height', 'h')} />
                    {clip.type === 'media' ? (
                      <div className="sx-row">
                        Size mode
                        {(['fit', 'fill', 'stretch'] as const).map((s) => (
                          <label key={s}>
                            <input type="radio" checked={clip.filters.sizeMode === s} onChange={() => setF({ sizeMode: s }, `Size mode ${s}`, 'sm')} /> {s}
                          </label>
                        ))}
                      </div>
                    ) : null}
                  </Section>
                  {clip.type === 'media' ? (
                    <Section title="Crop" onReset={() => reset(['cropL', 'cropR', 'cropT', 'cropB'], 'Reset crop')}>
                      <Num label="Left" value={clip.filters.cropL} min={0} max={0.45} step={0.005} onChange={(v) => setF({ cropL: v }, 'Crop', 'cl')} />
                      <Num label="Right" value={clip.filters.cropR} min={0} max={0.45} step={0.005} onChange={(v) => setF({ cropR: v }, 'Crop', 'cr')} />
                      <Num label="Top" value={clip.filters.cropT} min={0} max={0.45} step={0.005} onChange={(v) => setF({ cropT: v }, 'Crop', 'ct')} />
                      <Num label="Bottom" value={clip.filters.cropB} min={0} max={0.45} step={0.005} onChange={(v) => setF({ cropB: v }, 'Crop', 'cb')} />
                    </Section>
                  ) : null}
                  <Section title="Opacity & Fade video" onReset={() => reset(['opacity', 'fadeIn', 'fadeOut'], 'Reset opacity & fades')}>
                    <Num label="Opacity" value={clip.filters.opacity} min={0} max={1} step={0.01} onChange={(v) => setF({ opacity: v }, 'Opacity', 'op')} />
                    <Num label="Fade in" value={clip.filters.fadeIn} min={0} max={Math.min(10, clipDur(clip))} step={0.05} suffix="s" onChange={(v) => setF({ fadeIn: v }, 'Fade in', 'fi')} />
                    <Num label="Fade out" value={clip.filters.fadeOut} min={0} max={Math.min(10, clipDur(clip))} step={0.05} suffix="s" onChange={(v) => setF({ fadeOut: v }, 'Fade out', 'fo')} />
                  </Section>
                  {sameTrackClips.length >= 2 && xfadePartner ? (
                    <Section title="Transition (Crossfade)" onReset={() => p.onCrossfade(0)}>
                      <div className="sx-row sx-wrap">
                        {[0, 0.3, 0.5, 1, 1.5]
                          .filter((d) => d === 0 || d <= xfadeMax + 1e-6)
                          .map((d) => (
                            <button
                              key={d}
                              type="button"
                              className={`sx-chip ${Math.abs(xfadeValue - d) < 0.03 ? 'is-on' : ''}`}
                              onClick={() => p.onCrossfade(d)}
                            >
                              {d === 0 ? 'Off' : `${d}s`}
                            </button>
                          ))}
                      </div>
                      <Num
                        label="Crossfade"
                        value={xfadeValue}
                        min={0}
                        max={xfadeMax}
                        step={0.05}
                        suffix="s"
                        onChange={(v) => p.onCrossfade(v, `${clip.id}:xfade`)}
                      />
                      <p className="sx-hint">Overlaps with the {neighbors.prev ? 'previous' : 'next'} clip on {track?.name} for a smooth video & audio dissolve.</p>
                    </Section>
                  ) : null}
                  {clip.type !== 'text' ? (
                    <Section title="Colour grading" onReset={() => reset(['brightness', 'contrast', 'saturation', 'grayscale'], 'Reset colour')}>
                      <Num label="Brightness" value={clip.filters.brightness} min={-1} max={1} step={0.01} onChange={(v) => setF({ brightness: v }, 'Brightness', 'br')} />
                      <Num label="Contrast" value={clip.filters.contrast} min={0} max={3} step={0.01} onChange={(v) => setF({ contrast: v }, 'Contrast', 'ct2')} />
                      <Num label="Saturation" value={clip.filters.saturation} min={0} max={3} step={0.01} onChange={(v) => setF({ saturation: v }, 'Saturation', 'sat')} />
                      <label className="sx-row">
                        <input type="checkbox" checked={clip.filters.grayscale} onChange={(e) => setF({ grayscale: e.target.checked }, 'Grayscale', 'gs')} /> Black & white
                      </label>
                    </Section>
                  ) : null}
                  {clip.type === 'media' ? (
                    <Section title="Blur, Rotate & Flip" onReset={() => reset(['blur', 'rotate', 'hflip', 'vflip'], 'Reset blur & rotate')}>
                      <Num label="Blur" value={clip.filters.blur} min={0} max={40} step={0.5} onChange={(v) => setF({ blur: v }, 'Blur', 'bl')} />
                      <div className="sx-row">
                        Rotate
                        {([0, 90, 180, 270] as const).map((r) => (
                          <label key={r}>
                            <input type="radio" checked={clip.filters.rotate === r} onChange={() => setF({ rotate: r }, `Rotate ${r}°`, 'rot')} /> {r}°
                          </label>
                        ))}
                      </div>
                      <label className="sx-row">
                        <input type="checkbox" checked={clip.filters.hflip} onChange={(e) => setF({ hflip: e.target.checked }, 'Mirror', 'hf')} /> Mirror
                        <input type="checkbox" checked={clip.filters.vflip} onChange={(e) => setF({ vflip: e.target.checked }, 'Flip', 'vf')} /> Upside down
                      </label>
                    </Section>
                  ) : null}
                </>
              ) : null}
              {hasSound ? (
                <Section title="Audio" onReset={() => reset(['volume', 'audioFadeIn', 'audioFadeOut'], 'Reset audio')}>
                  <Num label="Volume" value={clip.filters.volume} min={0} max={4} step={0.01} suffix={`${Math.round(clip.filters.volume * 100)}%`} onChange={(v) => setF({ volume: v }, 'Volume', 'vol')} />
                  <Num label="Fade in" value={clip.filters.audioFadeIn} min={0} max={Math.min(10, clipDur(clip))} step={0.05} suffix="s" onChange={(v) => setF({ audioFadeIn: v }, 'Audio fade in', 'afi')} />
                  <Num label="Fade out" value={clip.filters.audioFadeOut} min={0} max={Math.min(10, clipDur(clip))} step={0.05} suffix="s" onChange={(v) => setF({ audioFadeOut: v }, 'Audio fade out', 'afo')} />
                  <p className="sx-hint">Preview volume stops at 100%; the export uses the full value.</p>
                </Section>
              ) : null}
              {clip.type === 'media' && m && m.kind !== 'image' ? (
                <Section title="Speed" onReset={() => p.onClip({ ...clip, speed: 1 }, 'Reset speed')}>
                  <div className="sx-row sx-wrap">
                    {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((s) => (
                      <button key={s} type="button" className={`sx-chip ${clip.speed === s ? 'is-on' : ''}`} onClick={() => p.onClip({ ...clip, speed: s }, `Speed ${s}x`)}>
                        {s}x
                      </button>
                    ))}
                  </div>
                  <p className="sx-hint">Changing speed changes the clip length on the timeline. Check that it does not run into the next clip.</p>
                </Section>
              ) : null}
            </>
          )
        ) : null}

        {p.tab === 'properties' ? (
          clip ? (
            <div className="sx-props">
              <p className="sx-dock__title">{clip.type === 'media' ? (m?.name ?? 'Missing file') : clip.type === 'text' ? 'Text clip' : 'Colour clip'}</p>
              <dl>
                <dt>Track</dt>
                <dd>{track?.name}</dd>
                <dt>Starts</dt>
                <dd>{short(clip.start)}</dd>
                <dt>Length</dt>
                <dd>{short(clipDur(clip))}</dd>
                {clip.type === 'media' ? (
                  <>
                    <dt>Source in / out</dt>
                    <dd>
                      {short(clip.in)} / {short(clip.out)}
                    </dd>
                    <dt>Speed</dt>
                    <dd>{clip.speed}x</dd>
                  </>
                ) : null}
              </dl>
              {clip.type === 'media' ? (
                <div className="sx-row sx-wrap">
                  <Num label="In (s)" value={clip.in} min={0} max={Math.max(0, clip.out - 0.05)} step={0.01} onChange={(v) => p.onClip({ ...clip, in: v }, 'Clip in', `${clip.id}:in`)} />
                  <Num
                    label="Out (s)"
                    value={clip.out}
                    min={clip.in + 0.05}
                    max={m && m.kind !== 'image' && m.duration > 0 ? m.duration : 3600}
                    step={0.01}
                    onChange={(v) => p.onClip({ ...clip, out: v }, 'Clip out', `${clip.id}:out`)}
                  />
                  <button type="button" className="sx-chip" onClick={() => p.onClip({ ...clip, start: Math.max(0, p.getTime()) }, 'Move to playhead')}>
                    Move start to playhead
                  </button>
                </div>
              ) : (
                <Num label="Length (s)" value={clip.duration} min={0.1} max={3600} step={0.1} onChange={(v) => p.onClip({ ...clip, duration: v }, 'Clip length', `${clip.id}:dur`)} />
              )}
              {m ? <MediaInfo m={m} onLicense={p.onLicense} /> : null}
            </div>
          ) : p.selectedMedia ? (
            <MediaInfo m={p.selectedMedia} onLicense={p.onLicense} />
          ) : (
            <p className="sx-hint">Select a clip or a playlist item.</p>
          )
        ) : null}

        {p.tab === 'export' ? (
          <div className="sx-export">
            <p className="sx-hint">Video mode (size) is set in the toolbar. The export renders every track with its filters using FFmpeg on this laptop.</p>
            <div className="sx-row sx-wrap">
              {(Object.keys(QUALITY) as QualityKey[]).map((q) => (
                <label key={q}>
                  <input type="radio" checked={p.quality === q} onChange={() => p.onQuality(q)} /> {QUALITY[q].label}
                </label>
              ))}
            </div>
            {p.job?.status === 'running' ? (
              <>
                <div className="sx-progress">
                  <span style={{ width: `${Math.round(p.job.progress * 100)}%` }} />
                </div>
                <div className="sx-row">
                  Exporting {Math.round(p.job.progress * 100)}% {p.job.encoder ? `(${p.job.encoder === 'h264_nvenc' ? 'GPU NVENC' : 'CPU x264'})` : ''}
                  <button type="button" className="sx-btn" onClick={p.onCancelExport}>
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <button type="button" className="sx-btn sx-btn--primary" disabled={!p.project.clips.length} onClick={p.onExport}>
                Export MP4
              </button>
            )}
            {p.job?.status === 'failed' ? <p className="sx-err">Export failed: {p.job.error}</p> : null}
            {p.unknownLicences.length ? <p className="sx-err">Licence UNKNOWN: {p.unknownLicences.map((x) => x.name).join(', ')}. Set it (Properties) before sending to approvals.</p> : null}
            <h4>Exports</h4>
            {!p.exports.length ? <p className="sx-hint">No exports yet.</p> : null}
            <ul className="sx-list">
              {p.exports.slice(0, 12).map((e) => (
                <li key={e.id}>
                  <strong>{e.name}</strong>
                  <span className="sx-hint">
                    {short(e.duration)} · {(e.size / 1024 / 1024).toFixed(1)} MB · {e.width ?? '?'}×{e.height ?? '?'} · {e.encoder === 'h264_nvenc' ? 'GPU' : 'CPU'}
                  </span>
                  <div className="sx-row sx-wrap">
                    <button type="button" className="sx-chip" onClick={() => p.onWatch(e)}>
                      Watch
                    </button>
                    <a className="sx-chip" href={exportUrl(e.id, true)}>
                      Download
                    </a>
                    <button type="button" className="sx-chip" onClick={() => p.onApprovals(e)}>
                      Send to approvals
                    </button>
                    <button type="button" className="sx-chip" onClick={() => p.onDeleteExport(e)}>
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {p.tab === 'history' ? (
          <ol className="sx-history">
            <li className={p.history.index === -1 ? 'is-on' : ''}>
              <button type="button" onClick={() => p.onHistory(-1)}>
                Opened project
              </button>
            </li>
            {p.history.labels.map((l, i) => (
              <li key={i} className={i === p.history.index ? 'is-on' : i > p.history.index ? 'is-future' : ''}>
                <button type="button" onClick={() => p.onHistory(i)}>
                  {l}
                </button>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </aside>
  );
}

function MediaInfo({ m, onLicense }: { m: MediaItem; onLicense: (m: MediaItem, l: License) => void }) {
  return (
    <div className="sx-props">
      <p className="sx-dock__title">{m.name}</p>
      <dl>
        <dt>Type</dt>
        <dd>{m.kind}</dd>
        {m.kind !== 'image' ? (
          <>
            <dt>Length</dt>
            <dd>{short(m.duration)}</dd>
          </>
        ) : null}
        {m.width ? (
          <>
            <dt>Size</dt>
            <dd>
              {m.width}×{m.height}
            </dd>
          </>
        ) : null}
        <dt>Sound</dt>
        <dd>{m.hasAudio ? 'yes' : 'no'}</dd>
        <dt>File size</dt>
        <dd>{(m.size / 1024 / 1024).toFixed(1)} MB</dd>
      </dl>
      <label className="sx-row">
        Licence
        <select className="sx-input" value={m.license} onChange={(e) => onLicense(m, e.target.value as License)}>
          {LICENSES.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export default memo(Inspector);
