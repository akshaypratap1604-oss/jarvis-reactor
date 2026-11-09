import { memo, useRef, useState } from 'react';
import { LICENSES, short, thumbUrl, waveUrl, type License, type MediaItem } from './model';

/** Playlist (media bin): thumbnails, upload button, drop files from the computer, drag items to the timeline. */

type Props = {
  media: MediaItem[];
  selectedId: string | null;
  uploads: { name: string; progress: number; error?: string }[];
  defaultLicense: License;
  onDefaultLicense: (l: License) => void;
  onSelect: (m: MediaItem) => void;
  onAppend: (m: MediaItem) => void;
  onUpload: (files: File[]) => void;
  onDelete: (m: MediaItem) => void;
};

function Playlist(p: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <section
      className={`sx-playlist ${over ? 'is-over' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        p.onUpload(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="sx-panel__head">
        <strong>Playlist</strong>
        <span style={{ flex: 1 }} />
        <select className="sx-input sx-input--sm" title="Licence for new uploads" value={p.defaultLicense} onChange={(e) => p.onDefaultLicense(e.target.value as License)}>
          {LICENSES.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <button type="button" className="sx-btn sx-btn--primary sx-btn--sm" onClick={() => fileRef.current?.click()}>
          + Add files
        </button>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          accept="video/*,image/*,audio/*,.mkv"
          onChange={(e) => {
            if (e.target.files?.length) p.onUpload(Array.from(e.target.files));
            e.target.value = '';
          }}
        />
      </header>
      {p.uploads.map((u, i) => (
        <div key={`${u.name}-${i}`} className="sx-hint">
          {u.name}: {u.error ? `⚠️ ${u.error}` : u.progress >= 1 ? 'processing…' : `${Math.round(u.progress * 100)}%`}
        </div>
      ))}
      {!p.media.length ? <p className="sx-hint">Add videos, photos and music (or drop them here). Then drag them onto the timeline, or double-click to append.</p> : null}
      <div className="sx-grid">
        {p.media.map((m) => (
          <div
            key={m.id}
            className={`sx-tile ${p.selectedId === m.id ? 'is-sel' : ''}`}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-jarvis-media', m.id);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => p.onSelect(m)}
            onDoubleClick={() => p.onAppend(m)}
            title={`${m.name} · double-click to append to the timeline`}
          >
            <div
              className={`sx-tile__img sx-tile__img--${m.kind}`}
              style={
                m.kind === 'audio'
                  ? { backgroundImage: m.hasAudio ? `url(${waveUrl(m.id)})` : undefined }
                  : { backgroundImage: `url(${thumbUrl(m.id)})`, backgroundSize: m.kind === 'video' ? '1000% 100%' : 'cover' }
              }
            >
              {m.kind === 'audio' ? <span>🎵</span> : null}
              <span className="sx-tile__dur">{m.kind === 'image' ? 'photo' : short(m.duration)}</span>
              <span className={`sx-lic sx-lic--${m.license}`}>{m.license}</span>
            </div>
            <div className="sx-tile__name">{m.name}</div>
            <button
              type="button"
              className="sx-tile__del"
              aria-label={`Delete ${m.name}`}
              onClick={(e) => {
                e.stopPropagation();
                p.onDelete(m);
              }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export default memo(Playlist);
