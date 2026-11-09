import React from 'react';

export default function Panel({
  title,
  subtitle,
  actions,
  children,
  className = '',
  bodyClassName = '',
  order = 0,
  id,
  ...rest
}) {
  return (
    <section
      id={id}
      className={`hud-panel ${className}`.trim()}
      style={{ '--panel-order': order }}
      {...rest}
    >
      <header className="hud-panel-head">
        <div className="hud-panel-heading">
          <h2 className="hud-panel-title">{title}</h2>
          {subtitle ? <span className="hud-panel-subtitle">{subtitle}</span> : null}
        </div>
        {actions ? <div className="hud-panel-actions">{actions}</div> : null}
      </header>
      <div className="hud-panel-rule" aria-hidden="true" />
      <div className={`hud-panel-body ${bodyClassName}`.trim()}>{children}</div>
    </section>
  );
}
