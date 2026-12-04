'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { webSeedUrls, type CatalogTrack } from '@swarmplay/core';
import { useAvailability } from '@/lib/catalog/availability';
import { useCatalog } from '@/lib/catalog/store';
import { isLocalId } from '@/lib/music/local-library';
import { getServices } from '@/lib/p2p/services';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { useNotices } from '@/lib/presence/network-store';
import { AvailabilityBadge } from './AvailabilityBadge';
import { HeartButton } from './HeartButton';
import { Cover } from './Cover';
import { CheckIcon, ClockIcon, DownloadIcon, PauseIcon, PlayIcon, PlusIcon } from './icons';
import { notifyCacheChanged, useLocalTracks } from './use-local-tracks';

const fmt = (s: number) =>
  s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–';

/** Same columns for the header and every row. */
const COLS =
  'grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[40px_minmax(0,6fr)_minmax(0,4fr)_auto] lg:grid-cols-[40px_minmax(0,6fr)_minmax(0,4fr)_minmax(0,3fr)_auto]';

/** The song table: a header row, then one row per song, in the style of the original player. */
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
  const sharers = useCatalog((s) => s.sharers);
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
    <div>
      <div
        className={`${COLS} text-muted border-border border-b px-4 pb-2 text-xs tracking-wider uppercase`}
        aria-hidden
      >
        <span className="text-center text-base">#</span>
        <span>Title</span>
        <span className="hidden md:block">Album</span>
        <span className="hidden lg:block">Availability</span>
        <span className="flex items-center justify-end gap-2">
          <ClockIcon className="h-4 w-4" />
        </span>
      </div>
      <ul className="mt-2">
        {tracks.map((t, i) => {
          const isCurrent = current?.id === t.id;
          const playing = isCurrent && status === 'playing';
          const l = localBy.get(t.infohash);
          const pinned = l?.pool === 'pinned' && l.complete;
          return (
            <li
              data-testid="track-row"
              key={t.id}
              className={`group ${COLS} rounded-xl px-4 py-2 transition-colors hover:bg-surface-2 ${isCurrent ? 'bg-surface' : ''}`}
            >
              <button
                className="text-muted grid h-8 w-8 place-items-center text-base tabular-nums"
                onClick={() =>
                  isCurrent ? getPlayer()?.toggle() : void getPlayer()?.play(t, tracks)
                }
                aria-label={playing ? `Pause ${t.title}` : `Play ${t.title}`}
              >
                <span
                  className={`${playing ? 'hidden' : 'group-hover:hidden'} ${isCurrent ? 'text-accent' : ''}`}
                >
                  {i + 1}
                </span>
                {playing ? (
                  <span className="group-hover:hidden" aria-hidden>
                    <span className="eq">
                      <span />
                      <span />
                      <span />
                    </span>
                  </span>
                ) : null}
                {playing ? (
                  <PauseIcon className="hidden h-4 w-4 text-fg group-hover:block" />
                ) : (
                  <PlayIcon className="hidden h-4 w-4 text-fg group-hover:block" />
                )}
              </button>

              <div className="flex min-w-0 items-center gap-3">
                <Cover seed={t.sha256} size={40} className="!rounded-lg" />
                <div className="min-w-0">
                  {isLocalId(t.id) ? (
                    // a file from your own folder has no song page
                    <span
                      className={`block truncate text-base font-medium ${isCurrent ? 'text-accent' : 'text-fg'}`}
                    >
                      {t.title}
                    </span>
                  ) : (
                    <Link
                      href={`/track/${t.id}`}
                      className={`block truncate text-base font-medium hover:underline ${isCurrent ? 'text-accent' : 'text-fg'}`}
                    >
                      {t.title}
                    </Link>
                  )}
                  <p className="text-muted truncate text-sm">
                    {t.artist}
                    {(sharers[t.infohash] ?? 0) > 1
                      ? ` · shared by ${sharers[t.infohash]} people`
                      : ''}
                    {l?.complete ? ' · on this device' : ''}
                  </p>
                </div>
              </div>

              <span className="text-muted hidden truncate text-sm md:block">
                {t.album ?? t.license}
              </span>
              <span className="hidden lg:block">
                <AvailabilityBadge
                  replicas={seeders[t.infohash] ?? 0}
                  backedUp={webSeedUrls(t).length > 0}
                  networkSize={netSize}
                />
              </span>

              <div className="flex items-center justify-end gap-3">
                <HeartButton
                  track={t}
                  className="text-muted transition hover:text-fg [&[aria-pressed=false]]:opacity-0 group-focus-within:[&[aria-pressed=false]]:opacity-100 group-hover:[&[aria-pressed=false]]:opacity-100"
                />
                <button
                  className="text-muted opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 hover:text-fg"
                  onClick={() => getPlayer()?.enqueue(t)}
                  title="Add to queue"
                  aria-label="Add to queue"
                >
                  <PlusIcon className="h-4 w-4" />
                </button>
                <button
                  className={`transition ${pinned ? 'text-accent' : 'text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-fg'}`}
                  disabled={busy === t.id}
                  onClick={() => void togglePin(t, Boolean(pinned))}
                  aria-pressed={pinned}
                  title={pinned ? 'Saved offline. Click to remove' : 'Save for offline'}
                  aria-label={pinned ? 'Offline: saved, press to remove' : 'Save for offline'}
                >
                  {busy === t.id ? (
                    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-fg/30 border-t-fg" />
                  ) : pinned ? (
                    <CheckIcon className="h-5 w-5" />
                  ) : (
                    <DownloadIcon className="h-4 w-4" />
                  )}
                </button>
                <span className="text-muted w-10 text-right text-sm tabular-nums">
                  {fmt(t.durationS)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
