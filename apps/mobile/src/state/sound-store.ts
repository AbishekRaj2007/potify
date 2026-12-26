import { create } from 'zustand';
import { kv } from '../storage/kv';

const KEY = 'settings:evenVolume';

interface SoundState {
  /** Turn loud songs down to a common level with the catalog's signed loudness (web: Settings `normalizeVolume`). */
  evenVolume: boolean;
  load(): Promise<void>;
  setEvenVolume(on: boolean): Promise<void>;
}

/** Sound settings, kept on this phone. On by default, like the web app. Applies from the next song started. */
export const useSound = create<SoundState>((set) => ({
  evenVolume: true,
  async load() {
    const v = await kv.getItem(KEY).catch(() => null);
    if (v === '0' || v === '1') set({ evenVolume: v === '1' });
  },
  async setEvenVolume(on) {
    set({ evenVolume: on });
    await kv.setItem(KEY, on ? '1' : '0').catch(() => undefined);
  },
}));
