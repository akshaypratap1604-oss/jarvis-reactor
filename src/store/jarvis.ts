import { create } from 'zustand';
import type { SystemStats } from '../lib/api';

export type Theme = 'cyan' | 'orange' | 'green';
export type Connection = 'connecting' | 'online' | 'offline';
/** Anything that can make Jarvis "speak": the local chat stream, a server event, or text-to-speech. */
export type SpeakingSource = 'stream' | 'server' | 'tts';

/** Themes only change these three tokens. */
export const THEMES: Record<Theme, { label: string; accent: string; soft: string; line: string }> = {
  cyan: { label: 'Cyan', accent: '#19d3ff', soft: 'rgba(25, 211, 255, 0.14)', line: 'rgba(25, 211, 255, 0.35)' },
  orange: { label: 'Orange', accent: '#ff8a2b', soft: 'rgba(255, 138, 43, 0.14)', line: 'rgba(255, 138, 43, 0.35)' },
  green: { label: 'Green', accent: '#3dff8a', soft: 'rgba(61, 255, 138, 0.14)', line: 'rgba(61, 255, 138, 0.35)' },
};
export const ACCENTS: Record<Theme, string> = {
  cyan: THEMES.cyan.accent,
  orange: THEMES.orange.accent,
  green: THEMES.green.accent,
};

const THEME_KEY = 'jarvis-theme-v1';
export function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'orange' || saved === 'green' || saved === 'cyan' ? saved : 'cyan';
  } catch {
    return 'cyan';
  }
}
function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage blocked (private mode): the theme lasts for this session only.
  }
}

type JarvisState = {
  /** True while any source is speaking. The reactor reads this. */
  speaking: boolean;
  speakingSources: Record<SpeakingSource, boolean>;
  /** Smoothed 0..1 level; the reactor reads it via getState() every frame. */
  audioLevel: number;
  /** A microphone is listening for a question right now (call mode, or the dashboard mic). */
  listening: boolean;
  setListening: (listening: boolean) => void;
  theme: Theme;
  connection: Connection;
  system: SystemStats | null;
  chatMock: boolean | null;
  /** Power button: dims the dashboard and pauses its animations. */
  standby: boolean;
  setSpeaking: (source: SpeakingSource, value: boolean) => void;
  setAudioLevel: (level: number) => void;
  setTheme: (theme: Theme) => void;
  setConnection: (connection: Connection) => void;
  setSystem: (system: SystemStats) => void;
  setChatMock: (mock: boolean) => void;
  setStandby: (standby: boolean) => void;
};

export const useJarvisStore = create<JarvisState>((set) => ({
  speaking: false,
  speakingSources: { stream: false, server: false, tts: false },
  audioLevel: 0,
  listening: false,
  setListening: (listening) => set((s) => (s.listening === listening ? s : { listening })),
  theme: readTheme(),
  connection: 'connecting',
  system: null,
  chatMock: null,
  standby: false,
  setSpeaking: (source, value) =>
    set((s) => {
      if (s.speakingSources[source] === value) return s;
      const speakingSources = { ...s.speakingSources, [source]: value };
      const speaking = Object.values(speakingSources).some(Boolean);
      return { speakingSources, speaking, audioLevel: speaking ? s.audioLevel : 0 };
    }),
  setAudioLevel: (level) => set({ audioLevel: Math.min(1, Math.max(0, Number(level) || 0)) }),
  setTheme: (theme) => {
    saveTheme(theme);
    set({ theme });
  },
  setConnection: (connection) => set({ connection }),
  setSystem: (system) => set({ system }),
  setChatMock: (chatMock) => set({ chatMock }),
  setStandby: (standby) => set({ standby }),
}));
