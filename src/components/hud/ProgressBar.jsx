import React, { useEffect, useState } from 'react';

const TONES = new Set(['accent', 'ok', 'warn', 'danger']);

export default function ProgressBar({
  value = 0,
  label,
  valueText,
  tone = 'accent',
  className = '',
}) {
  const clamped = Math.min(100, Math.max(0, Number(value) || 0));
  const [width, setWidth] = useState(0);
  const toneClass = TONES.has(tone) ? tone : 'accent';

  useEffect(() => {
    const frame = requestAnimationFrame(() => setWidth(clamped));
    return () => cancelAnimationFrame(frame);
  }, [clamped]);

  return (
    <div className={`hud-meter ${className}`.trim()}>
      <div
        className="hud-meter-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        aria-label={label || 'Progress'}
      >
        <span
          className={`hud-meter-fill hud-meter-fill--${toneClass}`}
          style={{ width: `${width}%` }}
        />
      </div>
      {valueText ? <span className="hud-meter-value">{valueText}</span> : null}
    </div>
  );
}
