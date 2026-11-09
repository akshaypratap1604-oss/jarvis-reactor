import React from 'react';

const SIZE = 88;
const STROKE = 7;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default function Gauge({ label, value = 0, Icon, id }) {
  const clamped = Math.min(100, Math.max(0, Number(value) || 0));
  const offset = CIRCUMFERENCE * (1 - clamped / 100);
  const gradientId = `cyan-gauge-grad-${id}`;

  return (
    <div className="cyan-gauge">
      <div className="cyan-gauge-ring">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${label} ${Math.round(clamped)} percent`}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#7df9ff" />
              <stop offset="55%" stopColor="#00e5ff" />
              <stop offset="100%" stopColor="#1d7bff" />
            </linearGradient>
          </defs>
          <circle
            className="cyan-gauge-track"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
          />
          <circle
            className="cyan-gauge-value"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
          />
        </svg>
        <div className="cyan-gauge-center">
          <span>
            {Math.round(clamped)}
            <em>%</em>
          </span>
        </div>
      </div>
      <span className="cyan-gauge-label">
        {Icon ? <Icon size={12} aria-hidden="true" /> : null}
        {label}
      </span>
    </div>
  );
}
