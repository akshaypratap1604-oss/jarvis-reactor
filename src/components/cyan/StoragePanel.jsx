import React from 'react';
import { HardDrive } from 'lucide-react';
import CyanPanel from './CyanPanel';

const TOTAL_GB = 512;

export default function StoragePanel({ telemetry }) {
  const usedPercent = Math.min(100, Math.max(0, Number(telemetry.storage) || 0));
  const used = (TOTAL_GB * usedPercent) / 100;
  const free = TOTAL_GB - used;

  return (
    <CyanPanel
      title="Storage"
      subtitle="Encrypted local vault"
      badge={`${Math.round(usedPercent)}% USED`}
      className="cyan-storage-panel"
    >
      <div className="cyan-storage-top">
        <span className="cyan-storage-icon">
          <HardDrive size={15} aria-hidden="true" />
        </span>
        <div className="cyan-storage-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPercent)} aria-label="Storage used">
          <span className="cyan-storage-fill" style={{ width: `${usedPercent}%` }} />
        </div>
      </div>

      <dl className="cyan-storage-grid">
        <div>
          <dt>Total</dt>
          <dd>{TOTAL_GB} GB</dd>
        </div>
        <div>
          <dt>Used</dt>
          <dd>{used.toFixed(1)} GB</dd>
        </div>
        <div>
          <dt>Free</dt>
          <dd>{free.toFixed(1)} GB</dd>
        </div>
      </dl>
    </CyanPanel>
  );
}
