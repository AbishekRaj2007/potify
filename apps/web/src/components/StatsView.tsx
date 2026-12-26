'use client';
import { useEffect, useState } from 'react';
import {
  summarizePeerPaths,
  summarizePlayEvents,
  summarizeSources,
  type MetricsSummary,
} from '@swarmplay/core';
import { clearPlayLog, readPlayLog, type PlayLogEntry } from '@/lib/player/play-log';
import { PeerConnections } from './PeerConnections';
import { PlayedFrom } from './PlayedFrom';
import { StorageBar } from './StorageBar';
import { TasteCard } from './TasteCard';

const fmt = (n: number | null, unit = '', d = 0) => (n === null ? 'n/a' : `${n.toFixed(d)}${unit}`);

/** Your own listening stats, computed from the on-device play log. Nothing is uploaded; you can export it for research. */
export function StatsView() {
  const [log, setLog] = useState<PlayLogEntry[] | null>(null);
  const load = () => void readPlayLog().then(setLog);
  useEffect(load, []);
  if (!log) return <p className="text-muted">Loading…</p>;

  const s: MetricsSummary = summarizePlayEvents(
    log.map((e) => ({ sourceMix: e.sourceMix, ttfaMs: e.ttfaMs, rebuffers: e.rebuffers })),
  );
  const shares = summarizeSources(log);
  const paths = summarizePeerPaths(log);
  const cards = [
    {
      label: 'Counted plays',
      value: String(s.plays),
      hint: 'a play counts after ~30 s of real audio',
    },
    {
      label: 'Peer offload',
      value: fmt(s.peerOffloadPct, '%', 1),
      hint: 'share of downloaded bytes that came from other listeners instead of the web seed',
    },
    { label: 'Time to first audio p50', value: fmt(s.ttfaP50, ' ms'), hint: 'median' },
    { label: 'Time to first audio p95', value: fmt(s.ttfaP95, ' ms'), hint: '95th percentile' },
    {
      label: 'Cache hit rate',
      value: s.cacheHitRate === null ? 'n/a' : `${(s.cacheHitRate * 100).toFixed(1)}%`,
      hint: 'plays served entirely from this device',
    },
    {
      label: 'Rebuffer events',
      value: String(s.rebufferCount),
      hint: 'stalls after playback started',
    },
  ];

  function exportJson() {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              summary: s,
              playedFrom: shares,
              peerConnections: paths,
              plays: log,
            },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      ),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'swarmplay-stats.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((c) => (
          <div
            key={c.label}
            className="glass hover:bg-surface-2 rounded-[22px] p-5 transition-colors"
          >
            <dt className="text-muted text-sm">{c.label}</dt>
            <dd className="mt-1 text-4xl font-extrabold tracking-tight tabular-nums">{c.value}</dd>
            <p className="text-muted mt-1 text-xs">{c.hint}</p>
          </div>
        ))}
      </dl>
      <PlayedFrom shares={shares} />
      <PeerConnections shares={paths} />
      <TasteCard />
      <StorageBar />
      <div className="flex gap-2">
        <button className="btn" disabled={log.length === 0} onClick={exportJson}>
          Export as JSON
        </button>
        <button
          className="btn text-bad"
          disabled={log.length === 0}
          onClick={() => void clearPlayLog().then(load)}
        >
          Clear stats
        </button>
      </div>
    </div>
  );
}
