import React, { useEffect, useRef, useState } from 'react';
import { Camera, Maximize2, ScanLine } from 'lucide-react';
import useCameraFeed from '../../hooks/useCameraFeed';
import CyanPanel from './CyanPanel';

const statusLabel = (status) => {
  if (status === 'live') return 'LIVE';
  if (status === 'starting') return 'SYNCING';
  if (status === 'error') return 'OFFLINE';
  return 'STANDBY';
};

export default function CameraPanel() {
  const { videoRef, status, error, isLive, isStarting, start } = useCameraFeed();
  const frameRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const [notice, setNotice] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === frameRef.current);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const flashNotice = (message) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(''), 2800);
  };

  const handleSnapshot = () => {
    const video = videoRef.current;
    if (!video || !isLive) {
      flashNotice('Camera feed is not active yet.');
      return;
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1920;
      canvas.height = video.videoHeight || 1080;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `jarvis-snapshot-${Date.now()}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }, 'image/png');

      flashNotice('Snapshot captured.');
    } catch {
      flashNotice('Snapshot could not be captured.');
    }
  };

  const handleFullscreen = () => {
    if (!frameRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
      return;
    }
    frameRef.current.requestFullscreen?.().catch(() => {
      flashNotice('Fullscreen is not available.');
    });
  };

  return (
    <CyanPanel
      title="Camera"
      subtitle="Visual acquisition"
      badge={statusLabel(status)}
      badgeTone={isLive ? 'live' : status === 'error' ? 'danger' : 'cyan'}
      badgePulse={isLive}
      className="cyan-camera-panel"
    >
      <div className="cyan-cam-frame" ref={frameRef}>
        <video
          ref={videoRef}
          className="cyan-cam-video"
          autoPlay
          muted
          playsInline
          style={{ display: isLive ? 'block' : 'none' }}
          aria-label="Live webcam feed"
        />

        {!isLive ? (
          <div className="cyan-cam-placeholder">
            <span className="cyan-cam-placeholder-icon">
              <Camera size={26} aria-hidden="true" />
            </span>
            <p>{error || (isStarting ? 'Initializing camera uplink…' : 'Camera feed offline')}</p>
            {!isStarting ? (
              <button type="button" className="cyan-mini-btn" onClick={start}>
                Enable Camera
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="cyan-cam-overlay" aria-hidden="true">
          <span className="cyan-cam-label cyan-cam-label--tl">
            <span className="cyan-cam-dot" />
            CAM 01 · FRONT
          </span>
          <span className="cyan-cam-label cyan-cam-label--tr">1920 × 1080</span>
          <span className="cyan-cam-corner cyan-cam-corner--tl" />
          <span className="cyan-cam-corner cyan-cam-corner--tr" />
          <span className="cyan-cam-corner cyan-cam-corner--bl" />
          <span className="cyan-cam-corner cyan-cam-corner--br" />
          <span className="cyan-cam-reticle">
            <ScanLine size={24} />
          </span>
          <span className="cyan-cam-scanline" />
        </div>
      </div>

      <div className="cyan-cam-actions">
        <button type="button" className="cyan-mini-btn" onClick={handleSnapshot} disabled={!isLive}>
          <Camera size={14} aria-hidden="true" />
          Snapshot
        </button>
        <button type="button" className="cyan-mini-btn" onClick={handleFullscreen}>
          <Maximize2 size={14} aria-hidden="true" />
          {isFullscreen ? 'Exit Full' : 'Fullscreen'}
        </button>
      </div>

      <div className="cyan-feedback" aria-live="polite">
        {notice || (isLive ? 'Uplink stable · streaming 30 fps' : 'Awaiting camera permission')}
      </div>
    </CyanPanel>
  );
}
