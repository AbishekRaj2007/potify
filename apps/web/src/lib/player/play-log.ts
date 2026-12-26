'use client';
import type { BytesByHost, BytesByPath, BytesBySource } from '@swarmplay/core';
import { idbAdd, idbAll, idbClear, idbKeys, idbDelete } from '../p2p/idb';

/** Counted plays (~30 s of real audio), kept ON THIS DEVICE only: nothing is sent anywhere. */
export interface PlayLogEntry {
  at: number;
  infohash: string;
  title: string;
  /** Who made it. Missing in entries written before the recommender existed. */
  artist?: string;
  album?: string | null;
  sourceMix: BytesBySource;
  /** Web-seed bytes by host origin (primary vs mirrors). Missing in entries written before it was recorded. */
  webSources?: BytesByHost;
  /** Peer bytes by connection path (LAN / direct / relay). Missing in older entries and when unmeasured. */
  peerPaths?: BytesByPath;
  ttfaMs: number | null;
  rebuffers: number;
}

const MAX_ENTRIES = 2000;

export async function logPlay(e: PlayLogEntry): Promise<void> {
  try {
    await idbAdd('play_log', e);
    const keys = await idbKeys('play_log');
    // Keep the log bounded so it can't grow forever.
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES)))
      await idbDelete('play_log', k);
  } catch {
    // storage unavailable: stats are best-effort
  }
}

export const readPlayLog = () => idbAll<PlayLogEntry>('play_log');
export const clearPlayLog = () => idbClear('play_log');
