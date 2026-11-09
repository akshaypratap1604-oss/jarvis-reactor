import React, { useEffect, useRef } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { DASHBOARD_THEMES } from '../../lib/dashboardTheme';

export const HUD_THEMES = [
  { id: 'orange', name: 'Orange', color: '#ff8a2b' },
  { id: 'cyan', name: 'Cyan', color: '#35d6ff' },
  { id: 'green', name: 'Green', color: '#4dffb0' },
];

export default function CustomizeDrawer({
  theme,
  dashboardTheme = 'orange',
  widgets,
  widgetLabels,
  onThemeChange,
  onDashboardThemeChange,
  onToggleWidget,
  onReset,
  onClose,
}) {
  const drawerRef = useRef(null);
  const closeRef = useRef(null);

  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusables = drawerRef.current?.querySelectorAll(
        'button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [onClose]);

  return (
    <div
      className="hud-drawer-overlay"
      data-hud-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="hud-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hud-customize-title"
        ref={drawerRef}
      >
        <header className="hud-drawer-head">
          <div>
            <h2 id="hud-customize-title" className="hud-drawer-title">
              Customize HUD
            </h2>
            <p className="hud-drawer-sub">Theme and widget visibility</p>
          </div>
          <button
            type="button"
            className="hud-icon-btn"
            onClick={onClose}
            aria-label="Close customize panel"
            ref={closeRef}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        <div className="hud-drawer-rule" aria-hidden="true" />

        <section className="hud-drawer-section" aria-labelledby="hud-dashboard-theme-label">
          <h3 id="hud-dashboard-theme-label" className="hud-drawer-label">
            Dashboard Experience
          </h3>
          <div className="hud-experience-grid" role="group" aria-labelledby="hud-dashboard-theme-label">
            {DASHBOARD_THEMES.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`hud-experience-option ${dashboardTheme === option.id ? 'active' : ''}`.trim()}
                onClick={() => onDashboardThemeChange?.(option.id)}
                aria-pressed={dashboardTheme === option.id}
              >
                <span className={`hud-experience-preview is-${option.id}`} aria-hidden="true">
                  <span />
                </span>
                <span className="hud-experience-copy">
                  <strong>{option.label}</strong>
                  <small>{option.description}</small>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="hud-drawer-section" aria-labelledby="hud-theme-label">
          <h3 id="hud-theme-label" className="hud-drawer-label">
            Accent Theme
          </h3>
          <div className="hud-theme-grid" role="group" aria-labelledby="hud-theme-label">
            {HUD_THEMES.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`hud-theme-option ${theme === option.id ? 'active' : ''}`.trim()}
                onClick={() => onThemeChange(option.id)}
                aria-pressed={theme === option.id}
                style={{ '--swatch': option.color }}
              >
                <span className="hud-theme-swatch" aria-hidden="true" />
                <span>{option.name}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="hud-drawer-section" aria-labelledby="hud-widgets-label">
          <h3 id="hud-widgets-label" className="hud-drawer-label">
            Visible Widgets
          </h3>
          <div className="hud-widget-list">
            {Object.entries(widgetLabels).map(([key, label]) => (
              <label key={key} className="hud-toggle-row">
                <span>{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(widgets[key])}
                  onChange={() => onToggleWidget(key)}
                />
              </label>
            ))}
          </div>
        </section>

        <div className="hud-drawer-footer">
          <button type="button" className="hud-btn" onClick={onReset}>
            <RotateCcw size={15} aria-hidden="true" />
            Reset Layout
          </button>
          <button type="button" className="hud-btn hud-btn--primary" onClick={onClose}>
            Done
          </button>
        </div>
      </aside>
    </div>
  );
}
