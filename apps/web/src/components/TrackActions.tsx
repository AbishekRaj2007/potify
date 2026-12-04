'use client';
import { useMemo, useState } from 'react';
import { webSeedUrls, type CatalogTrack } from '@swarmplay/core';
import { useAvailability } from '@/lib/catalog/availability';
import { useCatalog } from '@/lib/catalog/store';
import { addToWishlist } from '@/lib/catalog/wishlist';
import { getServices } from '@/lib/p2p/services';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { useNotices } from '@/lib/presence/network-store';
import { AvailabilityBadge } from './AvailabilityBadge';
import { HeartButton } from './HeartButton';
import { SleepTimerButton } from './SleepTimerButton';
import { CheckIcon, DownloadIcon, FlagIcon, PauseIcon, PlayIcon, PlusIcon } from './icons';
import { notifyCacheChanged, useLocalTracks } from './use-local-tracks';

/** The action bar under a song's header: big green play, save offline, queue, report, availability. */
export function TrackActions({ track }: { track: CatalogTrack }) {
  const seeders = useAvailability((s) => s.seeders);
  const channel = useCatalog((s) => s.channelOf[track.infohash]);
  const current = usePlayer(currentTrack);
  const status = usePlayer((s) => s.status);
  const { local } = useLocalTracks();
  const push = useNotices((s) => s.push);
  const [busy, setBusy] = useState(false);
  const l = local.find((x) => x.infohash === track.infohash);
  const pinned = l?.pool === 'pinned' && l.complete;
  const peers = seeders[track.infohash] ?? 0;
  const netSize = useMemo(() => Object.values(seeders).reduce((n, v) => n + v, 0), [seeders]);
  const backedUp = webSeedUrls(track).length > 0;
  const isCurrent = current?.id === track.id;
  const playing = isCurrent && status === 'playing';

  async function pin() {
    setBusy(true);
    const svc = await getServices();
    const r = pinned
      ? (await svc.unpin(track), { ok: true, message: undefined })
      : await svc.pin(track);
    setBusy(false);
    notifyCacheChanged();
    push(r.ok ? 'success' : 'error', r.ok ? 'Done.' : (r.message ?? 'Could not save.'));
  }

  async function request() {
    await addToWishlist(track);
    push(
      'success',
      'Added to your wishlist. It will download automatically when someone who has it is online.',
    );
  }

  // There is no server to file a report with: it goes to whoever signed this track's channel.
  const reportUrl = channel?.reportUrl
    ? channel.reportUrl.startsWith('mailto:')
      ? `${channel.reportUrl}?subject=${encodeURIComponent(`Report: ${track.title} (${track.sha256.slice(0, 12)})`)}`
      : channel.reportUrl
    : null;
  const iconBtn =
    'text-muted grid h-10 w-10 place-items-center rounded-full transition hover:scale-105 hover:text-fg disabled:opacity-40';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-5">
        <button
          className="bg-accent grid h-14 w-14 place-items-center rounded-full text-white shadow-lg transition hover:scale-105 hover:brightness-110"
          onClick={() => (isCurrent ? getPlayer()?.toggle() : void getPlayer()?.play(track))}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          {playing ? <PauseIcon className="h-6 w-6" /> : <PlayIcon className="h-6 w-6" />}
        </button>
        <HeartButton track={track} className={iconBtn} iconClass="h-7 w-7" />
        <button
          className={`${iconBtn} ${pinned ? '!text-accent' : ''}`}
          disabled={busy}
          onClick={() => void pin()}
          aria-pressed={pinned}
          title={pinned ? 'Saved offline. Click to remove' : 'Save for offline'}
          aria-label={pinned ? 'Saved offline' : 'Save offline'}
        >
          {pinned ? <CheckIcon className="h-7 w-7" /> : <DownloadIcon className="h-7 w-7" />}
        </button>
        <button
          className={iconBtn}
          onClick={() => getPlayer()?.enqueue(track)}
          title="Add to queue"
          aria-label="Add to queue"
        >
          <PlusIcon className="h-7 w-7" />
        </button>
        {/* Also here, not only in the player bar: on phones the bar hides its right-hand controls. */}
        <SleepTimerButton className={iconBtn} iconClass="h-6 w-6" />
        {reportUrl ? (
          <a
            className={iconBtn}
            href={reportUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Report this song"
            aria-label="Report"
          >
            <FlagIcon className="h-6 w-6" />
          </a>
        ) : (
          <button
            className={iconBtn}
            disabled
            title="This channel has not published a report address"
            aria-label="Report"
          >
            <FlagIcon className="h-6 w-6" />
          </button>
        )}
        <AvailabilityBadge replicas={peers} backedUp={backedUp} networkSize={netSize} />
      </div>
      {!backedUp && peers === 0 ? (
        <p className="text-warn text-sm">
          Nobody sharing this song is online.{' '}
          <button className="font-bold underline" onClick={() => void request()}>
            Add it to your wishlist
          </button>{' '}
          and it downloads when someone is.
        </p>
      ) : null}
    </div>
  );
}
