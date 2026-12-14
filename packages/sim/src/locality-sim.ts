import {
  LOCALITY_DEFAULTS,
  peersToDrop,
  percentile,
  playbackSafeBps,
  type LocalityOptions,
  type PeerLink,
  type PeerPath,
} from '@swarmplay/core';
import { Rng } from './rng';

/**
 * "peer-locality": one song downloaded from a swarm, with and without the locality policy (core `peersToDrop`,
 * decision 0044). How long does the download take, and how much goes through the TURN relay?
 *
 * The policy is the REAL core function; the swarm is modelled. Peers are discovered in random order and the
 * downloader holds a limited number of connections; the rest wait in a queue (as in WebTorrent). A peer let go
 * is offered again by the tracker `reofferS` later (its next announce) and may be dropped again. Each second a
 * connected peer sends min(its upload, what its round-trip time allows with a fixed request window); a relayed peer
 * is also held to the coturn per-allocation cap (deploy/coturn/turnserver.conf). Peers leave at random.
 */

export interface LocalitySimConfig {
  seed: number;
  /** Downloads simulated (each with a fresh swarm). */
  downloads: number;
  /** Peers that hold the song (discovered over the run, in random order). */
  peers: number;
  /** Connections the downloader holds at once for one song. */
  slots: number;
  songBytes: number;
  /** Song length in seconds (playback consumes songBytes / songS per second). */
  songS: number;
  /** Share of peers on the same network, and through the relay; the rest are direct. */
  lanShare: number;
  relayShare: number;
  /** Bytes per second a relayed connection may carry (coturn max-bps). */
  relayCapBps: number;
  /** Bytes in flight per peer (WebTorrent pipelines requests), which bounds throughput at a given RTT. */
  windowBytes: number;
  /** Chance per second a connected peer goes away. */
  leaveRate: number;
  /** Seconds between policy checks (the browser checks every 5 s). */
  checkEveryS: number;
  /** Give up after this many seconds (counted as not finished). */
  maxSeconds: number;
  /** Peers are discovered at random times over this many seconds. */
  discoveryS: number;
  /**
   * Seconds until a peer that was let go is offered again (the tracker's next announce; an assumption, trackers set
   * their own interval). 0 = never offered again.
   */
  reofferS: number;
}

export interface LocalityStrategy {
  name: string;
  policy: boolean;
  /** Overrides of the policy's defaults (the first version waited for 2 useful peers instead of 4). */
  options?: Partial<LocalityOptions>;
  /** Keep relays until close peers deliver twice the playback rate (`neededBps`). */
  playbackGuard?: boolean;
}

export const LOCALITY_STRATEGIES: LocalityStrategy[] = [
  { name: 'first come, first served (before 0044)', policy: false },
  { name: 'first version (0044: 2 close peers)', policy: true, options: { minUseful: 2 } },
  { name: 'current (0045: 4 close peers + playback rate)', policy: true, playbackGuard: true },
];

export interface LocalitySimResult {
  strategy: string;
  downloads: number;
  finishedPct: number;
  /** Downloads where playback (started at 5% downloaded) caught up with the download at least once. */
  stalledPct: number;
  /** Seconds to the whole song. */
  doneP50: number | null;
  doneP95: number | null;
  /** Through the TURN relay, KB per download. */
  relayKbPerDownload: number;
  lanPct: number;
  directPct: number;
  relayPct: number;
  /** Peers let go per download. */
  dropsPerDownload: number;
}

export function peerLocalityConfig(opts: {
  seed: number;
  downloads?: number;
  peers?: number;
  overrides?: Partial<LocalitySimConfig>;
}): LocalitySimConfig {
  return {
    seed: opts.seed,
    downloads: opts.downloads ?? 500,
    peers: opts.peers ?? 20,
    slots: 10,
    songBytes: 5 * 1024 * 1024,
    songS: 240,
    lanShare: 0.1,
    relayShare: 0.2,
    relayCapBps: 65_536,
    windowBytes: 256 * 1024,
    leaveRate: 0.003,
    checkEveryS: 5,
    maxSeconds: 900,
    discoveryS: 20,
    reofferS: 60,
    ...opts.overrides,
  };
}

interface SimPeer {
  id: string;
  path: Exclude<PeerPath, 'unknown'>;
  rttMs: number;
  uploadBps: number;
  gone: boolean;
  /** Second the tracker tells us about this peer. */
  knownAt: number;
}

function makePeer(rng: Rng, i: number, cfg: LocalitySimConfig): SimPeer {
  const r = rng.next();
  const path = r < cfg.lanShare ? 'lan' : r < cfg.lanShare + cfg.relayShare ? 'relay' : 'direct';
  const base = path === 'lan' ? rng.range(1, 10) : rng.range(20, 250);
  return {
    id: `p${i}`,
    path,
    rttMs: path === 'relay' ? base + rng.range(40, 150) : base,
    // What one peer gives ONE downloader: its upload is throttled (Settings: 1 MB/s by default) and shared with
    // the other listeners it serves. Same-network peers are not held back by an internet uplink.
    uploadBps: path === 'lan' ? rng.range(1e6, 4e6) : rng.range(2e4, 2.5e5),
    gone: false,
    // Trackers hand out a few peers per announce, so the swarm shows up over the first ~20 s.
    knownAt: rng.range(0, cfg.discoveryS),
  };
}

/** Bytes per second this peer can send us now. */
function rate(p: SimPeer, cfg: LocalitySimConfig): number {
  const byRtt = cfg.windowBytes / (p.rttMs / 1000);
  const cap = p.path === 'relay' ? cfg.relayCapBps : Number.POSITIVE_INFINITY;
  return Math.min(p.uploadBps, byRtt, cap);
}

export function runLocalitySim(cfg: LocalitySimConfig, s: LocalityStrategy): LocalitySimResult {
  const rng = new Rng(cfg.seed); // same swarms for every strategy
  const times: number[] = [];
  const bytesByPath = { lan: 0, direct: 0, relay: 0 };
  let drops = 0;
  let stalls = 0;
  for (let d = 0; d < cfg.downloads; d++) {
    const swarm = Array.from({ length: cfg.peers }, (_, i) => makePeer(rng, i, cfg));
    const queue: SimPeer[] = [];
    const leaveRolls = Array.from({ length: cfg.maxSeconds * cfg.peers }, () => rng.next());
    const connected: SimPeer[] = [];
    /** Peers let go, and the second the tracker offers them again. */
    const comeBack: Array<{ p: SimPeer; at: number }> = [];
    const got = new Map<string, number>();
    let have = 0;
    let t = 0;
    let playStart: number | null = null;
    let stalled = false;
    for (; t < cfg.maxSeconds && have < cfg.songBytes; t++) {
      // Playback starts at 5% downloaded and then needs songBytes / songS per second, from the start of the file.
      if (playStart === null && have >= 0.05 * cfg.songBytes) playStart = t;
      if (playStart !== null && have < ((t - playStart) / cfg.songS) * cfg.songBytes)
        stalled = true;
      // Newly discovered peers join the queue in the order the tracker reports them.
      for (const p of swarm) if (p.knownAt <= t && p.knownAt > t - 1) queue.push(p);
      for (let i = comeBack.length - 1; i >= 0; i--) {
        const c = comeBack[i];
        if (c && c.at <= t) {
          comeBack.splice(i, 1);
          if (!c.p.gone) queue.push(c.p);
        }
      }
      while (connected.length < cfg.slots && queue.length) connected.push(queue.shift() as SimPeer);
      const rates = new Map<string, number>();
      for (const p of connected) {
        const r = Math.min(rate(p, cfg), cfg.songBytes - have);
        if (r <= 0) continue;
        have += r;
        rates.set(p.id, r);
        got.set(p.id, (got.get(p.id) ?? 0) + r);
        bytesByPath[p.path] += r;
      }
      // Peers leave at random (same rolls for every strategy, by peer and second).
      for (const p of connected)
        if ((leaveRolls[t * cfg.peers + Number(p.id.slice(1))] ?? 1) < cfg.leaveRate) p.gone = true;
      for (let i = connected.length - 1; i >= 0; i--)
        if (connected[i]?.gone) connected.splice(i, 1);
      if (s.policy && t % cfg.checkEveryS === cfg.checkEveryS - 1) {
        const links: PeerLink[] = connected.map((p) => ({
          id: p.id,
          path: p.path,
          rttMs: p.rttMs,
          downloadBps: rates.get(p.id) ?? 0,
          downloadedBytes: got.get(p.id) ?? 0,
        }));
        // The real defaults (keep at most 8): with 10 slots, letting the worst go gives a queued peer a turn.
        const neededBps = s.playbackGuard ? playbackSafeBps(cfg.songBytes, cfg.songS) : 0;
        const drop = new Set(peersToDrop(links, { ...LOCALITY_DEFAULTS, ...s.options, neededBps }));
        drops += drop.size;
        for (let i = connected.length - 1; i >= 0; i--) {
          const p = connected[i];
          if (p && drop.has(p.id)) {
            connected.splice(i, 1);
            if (cfg.reofferS > 0) comeBack.push({ p, at: t + cfg.reofferS });
          }
        }
      }
    }
    if (have >= cfg.songBytes) times.push(t);
    if (stalled || have < cfg.songBytes) stalls++;
  }
  const total = bytesByPath.lan + bytesByPath.direct + bytesByPath.relay || 1;
  const pct = (x: number) => Math.round((1000 * x) / total) / 10;
  return {
    strategy: s.name,
    downloads: cfg.downloads,
    finishedPct: Math.round((1000 * times.length) / cfg.downloads) / 10,
    stalledPct: Math.round((1000 * stalls) / cfg.downloads) / 10,
    doneP50: percentile(times, 50),
    doneP95: percentile(times, 95),
    relayKbPerDownload: Math.round(bytesByPath.relay / 1024 / cfg.downloads),
    lanPct: pct(bytesByPath.lan),
    directPct: pct(bytesByPath.direct),
    relayPct: pct(bytesByPath.relay),
    dropsPerDownload: Math.round((10 * drops) / cfg.downloads) / 10,
  };
}

/** The grid the CLI runs: two song sizes, small to medium swarms, every strategy. */
export function localityGrid(
  seed: number,
  downloads: number,
): Array<LocalitySimResult & { song: string }> {
  const rows: Array<LocalitySimResult & { song: string }> = [];
  for (const mb of [5, 30])
    for (const peers of [4, 8, 20]) {
      const cfg = peerLocalityConfig({
        seed,
        downloads,
        peers,
        overrides: { songBytes: mb * 1048576 },
      });
      for (const s of LOCALITY_STRATEGIES)
        rows.push({ ...runLocalitySim(cfg, s), song: `${mb} MB, ${peers} peers` });
    }
  return rows;
}

export function localityTable(rows: Array<LocalitySimResult & { song?: string }>): string {
  const f = (x: number | null, unit = '') => (x === null ? 'n/a' : `${x}${unit}`);
  const head =
    '| Song | Strategy | Finished | Playback stalled | Song done p50 | p95 | Through relay per song | LAN / direct / relay bytes | Peers let go |\n' +
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n';
  return (
    head +
    rows
      .map(
        (r) =>
          `| ${r.song ?? ''} | ${r.strategy} | ${r.finishedPct}% | ${r.stalledPct}% | ${f(r.doneP50, ' s')} | ${f(r.doneP95, ' s')} | ${r.relayKbPerDownload} KB | ${r.lanPct}% / ${r.directPct}% / ${r.relayPct}% | ${r.dropsPerDownload} |`,
      )
      .join('\n')
  );
}
