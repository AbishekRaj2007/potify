'use client';
import { useEffect, useState } from 'react';
import type { FetchReport } from '@swarmplay/core';
import { getServices } from '@/lib/p2p/services';

type Snapshot = Awaited<
  ReturnType<Awaited<ReturnType<typeof getServices>>['seeding']['debugSnapshot']>
>;

/**
 * Dev-only swarm inspector (Phase 2): peers, per-peer speed, piece map. Compiled out of production builds
 * unless NEXT_PUBLIC_DEBUG_PANEL=1 is set at build time (the E2E suite does this to read peer stats).
 */
export function DebugPanel() {
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_DEBUG_PANEL !== '1')
    return null;
  return <DebugPanelInner />;
}

function DebugPanelInner() {
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState<Snapshot>(null);
  const [reports, setReports] = useState<FetchReport[]>([]);
  // Per-play telemetry (Phase 2): bytes by source + time to first audio for the last few plays.
  useEffect(() => {
    let off: (() => void) | undefined;
    void getServices().then((svc) => {
      off = svc.onReport((r) => setReports((prev) => [r, ...prev].slice(0, 5)));
    });
    return () => off?.();
  }, []);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const tick = async () => {
      const svc = await getServices();
      const s = await svc.seeding.debugSnapshot();
      if (alive) setSnap(s);
    };
    void tick();
    const id = setInterval(() => void tick(), 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [open]);

  return (
    <div
      className="fixed bottom-44 left-1/2 z-50 -translate-x-1/2 text-xs md:bottom-4"
      data-testid="debug-panel"
    >
      <button className="btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? 'Hide' : 'Swarm'} debug
      </button>
      {open ? (
        <div className="glass mt-2 max-h-[50dvh] rounded-[22px] p-4 w-[min(28rem,calc(100vw-1.5rem))] overflow-auto font-mono">
          <ul data-testid="play-reports" className="mb-3">
            {reports.map((r, i) => (
              <li key={i}>
                {r.infohash.slice(0, 8)} {r.transport} cache={r.sourceMix.cache} peers=
                {r.sourceMix.peers} webseed={r.sourceMix.webseed} ttfa={r.ttfaMs ?? '?'}ms cached=
                {r.cached} retries={r.integrityRetries} paths=
                {Object.entries(r.peerPaths ?? {})
                  .map(([path, n]) => `${path}:${n}`)
                  .join(',') || '-'}
              </li>
            ))}
            {reports.length === 0 ? (
              <li className="text-muted">No completed downloads yet.</li>
            ) : null}
          </ul>
          {!snap || snap.torrents.length === 0 ? (
            <p className="text-muted">No active torrents.</p>
          ) : null}
          {snap?.torrents.map((t) => (
            <div key={t.infohash} className="mb-3">
              <p>
                {t.infohash.slice(0, 10)}… {(t.progress * 100).toFixed(0)}% · {t.peers} peers
              </p>
              <p className="flex flex-wrap gap-px" aria-label="piece map">
                {t.pieces.map((have, i) => (
                  <span
                    key={i}
                    className={`inline-block h-2 w-2 ${have ? 'bg-good' : 'bg-border'}`}
                  />
                ))}
              </p>
              <ul>
                {t.wires.map((w, i) => (
                  <li key={i}>
                    {w.type}: ↓{(w.down / 1024).toFixed(0)}K ({(w.downSpeed / 1024).toFixed(0)}K/s)
                    ↑{(w.up / 1024).toFixed(0)}K
                    {w.link
                      ? ` · ${w.link.path}${w.link.rttMs === null ? '' : ` ${w.link.rttMs}ms`}`
                      : ''}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
