import React from 'react';

const WIDTH = 320;
const HEIGHT = 78;
const TOP_PAD = 8;
const BOTTOM_PAD = 8;

export default function CpuChart({ data = [] }) {
  const samples = data.length ? data.slice(-60) : Array.from({ length: 60 }, () => 0);
  const step = samples.length > 1 ? WIDTH / (samples.length - 1) : WIDTH;
  const usableHeight = HEIGHT - TOP_PAD - BOTTOM_PAD;

  const points = samples.map((value, index) => {
    const x = index * step;
    const y = HEIGHT - BOTTOM_PAD - (Math.min(100, Math.max(0, value)) / 100) * usableHeight;
    return [x, y];
  });

  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `0,${HEIGHT} ${line} ${WIDTH},${HEIGHT}`;
  const last = points[points.length - 1] || [0, HEIGHT];

  return (
    <svg
      className="cyan-cpu-chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="CPU usage over the last 60 seconds"
    >
      <defs>
        <linearGradient id="cyanChartFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00e5ff" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#00e5ff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="cyanChartLine" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#00b8ff" />
          <stop offset="100%" stopColor="#8ffaff" />
        </linearGradient>
      </defs>

      {[25, 50, 75].map((level) => {
        const y = HEIGHT - BOTTOM_PAD - (level / 100) * usableHeight;
        return <line key={level} className="cyan-chart-grid" x1="0" y1={y} x2={WIDTH} y2={y} />;
      })}

      <polygon points={area} fill="url(#cyanChartFill)" />
      <polyline className="cyan-chart-line" points={line} fill="none" stroke="url(#cyanChartLine)" />
      <circle className="cyan-chart-dot" cx={last[0]} cy={last[1]} r="2.6" />
    </svg>
  );
}
