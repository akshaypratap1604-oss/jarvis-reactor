import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { mockDrive, mockFiles } from '../../data/mock.js';
import Panel from './Panel';
import ProgressBar from './ProgressBar';

const baseName = (path) => path.trim().split(/[\\/]/).filter(Boolean).pop() || '';

export default function DrivePanel({ order }) {
  const [files, setFiles] = useState(() => mockFiles.map((file) => ({ ...file })));
  const [used, setUsed] = useState(mockDrive.used);
  const [path, setPath] = useState('');
  const [notice, setNotice] = useState('');
  const noticeTimerRef = useRef(null);

  const percent = useMemo(
    () => Math.min(100, Math.max(0, (used / mockDrive.total) * 100)),
    [used]
  );

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const flashNotice = (message) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(''), 3200);
  };

  const handleUpload = (event) => {
    event.preventDefault();
    const name = baseName(path);
    if (!name) return;

    const sizeMb = 4 + ((name.length * 7) % 38);
    const sizeLabel = `${sizeMb.toFixed(1)} MB`;

    setFiles((current) => [
      { id: `file-${Date.now()}`, name, size: sizeLabel, type: 'FILE' },
      ...current,
    ]);
    setUsed((current) => Math.min(mockDrive.total, current + sizeMb / 1024));
    setPath('');
    flashNotice(`Upload queued: ${name}`);
  };

  const handleDownload = (file) => {
    flashNotice(`Download queued: ${file.name}`);
  };

  return (
    <Panel
      title="Drive Storage"
      subtitle="Encrypted local vault"
      order={order}
      className="hud-drive"
      actions={<span className="hud-badge">{Math.round(percent)}% USED</span>}
    >
      <div className="drive-usage">
        <div className="hud-row-between">
          <span className="hud-label">Storage</span>
          <span className="hud-value">
            {used.toFixed(1)} GB / {mockDrive.total.toFixed(1)} GB
          </span>
        </div>
        <ProgressBar value={percent} label="Drive storage used" tone={percent > 85 ? 'warn' : 'accent'} />
      </div>

      <ul className="hud-list hud-scroll hud-list--files" aria-label="Stored files">
        {files.map((file) => (
          <li key={file.id} className="file-row">
            <div className="file-main">
              <span className="file-name">{file.name}</span>
              <span className="file-meta">
                {file.type} · {file.size}
              </span>
            </div>
            <button
              type="button"
              className="hud-icon-btn hud-icon-btn--ghost"
              onClick={() => handleDownload(file)}
              aria-label={`Download ${file.name}`}
            >
              <Download size={14} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>

      <form className="hud-inline-form" onSubmit={handleUpload}>
        <label className="hud-visually-hidden" htmlFor="hud-drive-path">
          File path to upload
        </label>
        <input
          id="hud-drive-path"
          className="hud-input"
          type="text"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder="Enter file path..."
          autoComplete="off"
        />
        <button type="submit" className="hud-btn" disabled={!path.trim()}>
          <Upload size={15} aria-hidden="true" />
          Upload
        </button>
      </form>

      <div className="hud-feedback" aria-live="polite">
        {notice}
      </div>
    </Panel>
  );
}
