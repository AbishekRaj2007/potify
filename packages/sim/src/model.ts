import {
  CacheManager,
  MemoryCacheStorage,
  buildPayload,
  emptyBytesBySource,
  percentile,
  replicaCounts,
  runReplicaTick,
  type BytesBySource,
  type PresencePayload,
  type ReplicaTickStore,
  type TickTrack,
} from '@swarmplay/core';
import { Rng } from './rng';

/**
 * A minute-resolution model of the swarm. It deliberately reuses the REAL logic from packages/core:
 * CacheManager (caps, eviction), presence/replica rules, and the replica controller tick. What is
 * modeled (not real) is the network: uplink capacity, churn, NAT reachability and latencies.
 * Numbers from here are model outputs; browser-measured numbers come from `--mode browser`.
 */

const MB = 1024 * 1024;
const BITRATE_BPS = 16_000; // 128 kbps AAC ~ 16 KB/s

export interface SimTrack {
  infohash: string;
  id: string;
  sizeBytes: number;
  durationS: number;
  playCount: number;
  /** Durable HTTP copy (seeder / R2 web seed). */
  hasBackup: boolean;
  uploaderId: string | null;
}

export interface SimNodeSpec {
  id: number;
  joinMin: number;
  /** Online windows in minutes. */
  sessions: Array<[number, number]>;
  uplinkBps: number;
  natRestricted: boolean;
  capBytes: number;
  donateBytes: number;
  /** Chance per online minute to start listening to something. */
  listenPerMin: number;
  /** Fraction of online time the tab is visible (can seed). */
  visibleFraction: number;
}

export interface SimConfig {
  seed: number;
  durationMin: number;
  tracks: SimTrack[];
  nodes: SimNodeSpec[];
  seederOnline: (min: number) => boolean;
  /** Replica controller on/off (for comparison runs). */
  controller: boolean;
  /** Share of NAT-restricted<->NAT-restricted pairs a TURN relay can still connect (capped fallback). */
  turnSuccess: number;
  /** Optional scripted request: at `atMin`, `fraction` of nodes try to play `trackIndex`. */
  burst?: { atMin: number; trackIndex: number; fraction: number; spreadMin: number };
  /** Optional: this node leaves for good at the given minute (the uploader). */
  uploaderLeaves?: { nodeId: number; atMin: number };
  /** Nodes that start with one track already cached (the uploader). */
  initialHolds?: Array<{ nodeId: number; trackIndex: number }>;
  controllerTickMin?: number;
  /** Playback bitrate in bytes/s (default 16 KB/s = 128 kbps AAC; FLAC is about 112 KB/s). */
  bitrateBps?: number;
}

export interface SimResult {
  plays: number;
  failedPlays: number;
  stalls: number;
  bytes: BytesBySource;
  peerOffloadPct: number | null;
  availabilityPct: number;
  /** Availability of tracks whose replica target was met when sampled (the Phase 7 AC). */
  availabilityTargetMetPct: number | null;
  ttfaP50: number | null;
  ttfaP95: number | null;
  cacheHitRate: number | null;
  controllerAssignments: number;
  mailboxEvicted: number;
  maxCacheUsageRatio: number;
  peakOnline: number;
}

interface NodeState {
  spec: SimNodeSpec;
  cache: CacheManager;
  load: number; // bytes/s of uplink currently committed
  loads: Array<{ until: number; bps: number }>;
  pendingFetch: Array<{ doneAt: number; track: SimTrack }>;
  gone: boolean;
}

export async function runSim(cfg: SimConfig): Promise<SimResult> {
  const demandBps = (cfg.bitrateBps ?? BITRATE_BPS) * 1.25; // a little headroom so playback doesn't stall
  const rng = new Rng(cfg.seed);
  let minute = 0;
  const nodes: NodeState[] = cfg.nodes.map((spec) => ({
    spec,
    cache: new CacheManager({
      storage: new MemoryCacheStorage(),
      capBytes: spec.capBytes,
      donatedCapBytes: spec.donateBytes,
      policy: 'scored',
      now: () => minute * 60_000,
    }),
    load: 0,
    loads: [],
    pendingFetch: [],
    gone: false,
  }));
  const trackBy = new Map(cfg.tracks.map((t) => [t.infohash, t]));

  for (const h of cfg.initialHolds ?? []) {
    const t = cfg.tracks[h.trackIndex];
    const n = nodes[h.nodeId];
    if (t && n) {
      await n.cache.reserve(t.infohash, t.sizeBytes, 'pinned');
      await n.cache.markComplete(t.infohash);
    }
  }

  const bytes = emptyBytesBySource();
  const ttfa: number[] = [];
  let plays = 0,
    failed = 0,
    stalls = 0,
    cacheHits = 0,
    assignments = 0,
    mailboxEvicted = 0,
    peakOnline = 0,
    maxUsage = 0;
  let snapAvail = 0,
    snapTotal = 0,
    targetAvail = 0,
    targetTotal = 0;
  const covered = new Set<string>();

  const online = (n: NodeState, m: number) =>
    !n.gone && n.spec.sessions.some(([a, b]) => m >= a && m < b);
  /** A tab that is visible (or playing) and allowed to seed. Re-rolled per minute from a hash of (node, minute). */
  const canSeed = (n: NodeState, m: number) =>
    online(n, m) &&
    ((Math.imul(n.spec.id + 1, 2654435761) ^ Math.imul(m + 1, 40503)) >>> 0) / 4294967296 <
      n.spec.visibleFraction;

  function presence(m: number): PresencePayload[] {
    const out: PresencePayload[] = [];
    for (const n of nodes) {
      if (!online(n, m)) continue;
      const seeds = canSeed(n, m);
      out.push(
        buildPayload(
          {
            deviceId: `n${n.spec.id}`,
            userId: `u${n.spec.id}`,
            holds: n.cache
              .list()
              .filter((t) => t.complete)
              .map((t) => t.infohash),
            freeDonatedBytes: Math.max(0, n.spec.donateBytes - n.cache.poolUsage('donated')),
            onlineHoursMask: hoursMask(n.spec),
          },
          {
            online: true,
            tabVisible: seeds,
            audioPlaying: false,
            seedingEnabled: true,
            saveData: false,
            underBandwidthCap: true,
          },
          m * 60_000,
        ),
      );
    }
    return out;
  }

  const store: ReplicaTickStore = {
    listActiveTracks: async () =>
      cfg.tracks.map(
        (t) =>
          ({
            id: t.id,
            infohash: t.infohash,
            sizeBytes: t.sizeBytes,
            playCount: t.playCount,
            uploaderId: t.uploaderId,
            hasMailbox: t.hasBackup && t.uploaderId !== null,
            createdAtMs: 0,
          }) satisfies TickTrack,
      ),
    listOpenRequests: async () => [],
    writeSnapshots: async () => undefined,
    writeAssignments: async () => undefined,
    markRequestsFulfilled: async () => undefined,
    evictMailbox: async (t) => {
      const tr = trackBy.get(t.infohash);
      if (tr) tr.hasBackup = false;
      mailboxEvicted++;
    },
  };

  async function startPlay(n: NodeState, track: SimTrack, m: number) {
    plays++;
    track.playCount++;
    const cached = n.cache.has(track.infohash);
    if (cached) {
      cacheHits++;
      bytes.cache += track.sizeBytes;
      ttfa.push(rng.range(10, 40));
      await n.cache.recordPlay(track.infohash);
      return;
    }
    // Reachable replicas: online, allowed to seed, not the requester, and connectable (NAT).
    const peers = nodes.filter(
      (p) =>
        p !== n &&
        canSeed(p, m) &&
        p.cache.has(track.infohash) &&
        (!(n.spec.natRestricted && p.spec.natRestricted) || rng.chance(cfg.turnSuccess)),
    );
    const capacity = peers.reduce((s, p) => s + Math.max(0, p.spec.uplinkBps - p.load), 0);
    const backup = track.hasBackup && cfg.seederOnline(m);
    let peerShare = Math.min(1, capacity / demandBps);
    if (!backup && peers.length === 0) {
      failed++;
      return; // nobody can serve it
    }
    if (!backup) {
      if (peerShare < 0.95) stalls += Math.ceil((1 - peerShare) * 4); // not enough peer uplink and no web seed to fill the gap
    }
    if (peerShare === 0 && !backup) peerShare = 0;
    const fromPeers = peerShare * track.sizeBytes;
    const fromWeb = backup ? (1 - peerShare) * track.sizeBytes : 0;
    bytes.peers += fromPeers;
    bytes.webseed += fromWeb;
    // Commit uplink from the chosen peers for the length of the track.
    let need = peerShare * demandBps;
    for (const p of peers) {
      if (need <= 0) break;
      const give = Math.min(need, Math.max(0, p.spec.uplinkBps - p.load));
      p.load += give;
      p.loads.push({ until: m + Math.ceil(track.durationS / 60), bps: give });
      need -= give;
    }
    // Latency model: web seed answers fast; a pure peer start pays WebRTC signalling + ICE.
    ttfa.push(backup ? rng.range(150, 600) : rng.range(500, 1500));
    // Cache it (through CacheManager, so caps and eviction are the real ones).
    const r = await n.cache.reserve(track.infohash, track.sizeBytes, 'hot');
    if (r.ok) await n.cache.markComplete(track.infohash);
  }

  for (minute = 0; minute < cfg.durationMin; minute++) {
    const m = minute;
    for (const n of nodes) {
      n.loads = n.loads.filter((l) => {
        if (l.until <= m) {
          n.load -= l.bps;
          return false;
        }
        return true;
      });
      if (
        cfg.uploaderLeaves &&
        cfg.uploaderLeaves.nodeId === n.spec.id &&
        m >= cfg.uploaderLeaves.atMin
      )
        n.gone = true;
      // Finished donations land in the donated pool.
      const done = n.pendingFetch.filter((f) => f.doneAt <= m);
      n.pendingFetch = n.pendingFetch.filter((f) => f.doneAt > m);
      for (const f of done) {
        if (!online(n, m)) continue;
        const r = await n.cache.reserve(f.track.infohash, f.track.sizeBytes, 'donated');
        if (r.ok) await n.cache.markComplete(f.track.infohash);
      }
    }
    const onlineNodes = nodes.filter((n) => online(n, m));
    peakOnline = Math.max(peakOnline, onlineNodes.length);

    // Listening
    for (const n of onlineNodes) {
      if (n.spec.joinMin > m) continue;
      if (rng.chance(n.spec.listenPerMin))
        await startPlay(n, cfg.tracks[rng.zipf(cfg.tracks.length)] as SimTrack, m);
    }
    if (cfg.burst && m >= cfg.burst.atMin && m < cfg.burst.atMin + cfg.burst.spreadMin) {
      const t = cfg.tracks[cfg.burst.trackIndex] as SimTrack;
      for (const n of onlineNodes)
        if (rng.chance(cfg.burst.fraction / cfg.burst.spreadMin)) await startPlay(n, t, m);
    }

    // Replica controller + availability sampling every N minutes
    if (m % (cfg.controllerTickMin ?? 5) === 0) {
      const entries = presence(m);
      if (cfg.controller) {
        const r = await runReplicaTick(store, entries, m * 60_000);
        assignments += r.assignments.length;
        for (const a of r.assignments) {
          const id = Number(a.deviceId.slice(1));
          const t = trackBy.get(a.infohash);
          const n = nodes[id];
          if (n && t)
            n.pendingFetch.push({
              doneAt: m + Math.max(1, Math.ceil(t.sizeBytes / (n.spec.uplinkBps * 4) / 60)) + 1,
              track: t,
            });
        }
      }
      const counts = replicaCounts(entries, m * 60_000);
      const leaveAt = cfg.uploaderLeaves?.atMin ?? Infinity;
      for (const t of cfg.tracks) {
        const live = counts.get(t.infohash) ?? 0;
        const available = live > 0 || (t.hasBackup && cfg.seederOnline(m));
        snapTotal++;
        if (available) snapAvail++;
        // Phase 7 AC: tracks whose replica target was met (>= 3 holders besides the uploader) right before
        // the uploader left must stay available afterwards, WITHOUT relying on a durable backup copy.
        if (m < leaveAt) {
          const holders = nodes.filter(
            (x) => x.spec.id !== cfg.uploaderLeaves?.nodeId && x.cache.has(t.infohash),
          ).length;
          if (holders >= 3) covered.add(t.infohash);
          else covered.delete(t.infohash);
        } else if (covered.has(t.infohash)) {
          targetTotal++;
          if (live > 0) targetAvail++;
        }
      }
    }
    for (const n of nodes)
      maxUsage = Math.max(maxUsage, n.cache.capBytes ? n.cache.usageBytes / n.cache.capBytes : 0);
  }

  const net = bytes.peers + bytes.webseed;
  return {
    plays,
    failedPlays: failed,
    stalls,
    bytes,
    peerOffloadPct: net > 0 ? (bytes.peers / net) * 100 : null,
    availabilityPct: snapTotal ? (snapAvail / snapTotal) * 100 : 100,
    availabilityTargetMetPct: targetTotal ? (targetAvail / targetTotal) * 100 : null,
    ttfaP50: percentile(ttfa, 50),
    ttfaP95: percentile(ttfa, 95),
    cacheHitRate: plays ? cacheHits / plays : null,
    controllerAssignments: assignments,
    mailboxEvicted,
    maxCacheUsageRatio: maxUsage,
    peakOnline,
  };
}

function hoursMask(s: SimNodeSpec): number {
  let mask = 0;
  for (const [a, b] of s.sessions)
    for (let m = a; m < b; m += 30) mask |= 1 << (Math.floor(m / 60) % 24);
  return mask;
}

export { MB };
