import type { SimResult } from './model';

export const fmt = (n: number | null, d = 1, unit = '') =>
  n === null ? 'n/a' : `${n.toFixed(d)}${unit}`;

export function table(rows: Array<{ scenario: string; nodes: number; result: SimResult }>): string {
  const head =
    '| Scenario | Nodes | Plays | Peer offload | Availability | Availability (target met) | TTFA p50 | TTFA p95 | Cache hit | Stalls | Failed | Web seed GB |';
  const sep = '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|';
  const lines = rows.map(
    ({ scenario, nodes, result: r }) =>
      `| ${scenario} | ${nodes} | ${r.plays} | ${fmt(r.peerOffloadPct, 1, '%')} | ${fmt(r.availabilityPct, 2, '%')} | ${fmt(r.availabilityTargetMetPct, 2, '%')} | ${fmt(r.ttfaP50, 0, ' ms')} | ${fmt(r.ttfaP95, 0, ' ms')} | ${fmt(r.cacheHitRate === null ? null : r.cacheHitRate * 100, 1, '%')} | ${r.stalls} | ${r.failedPlays} | ${(r.bytes.webseed / 1024 ** 3).toFixed(1)} |`,
  );
  return [head, sep, ...lines].join('\n');
}
