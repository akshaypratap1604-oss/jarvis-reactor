import React, { useEffect, useRef } from 'react';
import { Send, Volume2, VolumeX } from 'lucide-react';
import useChatSession from '../../hooks/useChatSession';
import CyanPanel from './CyanPanel';

export default function ChatPanel() {
  const { messages, input, setInput, send, isThinking, voiceOn, toggleVoice } = useChatSession();
  const listRef = useRef(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  }, [messages, isThinking]);

  return (
    <CyanPanel
      id="cyan-chat-panel"
      title="Chat"
      subtitle="Secure neural channel"
      badge="ONLINE"
      badgeTone="live"
      badgePulse
      className="cyan-chat-panel"
      bodyClassName="cyan-chat-body"
      actions={
        <button
          type="button"
          className={`cyan-icon-btn cyan-voice-btn ${voiceOn ? 'is-on' : ''}`.trim()}
          onClick={toggleVoice}
          aria-pressed={voiceOn}
          aria-label={voiceOn ? 'Mute Jarvis voice' : 'Enable Jarvis voice'}
          title={voiceOn ? 'Voice on' : 'Voice off'}
        >
          {voiceOn ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
        </button>
      }
    >
      <div className="cyan-chat-log" ref={listRef} role="log" aria-live="polite">
        {messages.map((message) => (
          <article key={message.id} className={`cyan-msg cyan-msg--${message.sender}`}>
            <div className={`cyan-bubble ${message.isError ? 'is-error' : ''}`.trim()}>
              <p>{message.text}</p>
              <time>{message.time}</time>
            </div>
            <span className="cyan-msg-name">{message.sender === 'user' ? 'YOU' : 'JARVIS'}</span>
          </article>
        ))}

        {isThinking ? (
          <div className="cyan-typing" role="status">
            <span aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            Jarvis is thinking...
          </div>
        ) : null}
      </div>

      <form className="cyan-chat-form" onSubmit={send}>
        <label className="cyan-visually-hidden" htmlFor="cyan-chat-input">
          Message Jarvis
        </label>
        <input
          id="cyan-chat-input"
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Type your message here..."
          autoComplete="off"
          disabled={isThinking}
        />
        <button type="submit" className="cyan-send-btn" disabled={!input.trim() || isThinking} aria-label="Send message">
          <Send size={16} aria-hidden="true" />
        </button>
      </form>
    </CyanPanel>
  );
}
