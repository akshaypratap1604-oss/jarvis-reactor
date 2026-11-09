import type { ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

export function Loading({ label = 'Loading', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="dp-state" role="status">
      <span className="dp-sr">{label}…</span>
      <div className="dp-skeleton" aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} style={{ width: `${88 - i * 17}%` }} />
        ))}
      </div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="dp-state dp-state--empty">{children}</p>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="dp-state dp-state--error" role="alert">
      <AlertTriangle size={15} aria-hidden="true" />
      <span>{message}</span>
      {onRetry ? (
        <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={onRetry}>
          <RotateCw size={12} aria-hidden="true" /> Retry
        </button>
      ) : null}
    </div>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  pressed,
  disabled,
  className = '',
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`dp-icon-btn ${pressed ? 'is-active' : ''} ${className}`}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

/** Animated horizontal bar (0..100). The fill eases to its value via CSS. */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return (
    <div className="dp-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)}>
      <div className="dp-bar__fill" style={{ transform: `scaleX(${v / 100})` }} />
    </div>
  );
}
