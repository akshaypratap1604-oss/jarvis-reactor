import React, { useEffect, useState } from 'react';
import { Battery, Clock, Cpu, Database, HardDrive, Wifi } from 'lucide-react';
import { getSystemStats, sampleSystemStats } from '../../services/system.js';
import Panel from './Panel';
import ProgressBar from './ProgressBar';

const loadTone = (value) => {
  if (value >= 85) return 'danger';
  if (value >= 70) return 'warn';
  return 'accent';
};

const batteryTone = (value) => {
  if (value <= 25) return 'danger';
  if (value <= 45) return 'warn';
  return 'ok';
};

export default function PerformancePanel({ order }) {
  const [stats, setStats] = useState(() => getSystemStats());

  useEffect(() => {
    const timer = setInterval(() => setStats(sampleSystemStats()), 2200);
    return () => clearInterval(timer);
  }, []);

  const rows = [
    { key: 'cpu', label: 'CPU load', value: `${stats.cpu}%`, pct: stats.cpu, tone: loadTone(stats.cpu), Icon: Cpu },
    {
      key: 'memory',
      label: 'Memory usage',
      value: `${stats.memory}%`,
      pct: stats.memory,
      tone: loadTone(stats.memory),
      Icon: Database,
    },
    {
      key: 'disk',
      label: 'Disk usage',
      value: `${stats.disk}%`,
      pct: stats.disk,
      tone: loadTone(stats.disk),
      Icon: HardDrive,
    },
    {
      key: 'battery',
      label: 'Battery',
      value: `${stats.battery}%`,
      pct: stats.battery,
      tone: batteryTone(stats.battery),
      Icon: Battery,
    },
    {
      key: 'network',
      label: 'Network speed',
      value: `${stats.network} Mbps`,
      pct: Math.min(100, (stats.network / 480) * 100),
      tone: 'accent',
      Icon: Wifi,
    },
    {
      key: 'uptime',
      label: 'Uptime',
      value: stats.uptime,
      pct: 42,
      tone: 'accent',
      Icon: Clock,
    },
  ];

  return (
    <Panel
      title="System Performance"
      subtitle="Live host telemetry"
      order={order}
      className="hud-performance"
      actions={
        <span className="hud-state-chip is-live">
          <span className="hud-status-dot" aria-hidden="true" />
          LIVE
        </span>
      }
    >
      <div className="perf-list">
        {rows.map(({ key, label, value, pct, tone, Icon }) => (
          <div key={key} className="perf-row">
            <div className="perf-top">
              <span className="perf-label">
                <Icon size={14} aria-hidden="true" />
                {label}
              </span>
              <span className="hud-value">{value}</span>
            </div>
            <ProgressBar value={pct} label={label} tone={tone} />
          </div>
        ))}
      </div>
    </Panel>
  );
}
