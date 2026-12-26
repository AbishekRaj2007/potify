'use client';
import type { PathShare, PeerPath } from '@swarmplay/core';

const MIB = 1024 * 1024;

const LABEL: Record<PeerPath, string> = {
  lan: 'Same network',
  direct: 'Direct over the internet',
  relay: 'Through the relay (TURN)',
  unknown: 'Not measured',
};

const BAR: Record<PeerPath, string> = {
  lan: 'bg-good',
  direct: 'bg-fg/60',
  // Amber, not red: a relayed connection spends the capped TURN budget, but it is not an error.
  relay: 'bg-warn',
  unknown: 'bg-fg/25',
};

/**
 * How the bytes from other listeners reached this device (core `summarizePeerPaths`): the same network, a direct
 * connection, or the capped relay. Read from WebRTC connection types; no addresses are recorded.
 */
export function PeerConnections({ shares }: { shares: PathShare[] }) {
  if (shares.length === 0) return null;
  return (
    <section className="glass rounded-[22px] p-5" aria-labelledby="peer-connections">
      <h2 id="peer-connections" className="text-lg font-bold">
        Peer connections
      </h2>
      <p className="text-muted mt-1 text-xs">
        How the bytes from other listeners reached you. The player prefers close, direct peers and
        lets relayed ones go once enough of those deliver. Only connection types are recorded, never
        addresses.
      </p>
      <ul className="mt-4 space-y-3">
        {shares.map((s) => (
          <li key={s.path}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span>{LABEL[s.path]}</span>
              <span className="text-muted shrink-0 tabular-nums">
                {(s.bytes / MIB).toFixed(1)} MiB · {s.pct.toFixed(1)}%
              </span>
            </div>
            <div
              className="bg-surface-2 mt-1 h-2 overflow-hidden rounded-full"
              role="meter"
              aria-label={LABEL[s.path]}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(s.pct)}
            >
              <div
                className={`h-full rounded-full ${BAR[s.path]}`}
                style={{ width: `${s.pct}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
