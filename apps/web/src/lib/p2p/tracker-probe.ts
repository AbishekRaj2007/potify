'use client';
import { publicEnv } from '../env';

export interface TrackerProbe {
  reachable: number;
  total: number;
}

let last: TrackerProbe | null = null;
let inflight: Promise<TrackerProbe> | null = null;

/** Can this network reach the trackers that introduce torrent peers? Some networks (schools, offices, Fortinet) filter them. */
export function probeTrackers(timeoutMs = 7000): Promise<TrackerProbe> {
  const urls = publicEnv.trackers.filter((t) => t.startsWith('ws'));
  inflight ??= Promise.all(
    urls.map(
      (u) =>
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs);
          try {
            const ws = new WebSocket(u);
            ws.onopen = () => {
              clearTimeout(timer);
              ws.close();
              resolve(true);
            };
            ws.onerror = () => {
              clearTimeout(timer);
              resolve(false);
            };
          } catch {
            clearTimeout(timer);
            resolve(false);
          }
        }),
    ),
  ).then((r) => {
    last = { reachable: r.filter(Boolean).length, total: urls.length };
    inflight = null;
    return last;
  });
  return inflight;
}

/** True once a probe has run and NO tracker answered: then the peer-to-peer path that avoids torrents goes first. */
export const torrentsBlocked = (): boolean => {
  if (!last) void probeTrackers(); // measure in the background; until it finishes, assume torrents work
  return last !== null && last.total > 0 && last.reachable === 0;
};
