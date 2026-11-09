import { memo } from 'react';
import { Bell, Mic, Power, Settings } from 'lucide-react';
import { unseenAlerts, useLogStore } from '../store/log';
import { useKeysStore } from '../store/keys';
import { useJarvisStore } from '../store/jarvis';
import { useChatStore } from '../store/chat';
import { useSettingsStore } from '../store/settings';
import { useActivityStore } from '../store/activity';
import { headerDate, pad2, useNow, useVoiceState, VOICE_LABEL } from './hooks';

type Props = {
  onReactor: () => void;
  onSettings: () => void;
  onNotifications: () => void;
  settingsOpen: boolean;
  settingsRef: React.RefObject<HTMLButtonElement>;
};

/** Round arc-reactor mark (pure CSS rings). */
export function ReactorLogo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <span className={`dp-logo2 dp-logo2--${size}`} aria-hidden="true">
      <span />
      <span />
    </span>
  );
}

function Clock() {
  const now = useNow(1000);
  return (
    <span className="dp-hdr__clock dp-num">
      <time dateTime={now.toISOString().slice(0, 10)}>{headerDate(now)}</time>
      <time className="dp-hdr__time" dateTime={now.toISOString()}>
        {pad2(now.getHours())}:{pad2(now.getMinutes())}
      </time>
    </span>
  );
}

/** Mic + waveform pill: the real voice state. Bars animate in CSS only while something is happening. */
function VoicePill() {
  const state = useVoiceState();
  return (
    <span className={`dp-voice dp-voice--${state}`} role="status" aria-label={`Voice: ${VOICE_LABEL[state]}`}>
      <Mic size={15} aria-hidden="true" />
      <span className="dp-voice__wave" aria-hidden="true">
        {Array.from({ length: 9 }, (_, i) => (
          <span key={i} style={{ animationDelay: `${(i % 5) * -120}ms` }} />
        ))}
      </span>
      <span className="dp-voice__text">{VOICE_LABEL[state]}</span>
    </span>
  );
}

/** ONLINE = backend connected and a working Gemini key; OFFLINE otherwise. */
function OnlinePill() {
  const connection = useJarvisStore((s) => s.connection);
  const gemini = useKeysStore((s) => s.listing?.keys.find((k) => k.provider === 'gemini') ?? null);
  const geminiOk = gemini ? gemini.configured && gemini.enabled && gemini.status !== 'failed' : true; // unknown yet: trust the connection
  const chatProvider = useChatStore((s) => s.provider?.name ?? null);
  const cloudOffline = chatProvider === 'offline' || chatProvider === 'ollama';
  const online = connection === 'online' && geminiOk && !cloudOffline;
  const title =
    connection !== 'online' ? 'Backend unreachable' : cloudOffline ? 'Cloud AI unreachable — running on local offline fallback (Ollama gemma3:4b / FAQ)' : !geminiOk ? 'Backend online, but the Gemini key is missing or failed its test' : 'Backend and Gemini reachable';
  return (
    <span className={`dp-online ${online ? 'is-on' : 'is-off'}`} title={title}>
      <span className="dp-dot" aria-hidden="true" />
      {connection === 'connecting' ? 'Linking' : online ? 'Online' : 'Offline'}
    </span>
  );
}

/** TELEGRAM: connected / offline, from the server's live bot state (never the token). */
function TelegramPill() {
  const st = useActivityStore((s) => s.telegram);
  const streaming = useActivityStore((s) => s.streaming);
  const on = Boolean(streaming && st?.connected);
  const title = !st
    ? 'Waiting for the server'
    : !st.configured
      ? 'No bot token: set TELEGRAM_BOT_TOKEN in server/.env'
      : !st.linked
        ? 'Bot not linked yet: open it in Telegram and press START'
        : on
          ? `Bot online${st.ownerLocked ? ' · locked to your account' : ' · set TELEGRAM_OWNER_ID to lock it to your account'}`
          : 'Bot offline (no answer from Telegram in the last 90 s)';
  return (
    <span className={`dp-online dp-tg ${on ? 'is-on' : 'is-off'}`} title={title}>
      <span className="dp-dot" aria-hidden="true" />
      Telegram: {on ? 'connected' : 'offline'}
    </span>
  );
}

function HeaderBar({ onReactor, onSettings, onNotifications, settingsOpen, settingsRef }: Props) {
  const alerts = useLogStore(unseenAlerts);
  const assistantName = useSettingsStore((s) => s.assistantName);
  return (
    <header className="dp-hdr">
      <div className="dp-hdr__brand">
        <ReactorLogo />
        <div>
          <h1 className="dp-hdr__name">{assistantName.toUpperCase()}</h1>
          <span className="dp-hdr__sub">Your AI Assistant</span>
        </div>
      </div>

      <div className="dp-hdr__center">
        <VoicePill />
      </div>

      <div className="dp-hdr__right">
        <OnlinePill />
        <TelegramPill />
        <Clock />
        <span className="dp-hdr__sep" aria-hidden="true" />
        <button
          ref={settingsRef}
          type="button"
          className="dp-icon-btn dp-icon-btn--lg"
          aria-label="Settings"
          title="Settings"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={onSettings}
        >
          <Settings size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="dp-icon-btn dp-icon-btn--lg dp-hdr__bell"
          aria-label={alerts ? `Notifications: ${alerts} new warnings` : 'Notifications'}
          title="System log"
          onClick={onNotifications}
        >
          <Bell size={18} aria-hidden="true" />
          {alerts ? <span className="dp-hdr__badge dp-num">{alerts > 9 ? '9+' : alerts}</span> : null}
        </button>
        <button type="button" className="dp-icon-btn dp-icon-btn--lg" aria-label="Back to the reactor (D)" title="Reactor view (D)" aria-keyshortcuts="D" onClick={onReactor}>
          <Power size={18} aria-hidden="true" />
        </button>
        <span className="dp-hdr__quote">Better Everyday</span>
      </div>
    </header>
  );
}

export default memo(HeaderBar);
