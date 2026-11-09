import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Send, Square, Volume2, VolumeX } from 'lucide-react';
import { useVoiceState } from '../../context/VoiceStateContext';
import { sendToJarvis } from '../../services/chat.js';
import Panel from './Panel';

const formatTime = () =>
  new Date().toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });

const makeWelcome = () => ({
  id: 'welcome',
  sender: 'jarvis',
  text: 'All systems online. What would you like me to handle?',
  time: formatTime(),
});

export default function ChatPanel({ order, focusRequest = false }) {
  const [messages, setMessages] = useState(() => [makeWelcome()]);
  const [input, setInput] = useState('');
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const requestIdRef = useRef(0);

  const {
    isSpeaking,
    isThinking,
    setThinking,
    setJarvisReplying,
    voiceOn,
    toggleVoice,
    speakReply,
    stopAll,
  } = useVoiceState();

  const prefersReducedMotion = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    []
  );

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTo({
      top: list.scrollHeight,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, [messages, isThinking, prefersReducedMotion]);

  useEffect(() => {
    if (!focusRequest) return;
    const panel = document.getElementById('hud-chat-panel');
    panel?.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'center',
    });
    const timer = setTimeout(() => inputRef.current?.focus(), prefersReducedMotion ? 0 : 350);
    return () => clearTimeout(timer);
  }, [focusRequest, prefersReducedMotion]);

  const handleSend = async (event) => {
    event?.preventDefault();
    const text = input.trim();
    if (!text || isThinking) return;

    const requestId = ++requestIdRef.current;
    setMessages((current) => [
      ...current,
      { id: `user-${Date.now()}`, sender: 'user', text, time: formatTime() },
    ]);
    setInput('');
    setThinking(true);
    setJarvisReplying(true);

    try {
      const reply = await sendToJarvis(text);
      if (requestId !== requestIdRef.current) return;
      setThinking(false);
      setJarvisReplying(false);
      setMessages((current) => [
        ...current,
        { id: `jarvis-${Date.now()}`, sender: 'jarvis', text: reply, time: formatTime() },
      ]);
      speakReply(reply);
    } catch {
      if (requestId !== requestIdRef.current) return;
      setThinking(false);
      setJarvisReplying(false);
      setMessages((current) => [
        ...current,
        {
          id: `error-${Date.now()}`,
          sender: 'jarvis',
          text: 'I could not complete that request. Please try again.',
          time: formatTime(),
          isError: true,
        },
      ]);
    }
  };

  const handleStop = () => {
    requestIdRef.current += 1;
    setThinking(false);
    stopAll();
  };

  return (
    <Panel
      id="hud-chat-panel"
      title="Chat"
      subtitle="Secure voice and text channel"
      order={order}
      className="hud-chat"
      bodyClassName="hud-chat-body"
      actions={
        <div className="hud-action-group">
          <button
            type="button"
            className={`hud-btn hud-btn--small hud-voice ${voiceOn ? 'is-on' : ''}`.trim()}
            onClick={toggleVoice}
            aria-pressed={voiceOn}
            aria-label={voiceOn ? 'Turn Jarvis voice off' : 'Turn Jarvis voice on'}
          >
            {voiceOn ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
            Voice {voiceOn ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            className="hud-btn hud-btn--small hud-btn--danger"
            onClick={handleStop}
            disabled={!isThinking && !isSpeaking}
            aria-label="Stop Jarvis response"
          >
            <Square size={13} aria-hidden="true" />
            Stop
          </button>
        </div>
      }
    >
      <div className="chat-messages hud-scroll" role="log" aria-live="polite" ref={listRef}>
        {messages.map((message) => (
          <article key={message.id} className={`chat-msg chat-msg--${message.sender}`}>
            <span className="chat-sender">{message.sender === 'user' ? 'You' : 'Jarvis'}</span>
            <div className={`chat-bubble ${message.isError ? 'is-error' : ''}`.trim()}>
              <p>{message.text}</p>
              <time className="chat-time">{message.time}</time>
            </div>
          </article>
        ))}

        {isThinking ? (
          <div className="chat-typing" role="status">
            <span className="chat-typing-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            Jarvis is thinking...
          </div>
        ) : null}
      </div>

      <form className="chat-composer" onSubmit={handleSend}>
        <label className="hud-visually-hidden" htmlFor="hud-chat-input">
          Message Jarvis
        </label>
        <input
          id="hud-chat-input"
          ref={inputRef}
          className="hud-input"
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Type your message here... (Press Enter to send)"
          autoComplete="off"
        />
        <button type="submit" className="hud-btn hud-btn--primary" disabled={!input.trim() || isThinking}>
          <Send size={15} aria-hidden="true" />
          Send
        </button>
      </form>
    </Panel>
  );
}
