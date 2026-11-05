'use client';
import { create } from 'zustand';
import { idbGet, idbPut } from '../p2p/idb';
import { clearPlayLog } from '../player/play-log';
import { clearFeedback } from './feedback';

const KEY = 'recommendationsOn';

interface TastePrefs {
  loaded: boolean;
  /** Home suggests songs from your listening. On by default: it is computed on this device and never leaves it. */
  enabled: boolean;
  load(): Promise<void>;
  setEnabled(on: boolean): Promise<void>;
}

export const useTastePrefs = create<TastePrefs>((set, get) => ({
  loaded: false,
  enabled: true,
  async load() {
    if (get().loaded) return;
    const saved = await idbGet<boolean>('settings', KEY).catch(() => undefined);
    set({ loaded: true, enabled: saved !== false });
  },
  async setEnabled(on) {
    set({ enabled: on });
    await idbPut('settings', KEY, on).catch(() => undefined);
  },
}));

/**
 * "Reset what Home learned": forgets the counted plays, skips and "not interested" choices. Liked songs are kept (they
 * are a list the person keeps on purpose, removed one by one with the heart) and still count towards suggestions.
 */
export async function resetTaste(): Promise<void> {
  await clearPlayLog();
  await clearFeedback();
}
