import { create } from 'zustand';

/**
 * Screen sharing (getDisplayMedia) for the CAMERA panel's SCREEN mode.
 *
 * The stream lives here, not in the panel, so it keeps running when you switch to the reactor and
 * voice questions ("what's on my screen?") can still use it. Nothing is sent anywhere by this
 * module: grabFrame() only runs when the user asks a screen question.
 */
type ScreenState = {
  status: 'off' | 'requesting' | 'on';
  stream: MediaStream | null;
  width: number;
  height: number;
  /** Short message for the panel ("Screen sharing stopped"), cleared by the panel. */
  notice: string | null;
  start: () => Promise<boolean>;
  stop: (reason?: 'user' | 'ended') => void;
  clearNotice: () => void;
  /** The CAMERA panel's webcam is live (for the AI BRAIN module list). */
  camOn: boolean;
  setCamOn: (on: boolean) => void;
};

/** Longest side of a frame sent to Gemini. */
const MAX_FRAME_SIDE = 1280;
const JPEG_QUALITY = 0.8;

// A hidden video element that always plays the shared stream, so a frame can be grabbed from any
// view (the panel's own <video> is gone while the reactor is shown).
let grabVideo: HTMLVideoElement | null = null;

function describe(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return 'Screen sharing was cancelled.';
  if (name === 'NotFoundError') return 'No screen is available to share.';
  if (name === 'NotReadableError') return 'The screen could not be captured right now.';
  return 'Screen sharing could not be started.';
}

export const useScreenStore = create<ScreenState>((set, get) => ({
  status: 'off',
  stream: null,
  width: 0,
  height: 0,
  notice: null,

  async start() {
    if (get().status !== 'off') return get().status === 'on';
    if (!navigator.mediaDevices?.getDisplayMedia) {
      set({ notice: 'This browser cannot share the screen (use Chrome or Edge).' });
      return false;
    }
    set({ status: 'requesting', notice: null });
    try {
      // Must run from the user's click; the browser shows its own picker (screen, window or tab).
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('no video track');
      // The browser's own "Stop sharing" bar ends the track: go back to the camera.
      track.addEventListener('ended', () => {
        if (get().stream === stream) get().stop('ended');
      });
      const settings = track.getSettings();
      grabVideo = document.createElement('video');
      grabVideo.muted = true;
      grabVideo.playsInline = true;
      grabVideo.srcObject = stream;
      void grabVideo.play().catch(() => {});
      set({ status: 'on', stream, width: settings.width ?? 0, height: settings.height ?? 0 });
      // The capture size can change (window resized, tab switched): keep the badge right.
      track.addEventListener('resize' as keyof MediaStreamTrackEventMap, () => {
        const s = track.getSettings();
        if (get().stream === stream) set({ width: s.width ?? 0, height: s.height ?? 0 });
      });
      return true;
    } catch (err) {
      set({ status: 'off', stream: null, notice: describe(err) });
      return false;
    }
  },

  stop(reason = 'user') {
    const { stream } = get();
    stream?.getTracks().forEach((t) => t.stop());
    if (grabVideo) {
      grabVideo.pause();
      grabVideo.srcObject = null;
      grabVideo = null;
    }
    set({ status: 'off', stream: null, width: 0, height: 0, notice: reason === 'ended' ? 'Screen sharing stopped' : null });
  },

  clearNotice: () => set({ notice: null }),
  camOn: false,
  setCamOn: (camOn) => set((s) => (s.camOn === camOn ? s : { camOn })),
}));

export const isScreenSharing = () => useScreenStore.getState().status === 'on';

/** Size of a frame scaled so its longest side is at most `max` (never upscaled). */
export function fitFrame(width: number, height: number, max = MAX_FRAME_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * ONE frame of the shared screen as base64 JPEG (longest side ≤ 1280 px, quality 0.8).
 * Resolves null when nothing is shared or no frame has arrived yet. Nothing is kept afterwards.
 */
export async function grabFrame(): Promise<{ mimeType: 'image/jpeg'; data: string; width: number; height: number } | null> {
  const video = grabVideo;
  if (!video || !isScreenSharing()) return null;
  if (!video.videoWidth) {
    // Just started: wait (briefly) for the first frame.
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      video.addEventListener('loadeddata', done, { once: true });
      setTimeout(done, 1500);
    });
    if (!video.videoWidth) return null;
  }
  const size = fitFrame(video.videoWidth, video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, size.width, size.height);
  const url = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  canvas.width = canvas.height = 0; // release the pixels at once
  const data = url.slice(url.indexOf(',') + 1);
  return data ? { mimeType: 'image/jpeg', data, ...size } : null;
}
