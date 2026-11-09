import React, { useEffect, useRef, useState } from 'react';
import { Hand } from 'lucide-react';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { useGesture } from '../context/GestureContext';

export default function GestureControl() {
  const { gestureEnabled, setGestureEnabled, setGestureState, gestureValuesRef } = useGesture();
  const [status, setStatus] = useState('off');
  const [pinchPercent, setPinchPercent] = useState(0);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const handLandmarkerRef = useRef(null);
  const streamRef = useRef(null);
  const animationRef = useRef(null);
  const lastValuesRef = useRef({ scale: 1, rotX: 0, rotY: 0 });

  const initHandLandmarker = async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
      );
      handLandmarkerRef.current = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numHands: 2
      });
    } catch (e) {
      console.error('Failed to init hand landmarker:', e);
      setStatus('model failed');
    }
  };

  const startCamera = async () => {
    try {
      await initHandLandmarker();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      }
      detectHands();
      setStatus('tracking');
      setGestureState('tracking');
    } catch (e) {
      console.error('Camera error:', e);
      setStatus('camera denied');
      setGestureState('camera denied');
    }
  };

  const stopCamera = () => {
    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStatus('off');
    setGestureState('off');
    // ease back
    gestureValuesRef.current.targetScale = 1.0;
    gestureValuesRef.current.targetRotX = 0;
    gestureValuesRef.current.targetRotY = 0;
  };

  const detectHands = () => {
    if (!handLandmarkerRef.current || !videoRef.current) {
      animationRef.current = requestAnimationFrame(detectHands);
      return;
    }
    
    const results = handLandmarkerRef.current.detectForVideo(videoRef.current, performance.now());
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    
    if (ctx && canvas) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#ff8a2b';
      ctx.fillStyle = '#ff8a2b';
    }
    
    if (results.landmarks && results.landmarks.length > 0) {
      setGestureState('tracking');
      
      if (results.landmarks.length === 1) {
        const landmarks = results.landmarks[0];
        // Draw landmarks
        if (ctx && canvas) {
          landmarks.forEach(lm => {
            ctx.beginPath();
            ctx.arc(lm.x * canvas.width, lm.y * canvas.height, 2, 0, 2 * Math.PI);
            ctx.fill();
          });
        }
        
        // Pinch distance
        const thumb = landmarks[4];
        const index = landmarks[8];
        const wrist = landmarks[0];
        const middleMCP = landmarks[9];
        
        const pinchDist = Math.hypot(thumb.x - index.x, thumb.y - index.y);
        const handSize = Math.hypot(wrist.x - middleMCP.x, wrist.y - middleMCP.y) || 0.1;
        const normalizedPinch = pinchDist / handSize;
        
        // Map: open (large) = zoom in/bigger, closed = zoom out/smaller
        const pinchNorm = Math.max(0, Math.min(1, 1 - normalizedPinch * 3));
        setPinchPercent(Math.round(pinchNorm * 100));
        
        const targetScale = 0.7 + pinchNorm * 0.6; // 0.7 to 1.3
        gestureValuesRef.current.targetScale = Math.max(0.6, Math.min(1.8, targetScale));
        
        // Hand position for rotation
        const palmX = (landmarks[0].x + landmarks[5].x + landmarks[17].x) / 3;
        const palmY = (landmarks[0].y + landmarks[5].y + landmarks[17].y) / 3;
        const rotY = (palmX - 0.5) * -2; // mirror x
        const rotX = (palmY - 0.5) * 2;
        const deadZone = 0.1;
        gestureValuesRef.current.targetRotY = Math.abs(rotY) < deadZone ? 0 : rotY * 0.3;
        gestureValuesRef.current.targetRotX = Math.abs(rotX) < deadZone ? 0 : rotX * 0.2;
      } else if (results.landmarks.length === 2) {
        // Two hands
        const hand1 = results.landmarks[0];
        const hand2 = results.landmarks[1];
        const center1 = { x: (hand1[0].x + hand1[5].x + hand1[17].x) / 3, y: (hand1[0].y + hand1[5].y + hand1[17].y) / 3 };
        const center2 = { x: (hand2[0].x + hand2[5].x + hand2[17].x) / 3, y: (hand2[0].y + hand2[5].y + hand2[17].y) / 3 };
        const dist = Math.hypot(center1.x - center2.x, center1.y - center2.y);
        const scale = Math.max(0.6, Math.min(1.8, 0.5 + dist * 2));
        gestureValuesRef.current.targetScale = scale;
        setPinchPercent(Math.round((scale - 0.5) / 1.3 * 100));
      }
    } else {
      setGestureState('no hand');
      // ease back
      gestureValuesRef.current.targetScale += (1.0 - gestureValuesRef.current.targetScale) * 0.05;
      gestureValuesRef.current.targetRotX += (0 - gestureValuesRef.current.targetRotX) * 0.05;
      gestureValuesRef.current.targetRotY += (0 - gestureValuesRef.current.targetRotY) * 0.05;
    }
    
    // Smooth current values
    gestureValuesRef.current.scale += (gestureValuesRef.current.targetScale - gestureValuesRef.current.scale) * 0.15;
    gestureValuesRef.current.rotationX += (gestureValuesRef.current.targetRotX - gestureValuesRef.current.rotationX) * 0.15;
    gestureValuesRef.current.rotationY += (gestureValuesRef.current.targetRotY - gestureValuesRef.current.rotationY) * 0.15;
    
    animationRef.current = requestAnimationFrame(detectHands);
  };

  const toggleGesture = async () => {
    if (!gestureEnabled) {
      setGestureEnabled(true);
      await startCamera();
    } else {
      setGestureEnabled(false);
      stopCamera();
    }
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  return (
    <div style={{ position: 'fixed', bottom: '80px', left: '20px', zIndex: 1000 }}>
      <button
        onClick={toggleGesture}
        style={{
          padding: '6px 12px',
          background: gestureEnabled ? 'rgba(255,138,43,0.2)' : 'rgba(10,13,18,0.8)',
          border: '1px solid #ff8a2b',
          color: '#ff8a2b',
          fontFamily: 'Rajdhani, sans-serif',
          fontSize: '10px',
          letterSpacing: '0.15em',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: '6px'
        }}
        aria-label="Toggle gesture control"
      >
        <Hand size={14} />
        Gesture control {gestureEnabled ? 'ON' : 'OFF'}
      </button>
      
      {gestureEnabled && (
        <div style={{ marginTop: '8px' }}>
          <div style={{
            position: 'relative',
            width: '160px',
            height: '120px',
            border: '1px solid #ff8a2b',
            background: '#000'
          }}>
            <video ref={videoRef} style={{ width: '100%', height: '100%', transform: 'scaleX(-1)' }} muted />
            <canvas ref={canvasRef} width="160" height="120" style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', transform: 'scaleX(-1)' }} />
          </div>
          <div style={{ fontSize: '9px', color: '#ff8a2b', marginTop: '4px', fontFamily: 'JetBrains Mono, monospace' }}>
            {status} | pinch: {pinchPercent}%
          </div>
        </div>
      )}
    </div>
  );
}
