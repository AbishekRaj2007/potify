import type { BytesByHost, BytesBySource } from './types';

export interface PlayEventRow {
  sourceMix: BytesBySource | null;
  ttfaMs: number | null;
  rebuffers?: number | null;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? null;
}

export interface MetricsSummary {
  plays: number;
  /** Share of NETWORK bytes (peers + webseed) that peers served. Cache hits cost no network. */
  peerOffloadPct: number | null;
  ttfaP50: number | null;
  ttfaP95: number | null;
  /** Share of plays fully served from the local cache. */
  cacheHitRate: number | null;
  rebufferCount: number;
}

export function summarizePlayEvents(rows: readonly PlayEventRow[]): MetricsSummary {
  let peers = 0;
  let webseed = 0;
  let cacheHits = 0;
  let rebuffers = 0;
  const ttfa: number[] = [];
  for (const r of rows) {
    const m = r.sourceMix;
    if (m) {
      peers += m.peers;
      webseed += m.webseed;
      if (m.cache > 0 && m.peers + m.webseed === 0) cacheHits += 1;
    }
    if (typeof r.ttfaMs === 'number' && r.ttfaMs >= 0) ttfa.push(r.ttfaMs);
    rebuffers += r.rebuffers ?? 0;
  }
  const net = peers + webseed;
  return {
    plays: rows.length,
    peerOffloadPct: net > 0 ? (peers / net) * 100 : null,
    ttfaP50: percentile(ttfa, 50),
    ttfaP95: percentile(ttfa, 95),
    cacheHitRate: rows.length ? cacheHits / rows.length : null,
    rebufferCount: rebuffers,
  };
}

export interface SourceShare {
  /** cache = this device, peers = other listeners, web = a web seed (primary or mirror). */
  kind: 'cache' | 'peers' | 'web';
  /** Host origin for `web`; null for cache, peers, and web bytes whose host was not recorded. */
  host: string | null;
  bytes: number;
  /** Share of all bytes, 0-100. */
  pct: number;
}

/**
 * "Played from": where the bytes of every logged play came from, largest first. Web-seed bytes are split by host
 * (so a mirror's contribution is visible); bytes from older log entries without a host breakdown are kept as one
 * "host not recorded" row, so the shares always add up to the play log's totals.
 */
export function summarizeSources(
  rows: readonly { sourceMix: BytesBySource | null; webSources?: BytesByHost | null }[],
): SourceShare[] {
  let cache = 0;
  let peers = 0;
  let unknownWeb = 0;
  const hosts = new Map<string, number>();
  for (const r of rows) {
    const m = r.sourceMix;
    if (!m) continue;
    cache += m.cache;
    peers += m.peers;
    let credited = 0;
    for (const [host, n] of Object.entries(r.webSources ?? {})) {
      if (!(n > 0)) continue;
      hosts.set(host, (hosts.get(host) ?? 0) + n);
      credited += n;
    }
    unknownWeb += Math.max(0, m.webseed - credited);
  }
  const parts: Omit<SourceShare, 'pct'>[] = [
    { kind: 'cache', host: null, bytes: cache },
    { kind: 'peers', host: null, bytes: peers },
    ...[...hosts].map(([host, bytes]) => ({ kind: 'web' as const, host, bytes })),
    { kind: 'web', host: null, bytes: unknownWeb },
  ];
  const total = parts.reduce((n, p) => n + p.bytes, 0);
  if (total === 0) return [];
  return parts
    .filter((p) => p.bytes > 0)
    .map((p) => ({ ...p, pct: (p.bytes / total) * 100 }))
    .sort((a, b) => b.bytes - a.bytes);
}

export interface SeederSnapshotRow {
  trackId: string;
  seeders: number;
  capturedAt: string | number;
}

/**
 * Availability %: of the (track, snapshot) observations, how many had >= 1 live replica or a
 * durable backup (seeder / web seed)? A backed-up track counts as available.
 */
export function availabilityPct(
  rows: readonly SeederSnapshotRow[],
  backedUpTrackIds: ReadonlySet<string>,
): number | null {
  if (rows.length === 0) return null;
  const available = rows.filter((r) => r.seeders > 0 || backedUpTrackIds.has(r.trackId)).length;
  return (available / rows.length) * 100;
}
