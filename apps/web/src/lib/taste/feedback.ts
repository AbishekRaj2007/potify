'use client';
import { idbAdd, idbAll, idbClear, idbDelete, idbKeys } from '../p2p/idb';

/**
 * "Skipped" and "Not interested" events for the recommender. On this device only, bounded like the play log so they
 * cannot grow forever; best effort (a storage failure must never get in the way of playing music).
 */
export interface FeedbackEntry {
  kind: 'skip' | 'hide';
  at: number;
  infohash: string;
  artist: string;
  album?: string | null;
}

const MAX_ENTRIES = 2000;

export async function logFeedback(e: FeedbackEntry): Promise<void> {
  try {
    await idbAdd('feedback', e);
    const keys = await idbKeys('feedback');
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES)))
      await idbDelete('feedback', k);
  } catch {
    // storage unavailable: the recommendations just learn a little less
  }
}

export const readFeedback = () => idbAll<FeedbackEntry>('feedback');
export const clearFeedback = () => idbClear('feedback');
