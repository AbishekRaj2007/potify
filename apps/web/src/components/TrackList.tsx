'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { useAvailability } from '@/lib/catalog/availability';
import { getServices } from '@/lib/p2p/services';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { useNotices } from '@/lib/presence/network-store';
import { AvailabilityBadge } from './AvailabilityBadge';
import { Cover } from './Cover';
import { notifyCacheChanged, useLocalTracks } from './use-local-tracks';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The track list is one client island: it needs the player store, presence and the cache index. */
export function TrackList({
  tracks,
  emptyText = 'Nothing here yet.',
}: {
  tracks: CatalogTrack[];
  emptyText?: string;
}) {
  const current = usePlayer(currentTrack);
  const status = usePlayer((s) => s.status);
  const seeders = useAvailability((s) => s.seeders);
  const { local } = useLocalTracks();
  const [busy, setBusy] = useState<string | null>(null);
  const push = useNotices((s) => s.push);

  // Peers announced to the tracker. The total is a rough size of the network (used to hide a tiny count).
  const netSize = useMemo(() => Object.values(seeders).reduce((n, v) => n + v, 0), [seeders]);
  const localBy = useMemo(() => new Map(local.map((l) => [l.infohash, l])), [local]);

  if (tracks.length === 0) return <p className="text-muted py-8 text-center">{emptyText}</p>;

  async function togglePin(t: CatalogTrack, pinned: boolean) {
    setBusy(t.id);
    try {
      const svc = await getServices();
      if (pinned) await svc.unpin(t);
      else {
        const r = await svc.pin(t);
        if (!r.ok) push('error', r.message ?? 'Could not save this song offline.');
        else push('success', `"${t.title}" is saved for offline listening.`);
      }
    } finally {
      setBusy(null);
      notifyCacheChanged();
    }
  }

  return (
    <ul className="divide-border divide-y">
      {tracks.map((t, i) => {
        const isCurrent = current?.id === t.id;
        const l = localBy.get(t.infohash);
        const pinned = l?.pool === 'pinned' && l.complete;
        return (
          <li
            key={t.id}
            className={`flex items-center gap-3 py-2 ${isCurrent ? 'bg-surface-2/60' : ''}`}
          >
            <button
              className="btn h-9 w-9 shrink-0 !p-0"
              onClick={() =>
                isCurrent ? getPlayer()?.toggle() : void getPlayer()?.play(t, tracks)
              }
              aria-label={
                isCurrent && status === 'playing' ? `Pause ${t.title}` : `Play ${t.title}`
              }
            >
              {isCurrent && status === 'playing' ? '⏸' : '▶'}
            </button>
            <Cover seed={t.sha256} size={40} />
            <div className="min-w-0 flex-1">
              <Link
                href={`/track/${t.id}`}
                className="block truncate text-sm font-medium hover:underline"
              >
                {i + 1}. {t.title}
              </Link>
              <p className="text-muted truncate text-xs">
                {t.artist} · {t.license}
                {l?.complete ? ' · on this device' : ''}
              </p>
            </div>
            <span className="hidden sm:block">
              <AvailabilityBadge
                replicas={seeders[t.infohash] ?? 0}
                backedUp={Boolean(t.webSeedUrl)}
                networkSize={netSize}
              />
            </span>
            <span className="text-muted hidden text-xs tabular-nums sm:block">
              {fmt(t.durationS)}
            </span>
            <button
              className="btn"
              disabled={busy === t.id}
              onClick={() => void togglePin(t, Boolean(pinned))}
              aria-pressed={pinned}
              title={pinned ? 'Remove from offline' : 'Save for offline'}
            >
              {busy === t.id ? '…' : pinned ? '✓ Offline' : '⤓ Save'}
            </button>
            <button
              className="btn hidden md:inline-flex"
              onClick={() => getPlayer()?.enqueue(t)}
              title="Add to queue"
            >
              ＋
            </button>
          </li>
        );
      })}
    </ul>
  );
}
