import { create } from 'zustand';
import { api, type TgAccess } from '../lib/api';

/** TELEGRAM ACCESS: users, pending requests and the access log, kept live by the activity stream ('access'). */
type AccessState = {
  data: TgAccess | null;
  error: string | null;
  set: (data: TgAccess) => void;
  load: () => Promise<void>;
};

export const useAccessStore = create<AccessState>((set) => ({
  data: null,
  error: null,
  set: (data) => set({ data, error: null }),
  load: async () => {
    try {
      set({ data: await api.telegramAccess.get(), error: null });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Could not load Telegram access' });
    }
  },
}));
