/**
 * Locality-aware peers: which WebRTC peers to let go of while downloading a song, so that close, direct peers do
 * the work. WebTorrent already asks fast peers for more pieces, but it never looks at HOW a peer is connected:
 * - a peer on the same network ("lan") is the cheapest and fastest path there is;
 * - a peer reached through the TURN relay costs the relay's capped budget (CLAUDE.md) and adds latency;
 * - every connection slot held by a far, slow peer is one a closer peer waiting in the queue cannot use.
 * The browser reads each link from WebRTC stats (candidate types and round-trip time, never addresses); the
 * choice is made here, pure and tested.
 */

export type PeerPath = 'lan' | 'direct' | 'relay' | 'unknown';

export interface PeerLink {
  id: string;
  path: PeerPath;
  /** Round-trip time of the selected candidate pair, or null if WebRTC has not measured it yet. */
  rttMs: number | null;
  /** Bytes per second this peer is sending us now. */
  downloadBps: number;
  /** Bytes this peer has sent us on this connection. */
  downloadedBytes: number;
}

export interface LocalityOptions {
  /**
   * Drop relayed peers only while at least this many direct or LAN peers have sent us data. 4, not 2: in the
   * simulator, a swarm of four or fewer that let a relay go stalled playback more often when a direct peer then left.
   */
  minUseful: number;
  /** Peers kept per song; beyond this the worst-connected ones are let go, so queued peers get a slot. */
  maxPeers: number;
  /** The fastest peers right now are never dropped, whatever their path: playback needs the bytes. */
  keepFastest: number;
  /**
   * Bytes per second the direct and LAN peers must deliver TOGETHER before a relayed peer may go (the player passes
   * twice the song's playback rate). 0 = no rate condition. Without it, a small swarm lost the relayed peer it still
   * needed and playback stalled more often (docs/sim-results-locality.md).
   */
  neededBps: number;
}

export const LOCALITY_DEFAULTS: LocalityOptions = {
  minUseful: 4,
  maxPeers: 8,
  keepFastest: 2,
  neededBps: 0,
};

/** The rate close peers must reach before relays go: twice what playback consumes. */
export function playbackSafeBps(sizeBytes: number, durationS: number): number {
  return sizeBytes > 0 && durationS > 0 ? (2 * sizeBytes) / durationS : 0;
}

/** The path of a connection from its ICE candidate types (`host`, `srflx`, `prflx`, `relay`). */
export function pathFromCandidates(local?: string, remote?: string): PeerPath {
  if (local === 'relay' || remote === 'relay') return 'relay';
  if (local === 'host' && remote === 'host') return 'lan';
  const known = new Set(['host', 'srflx', 'prflx']);
  if (local && remote && known.has(local) && known.has(remote)) return 'direct';
  return 'unknown';
}

const PATH_RANK: Record<PeerPath, number> = { lan: 0, direct: 1, unknown: 2, relay: 3 };

/** Best-connected first: LAN, then direct, unknown, relay; then lower round-trip time; then faster. */
export function compareLinks(a: PeerLink, b: PeerLink): number {
  const byPath = PATH_RANK[a.path] - PATH_RANK[b.path];
  if (byPath !== 0) return byPath;
  const ra = a.rttMs ?? Number.POSITIVE_INFINITY;
  const rb = b.rttMs ?? Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (a.downloadBps !== b.downloadBps) return b.downloadBps - a.downloadBps;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The peers to disconnect now. Never a LAN peer, never one of the `keepFastest` fastest. Relayed peers go once
 * `minUseful` direct or LAN peers are delivering at `neededBps` together; then, above `maxPeers`, the
 * worst-connected peers go.
 */
export function peersToDrop(
  links: readonly PeerLink[],
  opts: LocalityOptions = LOCALITY_DEFAULTS,
): string[] {
  const fastest = new Set(
    [...links]
      .filter((l) => l.downloadBps > 0)
      .sort((a, b) => b.downloadBps - a.downloadBps || compareLinks(a, b))
      .slice(0, Math.max(0, opts.keepFastest))
      .map((l) => l.id),
  );
  const isProtected = (l: PeerLink) => l.path === 'lan' || fastest.has(l.id);
  const close = links.filter((l) => l.path === 'lan' || l.path === 'direct');
  const useful = close.filter((l) => l.downloadedBytes > 0).length;
  const closeBps = close.reduce((sum, l) => sum + l.downloadBps, 0);

  const drop = new Set<string>();
  if (useful >= opts.minUseful && closeBps >= opts.neededBps)
    for (const l of links) if (l.path === 'relay' && !isProtected(l)) drop.add(l.id);

  const kept = links.filter((l) => !drop.has(l.id));
  const excess = kept.length - Math.max(0, opts.maxPeers);
  if (excess > 0) {
    const worstFirst = kept.filter((l) => !isProtected(l)).sort((a, b) => compareLinks(b, a));
    for (const l of worstFirst.slice(0, excess)) drop.add(l.id);
  }
  return links.filter((l) => drop.has(l.id)).map((l) => l.id);
}

/** Bytes received from other listeners, by connection path (Stats "Peer connections"). */
export type BytesByPath = Partial<Record<PeerPath, number>>;

/** Add `add` into `into` (mutates and returns `into`). */
export function addBytesByPath(
  into: BytesByPath,
  add: Readonly<BytesByPath> | undefined,
): BytesByPath {
  for (const [path, n] of Object.entries(add ?? {}) as Array<[PeerPath, number]>)
    if (n > 0) into[path] = (into[path] ?? 0) + n;
  return into;
}

export interface PathShare {
  path: PeerPath;
  bytes: number;
  /** Share of all peer bytes, 0-100. */
  pct: number;
}

/**
 * How the bytes from other listeners reached this device: same network, direct, or through the relay. Peer bytes
 * without a recorded path (older log entries, the Nostr transport, connections that closed before they were
 * measured) are kept as "unknown", so the shares always add up to the play log's peer bytes.
 */
export function summarizePeerPaths(
  rows: readonly { sourceMix: { peers: number } | null; peerPaths?: BytesByPath | null }[],
): PathShare[] {
  const sum: Record<PeerPath, number> = { lan: 0, direct: 0, relay: 0, unknown: 0 };
  for (const r of rows) {
    if (!r.sourceMix) continue;
    let credited = 0;
    for (const path of ['lan', 'direct', 'relay'] as const) {
      const n = Math.max(0, r.peerPaths?.[path] ?? 0);
      sum[path] += n;
      credited += n;
    }
    sum.unknown += Math.max(0, r.sourceMix.peers - credited);
  }
  const total = sum.lan + sum.direct + sum.relay + sum.unknown;
  if (total === 0) return [];
  return (Object.entries(sum) as Array<[PeerPath, number]>)
    .filter(([, bytes]) => bytes > 0)
    .map(([path, bytes]) => ({ path, bytes, pct: (bytes / total) * 100 }))
    .sort((a, b) => b.bytes - a.bytes);
}
