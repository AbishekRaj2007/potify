'use client';
import type { SourceShare } from '@swarmplay/core';

const MIB = 1024 * 1024;

function label(s: SourceShare): string {
  if (s.kind === 'cache') return 'This device';
  if (s.kind === 'peers') return 'Other listeners';
  if (!s.host) return 'Web seed (host not recorded)';
  try {
    return new URL(s.host).host;
  } catch {
    return s.host;
  }
}

const BAR: Record<SourceShare['kind'], string> = {
  cache: 'bg-good',
  peers: 'bg-accent',
  web: 'bg-fg/40',
};

/**
 * Where the bytes of your counted plays came from: this device, other listeners, or each web host (the primary and
 * every mirror separately). Computed from the on-device play log by core `summarizeSources`.
 */
export function PlayedFrom({ shares }: { shares: SourceShare[] }) {
  return (
    <section className="glass rounded-[22px] p-5" aria-labelledby="played-from">
      <h2 id="played-from" className="text-lg font-bold">
        Played from
      </h2>
      <p className="text-muted mt-1 text-xs">
        Share of the bytes behind your counted plays. Each web host (the main link and every mirror)
        is listed on its own.
      </p>
      {shares.length === 0 ? (
        <p className="text-muted mt-4 text-sm">Nothing yet: play a song for about 30 seconds.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {shares.map((s) => (
            <li key={`${s.kind}:${s.host ?? ''}`}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="truncate" title={s.host ?? undefined}>
                  {label(s)}
                </span>
                <span className="text-muted shrink-0 tabular-nums">
                  {(s.bytes / MIB).toFixed(1)} MiB · {s.pct.toFixed(1)}%
                </span>
              </div>
              <div
                className="bg-surface-2 mt-1 h-2 overflow-hidden rounded-full"
                role="meter"
                aria-label={label(s)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(s.pct)}
              >
                <div
                  className={`h-full rounded-full ${BAR[s.kind]}`}
                  style={{ width: `${s.pct}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
