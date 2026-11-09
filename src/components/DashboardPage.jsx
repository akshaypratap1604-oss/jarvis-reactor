import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import HeaderBar from './hud/HeaderBar';
import CameraPanel from './hud/CameraPanel';
import BrainPanel from './hud/BrainPanel';
import TasksPanel from './hud/TasksPanel';
import NotesPanel from './hud/NotesPanel';
import InboxPanel from './hud/InboxPanel';
import ChatPanel from './hud/ChatPanel';
import DrivePanel from './hud/DrivePanel';
import PerformancePanel from './hud/PerformancePanel';
import InfoPanel from './hud/InfoPanel';
import CustomizeDrawer from './hud/CustomizeDrawer';
import {
  getDashboardPath,
  getDashboardThemeFromPath,
  saveDashboardTheme,
} from '../lib/dashboardTheme';

const PREFS_KEY = 'jarvis-hud-prefs-v1';

const DEFAULT_WIDGETS = {
  camera: true,
  brain: true,
  tasks: true,
  notes: true,
  inbox: true,
  chat: true,
  drive: true,
  performance: true,
  info: true,
};

const WIDGET_LABELS = {
  camera: 'Camera target scan',
  brain: 'AGI brain',
  tasks: 'Active tasks',
  notes: 'Notes',
  inbox: 'Inbox',
  chat: 'Chat',
  drive: 'Drive storage',
  performance: 'System performance',
  info: 'Real-time info',
};

const THEMES = new Set(['orange', 'cyan', 'green']);

function defaultPrefs() {
  return { theme: 'orange', widgets: { ...DEFAULT_WIDGETS } };
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaultPrefs();
    const parsed = JSON.parse(raw);
    const widgets = { ...DEFAULT_WIDGETS };
    Object.keys(widgets).forEach((key) => {
      if (typeof parsed?.widgets?.[key] === 'boolean') {
        widgets[key] = parsed.widgets[key];
      }
    });
    return {
      theme: THEMES.has(parsed?.theme) ? parsed.theme : 'orange',
      widgets,
    };
  } catch {
    return defaultPrefs();
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be blocked in private mode. The HUD still works without persistence.
  }
}

export default function DashboardPage() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const dashboardTheme = getDashboardThemeFromPath(location.pathname);

  const focusChat = searchParams.get('focus') === 'chat';

  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    const previous = document.title;
    document.title = 'JARVIS Dashboard';
    return () => {
      document.title = previous;
    };
  }, []);

  const openCustomize = () => setCustomizeOpen(true);
  const closeCustomize = useCallback(() => setCustomizeOpen(false), []);

  const handleThemeChange = (theme) => {
    if (!THEMES.has(theme)) return;
    setPrefs((current) => ({ ...current, theme }));
  };

  const handleDashboardThemeChange = (nextTheme) => {
    const saved = saveDashboardTheme(nextTheme);
    if (saved !== dashboardTheme) navigate(getDashboardPath(saved));
  };

  const handleToggleWidget = (key) => {
    setPrefs((current) => ({
      ...current,
      widgets: { ...current.widgets, [key]: !current.widgets[key] },
    }));
  };

  const handleReset = () => {
    setPrefs(defaultPrefs());
  };

  const widgets = prefs.widgets;
  const visibleCount = useMemo(
    () => Object.values(widgets).filter(Boolean).length,
    [widgets]
  );
  const showTopRow = widgets.tasks || widgets.notes || widgets.inbox;

  return (
    <div className="hud-page" data-hud-theme={prefs.theme}>
      <div className="hud-shell">
        <HeaderBar onOpenCustomize={openCustomize} />

        {visibleCount === 0 ? (
          <div className="hud-empty-state">
            <p>All widgets are hidden.</p>
            <button type="button" className="hud-btn hud-btn--primary" onClick={openCustomize}>
              Customize HUD
            </button>
          </div>
        ) : (
          <main className="hud-grid" aria-label="Jarvis dashboard">
            <div className="hud-col hud-col-left">
              {widgets.camera ? <CameraPanel order={1} /> : null}
              {widgets.brain ? <BrainPanel order={2} /> : null}
            </div>

            <div className="hud-col hud-col-center">
              {showTopRow ? (
                <div className="hud-top-row">
                  {widgets.tasks ? <TasksPanel order={3} /> : null}
                  {widgets.notes ? <NotesPanel order={4} /> : null}
                  {widgets.inbox ? <InboxPanel order={5} /> : null}
                </div>
              ) : null}
              {widgets.chat ? (
                <ChatPanel order={6} focusRequest={focusChat ? location.key : ''} />
              ) : null}
              {widgets.drive ? <DrivePanel order={7} /> : null}
            </div>

            <div className="hud-col hud-col-right">
              {widgets.performance ? <PerformancePanel order={8} /> : null}
              {widgets.info ? <InfoPanel order={9} /> : null}
            </div>
          </main>
        )}

        <footer className="hud-footer">
          <span className="hud-footer-status">
            <span className="hud-status-dot" aria-hidden="true" />
            Connection secure
          </span>
          <span>Latency 24 ms</span>
          <span>Jarvis OS v1.0</span>
        </footer>
      </div>

      {customizeOpen ? (
        <CustomizeDrawer
          theme={prefs.theme}
          dashboardTheme={dashboardTheme}
          widgets={widgets}
          widgetLabels={WIDGET_LABELS}
          onThemeChange={handleThemeChange}
          onDashboardThemeChange={handleDashboardThemeChange}
          onToggleWidget={handleToggleWidget}
          onReset={handleReset}
          onClose={closeCustomize}
        />
      ) : null}
    </div>
  );
}
