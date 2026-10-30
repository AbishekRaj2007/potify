'use client';
import { create } from 'zustand';
import { scrapeTracker } from '@swarmplay/core';
import { publicEnv } from '../env';

/**
 * Availability with no presence service: the tracker knows how many peers announced each infohash.
 * `seeders` counts announced complete copies (including the always-on seeder and other listeners).
 */
interface AvailabilityState {
  seeders: Record<string, number>;
  updatedAt: number;
  refresh(infohashes: readonly string[]): Promise<void>;
}

export const useAvailability = create<AvailabilityState>((set, get) => ({
  seeders: {},
  updatedAt: 0,
  async refresh(infohashes) {
    if (infohashes.length === 0 || typeof WebSocket === 'undefined') return;
    const next: Record<string, number> = { ...get().seeders };
    const trackers = publicEnv.trackers.filter((t) => t.startsWith('ws'));
    for (const url of trackers) {
      for (let i = 0; i < infohashes.length; i += 50) {
        const r = await scrapeTracker(url, infohashes.slice(i, i + 50));
        r.seeders.forEach((n, h) => (next[h] = Math.max(next[h] ?? 0, n)));
      }
    }
    set({ seeders: next, updatedAt: Date.now() });
  },
}));
