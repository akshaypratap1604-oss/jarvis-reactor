import React from 'react';
import { Radio } from 'lucide-react';
import CyanPanel from './CyanPanel';

const NODES = [
  [88, 78],
  [110, 66],
  [132, 80],
  [78, 104],
  [142, 104],
  [96, 126],
  [124, 128],
  [110, 154],
];

const SYSTEMS = [
  { label: 'Voice Recognition', value: 'Online', tone: 'ok' },
  { label: 'Data Analysis', value: 'Online', tone: 'ok' },
  { label: 'Learning Model', value: 'Running', tone: 'active' },
  { label: 'System Health', value: 'Optimal', tone: 'ok' },
];

export default function BrainPanel() {
  return (
    <CyanPanel
      title="AI Brain"
      subtitle="Neural core"
      badge="ACTIVE"
      badgeTone="live"
      badgePulse
      className="cyan-brain-panel"
    >
      <div className="cyan-brain-visual" aria-hidden="true">
        <span className="cyan-brain-halo" />
        <svg viewBox="0 0 220 220" role="img" aria-label="Holographic neural head projection">
          <defs>
            <radialGradient id="cyanBrainGlow" cx="50%" cy="42%" r="60%">
              <stop offset="0%" stopColor="#7ff4ff" stopOpacity="0.55" />
              <stop offset="55%" stopColor="#19c8ff" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#19c8ff" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="cyanBrainLine" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#8ff8ff" />
              <stop offset="100%" stopColor="#00a8ff" />
            </linearGradient>
          </defs>

          <circle cx="110" cy="110" r="96" fill="url(#cyanBrainGlow)" />
          <circle className="cyan-brain-ring" cx="110" cy="110" r="93" />
          <circle className="cyan-brain-ring cyan-brain-ring--dashed" cx="110" cy="110" r="78" />
          <circle className="cyan-brain-ring cyan-brain-ring--inner" cx="110" cy="110" r="58" />

          <g className="cyan-brain-head">
            <path
              className="cyan-brain-outline"
              d="M110 35c-28 0-48 22-48 51v32c0 13 8 24 20 28l5 2 2 18c1 10 9 17 19 17h4c10 0 18-7 19-17l2-18 5-2c12-4 20-15 20-28V86c0-29-20-51-48-51Z"
            />
            <path className="cyan-brain-detail" d="M86 84c4-4 10-5 15-3M119 81c5-2 11-1 15 3" />
            <path className="cyan-brain-detail" d="M92 88h6M122 88h6" />
            <path className="cyan-brain-detail" d="M110 92v18l-7 6h14" />
            <path className="cyan-brain-detail" d="M98 134c7 5 17 5 24 0" />
            <path className="cyan-brain-detail" d="M80 92c-5 6-6 14-3 21M140 92c5 6 6 14 3 21" />
            <path className="cyan-brain-detail" d="M70 58l-10-10M150 58l10-10M66 120l-13 7M154 120l13 7" />
          </g>

          <g className="cyan-brain-net">
            {NODES.map(([x, y], index) => {
              const next = NODES[(index + 1) % NODES.length];
              return (
                <line
                  key={`net-${index}`}
                  x1={x}
                  y1={y}
                  x2={next[0]}
                  y2={next[1]}
                  style={{ animationDelay: `${index * 0.18}s` }}
                />
              );
            })}
            {NODES.map(([x, y], index) => (
              <circle key={`node-${index}`} cx={x} cy={y} r="2.6" style={{ animationDelay: `${index * 0.22}s` }} />
            ))}
          </g>
        </svg>
        <span className="cyan-brain-scan" />
      </div>

      <ul className="cyan-brain-list" aria-label="AI brain subsystems">
        {SYSTEMS.map((system) => (
          <li key={system.label}>
            <span className={`cyan-status-led is-${system.tone}`} aria-hidden="true" />
            <span className="cyan-brain-label">{system.label}</span>
            <span className={`cyan-brain-value is-${system.tone}`}>{system.value}</span>
          </li>
        ))}
      </ul>

      <p className="cyan-brain-caption">
        <Radio size={13} aria-hidden="true" />
        Jarvis is always with you...
      </p>
    </CyanPanel>
  );
}
