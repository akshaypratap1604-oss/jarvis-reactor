import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { WifiOff } from 'lucide-react';
import { THEMES, useJarvisStore } from '../store/jarvis';
import { useLogStore } from '../store/log';
import { useKeysStore } from '../store/keys';
import { useNeonStore } from '../store/neon';
import { useReducedMotion } from './hooks';
import NeonFlow from './NeonFlow';
import HeaderBar from './HeaderBar';
import Sidebar, { type NavId } from './Sidebar';
import SettingsDrawer from './SettingsDrawer';
import DevicesModal from './DevicesModal';
import ContactsModal from './ContactsModal';
import TelegramAccessModal from './TelegramAccessModal';
import BrainPanel from './widgets/BrainPanel';
import CameraPanel from './widgets/CameraPanel';
import ChatPanel from './widgets/ChatPanel';
import InfoPanel from './widgets/InfoPanel';
import KeysPanel from './widgets/KeysPanel';
import LogPanel, { LogModal } from './widgets/LogPanel';
import NotesPanel from './widgets/NotesPanel';
import PerformancePanel from './widgets/PerformancePanel';
import QuickToolsPanel from './widgets/QuickToolsPanel';
import StoragePanel from './widgets/StoragePanel';
import TasksPanel from './widgets/TasksPanel';
import ApiKeysPage from './keys/ApiKeysPage';
import { useSettingsStore } from '../store/settings';
import './dashboard.css';
import './layout.css';
import './neon.css';

const PULSE_MS = 1200;

/**
 * JARVIS dashboard: one screen, no page scroll. Header (64px) over a sidebar and a 4 x 3 card grid;
 * lists scroll inside their own card. Every card is memoized and reads only the store slices it
 * needs, so one card updating does not re-render the others.
 */
export default function DashboardPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const keysOpen = location.pathname === '/api-keys';
  const theme = useJarvisStore((s) => s.theme);
  const connection = useJarvisStore((s) => s.connection);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [active, setActive] = useState<NavId>('home');
  const settingsRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  const assistantName = useSettingsStore((s) => s.assistantName);
  useEffect(() => {
    void useLogStore.getState().load();
    void useKeysStore.getState().load();
  }, []);
  useEffect(() => {
    const previous = document.title;
    document.title = `${assistantName.toUpperCase()} AI Dashboard`;
    return () => {
      document.title = previous;
    };
  }, [assistantName]);

  // The key manager covers the grid: keep keyboard focus out of the cards underneath.
  useEffect(() => {
    if (mainRef.current) mainRef.current.inert = keysOpen;
  }, [keysOpen]);

  const wasKeysOpen = useRef(keysOpen);
  useEffect(() => {
    if (wasKeysOpen.current && !keysOpen) document.querySelector<HTMLElement>('#card-keys .dp-keys2__manage')?.focus({ preventScroll: true });
    wasKeysOpen.current = keysOpen;
  }, [keysOpen]);

  const closeKeys = useCallback(() => {
    if ((location.state as { fromDashboard?: boolean } | null)?.fromDashboard) navigate(-1);
    else navigate('/dashboard', { replace: true });
  }, [location.state, navigate]);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setActive('home');
    settingsRef.current?.focus();
  }, []);

  const openLog = useCallback(() => {
    setLogOpen(true);
    useLogStore.getState().markSeen();
  }, []);

  // Sidebar: highlight + focus a card (short glow pulse), or open a page.
  const onNav = useCallback(
    (id: NavId) => {
      setActive(id);
      if (id === 'keys') return navigate('/api-keys', { state: { fromDashboard: true } });
      if (id === 'settings' || id === 'custom') return setSettingsOpen(true); // Personalization is the drawer's first section
      if (id === 'devices') return setDevicesOpen(true);
      if (id === 'contacts') return setContactsOpen(true);
      if (id === 'agents') return navigate('/agents');
      if (id === 'progress') return navigate('/studio/progress');
      if (id === 'studio') return navigate('/studio/video');
      if (id === 'workspaces') return navigate('/studio/planner');
      if (id === 'telegram') return setTelegramOpen(true);
      if (id === 'home') return mainRef.current?.focus({ preventScroll: true });
      const card = document.getElementById(`card-${id}`);
      if (!card) return;
      card.classList.remove('is-pulse');
      void card.offsetWidth; // restart the animation
      card.classList.add('is-pulse');
      window.setTimeout(() => card.classList.remove('is-pulse'), PULSE_MS);
      card.focus({ preventScroll: true });
    },
    [navigate],
  );

  const t = THEMES[theme];
  // NEON settings: CSS variables on the root drive every line, glow and pattern (see neon.css).
  const neon = useNeonStore();
  const reducedMotion = useReducedMotion();
  const pattern = reducedMotion ? 'static' : neon.pattern;
  const rootRef = useRef<HTMLDivElement>(null);
  const rootStyle = {
    '--accent': t.accent,
    '--neon': t.accent,
    '--neon-intensity': neon.brightness,
    '--neon-glow': `${neon.glow}px`,
    '--neon-speed': neon.speed,
  } as CSSProperties;

  return (
    <div ref={rootRef} className={`dp dp--v2 neon--${pattern}`} style={rootStyle}>
      {pattern === 'flow' ? <NeonFlow rootRef={rootRef} /> : null}
      {pattern === 'scan' ? <div className="dp-neon-scan" aria-hidden="true" /> : null}
      <a href="#dp-main" className="dp-skip">
        Skip to dashboard
      </a>
      <HeaderBar onReactor={() => navigate('/')} onSettings={() => onNav('settings')} onNotifications={openLog} settingsOpen={settingsOpen} settingsRef={settingsRef} />
      <Sidebar active={keysOpen ? 'keys' : active} onNav={onNav} />

      <main id="dp-main" ref={mainRef} className="dp-board" tabIndex={-1}>
        {connection === 'offline' ? (
          <p className="dp-board__offline" role="status">
            <WifiOff size={13} aria-hidden="true" /> Backend unreachable: live data paused until it reconnects.
          </p>
        ) : null}
        <CameraPanel order={0} />
        <BrainPanel order={1} />
        <PerformancePanel order={2} />
        <ChatPanel order={3} />
        <TasksPanel order={4} />
        <NotesPanel order={5} />
        <div className="dp-board__side">
          <StoragePanel order={6} />
          <InfoPanel order={7} />
        </div>
        <QuickToolsPanel order={8} />
        <KeysPanel order={9} />
        <LogPanel order={10} onViewAll={openLog} />
      </main>

      <SettingsDrawer open={settingsOpen} onClose={closeSettings} />
      {logOpen ? <LogModal onClose={() => setLogOpen(false)} /> : null}
      {devicesOpen ? (
        <DevicesModal
          onClose={() => {
            setDevicesOpen(false);
            setActive('home');
          }}
          onContacts={() => {
            setDevicesOpen(false);
            setContactsOpen(true);
            setActive('contacts');
          }}
        />
      ) : null}
      {telegramOpen ? (
        <TelegramAccessModal
          onClose={() => {
            setTelegramOpen(false);
            setActive('home');
          }}
        />
      ) : null}
      {contactsOpen ? (
        <ContactsModal
          onClose={() => {
            setContactsOpen(false);
            setActive('home');
          }}
        />
      ) : null}
      {keysOpen ? <ApiKeysPage onClose={closeKeys} /> : null}
    </div>
  );
}
