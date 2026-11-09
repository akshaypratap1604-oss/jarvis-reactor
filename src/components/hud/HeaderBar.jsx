import React from 'react';
import { Activity, Mic, MicOff, Palette } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useVoiceState } from '../../context/VoiceStateContext';
import ThemeSwitcher from '../ThemeSwitcher';
import {
  getDashboardPath,
  getDashboardThemeFromPath,
  readDashboardTheme,
  saveDashboardTheme,
} from '../../lib/dashboardTheme';

function TabButton({ active, children, onClick, current }) {
  return (
    <button
      type="button"
      className={`hud-tab ${active ? 'active' : ''}`.trim()}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export default function HeaderBar({ onOpenCustomize }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { voiceOn, toggleVoice } = useVoiceState();

  const isChat = location.pathname === '/dashboard' && searchParams.get('focus') === 'chat';
  const activeTab = location.pathname === '/' ? 'home' : isChat ? 'chat' : 'dashboard';
  const dashboardTheme = getDashboardThemeFromPath(location.pathname);

  const handleDashboardThemeChange = (nextTheme) => {
    const saved = saveDashboardTheme(nextTheme);
    navigate(getDashboardPath(saved));
  };

  return (
    <header className="hud-header">
      <div className="hud-header-inner">
        <div className="hud-brand">
          <div className="hud-brand-mark" aria-hidden="true">
            <span />
          </div>
          <div>
            <h1 className="hud-brand-title">Jarvis Dashboard</h1>
            <p className="hud-brand-sub">Mark VII · Command Interface</p>
          </div>
        </div>

        <nav className="hud-tabs" aria-label="Primary views">
          <TabButton active={activeTab === 'home'} onClick={() => navigate('/')} current={activeTab === 'home'}>
            Home
          </TabButton>
          <TabButton
            active={activeTab === 'chat'}
            onClick={() => navigate('/dashboard?focus=chat')}
            current={activeTab === 'chat'}
          >
            Chat
          </TabButton>
          <TabButton
            active={activeTab === 'dashboard'}
            onClick={() => navigate(getDashboardPath(readDashboardTheme()))}
            current={activeTab === 'dashboard'}
          >
            Dashboard
          </TabButton>
          <ThemeSwitcher
            value={dashboardTheme}
            onChange={handleDashboardThemeChange}
            className="hud-nav-theme"
            id="hud-theme-select"
          />
        </nav>

        <div className="hud-actions">
          <span className="hud-status-chip">
            <span className="hud-status-dot" aria-hidden="true" />
            Available
          </span>

          <button type="button" className="hud-btn" onClick={() => navigate('/')}>
            <Activity size={15} aria-hidden="true" />
            Reactor
          </button>

          <button
            type="button"
            className="hud-btn"
            onClick={onOpenCustomize}
            aria-haspopup="dialog"
            aria-label="Customize HUD layout and theme"
          >
            <Palette size={15} aria-hidden="true" />
            Customize HUD
          </button>

          <button
            type="button"
            className={`hud-icon-btn hud-mic-toggle ${voiceOn ? 'is-on' : ''}`.trim()}
            onClick={toggleVoice}
            aria-pressed={voiceOn}
            aria-label={voiceOn ? 'Mute Jarvis voice' : 'Enable Jarvis voice'}
            title={voiceOn ? 'Voice on' : 'Voice off'}
          >
            {voiceOn ? <Mic size={17} aria-hidden="true" /> : <MicOff size={17} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </header>
  );
}
