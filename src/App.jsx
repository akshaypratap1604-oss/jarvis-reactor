import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import Reactor from './Reactor';
import TopBar from './components/TopBar';
import DashboardPage from './dashboard/DashboardPage';
import AgentsPage from './agents/AgentsPage';
import StudioPage from './studio/StudioPage';
import { VoiceStateProvider } from './context/VoiceStateContext';
import { VoiceLevelProvider } from './context/VoiceLevelContext';
import { GestureProvider } from './context/GestureContext';
import { useFadeLocation, useViewHotkey } from './app/shell';
import ErrorBoundary from './app/ErrorBoundary';
import BootIntro from './components/BootIntro/BootIntro';
import TaskPill from './components/TaskPill';
import CaptionsToggle from './components/CaptionsToggle';
import { useRealtimeConnection } from './lib/realtime';
import { useActivityStream } from './lib/activityStream';
import { useWakeTrigger } from './hooks/useWakeTrigger';
import { useWelcomeBack } from './hooks/useWelcomeBack';
import { useJarvisStore, THEMES } from './store/jarvis';
import { useChatStore } from './store/chat';
import { getSettings } from './store/settings';
import './styles/hud.css';
import './styles/devanagari.css';
import './styles/shell.css';
import './index.css';

function AnimationView({ reactorProps }) {
  const navigate = useNavigate();
  // Top bar: [EN-IN] [DASHBOARD [D]] [BARGE-IN] [GESTURE]. The reactor portals its toggles into the side slots.
  const [leftSlot, setLeftSlot] = useState(null);
  const [rightSlot, setRightSlot] = useState(null);
  const [gestureSlot, setGestureSlot] = useState(null);
  const [captionsSlot, setCaptionsSlot] = useState(null);
  const [infoSlot, setInfoSlot] = useState(null);
  const [spectrumSlot, setSpectrumSlot] = useState(null);
  const theme = useJarvisStore((s) => s.theme);
  const { accent, line } = THEMES[theme];
  return (
    <>
      <ErrorBoundary name="Reactor">
        <Reactor {...reactorProps} headerSlots={{ left: leftSlot, right: rightSlot, gesture: gestureSlot, info: infoSlot, spectrum: spectrumSlot }} />
      </ErrorBoundary>
      <CaptionsToggle slot={captionsSlot} />
      <TopBar
        style={{ '--toggle-accent': accent, '--toggle-line': line }}
        onDashboard={() => navigate('/dashboard')}
        onAgents={() => navigate('/agents')}
        setLeftSlot={setLeftSlot}
        setRightSlot={setRightSlot}
        setGestureSlot={setGestureSlot}
        setCaptionsSlot={setCaptionsSlot}
        setInfoSlot={setInfoSlot}
        setSpectrumSlot={setSpectrumSlot}
      />
    </>
  );
}

function Shell({ reactorProps }) {
  const location = useLocation();
  const { shown, stage } = useFadeLocation(location);
  useRealtimeConnection();
  useActivityStream(); // Telegram bot <-> dashboard: activity log, contacts, bot status, bot chat turns
  useViewHotkey(location.pathname);

  return (
    <div className={`app-viewport view-fade view-fade--${stage}`}>
      <Routes location={shown}>
        <Route path="/" element={<AnimationView reactorProps={reactorProps} />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/api-keys" element={<DashboardPage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/studio" element={<StudioPage />} />
        <Route path="/studio/:section" element={<StudioPage />} />
        <Route path="/dashboard/*" element={<Navigate to="/dashboard" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}

export default function App() {
  // J.A.R.V.I.S. boot intro: a full-screen overlay on top of the app (the reactor
  // renders underneath). It removes itself once its exit animation has finished.
  const [booted, setBooted] = useState(false);

  // Wake feature: active = Jarvis woken by clap / "Hey Jarvis", speaking = Jarvis talking,
  // inCall = a CALL MODE call is running (started by a wake, START CALL or SPACE).
  const [active, setActive] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [inCall, setInCall] = useState(false);
  const [commandsOn, setCommandsOn] = useState(false); // voice-command mic is listening
  const awake = active || inCall || commandsOn;
  const chatBusy = useChatStore((s) => s.waiting || s.streaming);
  const turnStarted = useRef(false); // the woken turn has started listening / answering
  // Counts wakes; each new value plays the reactor's wake ping (it is a prop, never a key).
  const [wakePing, setWakePing] = useState(0);

  // Jarvis speaks through the shared store (chat TTS) or straight through speechSynthesis (boot greeting).
  const ttsSpeaking = useJarvisStore((s) => s.speakingSources.tts);
  useEffect(() => {
    if (ttsSpeaking) {
      setSpeaking(true);
      return undefined;
    }
    const poll = () => setSpeaking(typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking);
    poll();
    const id = setInterval(poll, 200);
    return () => clearInterval(id);
  }, [ttsSpeaking]);

  // Waking never replays the boot intro or remounts the reactor: the same scene eases out of
  // standby, plays a short ping and the reactor starts a call (see wakeSignal in Reactor).
  const onWake = useCallback(() => {
    turnStarted.current = false;
    setActive(true);
    setWakePing((n) => n + 1);
  }, []);

  // One turn = listen -> Gemini -> spoken reply. Once all of it is over, go back to standby
  // (which re-arms the wake trigger). If listening never starts (e.g. dashboard view), give up.
  const turnBusy = inCall || chatBusy || speaking;
  useEffect(() => {
    if (!active) return undefined;
    if (turnBusy) {
      turnStarted.current = true;
      return undefined;
    }
    const id = setTimeout(() => setActive(false), turnStarted.current ? 1200 : 5000);
    return () => clearTimeout(id);
  }, [active, turnBusy]);

  // Wake detection is armed from load (after the intro) and stays off while Jarvis is awake,
  // listening or talking, so neither his voice nor the user's question re-triggers it.
  useWakeTrigger({ enabled: booted && !awake && !speaking, onWake });

  // "Welcome back, <user name>." after the user returns. The reactor fills audioTapRef with its analyser
  // input so it reacts to the clip; sound stays off until INITIALIZE is clicked.
  const audioTapRef = useRef(null);
  const welcome = useWelcomeBack({ audioTapRef });

  return (
    <GestureProvider>
      <VoiceLevelProvider>
        <VoiceStateProvider>
          <BrowserRouter>
            <Shell
              reactorProps={{
                standby: !awake,
                wakeSignal: wakePing,
                onCallChange: setInCall,
                onCommandsChange: setCommandsOn,
                welcomeSignal: welcome.welcomeSignal,
                audioTapRef,
              }}
            />
          </BrowserRouter>
          {!booted && (
            // The boot engine reads the greeting once at start: a settings change never restarts the intro.
            <BootIntro
              greeting={`Welcome, ${getSettings().userName}. All systems nominal. Awaiting your command.`}
              onInitialize={welcome.unlock}
              onComplete={() => setBooted(true)}
            />
          )}
          {/* Intro skipped (ESC) without clicking INITIALIZE: one small button enables Jarvis's voice. */}
          {booted && !welcome.unlocked && (
            <button type="button" className="hud-init-btn" onClick={welcome.unlock}>
              <span className="hud-init-btn__dot" />
              INITIALIZE
            </button>
          )}
          {booted && <TaskPill />}
        </VoiceStateProvider>
      </VoiceLevelProvider>
    </GestureProvider>
  );
}
