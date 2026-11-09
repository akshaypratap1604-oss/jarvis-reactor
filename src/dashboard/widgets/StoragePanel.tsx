import { memo, useEffect, useState } from 'react';
import { Database, Download } from 'lucide-react';
import { api, formatBytes, type DriveListing } from '../../lib/api';
import { useJarvisStore } from '../../store/jarvis';
import Modal from '../Modal';
import Panel from '../Panel';

/** STORAGE: real disk usage from the shared /ws system stats (no extra polling). */
function StoragePanel({ order }: { order: number }) {
  const disk = useJarvisStore((s) => s.system?.disk ?? null);
  const [details, setDetails] = useState(false);
  const has = Boolean(disk && disk.totalBytes);
  const pct = has ? disk!.usedPercent : 0;
  const tone = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';

  return (
    <Panel
      id="storage"
      icon={Database}
      title="Storage"
      order={order}
      className="dp-storage2"
      badge={
        <button type="button" className="dp-chip-btn" onClick={() => setDetails(true)}>
          Details
        </button>
      }
    >
      {has ? (
        <>
          <p className="dp-storage2__line dp-num">
            <strong>{formatBytes(disk!.usedBytes)}</strong> / {formatBytes(disk!.totalBytes)} <span>({Math.round(pct)}%)</span>
            <span className="dp-storage2__free"> · {formatBytes(disk!.totalBytes - disk!.usedBytes)} free</span>
          </p>
          <div className={`dp-bar is-${tone}`} role="meter" aria-label="Disk used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <dl className="dp-storage2__legend">
            <div>
              <dt>
                <span className="dp-legend dp-legend--used" aria-hidden="true" /> Used
              </dt>
              <dd className="dp-num">{formatBytes(disk!.usedBytes)}</dd>
            </div>
            <div>
              <dt>
                <span className="dp-legend dp-legend--free" aria-hidden="true" /> Free
              </dt>
              <dd className="dp-num">{formatBytes(disk!.totalBytes - disk!.usedBytes)}</dd>
            </div>
          </dl>
        </>
      ) : (
        <p className="dp-empty2">Waiting for disk data…</p>
      )}
      {details ? <StorageDetails onClose={() => setDetails(false)} /> : null}
    </Panel>
  );
}

export default memo(StoragePanel);

function StorageDetails({ onClose }: { onClose: () => void }) {
  const disk = useJarvisStore((s) => s.system?.disk ?? null);
  const [drive, setDrive] = useState<DriveListing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.files
      .list(ac.signal)
      .then(setDrive)
      .catch(() => setError('The Jarvis drive is unavailable.'));
    return () => ac.abort();
  }, []);

  return (
    <Modal title="Storage details" onClose={onClose} wide>
      {disk && disk.totalBytes ? (
        <dl className="dp-kv">
          <div>
            <dt>All disks</dt>
            <dd className="dp-num">
              {formatBytes(disk.usedBytes)} used of {formatBytes(disk.totalBytes)} ({Math.round(disk.usedPercent)}%)
            </dd>
          </div>
          <div>
            <dt>Free</dt>
            <dd className="dp-num">{formatBytes(disk.totalBytes - disk.usedBytes)}</dd>
          </div>
          {drive ? (
            <div>
              <dt>Jarvis drive</dt>
              <dd className="dp-num">
                {drive.files.length} file{drive.files.length === 1 ? '' : 's'}, {formatBytes(drive.storage.driveBytes)}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      <h3 className="dp-modal2__sub">Jarvis drive files</h3>
      {error ? (
        <p className="dp-empty2">{error}</p>
      ) : !drive ? (
        <p className="dp-empty2">Loading…</p>
      ) : drive.files.length ? (
        <ul className="dp-files">
          {drive.files.map((f) => (
            <li key={f.name}>
              <span className="dp-files__name">{f.name}</span>
              <span className="dp-num">{formatBytes(f.size)}</span>
              <a className="dp-icon-btn dp-icon-btn--sm" href={api.files.downloadUrl(f.name)} download aria-label={`Download ${f.name}`}>
                <Download size={13} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dp-empty2">No files in the Jarvis drive yet.</p>
      )}
    </Modal>
  );
}
