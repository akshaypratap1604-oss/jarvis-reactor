import { useCallback, useEffect, useRef, useState } from 'react';
import { sendToJarvis } from '../services/chat.js';
import { useVoiceState } from '../context/VoiceStateContext';

const formatTime = () =>
  new Date().toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });

const makeWelcome = () => ({
  id: 'cyan-welcome',
  sender: 'jarvis',
  text: 'All systems online. I am listening. What can I do for you?',
  time: formatTime(),
});

export default function useChatSession() {
  const [messages, setMessages] = useState(() => [makeWelcome()]);
  const [input, setInput] = useState('');
  const requestIdRef = useRef(0);

  const {
    isThinking,
    setThinking,
    setJarvisReplying,
    speakReply,
    stopAll,
    voiceOn,
    toggleVoice,
  } = useVoiceState();

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
    };
  }, []);

  const send = useCallback(
    async (event) => {
      event?.preventDefault();
      const text = input.trim();
      if (!text || isThinking) return;

      const requestId = ++requestIdRef.current;
      setMessages((current) => [
        ...current,
        { id: `cyan-user-${Date.now()}`, sender: 'user', text, time: formatTime() },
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
          { id: `cyan-jarvis-${Date.now()}`, sender: 'jarvis', text: reply, time: formatTime() },
        ]);
        speakReply(reply);
      } catch {
        if (requestId !== requestIdRef.current) return;
        setThinking(false);
        setJarvisReplying(false);
        setMessages((current) => [
          ...current,
          {
            id: `cyan-error-${Date.now()}`,
            sender: 'jarvis',
            text: 'I could not complete that request. Please try again.',
            time: formatTime(),
            isError: true,
          },
        ]);
      }
    },
    [input, isThinking, setThinking, setJarvisReplying, speakReply]
  );

  const stop = useCallback(() => {
    requestIdRef.current += 1;
    setThinking(false);
    stopAll();
  }, [setThinking, stopAll]);

  return {
    messages,
    input,
    setInput,
    send,
    stop,
    isThinking,
    voiceOn,
    toggleVoice,
  };
}
