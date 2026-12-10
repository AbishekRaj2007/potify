import {
  memoryStatsStore,
  percentile,
  rankSources,
  recordFailure,
  recordSuccess,
  sourceKey,
  type ScoreOptions,
} from '@swarmplay/core';
import { Rng } from './rng';

/**
 * "flaky-mirrors": how fast does a play find a working web source, and how often does it find none, when a song has
 * several hosts of different quality? It compares the old fixed order (try the primary, then the next, one at a time)
 * with the ranked, hedged choice the apps use now (core source-score.ts + source-race.ts).
 *
 * The ranking and the health record are the REAL core functions. The network is modelled: each host has a latency
 * distribution, random failures and outage windows (a publisher's Mac asleep, a friend's server down). The hedged
 * race is replayed as discrete events by `simulateRace`, which mirrors core `raceSources` (a test checks the two
 * agree), because the real one runs on wall-clock timers.
 */

export interface HostModel {
  url: string;
  /** Median time to answer, ms. */
  medianMs: number;
  /** Spread of the log-normal latency (0 = always the median). */
  sigma: number;
  /** Chance a single request fails while the host is up. */
  failRate: number;
  /** Down periods, [startMin, endMin). */
  outages: Array<[number, number]>;
  /** While down: chance a request fails fast (refused, 502) rather than hanging until the timeout. */
  fastFailWhenDown: number;
}

export interface ProbeResult {
  ok: boolean;
  /** Time until it answered or gave up (already capped at the probe timeout). */
  ms: number;
}

export interface RaceResult {
  winner: string | null;
  /** Time until a source answered, or until every source had failed. */
  ms: number;
  /** Requests started (load put on hosts). */
  requests: number;
  /** Outcomes that arrived before the race was decided (what the app records). */
  outcomes: Array<{ url: string } & ProbeResult>;
}

/**
 * Discrete-event replay of core `raceSources`: start the leader; every `hedgeMs` without an answer, start the next
 * source (at most `maxInFlight` at once); a failure starts the next at once; the first OK answer wins.
 */
export function simulateRace(
  order: readonly string[],
  probe: (url: string) => ProbeResult,
  hedgeMs: number,
  maxInFlight = 2,
): RaceResult {
  type Running = { url: string; end: number; r: ProbeResult };
  const running: Running[] = [];
  const hedges: number[] = [];
  const outcomes: RaceResult['outcomes'] = [];
  let next = 0;
  let requests = 0;
  const launch = (t: number) => {
    if (next >= order.length || running.length >= maxInFlight) return;
    const url = order[next++] as string;
    const r = probe(url);
    requests++;
    running.push({ url, end: t + r.ms, r });
    hedges.push(t + hedgeMs);
  };
  if (order.length === 0) return { winner: null, ms: 0, requests: 0, outcomes };
  launch(0);
  for (;;) {
    const firstEnd = running.reduce<Running | null>((a, b) => (a && a.end <= b.end ? a : b), null);
    const firstHedge = hedges.length ? Math.min(...hedges) : Infinity;
    if (!firstEnd) return { winner: null, ms: 0, requests, outcomes };
    if (firstHedge < firstEnd.end) {
      hedges.splice(hedges.indexOf(firstHedge), 1);
      launch(firstHedge);
      continue;
    }
    running.splice(running.indexOf(firstEnd), 1);
    const t = firstEnd.end;
    outcomes.push({ url: firstEnd.url, ...firstEnd.r });
    if (firstEnd.r.ok) return { winner: firstEnd.url, ms: t, requests, outcomes };
    if (next < order.length) launch(t);
    else if (running.length === 0) return { winner: null, ms: t, requests, outcomes };
  }
}

/** The old behaviour: one source at a time, in the given order, each until it answers or times out. */
export function sequential(
  order: readonly string[],
  probe: (url: string) => ProbeResult,
): RaceResult {
  const outcomes: RaceResult['outcomes'] = [];
  let ms = 0;
  for (const url of order) {
    const r = probe(url);
    ms += r.ms;
    outcomes.push({ url, ...r });
    if (r.ok) return { winner: url, ms, requests: outcomes.length, outcomes };
  }
  return { winner: null, ms, requests: outcomes.length, outcomes };
}

export interface Strategy {
  name: string;
  kind: 'fixed' | 'ranked';
  hedgeMs?: number;
  score?: ScoreOptions;
}

export interface SourceSimConfig {
  seed: number;
  hours: number;
  devices: number;
  /** Minutes between plays on one device. */
  playEveryMin: number;
  probeTimeoutMs: number;
  hosts: HostModel[];
}

export interface SourceSimResult {
  strategy: string;
  plays: number;
  /** ms until a working source answered, over plays that found one. */
  p50: number | null;
  p95: number | null;
  /** Plays where no source answered (the song could not start from the web). */
  failedPct: number;
  requestsPerPlay: number;
  /** Share of plays each host served. */
  served: Record<string, number>;
}

/** Box-Muller normal sample from the seeded RNG. */
function normal(rng: Rng): number {
  const u = Math.max(1e-12, rng.next());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.next());
}

export function probeHost(h: HostModel, atMin: number, timeoutMs: number, rng: Rng): ProbeResult {
  const down = h.outages.some(([a, b]) => atMin >= a && atMin < b);
  if (down)
    return rng.chance(h.fastFailWhenDown)
      ? { ok: false, ms: Math.min(timeoutMs, 150 + rng.next() * 300) }
      : { ok: false, ms: timeoutMs };
  const ms = h.medianMs * Math.exp(h.sigma * normal(rng));
  if (ms >= timeoutMs) return { ok: false, ms: timeoutMs };
  if (rng.chance(h.failRate)) return { ok: false, ms: Math.min(timeoutMs, ms) };
  return { ok: true, ms };
}

export function runSourceSim(cfg: SourceSimConfig, strategy: Strategy): SourceSimResult {
  const times: number[] = [];
  const served: Record<string, number> = {};
  let plays = 0;
  let failed = 0;
  let requests = 0;
  const urls = cfg.hosts.map((h) => h.url);
  const byUrl = new Map(cfg.hosts.map((h) => [h.url, h]));
  for (let d = 0; d < cfg.devices; d++) {
    // Same network draws for every strategy (seeded per device), so strategies are compared on equal terms.
    const rng = new Rng(cfg.seed * 7919 + d);
    const stats = memoryStatsStore();
    const offset = rng.int(0, cfg.playEveryMin - 1);
    for (let min = offset; min < cfg.hours * 60; min += cfg.playEveryMin) {
      const nowMs = min * 60_000;
      const probe = (url: string) =>
        probeHost(byUrl.get(url) as HostModel, min, cfg.probeTimeoutMs, rng);
      const order =
        strategy.kind === 'ranked'
          ? rankSources(urls, stats.snapshot(), nowMs, strategy.score)
          : urls;
      const r =
        strategy.kind === 'ranked'
          ? simulateRace(order, probe, Math.min(strategy.hedgeMs ?? 300, cfg.probeTimeoutMs))
          : sequential(order, probe);
      if (strategy.kind === 'ranked')
        for (const o of r.outcomes) {
          const key = sourceKey(o.url) as string;
          stats.update(key, (p) => (o.ok ? recordSuccess(p, o.ms) : recordFailure(p, nowMs)));
        }
      plays++;
      requests += r.requests;
      if (r.winner) {
        times.push(r.ms);
        served[r.winner] = (served[r.winner] ?? 0) + 1;
      } else failed++;
    }
  }
  const share: Record<string, number> = {};
  for (const u of urls) share[u] = ((served[u] ?? 0) / Math.max(1, plays)) * 100;
  return {
    strategy: strategy.name,
    plays,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    failedPct: (failed / Math.max(1, plays)) * 100,
    requestsPerPlay: requests / Math.max(1, plays),
    served: share,
  };
}

/** Outage windows: `perDay` random outages of `minLen`-`maxLen` minutes, plus an optional nightly one. */
function outages(
  rng: Rng,
  hours: number,
  perDay: number,
  [minLen, maxLen]: [number, number],
  nightly?: [number, number],
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let day = 0; day * 1440 < hours * 60; day++) {
    if (nightly) out.push([day * 1440 + nightly[0], day * 1440 + nightly[1]]);
    for (let i = 0; i < perDay; i++) {
      const start = day * 1440 + rng.int(0, 1439);
      out.push([start, start + rng.int(minLen, maxLen)]);
    }
  }
  return out;
}

/**
 * Three hosts like a real channel today: the primary is the publisher's Mac behind a tunnel (slow, asleep at night,
 * occasional outages), a friend's server (medium, flaky), and the static site mirror (fast, rarely fails), listed in
 * that publisher order, the worst first.
 */
export function flakyMirrorsConfig(opts: {
  seed: number;
  hours: number;
  devices: number;
}): SourceSimConfig {
  const rng = new Rng(opts.seed);
  return {
    seed: opts.seed,
    hours: opts.hours,
    devices: opts.devices,
    playEveryMin: 4,
    probeTimeoutMs: 4000,
    hosts: [
      {
        url: 'https://mac.tunnel.example/song',
        medianMs: 450,
        sigma: 0.6,
        failRate: 0.02,
        outages: outages(rng, opts.hours, 2, [20, 60], [60, 420]), // asleep 01:00-07:00
        fastFailWhenDown: 0.5,
      },
      {
        url: 'https://friend.example/song',
        medianMs: 250,
        sigma: 0.5,
        failRate: 0.08,
        outages: outages(rng, opts.hours, 3, [10, 30]),
        fastFailWhenDown: 0.3,
      },
      {
        url: 'https://site.example/song',
        medianMs: 120,
        sigma: 0.4,
        failRate: 0.003,
        outages: [],
        fastFailWhenDown: 1,
      },
    ],
  };
}

export const SOURCE_STRATEGIES: Strategy[] = [
  { name: 'fixed order, one at a time (before 0038)', kind: 'fixed' },
  { name: 'ranked, hedge 100 ms', kind: 'ranked', hedgeMs: 100 },
  { name: 'ranked, hedge 300 ms (default)', kind: 'ranked', hedgeMs: 300 },
  { name: 'ranked, hedge 600 ms', kind: 'ranked', hedgeMs: 600 },
  {
    name: 'ranked, hedge 300 ms, penalty 1000',
    kind: 'ranked',
    hedgeMs: 300,
    score: { failurePenaltyMs: 1000 },
  },
  {
    name: 'ranked, hedge 300 ms, penalty 6000',
    kind: 'ranked',
    hedgeMs: 300,
    score: { failurePenaltyMs: 6000 },
  },
];

export function sourceTable(rows: SourceSimResult[]): string {
  const hosts = Object.keys(rows[0]?.served ?? {});
  const host = (u: string) => new URL(u).hostname.split('.')[0];
  const head = `| Strategy | Plays | Start p50 | Start p95 | No source | Requests/play | ${hosts.map((h) => `Served by ${host(h)}`).join(' | ')} |`;
  const sep = `|---|---:|---:|---:|---:|---:|${hosts.map(() => '---:').join('|')}|`;
  const f = (n: number | null, d = 0, u = '') => (n === null ? 'n/a' : `${n.toFixed(d)}${u}`);
  const lines = rows.map(
    (r) =>
      `| ${r.strategy} | ${r.plays} | ${f(r.p50, 0, ' ms')} | ${f(r.p95, 0, ' ms')} | ${f(r.failedPct, 2, '%')} | ${f(r.requestsPerPlay, 2)} | ${hosts.map((h) => f(r.served[h] ?? 0, 1, '%')).join(' | ')} |`,
  );
  return [head, sep, ...lines].join('\n');
}
