import React from 'react';
import { Cpu, HardDrive, MemoryStick, Zap } from 'lucide-react';
import CyanPanel from './CyanPanel';
import Gauge from './Gauge';
import CpuChart from './CpuChart';

export default function PerformancePanel({ telemetry }) {
  const gauges = [
    { id: 'cpu', label: 'CPU', value: telemetry.cpu, Icon: Cpu },
    { id: 'gpu', label: 'GPU', value: telemetry.gpu, Icon: Zap },
    { id: 'ram', label: 'RAM', value: telemetry.ram, Icon: MemoryStick },
    { id: 'storage', label: 'Storage', value: telemetry.storage, Icon: HardDrive },
  ];

  return (
    <CyanPanel
      title="System Performance"
      subtitle="Live host telemetry"
      badge="LIVE"
      badgeTone="live"
      badgePulse
      className="cyan-performance-panel"
    >
      <div className="cyan-gauge-grid">
        {gauges.map((gauge) => (
          <Gauge key={gauge.id} {...gauge} />
        ))}
      </div>

      <div className="cyan-chart-block">
        <div className="cyan-chart-head">
          <span className="cyan-chart-title">CPU USAGE</span>
          <span className="cyan-chart-window">LAST 60s</span>
          <span className="cyan-chart-current">{Math.round(telemetry.cpu)}%</span>
        </div>
        <CpuChart data={telemetry.cpuHistory} />
        <div className="cyan-chart-axis">
          <span>-60s</span>
          <span>-30s</span>
          <span>now</span>
        </div>
      </div>
    </CyanPanel>
  );
}
