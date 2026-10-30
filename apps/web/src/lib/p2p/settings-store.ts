'use client';
import { create } from 'zustand';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '@swarmplay/core';
import { idbGet, idbPut } from './idb';

interface SettingsState {
  settings: Settings;
  loaded: boolean;
  load(): Promise<Settings>;
  update(patch: Partial<Settings>): Promise<Settings>;
}

/** User settings, persisted in IndexedDB and always passed through parseSettings (untrusted input). */
export const useSettings = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  async load() {
    if (get().loaded) return get().settings;
    let stored: unknown;
    try {
      stored = await idbGet('settings', 'user');
    } catch {
      stored = undefined;
    }
    // "Help the network" defaults OFF when the user's connection asks to save data.
    const saveData =
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData ===
      true;
    const defaults = saveData ? { ...DEFAULT_SETTINGS, helpNetwork: false } : DEFAULT_SETTINGS;
    const settings = parseSettings(stored, defaults);
    set({ settings, loaded: true });
    return settings;
  },
  async update(patch) {
    const settings = parseSettings({ ...get().settings, ...patch });
    set({ settings });
    await idbPut('settings', 'user', settings).catch(() => undefined);
    return settings;
  },
}));
