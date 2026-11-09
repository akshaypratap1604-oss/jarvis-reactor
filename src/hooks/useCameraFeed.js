import { useCallback, useEffect, useRef, useState } from 'react';

export default function useCameraFeed({ autoStart = true } = {}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const mountedRef = useRef(true);
  const startingRef = useRef(false);
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStatus('idle');
  }, []);

  const start = useCallback(async () => {
    if (startingRef.current || streamRef.current) return;

    setError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera API is unavailable in this browser.');
      setStatus('error');
      return;
    }

    startingRef.current = true;
    setStatus('starting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });

      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setStatus('live');
    } catch (mediaError) {
      if (!mountedRef.current) return;
      if (mediaError?.name === 'NotAllowedError' || mediaError?.name === 'SecurityError') {
        setError('Camera permission denied. Allow access to start the live feed.');
      } else if (
        mediaError?.name === 'NotFoundError' ||
        mediaError?.name === 'OverconstrainedError'
      ) {
        setError('No camera device was found.');
      } else {
        setError('Unable to start the camera.');
      }
      setStatus('error');
    } finally {
      startingRef.current = false;
    }
  }, []);

  const toggle = useCallback(() => {
    if (streamRef.current) {
      stop();
    } else {
      start();
    }
  }, [start, stop]);

  useEffect(() => {
    mountedRef.current = true;
    let timer;
    if (autoStart) {
      timer = setTimeout(() => start(), 350);
    }

    return () => {
      if (timer) clearTimeout(timer);
      mountedRef.current = false;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [autoStart, start]);

  return {
    videoRef,
    status,
    error,
    isLive: status === 'live',
    isStarting: status === 'starting',
    start,
    stop,
    toggle,
  };
}
