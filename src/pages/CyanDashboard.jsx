import React, { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import CyanTopBar from '../components/cyan/CyanTopBar';
import CameraPanel from '../components/cyan/CameraPanel';
import BrainPanel from '../components/cyan/BrainPanel';
import ChatPanel from '../components/cyan/ChatPanel';
import TasksPanel from '../components/cyan/TasksPanel';
import NotesPanel from '../components/cyan/NotesPanel';
import PerformancePanel from '../components/cyan/PerformancePanel';
import InfoPanel from '../components/cyan/InfoPanel';
import StoragePanel from '../components/cyan/StoragePanel';
import useLiveClock from '../hooks/useLiveClock';
import useSystemTelemetry from '../hooks/useSystemTelemetry';
import useWeather from '../hooks/useWeather';
import {
  getDashboardPath,
  getDashboardThemeFromPath,
  saveDashboardTheme,
} from '../lib/dashboardTheme';
import '../styles/cyan.css';

export default function CyanDashboard() {
  const now = useLiveClock();
  const telemetry = useSystemTelemetry();
  const weather = useWeather();
  const location = useLocation();
  const navigate = useNavigate();
  const theme = getDashboardThemeFromPath(location.pathname);

  useEffect(() => {
    const previous = document.title;
    document.title = 'JARVIS AI Dashboard';
    return () => {
      document.title = previous;
    };
  }, []);

  const handleThemeChange = (next) => {
    const saved = saveDashboardTheme(next);
    if (saved !== theme) navigate(getDashboardPath(saved));
  };

  return (
    <div className="cyan-dashboard" data-cyan-dashboard="true">
      <div className="cyan-ambient" aria-hidden="true" />
      <div className="cyan-grid-glow" aria-hidden="true" />

      <CyanTopBar now={now} theme={theme} onThemeChange={handleThemeChange} />

      <main className="cyan-grid" aria-label="Jarvis AI dashboard">
        <div className="cyan-col cyan-col--left">
          <CameraPanel />
          <BrainPanel />
        </div>

        <div className="cyan-col cyan-col--center">
          <ChatPanel />
          <div className="cyan-center-split">
            <TasksPanel />
            <NotesPanel />
          </div>
        </div>

        <div className="cyan-col cyan-col--right">
          <PerformancePanel telemetry={telemetry} />
          <InfoPanel now={now} weather={weather} />
          <StoragePanel telemetry={telemetry} />
        </div>
      </main>
    </div>
  );
}
