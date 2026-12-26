'use client';
import {
  LOCALITY_DEFAULTS,
  pathFromCandidates,
  peersToDrop,
  type PeerLink,
  type PeerPath,
} from '@swarmplay/core';
import type { WtTorrent, WtWire } from './wt-types';

/** How often a downloading song's peers are looked at. */
const CHECK_MS = 5000;

/** The last measured link of each connection, for the debug panel (a WeakMap: closed wires are forgotten). */
const lastLinks = new WeakMap<WtWire, { path: PeerPath; rttMs: number | null }>();
export const linkOf = (wire: WtWire) => lastLinks.get(wire) ?? null;

interface RtcPeer {
  id: string;
  pc: RTCPeerConnection;
  wire: WtWire;
}

/**
 * The torrent's connected WebRTC peers. WebTorrent keeps the connection only in its internal peer list (`_peers`,
 * each with its simple-peer `conn` holding the RTCPeerConnection `_pc`), so this is best effort like `webSeedHost`:
 * if an upgrade renames those fields, no peer is found and nothing is ever dropped.
 */
function rtcPeers(t: WtTorrent): RtcPeer[] {
  const peers = (t as unknown as { _peers?: unknown })._peers;
  const out: RtcPeer[] = [];
  if (!(peers instanceof Map)) return out;
  for (const p of peers.values() as Iterable<{
    id?: unknown;
    type?: unknown;
    wire?: WtWire | null;
    conn?: { _pc?: unknown } | null;
  }>) {
    const pc = p.conn?._pc;
    if (
      p.type === 'webrtc' &&
      typeof p.id === 'string' &&
      p.wire &&
      pc instanceof RTCPeerConnection
    )
      out.push({ id: p.id, pc, wire: p.wire });
  }
  return out;
}

/** Path and round-trip time of the connection's selected candidate pair. Only candidate TYPES are read: no address. */
export async function readLink(
  pc: RTCPeerConnection,
): Promise<{ path: PeerPath; rttMs: number | null }> {
  const stats = await pc.getStats();
  let pair: RTCIceCandidatePairStats | undefined;
  stats.forEach((r: { type?: string; selectedCandidatePairId?: string }) => {
    if (r.type === 'transport' && r.selectedCandidatePairId)
      pair = stats.get(r.selectedCandidatePairId) as RTCIceCandidatePairStats | undefined;
  });
  // Firefox has no transport stats: fall back to the nominated, working pair.
  if (!pair)
    stats.forEach((r: RTCIceCandidatePairStats) => {
      if (!pair && r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) pair = r;
    });
  if (!pair) return { path: 'unknown', rttMs: null };
  const type = (id: string) =>
    (stats.get(id) as { candidateType?: string } | undefined)?.candidateType;
  const rtt = pair.currentRoundTripTime;
  return {
    path: pathFromCandidates(type(pair.localCandidateId), type(pair.remoteCandidateId)),
    rttMs: typeof rtt === 'number' && Number.isFinite(rtt) ? Math.round(rtt * 1000) : null,
  };
}

/**
 * While this song downloads, every few seconds: read each WebRTC peer's link and disconnect the ones core
 * `peersToDrop` picks (relayed or far peers, once enough close ones deliver twice the playback rate, `neededBps`).
 * WebTorrent then connects to a peer
 * waiting in its queue. Stops when the song is complete, the torrent is gone, or `signal` aborts.
 */
export function watchPeerLocality(
  t: WtTorrent,
  signal: AbortSignal,
  neededBps: number,
  /** Told each measured connection's path, so its bytes can be counted by path (Stats). */
  onPath?: (wire: WtWire, path: PeerPath) => void,
): { measureNow: () => Promise<void> } {
  let busy = false;
  const timer = setInterval(() => {
    if (signal.aborted || t.destroyed || t.done) return clearInterval(timer);
    if (busy) return;
    busy = true;
    void check(t, neededBps, onPath).finally(() => (busy = false));
  }, CHECK_MS);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  return {
    /**
     * Measure every connection's path once more, without dropping anyone. Called when the download completes: a
     * song that downloads in under 5 s would otherwise never have its peers measured. At most 1 s.
     */
    measureNow: () =>
      Promise.race([
        measure(t, onPath).then(() => undefined),
        new Promise<void>((r) => setTimeout(r, 1000)),
      ]).catch(() => undefined),
  };
}

/** Each connected WebRTC peer's link and transfer numbers; each measured path goes to `onPath`. */
async function measure(
  t: WtTorrent,
  onPath?: (wire: WtWire, path: PeerPath) => void,
): Promise<PeerLink[]> {
  const peers = rtcPeers(t);
  if (peers.length === 0) return [];
  return Promise.all(
    peers.map(async (p) => {
      const l = await readLink(p.pc).catch(() => ({ path: 'unknown' as const, rttMs: null }));
      lastLinks.set(p.wire, l);
      if (l.path !== 'unknown') onPath?.(p.wire, l.path);
      return {
        id: p.id,
        ...l,
        downloadBps: p.wire.downloadSpeed(),
        downloadedBytes: p.wire.downloaded,
      };
    }),
  );
}

async function check(
  t: WtTorrent,
  neededBps: number,
  onPath?: (wire: WtWire, path: PeerPath) => void,
): Promise<void> {
  const links = await measure(t, onPath);
  if (links.length === 0 || t.destroyed || t.done) return;
  for (const id of peersToDrop(links, { ...LOCALITY_DEFAULTS, neededBps })) t.removePeer?.(id);
}
