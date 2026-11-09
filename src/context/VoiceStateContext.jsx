import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

const VoiceStateContext = createContext(null);

export function VoiceStateProvider({ children }) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isJarvisReplying, setIsJarvisReplying] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const speakTimerRef = useRef(null);

  const clearSpeakTimer = useCallback(() => {
    if (speakTimerRef.current) {
      clearTimeout(speakTimerRef.current);
      speakTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSpeakTimer, [clearSpeakTimer]);

  useEffect(() => {
    if (voiceOn) return;
    clearSpeakTimer();
    setIsSpeaking(false);
    setIsJarvisReplying(false);
  }, [voiceOn, clearSpeakTimer]);

  const setSpeaking = useCallback((speaking) => {
    setIsSpeaking(Boolean(speaking));
  }, []);

  const setJarvisReplying = useCallback(
    (replying) => {
      const value = Boolean(replying);
      setIsJarvisReplying(value);
      setIsSpeaking(value);
      if (!value) clearSpeakTimer();
    },
    [clearSpeakTimer]
  );

  const speakReply = useCallback(
    (text = '', durationMs) => {
      if (!voiceOn) return;
      const duration =
        durationMs ??
        Math.min(5000, Math.max(1200, String(text).length * 24 + 900));
      clearSpeakTimer();
      setIsSpeaking(true);
      setIsJarvisReplying(true);
      speakTimerRef.current = setTimeout(() => {
        speakTimerRef.current = null;
        setIsSpeaking(false);
        setIsJarvisReplying(false);
      }, duration);
    },
    [voiceOn, clearSpeakTimer]
  );

  const stopAll = useCallback(() => {
    clearSpeakTimer();
    setIsSpeaking(false);
    setIsJarvisReplying(false);
    setIsThinking(false);
  }, [clearSpeakTimer]);

  const toggleVoice = useCallback(() => {
    setVoiceOn((current) => !current);
  }, []);

  return (
    <VoiceStateContext.Provider
      value={{
        isSpeaking,
        setSpeaking,
        isJarvisReplying,
        setJarvisReplying,
        isThinking,
        setThinking: setIsThinking,
        voiceOn,
        setVoiceOn,
        toggleVoice,
        speakReply,
        stopAll,
      }}
    >
      {children}
    </VoiceStateContext.Provider>
  );
}

export function useVoiceState() {
  const context = useContext(VoiceStateContext);
  if (!context) {
    throw new Error('useVoiceState must be used within a VoiceStateProvider');
  }
  return context;
}
