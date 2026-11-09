import { createContext, useContext, useState } from 'react';

const VoiceLevelContext = createContext();

export function VoiceLevelProvider({ children }) {
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [assistantState, setAssistantState] = useState('idle'); // idle | listening | thinking | speaking
  
  return (
    <VoiceLevelContext.Provider value={{ voiceLevel, setVoiceLevel, assistantState, setAssistantState }}>
      {children}
    </VoiceLevelContext.Provider>
  );
}

export function useVoiceLevel() {
  const context = useContext(VoiceLevelContext);
  if (!context) {
    throw new Error('useVoiceLevel must be used within a VoiceLevelProvider');
  }
  return context;
}
