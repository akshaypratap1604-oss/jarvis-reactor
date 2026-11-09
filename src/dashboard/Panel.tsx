import type { CSSProperties, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

type PanelProps = {
  id: string;
  icon: LucideIcon;
  title: string;
  /** Right side of the header: badges, chips, small buttons. */
  badge?: ReactNode;
  /** Grid area name (see dashboard.css). */
  area?: string;
  /** Position in the staggered fade-in. */
  order?: number;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
};

export default function Panel({ id, icon: Icon, title, badge, area, order = 0, className = '', bodyClassName = '', children }: PanelProps) {
  const headingId = `panel-${id}-title`;
  return (
    <section
      id={`card-${id}`}
      tabIndex={-1}
      className={`dp-panel ${className}`}
      aria-labelledby={headingId}
      style={{ '--i': order, gridArea: area } as CSSProperties}
    >
      <header className="dp-panel__head">
        <Icon className="dp-panel__icon" size={18} strokeWidth={1.75} aria-hidden="true" />
        <h2 id={headingId} className="dp-panel__title">
          {title}
        </h2>
        {badge ? <div className="dp-panel__badge">{badge}</div> : null}
      </header>
      <div className="dp-panel__rule" aria-hidden="true" />
      <div className={`dp-panel__body ${bodyClassName}`}>{children}</div>
    </section>
  );
}

type Tone = 'ok' | 'accent' | 'warn' | 'danger' | 'info' | 'muted';

/** Small uppercase status pill. `pulse` adds a live dot; only use it for active states. */
export function Badge({ tone = 'accent', pulse = false, children, title }: { tone?: Tone; pulse?: boolean; children: ReactNode; title?: string }) {
  return (
    <span className={`dp-badge dp-badge--${tone} ${pulse ? 'is-live' : ''}`} title={title}>
      {pulse ? <span className="dp-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
