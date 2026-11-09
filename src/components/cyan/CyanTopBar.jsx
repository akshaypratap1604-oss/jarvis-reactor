import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Power, Settings, X } from 'lucide-react';
import ThemeSwitcher from '../ThemeSwitcher';

const timeLabel = (date) =>
  date.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

const dateLabel = (date) =>
  date
    .toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })
    .toUpperCase();

function NavButton({ active, children, onClick }) {
  return (
    <button
      type="button"
      className={`cyan-nav-link ${active ? 'is-active' : ''}`.trim()}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
    >
      {children}
    </button>
  );
}

export default function CyanTopBar({ now, theme, onThemeChange }) {
  const navigate = useNavigate();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef(null);

  useEffect(() => {
    if (!settingsOpen) return undefined;

    const onPointerDown = (event) => {
      if (settingsRef.current && !settingsRef.current.contains(event.target)) {
        setSettingsOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setSettingsOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [settingsOpen]);

  const focusChat = () => {
    document.getElementById('cyan-chat-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => document.getElementById('cyan-chat-input')?.focus(), 320);
  };

  return (
    <header className="cyan-topbar">
      <div className="cyan-topbar-inner">
        <div className="cyan-brand">
          <span className="cyan-brand-ring" aria-hidden="true">
            <span className="cyan-brand-orbit" />
            <span className="cyan-brand-core" />
          </span>
          <div className="cyan-brand-copy">
            <h1 className="cyan-brand-title">
              JARVIS <span>AI DASHBOARD</span>
            </h1>
            <p className="cyan-brand-sub">Neural command interface · v2.0</p>
          </div>
        </div>

        <nav className="cyan-nav" aria-label="Primary views">
          <NavButton onClick={() => navigate('/')}>Home</NavButton>
          <NavButton onClick={focusChat}>Chat</NavButton>
          <NavButton active onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            Dashboard
          </NavButton>
          <ThemeSwitcher
            value={theme}
            onChange={onThemeChange}
            className="cyan-theme-switcher"
            id="cyan-theme-select"
          />
        </nav>

        <div className="cyan-topbar-actions">
          <span className="cyan-online">
            <span className="cyan-online-dot" aria-hidden="true" />
            ONLINE
          </span>

          <div className="cyan-datetime">
            <span className="cyan-date">{dateLabel(now)}</span>
            <span className="cyan-time">{timeLabel(now)}</span>
          </div>

          <div className="cyan-settings-wrap" ref={settingsRef}>
            <button
              type="button"
              className={`cyan-icon-btn ${settingsOpen ? 'is-active' : ''}`.trim()}
              onClick={() => setSettingsOpen((open) => !open)}
              aria-label="Dashboard settings"
              aria-expanded={settingsOpen}
              title="Dashboard settings"
            >
              {settingsOpen ? <X size={17} aria-hidden="true" /> : <Settings size={17} aria-hidden="true" />}
            </button>

            {settingsOpen ? (
              <div className="cyan-settings-pop" role="dialog" aria-label="Dashboard settings">
                <span className="cyan-settings-title">HUD Theme</span>
                <ThemeSwitcher
                  value={theme}
                  onChange={(next) => {
                    onThemeChange(next);
                    setSettingsOpen(false);
                  }}
                  id="cyan-settings-theme-select"
                />
                <p className="cyan-settings-note">Switch between the Mark VII HUD and this cyan AI interface.</p>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="cyan-icon-btn cyan-power-btn"
            onClick={() => navigate('/')}
            aria-label="Return to reactor"
            title="Power · return to reactor"
          >
            <Power size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}
