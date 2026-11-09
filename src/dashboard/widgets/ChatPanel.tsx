import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { agentCompletions } from '../../agents/commandParser';
import { Activity, Brain, Camera, ListPlus, MessageSquare, Mic, Search, Send, Square, Trash2, User, Volume2, VolumeX } from 'lucide-react';
import { useSpeechInput } from '../../hooks/useSpeechInput.js';
import { speechSupported, useChatStore, type UiMessage } from '../../store/chat';
import { useVoiceUnlocked } from '../../lib/speech';
import { useJarvisStore } from '../../store/jarvis';
import { useSettingsStore } from '../../store/settings';
import Panel, { Badge } from '../Panel';
import { ErrorState, IconButton, Loading } from '../ui';

const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const PROVIDER_LABELS: Record<string, string> = {
  gemini: 'Gemini',
  mock: 'Mock AI',
  telegram: 'telegram',
  agents: 'agents',
  offline: 'Offline (Local AI)',
  ollama: 'Ollama (Local)',
  faq: 'Built-in (Offline)',
  cache: 'Reply Cache',
};

function Message({ message }: { message: UiMessage }) {
  const mine = message.role === 'user';
  const assistantName = useSettingsStore((s) => s.assistantName);
  return (
    <li className={`dp-msg ${mine ? 'dp-msg--user' : 'dp-msg--jarvis'}`}>
      <span className="dp-avatar" aria-hidden="true">
        {mine ? <User size={16} /> : <Brain size={16} />}
      </span>
      <div className={`dp-bubble ${message.pending ? 'is-streaming' : ''}`}>
        <span className="dp-bubble__name">{mine ? 'You' : assistantName.toUpperCase()}</span>
        {!mine && message.steps?.length ? (
          <details className="dp-steps" open={message.pending}>
            <summary>
              <Activity size={12} aria-hidden="true" /> Execution log · {message.steps.length} steps
            </summary>
            <ol>
              {message.steps.map((s, i) => (
                <li key={i} className={`is-${s.type}`}>
                  <span className="dp-steps__agent">[{s.agent}]</span> {s.text}
                </li>
              ))}
            </ol>
          </details>
        ) : null}
        <p className="dp-bubble__text">
          {message.content}
          {message.pending && message.content ? <span className="dp-caret" aria-hidden="true" /> : null}
        </p>
        <span className="dp-bubble__meta">
          {message.stopped ? <span className="dp-bubble__flag">stopped · </span> : null}
          {(!mine || message.provider === 'telegram') && message.provider ? (
            <span className="dp-bubble__flag">via {PROVIDER_LABELS[message.provider] ?? message.provider} · </span>
          ) : null}
          <time className="dp-num" dateTime={message.createdAt}>
            {timeLabel(message.createdAt)}
          </time>
        </span>
      </div>
    </li>
  );
}

/** Opens a card from the chat's quick actions (glow pulse + focus), and tells it what to do. */
function focusCard(id: string, event?: string) {
  const card = document.getElementById(`card-${id}`);
  if (card) {
    card.classList.remove('is-pulse');
    void card.offsetWidth;
    card.classList.add('is-pulse');
    window.setTimeout(() => card.classList.remove('is-pulse'), 1200);
    card.focus({ preventScroll: true });
  }
  if (event) window.dispatchEvent(new Event(event));
}

function ChatPanel({ order }: { order: number }) {
  const { messages, status, loadError, sendError, streaming, waiting, voiceOn, provider, draft } = useChatStore();
  const { loadHistory, send, stop, clear, setVoiceOn, setDraft } = useChatStore.getState();
  const connection = useJarvisStore((s) => s.connection);
  const ttsSpeaking = useJarvisStore((s) => s.speakingSources.tts);
  const assistantName = useSettingsStore((s) => s.assistantName);
  const voiceUnlocked = useVoiceUnlocked();
  const logRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const [confirmClear, setConfirmClear] = useState(false);

  // Mic: speak a question; it is sent (and answered aloud) when you stop talking.
  const mic = useSpeechInput({
    onSpeechEnd: () => {
      void mic.stop().then((text: string) => {
        if (text) {
          stickToBottom.current = true;
          void send(text, { speak: true });
        }
      });
    },
  });
  useEffect(() => {
    useJarvisStore.getState().setListening(mic.listening);
  }, [mic.listening]);
  useEffect(() => () => useJarvisStore.getState().setListening(false), []);
  const toggleMic = () => {
    if (mic.listening) {
      void mic.stop().then((text: string) => text && void send(text, { speak: true }));
    } else mic.start();
  };

  const quick = (action: 'camera' | 'system' | 'task' | 'search') => {
    if (action === 'camera') return focusCard('camera', 'jarvis:camera-start');
    if (action === 'task') return focusCard('tasks', 'jarvis:add-task');
    if (action === 'search') {
      setDraft('Search the web for ');
      requestAnimationFrame(() => {
        const el = inputRef.current;
        el?.focus();
        el?.setSelectionRange(el.value.length, el.value.length);
      });
      return;
    }
    stickToBottom.current = true;
    void send('Check my system status');
  };

  // Load (or re-sync) history on mount and whenever the backend comes back.
  useEffect(() => {
    if (connection === 'online') void loadHistory();
  }, [connection, loadHistory]);

  // Auto-scroll, unless the user scrolled up to read older messages.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, waiting]);

  const onScroll = () => {
    const el = logRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const submit = () => {
    if (!draft.trim() || streaming) return;
    stickToBottom.current = true;
    void send(draft);
    setDraft('');
  };

  // "/" -> "/agent " -> agent names -> example tasks (src/agents/commandParser.js).
  const completions = agentCompletions(draft);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && completions.length) {
      e.preventDefault();
      setDraft(completions[0]!);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && completions[0]?.endsWith(' ') && completions[0] !== draft) {
      e.preventDefault();
      setDraft(completions[0]);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const busy = streaming || ttsSpeaking;
  const visible = messages.filter((m) => m.content || !m.pending);

  return (
    <Panel
      id="chat"
      icon={MessageSquare}
      title="Chat"
      area="chat"
      order={order}
      className={`dp-chat ${streaming ? 'is-active' : ''}`}
      badge={
        <>
          {connection === 'offline' || provider?.name === 'offline' || provider?.name === 'ollama' ? (
            <Badge tone="warn" title="Cloud AI unreachable — answering offline (built-in FAQ or local Ollama gemma3:4b)">
              Offline
            </Badge>
          ) : provider?.mock ? (
            <Badge tone="warn" title="No AI key on the server (set GEMINI_API_KEY in server/.env), so replies are placeholders">
              Mock AI
            </Badge>
          ) : null}
          <IconButton
            label={voiceOn ? 'Voice replies on. Turn off' : 'Voice replies off. Turn on'}
            pressed={voiceOn}
            onClick={() => setVoiceOn(!voiceOn)}
            disabled={!speechSupported()}
            className="dp-icon-btn--sm"
          >
            {voiceOn ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </IconButton>
          <IconButton label="Clear chat" onClick={() => setConfirmClear(true)} disabled={!messages.length || streaming} className="dp-icon-btn--sm">
            <Trash2 size={14} aria-hidden="true" />
          </IconButton>
        </>
      }
    >
      <ol className="dp-chat__log dp-scroll" ref={logRef} onScroll={onScroll} aria-live="polite" aria-label="Conversation" tabIndex={0}>
        {status === 'loading' && !messages.length ? (
          <li>
            <Loading label="Loading conversation" />
          </li>
        ) : status === 'error' && !messages.length && connection === 'online' ? (
          <li>
            <ErrorState message={loadError ?? 'Could not load chat'} onRetry={() => void loadHistory()} />
          </li>
        ) : null}
        {!visible.length && status !== 'loading' ? (
          <li className="dp-empty2 dp-chat__empty">No messages yet — type below, press the mic, or use a quick action.</li>
        ) : null}
        {visible.map((m) => (
          <Message key={m.key} message={m} />
        ))}
        {waiting ? (
          <li className="dp-msg dp-msg--jarvis">
            <span className="dp-avatar" aria-hidden="true">
              <Brain size={16} />
            </span>
            <div className="dp-typing" role="status">
              <span>{assistantName} is thinking</span>
              <i aria-hidden="true" />
              <i aria-hidden="true" />
              <i aria-hidden="true" />
            </div>
          </li>
        ) : null}
      </ol>

      {voiceOn && !voiceUnlocked && speechSupported() ? (
        <p className="dp-hint" role="status">
          Click anywhere to enable voice (browsers only allow speech after a click).
        </p>
      ) : null}

      {confirmClear ? (
        <div className="dp-confirm2" role="alertdialog" aria-label="Clear chat">
          <p>Clear the whole conversation?</p>
          <div>
            <button type="button" className="dp-btn dp-btn--ghost" onClick={() => setConfirmClear(false)} autoFocus>
              Cancel
            </button>
            <button
              type="button"
              className="dp-btn dp-btn--danger"
              onClick={() => {
                setConfirmClear(false);
                void clear();
              }}
            >
              Clear
            </button>
          </div>
        </div>
      ) : null}

      {mic.error ? (
        <p className="dp-inline-error" role="alert">
          {mic.error}
        </p>
      ) : null}

      <div className="dp-quick" aria-label="Quick actions">
        <button type="button" className="dp-quick__btn" onClick={() => quick('camera')}>
          <Camera size={13} aria-hidden="true" /> Open Camera
        </button>
        <button type="button" className="dp-quick__btn" onClick={() => quick('system')} disabled={streaming}>
          <Activity size={13} aria-hidden="true" /> Check System
        </button>
        <button type="button" className="dp-quick__btn" onClick={() => quick('task')}>
          <ListPlus size={13} aria-hidden="true" /> Create Task
        </button>
        <button type="button" className="dp-quick__btn" onClick={() => quick('search')}>
          <Search size={13} aria-hidden="true" /> Search Web
        </button>
      </div>

      {sendError ? (
        <p className="dp-inline-error" role="alert">
          {sendError}
        </p>
      ) : null}

      {completions.length ? (
        <ul className="dp-agent-suggest" role="listbox" aria-label="Agent commands">
          {completions.map((c) => (
            <li key={c} role="option" aria-selected={false}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setDraft(c)}>
                {c}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="dp-composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="chat-input" className="dp-sr">
          Message {assistantName}
        </label>
        {mic.supported ? (
          <button
            type="button"
            className={`dp-composer__btn dp-composer__mic ${mic.listening ? 'is-live' : ''}`}
            onClick={toggleMic}
            aria-pressed={mic.listening}
            aria-label={mic.listening ? 'Stop listening' : `Speak to ${assistantName}`}
            title={mic.listening ? 'Listening… click to send' : `Speak to ${assistantName}`}
          >
            <Mic size={16} aria-hidden="true" />
          </button>
        ) : null}
        <textarea
          ref={inputRef}
          id="chat-input"
          className="dp-input dp-composer__input"
          rows={1}
          maxLength={4000}
          placeholder={mic.listening ? mic.interim || 'Listening…' : 'Type your message here…'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <button type="button" className="dp-composer__btn is-stop" onClick={stop} aria-label="Stop reply" title="Stop">
            <Square size={16} aria-hidden="true" />
          </button>
        ) : (
          <button type="submit" className="dp-composer__btn" disabled={!draft.trim()} aria-label="Send message" title="Send (Enter)">
            <Send size={17} aria-hidden="true" />
          </button>
        )}
      </form>
    </Panel>
  );
}

export default memo(ChatPanel);
