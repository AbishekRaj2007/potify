import { MB, type SimConfig, type SimNodeSpec, type SimTrack } from './model';
import { Rng } from './rng';

export const SCENARIOS = [
  'cold-start',
  'growing-swarm',
  'uploader-leaves',
  'popular-burst',
  'cache-pressure',
] as const;
export type ScenarioName = (typeof SCENARIOS)[number];

export interface ScenarioOptions {
  nodes: number;
  seed: number;
  /** Simulated hours. */
  hours: number;
  /** Song size in MB (default 1.2 = 128 kbps AAC; a FLAC song is about 30). */
  trackMB?: number;
  /** Playback bitrate in kbps (default 128; FLAC is about 900). */
  bitrateKbps?: number;
}

const hex = (n: number, len: number) => n.toString(16).padStart(len, '0');

function makeTracks(
  count: number,
  opts: { backup: boolean; uploader?: number; sizeMB?: number },
): SimTrack[] {
  return Array.from({ length: count }, (_, i) => ({
    infohash: hex(i + 1, 40),
    id: `t${i}`,
    sizeBytes: Math.round((opts.sizeMB ?? 1.2) * MB),
    durationS: 75 + (i % 5) * 20,
    playCount: 0,
    hasBackup: opts.backup,
    uploaderId: opts.uploader !== undefined && i === 0 ? `u${opts.uploader}` : null,
  }));
}

/** Churny users: a few online windows per day, each 20-180 min, at a node-specific time of day. */
function sessions(
  rng: Rng,
  hours: number,
  always = false,
  regular = false,
): Array<[number, number]> {
  const total = hours * 60;
  if (always) return [[0, total]];
  const out: Array<[number, number]> = [];
  const tz = rng.int(0, 23) * 60;
  for (let day = 0; day * 1440 < total + 1440; day++) {
    // `regular` listeners keep two long daily windows (a desktop left open); casual ones come and go.
    const n = regular ? 2 : rng.int(1, 3);
    for (let i = 0; i < n; i++) {
      const start =
        day * 1440 + ((tz + (regular ? i * 720 + rng.int(0, 120) : rng.int(0, 1000))) % 1440);
      out.push([start, start + (regular ? rng.int(180, 300) : rng.int(20, 180))]);
    }
  }
  return out.filter(([a]) => a < total);
}

function makeNodes(
  rng: Rng,
  n: number,
  hours: number,
  o: {
    joinSpreadMin?: number;
    capMB?: number;
    donateMB?: number;
    always?: boolean;
    regular?: boolean;
    listen?: number;
  } = {},
): SimNodeSpec[] {
  return Array.from({ length: n }, (_, id) => {
    const join = o.joinSpreadMin ? Math.round((id / Math.max(1, n - 1)) * o.joinSpreadMin) : 0;
    return {
      id,
      joinMin: join,
      sessions: sessions(rng, hours, o.always, o.regular)
        .map(([a, b]) => [Math.max(a, join), Math.max(b, join)] as [number, number])
        .filter(([a, b]) => b > a),
      // Throttled home uplinks: 64 KB/s to 1 MB/s.
      uplinkBps: Math.round(rng.range(64, 1024) * 1024),
      natRestricted: rng.chance(0.18), // ~15-20% of peers need a TURN relay (plan.md)
      capBytes: (o.capMB ?? 500) * MB,
      donateBytes: (o.donateMB ?? 100) * MB,
      listenPerMin: o.listen ?? 1 / 25,
      visibleFraction: 0.75,
    };
  });
}

export function buildScenario(name: ScenarioName, o: ScenarioOptions): SimConfig {
  const rng = new Rng(o.seed);
  const base = {
    seed: o.seed,
    controller: true,
    turnSuccess: 0.35,
    seederOnline: () => true,
    ...(o.bitrateKbps ? { bitrateBps: Math.round((o.bitrateKbps * 1000) / 8) } : {}),
  };
  const D = o.hours * 60;
  switch (name) {
    case 'cold-start': // 1 user: seeder + web seed only
      return {
        ...base,
        durationMin: D,
        tracks: makeTracks(50, { backup: true, sizeMB: o.trackMB }),
        nodes: makeNodes(rng, 1, o.hours, { always: true, listen: 1 / 8 }),
      };
    case 'growing-swarm': // users trickle in over the first half
      return {
        ...base,
        durationMin: D,
        tracks: makeTracks(50, { backup: true, sizeMB: o.trackMB }),
        nodes: makeNodes(rng, o.nodes, o.hours, { joinSpreadMin: D / 2 }),
      };
    case 'uploader-leaves': {
      // The uploaded track has NO durable backup here (worst case: R2 copy evicted, seeder down): replicas alone must carry it.
      const tracks = makeTracks(30, { backup: false, uploader: 0, sizeMB: o.trackMB });
      return {
        ...base,
        durationMin: D,
        tracks,
        seederOnline: () => false,
        nodes: makeNodes(rng, o.nodes, o.hours, { regular: true, listen: 1 / 15 }).map((n) =>
          n.id === 0 ? { ...n, sessions: [[0, D]] as Array<[number, number]> } : n,
        ),
        initialHolds: tracks.map((_, i) => ({ nodeId: 0, trackIndex: i })),
        uploaderLeaves: { nodeId: 0, atMin: Math.round(D / 4) },
      };
    }
    case 'popular-burst': // 80% of nodes want the same song within 10 minutes
      return {
        ...base,
        durationMin: D,
        tracks: makeTracks(50, { backup: true, sizeMB: o.trackMB }),
        nodes: makeNodes(rng, o.nodes, o.hours, { always: true, listen: 1 / 40 }),
        burst: { atMin: Math.round(D / 3), trackIndex: 7, fraction: 0.8, spreadMin: 10 },
      };
    case 'cache-pressure': // small caps, many tracks: eviction runs constantly and must never exceed the cap
      return {
        ...base,
        durationMin: D,
        tracks: makeTracks(120, { backup: true, sizeMB: o.trackMB }).map((t) => ({
          ...t,
          sizeBytes: Math.round((o.trackMB ?? 4) * MB),
        })),
        nodes: makeNodes(rng, o.nodes, o.hours, {
          capMB: 20,
          donateMB: 8,
          always: true,
          listen: 1 / 6,
        }),
      };
  }
}
