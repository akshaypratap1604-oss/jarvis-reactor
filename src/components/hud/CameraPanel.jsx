import React, { useEffect, useRef, useState } from 'react';
import { Box, Camera, Hand, Power, ScanFace, Trash2, Upload } from 'lucide-react';
import Panel from './Panel';

export default function CameraPanel({ order }) {
  const [cameraOn, setCameraOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [targetUrl, setTargetUrl] = useState(null);
  const [error, setError] = useState('');
  const [registerStatus, setRegisterStatus] = useState('');

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const targetUrlRef = useRef(null);
  const fileInputRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      if (targetUrlRef.current) URL.revokeObjectURL(targetUrlRef.current);
    };
  }, []);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
    setStarting(false);
  };

  const handleToggleCamera = async () => {
    if (cameraOn || starting) {
      stopCamera();
      return;
    }

    setError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera API is unavailable in this browser.');
      return;
    }

    setStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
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
      setCameraOn(true);
    } catch (mediaError) {
      if (!mountedRef.current) return;
      if (mediaError?.name === 'NotAllowedError' || mediaError?.name === 'SecurityError') {
        setError('Camera permission denied. Allow access in your browser settings.');
      } else if (
        mediaError?.name === 'NotFoundError' ||
        mediaError?.name === 'OverconstrainedError'
      ) {
        setError('No camera device was found.');
      } else {
        setError('Unable to start the camera.');
      }
      setCameraOn(false);
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  };

  const handleUploadClick = () => fileInputRef.current?.click();

  const handleFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setError('Select an image file to use as a target.');
      return;
    }

    stopCamera();
    if (targetUrlRef.current) URL.revokeObjectURL(targetUrlRef.current);
    const nextUrl = URL.createObjectURL(file);
    targetUrlRef.current = nextUrl;
    setTargetUrl(nextUrl);
    setError('');
    setRegisterStatus(`Target loaded: ${file.name}`);
  };

  const handleDeleteTarget = () => {
    stopCamera();
    if (targetUrlRef.current) URL.revokeObjectURL(targetUrlRef.current);
    targetUrlRef.current = null;
    setTargetUrl(null);
    setError('');
    setRegisterStatus('Target cleared.');
  };

  const handleRegister = (kind) => {
    setRegisterStatus(`${kind} registered for the current target.`);
  };

  const stateLabel = error
    ? 'ACCESS DENIED'
    : starting
      ? 'REQUESTING'
      : cameraOn || targetUrl
        ? 'SCANNING'
        : 'SYSTEM IDLE';

  return (
    <Panel
      title="Camera"
      subtitle="Vision target acquisition"
      order={order}
      className="hud-camera"
      actions={<span className={`hud-state-chip ${cameraOn || targetUrl ? 'is-live' : ''}`.trim()}>{stateLabel}</span>}
    >
      <div className="camera-frame">
        <video
          className="camera-video"
          ref={videoRef}
          autoPlay
          muted
          playsInline
          aria-label="Camera preview"
          style={{ display: cameraOn ? 'block' : 'none' }}
        />
        {!cameraOn && targetUrl ? (
          <img className="camera-video" src={targetUrl} alt="Uploaded scan target" />
        ) : null}
        {!cameraOn && !targetUrl ? (
          <div className="camera-placeholder" aria-hidden="true">
            <Camera size={22} />
            <span>NO TARGET</span>
          </div>
        ) : null}

        <svg className="camera-wire" viewBox="0 0 240 180" aria-hidden="true">
          <path d="M120 34c18 0 31 13 31 30v18c0 8-3 15-8 21l-6 12H103l-6-12c-5-6-8-13-8-21V64c0-17 13-30 31-30Z" />
          <path d="M105 73h11M124 73h11" />
          <path d="M120 73v17l-8 7h16" />
          <path d="M111 116c6 4 12 4 18 0" />
          <path d="M88 62 72 48M152 62l16-14M78 104l-18 8M162 104l18 8" />
          <circle cx="120" cy="88" r="49" />
          <circle cx="120" cy="88" r="3" />
        </svg>

        <span className="camera-crosshair camera-crosshair--tl" aria-hidden="true" />
        <span className="camera-crosshair camera-crosshair--tr" aria-hidden="true" />
        <span className="camera-crosshair camera-crosshair--bl" aria-hidden="true" />
        <span className="camera-crosshair camera-crosshair--br" aria-hidden="true" />
        <span className="camera-scanline" aria-hidden="true" />
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hud-visually-hidden"
        onChange={handleFile}
        aria-label="Upload camera target image"
      />

      <div className="hud-button-row">
        <button type="button" className="hud-btn" onClick={handleUploadClick}>
          <Upload size={15} aria-hidden="true" />
          Upload Target
        </button>
        <button
          type="button"
          className="hud-btn"
          onClick={handleDeleteTarget}
          disabled={!targetUrl && !cameraOn}
        >
          <Trash2 size={15} aria-hidden="true" />
          Delete Target
        </button>
        <button
          type="button"
          className={`hud-btn hud-power ${cameraOn ? 'is-on' : ''}`.trim()}
          onClick={handleToggleCamera}
          aria-pressed={cameraOn}
        >
          <Power size={15} aria-hidden="true" />
          {starting ? 'Starting' : cameraOn ? 'On' : 'Off'}
        </button>
      </div>

      <div className="hud-button-row hud-button-row--wrap">
        <button type="button" className="hud-btn hud-btn--small" onClick={() => handleRegister('Gesture')}>
          <Hand size={14} aria-hidden="true" />
          Register Gesture
        </button>
        <button type="button" className="hud-btn hud-btn--small" onClick={() => handleRegister('Face')}>
          <ScanFace size={14} aria-hidden="true" />
          Register Face
        </button>
        <button type="button" className="hud-btn hud-btn--small" onClick={() => handleRegister('Object')}>
          <Box size={14} aria-hidden="true" />
          Register Object
        </button>
      </div>

      <div className="hud-feedback" aria-live="polite">
        {error ? <span className="hud-text-danger">{error}</span> : registerStatus}
      </div>
    </Panel>
  );
}
