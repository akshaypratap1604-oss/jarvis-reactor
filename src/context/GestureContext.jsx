import { createContext, useContext, useState, useRef } from 'react';

const GestureContext = createContext();

export function GestureProvider({ children }) {
  const [gestureEnabled, setGestureEnabled] = useState(false);
  const [gestureState, setGestureState] = useState('no hand');
  const gestureValuesRef = useRef({
    scale: 1.0,
    targetScale: 1.0,
    rotationX: 0,
    rotationY: 0,
    targetRotX: 0,
    targetRotY: 0,
    pinch: 0
  });
  
  return (
    <GestureContext.Provider value={{ gestureEnabled, setGestureEnabled, gestureState, setGestureState, gestureValuesRef }}>
      {children}
    </GestureContext.Provider>
  );
}

export function useGesture() {
  const context = useContext(GestureContext);
  if (!context) {
    throw new Error('useGesture must be used within a GestureProvider');
  }
  return context;
}
