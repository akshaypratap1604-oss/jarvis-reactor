import { create } from 'zustand';

/**
 * Personalization: the assistant's name, the spoken wake / close phrases and the user's name.
 * One store read by the wake trigger, the call loop, the UI and the chat request (Gemini prompt).
 * Saved in localStorage; Save applies at once, no reload.
 */
export type Personalization = {
  assistantName: string;
  /** Spoken phrase that wakes the assistant from standby, e.g. "hey jarvis". */
  wakeCommand: string;
  /** Spoken phrase that sends the assistant back to standby while listening, e.g. "close jarvis". */
  closeCommand: string;
  userName: string;
  /**
   * always = answer every real sentence; addressed = only when it says the name (or a follow-up in a call);
   * smart = the name, any known command, or while a conversation is going on (room talk / TV is ignored).
   */
  replyMode: 'always' | 'addressed' | 'smart';
};

export const SETTINGS_KEY = 'jarvis.personalization.v1';
export const MAX_NAME = 24;
export const MAX_PHRASE = 40;

export const autoWake = (assistantName: string) => `hey ${assistantName}`.toLowerCase();
export const autoClose = (assistantName: string) => `close ${assistantName}`.toLowerCase();

export const SETTINGS_DEFAULTS: Personalization = {
  assistantName: 'Jarvis',
  wakeCommand: autoWake('Jarvis'),
  closeCommand: autoClose('Jarvis'),
  userName: 'Akshay',
  replyMode: 'smart',
};

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanPhrase = (v: unknown) => clean(v, MAX_PHRASE).toLowerCase();

/** Fills blanks with defaults; an empty wake / close phrase follows the assistant's name. */
export function normalizeSettings(raw: Partial<Personalization> | null | undefined): Personalization {
  const rawAssistant = clean(raw?.assistantName, MAX_NAME);
  const assistantName = !rawAssistant || /^tcg\b/i.test(rawAssistant) ? SETTINGS_DEFAULTS.assistantName : rawAssistant;
  const rawUser = clean(raw?.userName, MAX_NAME);
  const userName = !rawUser || /^(ankit|अंकित)$/i.test(rawUser) ? SETTINGS_DEFAULTS.userName : rawUser;
  const rawWake = cleanPhrase(raw?.wakeCommand);
  const rawClose = cleanPhrase(raw?.closeCommand);
  return {
    assistantName,
    wakeCommand: !rawWake || /\btcg\b/i.test(rawWake) ? autoWake(assistantName) : rawWake,
    closeCommand: !rawClose || /\btcg\b/i.test(rawClose) ? autoClose(assistantName) : rawClose,
    userName,
    replyMode: raw?.replyMode === 'addressed' || raw?.replyMode === 'always' || raw?.replyMode === 'smart' ? raw.replyMode : SETTINGS_DEFAULTS.replyMode,
  };
}

function read(): Personalization {
  try {
    return normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null'));
  } catch {
    return SETTINGS_DEFAULTS;
  }
}

function write(s: Personalization | null) {
  try {
    if (s) localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    else localStorage.removeItem(SETTINGS_KEY);
  } catch {
    // Storage blocked (private mode): the settings apply to this session only.
  }
}

type SettingsState = Personalization & {
  save: (next: Partial<Personalization>) => Personalization;
  reset: () => Personalization;
};

export const useSettingsStore = create<SettingsState>((set) => ({
  ...read(),
  save: (next) => {
    const s = normalizeSettings(next);
    write(s);
    set(s);
    return s;
  },
  reset: () => {
    write(null);
    set(SETTINGS_DEFAULTS);
    return SETTINGS_DEFAULTS;
  },
}));

/** Current settings outside React (speech lines, chat request, recognizer callbacks). */
export const getSettings = (): Personalization => {
  const { assistantName, wakeCommand, closeCommand, userName, replyMode } = useSettingsStore.getState();
  return { assistantName, wakeCommand, closeCommand, userName, replyMode };
};

/** Other tabs saving the settings update this one too. */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === SETTINGS_KEY) useSettingsStore.setState(read());
  });
}

/**
 * Spoken lines written with "सर" / "sir" address the user by name instead.
 * Only the stand-alone word is replaced ("सरकार", "sirf" stay as they are).
 */
export function addressUser(line: string, userName = getSettings().userName): string {
  return line.replace(/(^|[\s,.!?।])सर(?=$|[\s,.!?।])/g, `$1${userName}`).replace(/\bsir\b/gi, userName);
}
