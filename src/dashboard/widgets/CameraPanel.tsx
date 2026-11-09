import { memo, useEffect, useRef, useState } from 'react';
import { Camera, Maximize2, Minimize2, Monitor, Power, Sparkles, Video } from 'lucide-react';
import { logEvent } from '../../store/log';
import { SCREEN_DEFAULT_QUESTION } from '../../lib/screenIntent';
import { useChatStore } from '../../store/chat';
import { useSettingsStore } from '../../store/settings';
import { useScreenStore } from '../../store/screen';
import Panel, { Badge } from '../Panel';

type CamState = { kind: 'off' } | { kind: 'requesting' } | { kind: 'on'; width: number; height: number } | { kind: 'error'; message: string };

const describe = (err: unknown) => {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera permission was denied. Allow it from the address bar, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is busy in another application.';
  return 'The camera could not be started.';
};

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const NOTICE_MS = 4000;
const RES_KEY = 'jarvis.cam.res';
type Res = '720' | '1080';
const RES_SIZE: Record<Res, { width: number; height: number }> = { '720': { width: 1280, height: 720 }, '1080': { width: 1920, height: 1080 } };
const readRes = (): Res => {
  try {
    return localStorage.getItem(RES_KEY) === '720' ? '720' : '1080';
  } catch {
    return '1080';
  }
};

/** Night-city placeholder shown until the camera is enabled. */
function Skyline() {
  return (
    <svg className="dp-cam__skyline" viewBox="0 0 320 180" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <defs>
        <linearGradient id="dp-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#061424" />
          <stop offset="1" stopColor="#0b2a45" />
        </linearGradient>
      </defs>
      <rect width="320" height="180" fill="url(#dp-sky)" />
      <g className="dp-cam__far">
        <path d="M0 180V120h18v-14h14v24h16V96h20v34h12v-20h18v70z" />
        <path d="M150 180V110h14V84h6V62h4v22h6v26h16v70z" />
        <path d="M230 180v-58h22v-18h14v30h20v-22h16v68z" />
      </g>
      <g className="dp-cam__near">
        <path d="M0 180v-34h26v-20h22v54zM60 180v-62h28v62zM96 180V88h10V70h12v18h10v92zM140 180v-46h24v46zM176 180V98h34v82zM218 180v-56h18v-12h16v68zM262 180v-80h24v80zM294 180v-40h26v40z" />
      </g>
      <g className="dp-cam__windows">
        {[
          [102, 100], [110, 116], [118, 132], [104, 148], [182, 112], [196, 126], [188, 150], [268, 116], [276, 140], [66, 132], [74, 156],
        ].map(([x, y]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="3" height="3" />
        ))}
      </g>
    </svg>
  );
}

function CameraPanel({ order }: { order: number }) {
  const [state, setState] = useState<CamState>({ kind: 'off' });
  const [res, setRes] = useState<Res>(readRes);
  const resRef = useRef(res);
  resRef.current = res;
  const [fullscreen, setFullscreen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestId = useRef(0);

  // SCREEN mode: the shared stream lives in the screen store, so it keeps running on the reactor view.
  const screenStatus = useScreenStore((s) => s.status);
  const screenStream = useScreenStore((s) => s.stream);
  const screenW = useScreenStore((s) => s.width);
  const screenH = useScreenStore((s) => s.height);
  const notice = useScreenStore((s) => s.notice);
  const chatBusy = useChatStore((s) => s.streaming);
  const assistantName = useSettingsStore((s) => s.assistantName);
  const source: 'cam' | 'screen' = screenStatus === 'on' ? 'screen' : 'cam';
  /** The webcam was on when SCREEN started: it is paused to save CPU and comes back afterwards. */
  const resumeCam = useRef(false);

  const release = () => {
    requestId.current += 1;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  const stop = () => {
    release();
    setState({ kind: 'off' });
  };

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setState({ kind: 'error', message: 'Camera access needs https (or localhost) and a supported browser.' });
      return;
    }
    const id = ++requestId.current;
    setState({ kind: 'requesting' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: RES_SIZE[resRef.current].width }, height: { ideal: RES_SIZE[resRef.current].height } },
        audio: false,
      });
      // The user may have pressed Off, or left the page, while the prompt was open.
      if (id !== requestId.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      const settings = stream.getVideoTracks()[0]?.getSettings() ?? {};
      setState({ kind: 'on', width: settings.width ?? 0, height: settings.height ?? 0 });
      logEvent('info', `Camera initialized (${settings.width ?? '?'}x${settings.height ?? '?'})`);
    } catch (err) {
      if (id === requestId.current) {
        setState({ kind: 'error', message: describe(err) });
        logEvent('warn', 'Camera could not start');
      }
    }
  };

  const snapshot = () => {
    const video = source === 'screen' ? screenVideoRef.current : videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jarvis-${source === 'screen' ? 'screen01' : 'cam01'}-${stamp()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frameRef.current?.requestFullscreen?.().catch(() => {});
  };

  const showScreen = async () => {
    if (screenStatus !== 'off') return;
    const camWasOn = state.kind === 'on';
    const ok = await useScreenStore.getState().start();
    if (ok) logEvent('info', 'Screen sharing started');
    // Gestures open their own camera stream (reactor view), so this one can always pause.
    if (ok && camWasOn) {
      resumeCam.current = true;
      stop();
    }
  };

  const showCam = () => {
    if (screenStatus === 'on') useScreenStore.getState().stop('user');
  };

  /** The off button stops whichever source is showing (the webcam then stays off). */
  const stopActive = () => {
    if (source === 'screen') {
      resumeCam.current = false;
      useScreenStore.getState().stop('user');
    } else stop();
  };

  const askAboutScreen = () => {
    void useChatStore.getState().send(SCREEN_DEFAULT_QUESTION, { speak: true, screen: true });
  };

  const changeRes = (next: Res) => {
    setRes(next);
    resRef.current = next;
    try {
      localStorage.setItem(RES_KEY, next);
    } catch {
      /* not remembered */
    }
    if (state.kind === 'on') {
      release();
      void start();
    }
  };

  // Shared with AI BRAIN's module list.
  useEffect(() => {
    useScreenStore.getState().setCamOn(state.kind === 'on');
  }, [state.kind]);
  useEffect(() => () => useScreenStore.getState().setCamOn(false), []);

  // CHAT quick action "Open Camera".
  const startRef0 = useRef(start);
  startRef0.current = start;
  useEffect(() => {
    const onOpen = () => {
      if (useScreenStore.getState().status === 'off' && requestId.current >= 0 && !streamRef.current) void startRef0.current();
    };
    window.addEventListener('jarvis:camera-start', onOpen);
    return () => window.removeEventListener('jarvis:camera-start', onOpen);
  }, []);

  // Show the shared screen in this panel's own video element.
  useEffect(() => {
    const video = screenVideoRef.current;
    if (!video) return;
    if (video.srcObject !== screenStream) video.srcObject = screenStream;
    if (screenStream) void video.play().catch(() => {});
  }, [screenStream]);

  // Back from SCREEN (CAM button, or the browser's own "Stop sharing" bar): the webcam returns if it was on.
  const startRef = useRef(start);
  startRef.current = start;
  const lastScreen = useRef(screenStatus);
  useEffect(() => {
    const was = lastScreen.current;
    lastScreen.current = screenStatus;
    if (was === 'on' && screenStatus === 'off') logEvent('info', 'Screen sharing stopped');
    if (was === 'on' && screenStatus === 'off' && resumeCam.current) {
      resumeCam.current = false;
      void startRef.current();
    }
  }, [screenStatus]);

  // "Screen sharing stopped" / "cancelled" goes away after a few seconds.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => useScreenStore.getState().clearNotice(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      // Always release the camera when the panel goes away (e.g. switching to the reactor).
      // A shared screen keeps running (stop it here, or with the browser's "Stop sharing" bar).
      release();
    };
  }, []);

  const on = state.kind === 'on';
  const live = source === 'screen' || on;
  const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled;

  return (
    <Panel
      id="camera"
      icon={Camera}
      title="Camera"
      order={order}
      area="cam"
      className="dp-camera"
      badge={
        <>
          {source === 'screen' ? (
            <span className="dp-badge dp-badge--rec is-live" title={`Your screen is captured in this tab only. Nothing is sent until you ask ${assistantName} about it.`}>
              <span className="dp-dot" aria-hidden="true" />
              Screen shared
            </span>
          ) : on ? (
            <Badge tone="ok" pulse>
              Live
            </Badge>
          ) : (
            <Badge tone="muted">{state.kind === 'requesting' || screenStatus === 'requesting' ? 'Connecting' : 'Off'}</Badge>
          )}
          <div className="dp-seg" role="radiogroup" aria-label="Camera source">
            <button type="button" role="radio" aria-checked={source === 'cam'} className="dp-seg__btn" onClick={showCam} title="Webcam">
              <Video size={13} aria-hidden="true" /> Cam
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={source === 'screen'}
              className="dp-seg__btn"
              onClick={() => void showScreen()}
              disabled={screenStatus === 'requesting'}
              title={`Share your screen with ${assistantName} (you pick the screen, a window or a tab)`}
            >
              <Monitor size={13} aria-hidden="true" /> Screen
            </button>
          </div>
        </>
      }
    >
      <div ref={frameRef} className={`dp-cam ${live ? 'is-on' : ''} ${source === 'screen' ? 'is-screen' : ''}`}>
        <span className="dp-cam__corner dp-cam__corner--tl" aria-hidden="true" />
        <span className="dp-cam__corner dp-cam__corner--tr" aria-hidden="true" />
        <span className="dp-cam__corner dp-cam__corner--bl" aria-hidden="true" />
        <span className="dp-cam__corner dp-cam__corner--br" aria-hidden="true" />

        <video ref={videoRef} className="dp-cam__video" autoPlay playsInline muted aria-label="Camera preview" hidden={!on} />
        {!on && source === 'cam' ? <Skyline /> : null}
        <video ref={screenVideoRef} className="dp-cam__video dp-cam__screen" autoPlay playsInline muted aria-label="Screen preview" aria-hidden={source !== 'screen'} />

        <span className="dp-cam__label">
          <span className="dp-dot" aria-hidden="true" /> {source === 'screen' ? 'SCREEN 01 - DESKTOP' : 'CAM 01 - FRONT'}
        </span>
        <span className="dp-cam__res dp-num">
          {source === 'screen' ? (screenW ? `${screenW} x ${screenH}` : '…') : on && state.width ? `${state.width} x ${state.height}` : '1920 x 1080'}
        </span>

        {notice ? (
          <p className="dp-cam__notice" role="status">
            {notice}
          </p>
        ) : null}

        {!on && source === 'cam' ? (
          <div className="dp-cam__cta">
            {state.kind === 'error' ? (
              <p className="dp-cam__error" role="alert">
                {state.message}
              </p>
            ) : null}
            <button type="button" className="dp-btn dp-btn--primary" onClick={start} disabled={state.kind === 'requesting'}>
              <Video size={15} aria-hidden="true" />
              {state.kind === 'requesting' ? 'Waiting for permission…' : state.kind === 'error' ? 'Try again' : 'Enable camera'}
            </button>
          </div>
        ) : null}

        <div className="dp-cam__tools">
          <label className="dp-sr" htmlFor="dp-cam-res">
            Camera resolution
          </label>
          <select id="dp-cam-res" className="dp-cam__res-select dp-num" value={res} onChange={(e) => changeRes(e.target.value as Res)} title="Camera resolution">
            <option value="720">720p</option>
            <option value="1080">1080p</option>
          </select>
          <button
            type="button"
            className={`dp-icon-btn dp-icon-btn--sm ${live ? 'is-active' : ''}`}
            aria-label={source === 'screen' ? 'Stop sharing the screen' : on ? 'Turn camera off' : 'Turn camera on'}
            title={source === 'screen' ? 'Stop sharing' : on ? 'Camera off' : 'Camera on'}
            aria-pressed={live}
            onClick={() => (live ? stopActive() : void start())}
            disabled={state.kind === 'requesting'}
          >
            <Power size={14} aria-hidden="true" />
          </button>
          <button type="button" className="dp-icon-btn dp-icon-btn--sm" aria-label="Save snapshot as PNG" title="Snapshot" onClick={snapshot} disabled={!live}>
            <Camera size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="dp-icon-btn dp-icon-btn--sm"
            aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            onClick={toggleFullscreen}
            disabled={!canFullscreen}
          >
            {fullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {source === 'screen' ? (
        <button type="button" className="dp-cam__ask" onClick={askAboutScreen} disabled={chatBusy}>
          <Sparkles size={14} aria-hidden="true" />
          {chatBusy ? `${assistantName} is answering…` : `Ask ${assistantName} about this screen`}
        </button>
      ) : null}
    </Panel>
  );
}

export default memo(CameraPanel);
