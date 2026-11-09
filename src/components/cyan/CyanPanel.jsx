import React from 'react';

export default function CyanPanel({
  id,
  title,
  subtitle,
  badge,
  badgeTone = 'cyan',
  badgePulse = false,
  actions,
  children,
  className = '',
  bodyClassName = '',
}) {
  return (
    <section id={id} className={`cyan-panel ${className}`.trim()}>
      <header className="cyan-panel-head">
        <div className="cyan-panel-heading">
          <h2 className="cyan-panel-title">{title}</h2>
          {subtitle ? <span className="cyan-panel-subtitle">{subtitle}</span> : null}
        </div>
        <div className="cyan-panel-actions">
          {actions}
          {badge ? (
            <span className={`cyan-badge cyan-badge--${badgeTone} ${badgePulse ? 'is-pulsing' : ''}`.trim()}>
              {badgePulse ? <span className="cyan-badge-dot" aria-hidden="true" /> : null}
              {badge}
            </span>
          ) : null}
        </div>
      </header>
      <div className="cyan-panel-rule" aria-hidden="true" />
      <div className={`cyan-panel-body ${bodyClassName}`.trim()}>{children}</div>
    </section>
  );
}
