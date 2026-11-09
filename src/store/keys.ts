import { create } from 'zustand';
import { api, type KeyInfo, type KeyListing } from '../lib/api';

type KeysState = {
  listing: KeyListing | null;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  setListing: (listing: KeyListing) => void;
  /** Replace one row after an add / toggle / test. */
  applyInfo: (info: KeyInfo) => void;
  removeInfo: (provider: KeyInfo['provider']) => void;
};

/** Metadata about the saved API keys (never the keys), shared by the dashboard card and the manager page. */
export const useKeysStore = create<KeysState>((set, get) => ({
  listing: null,
  loading: false,
  error: null,
  load: async () => {
    set({ loading: true });
    try {
      set({ listing: await api.keys.list(), error: null });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Could not read the key vault' });
    } finally {
      set({ loading: false });
    }
  },
  setListing: (listing) => set({ listing, error: null }),
  applyInfo: (info) => {
    const listing = get().listing;
    if (!listing) return;
    const swap = (rows: KeyInfo[]) => rows.map((r) => (r.provider === info.provider ? info : r));
    set({ listing: { ...listing, keys: swap(listing.keys), others: swap(listing.others), better: swap(listing.better ?? []), free: swap(listing.free ?? []) } });
  },
  removeInfo: (provider) => {
    const listing = get().listing;
    if (!listing) return;
    const clear = (rows: KeyInfo[]) =>
      rows.map((r) =>
        r.provider === provider
          ? { ...r, configured: false, source: 'none' as const, masked: null, enabled: false, status: 'not_configured' as const, addedAt: null, lastUsedAt: null, lastTest: null }
          : r,
      );
    set({ listing: { ...listing, keys: clear(listing.keys), others: clear(listing.others), better: clear(listing.better ?? []), free: clear(listing.free ?? []) } });
  },
}));

/** Summary for the dashboard card. */
export function keySummary(listing: KeyListing | null) {
  const rows = listing ? [...listing.keys, ...listing.others, ...(listing.better ?? []), ...(listing.free ?? [])] : [];
  const configured = rows.filter((r) => r.configured);
  const active = configured.filter((r) => r.enabled && r.status !== 'failed');
  const failed = configured.filter((r) => r.enabled && r.status === 'failed').length;
  const tone: 'linked' | 'check' | 'none' = configured.length === 0 ? 'none' : failed || active.length === 0 ? 'check' : 'linked';
  // Latest test of any key (ISO strings sort by time).
  const lastCheck = configured.reduce<string | null>((latest, r) => (r.lastTest && (!latest || r.lastTest.at > latest) ? r.lastTest.at : latest), null);
  return { total: configured.length, active: active.length, inactive: configured.length - active.length, failed, tone, lastCheck, configured };
}
