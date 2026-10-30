'use client';
import { useMemo, useState } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { useAvailability } from '@/lib/catalog/availability';
import { useCatalog } from '@/lib/catalog/store';
import { addToWishlist } from '@/lib/catalog/wishlist';
import { getServices } from '@/lib/p2p/services';
import { getPlayer } from '@/lib/player/player-service';
import { useNotices } from '@/lib/presence/network-store';
import { AvailabilityBadge } from './AvailabilityBadge';
import { notifyCacheChanged, useLocalTracks } from './use-local-tracks';

/** Play / save offline / availability / request / report for one track. */
export function TrackActions({ track }: { track: CatalogTrack }) {
  const seeders = useAvailability((s) => s.seeders);
  const channel = useCatalog((s) => s.channelOf[track.infohash]);
  const { local } = useLocalTracks();
  const push = useNotices((s) => s.push);
  const [busy, setBusy] = useState(false);
  const l = local.find((x) => x.infohash === track.infohash);
  const peers = seeders[track.infohash] ?? 0;
  const netSize = useMemo(() => Object.values(seeders).reduce((n, v) => n + v, 0), [seeders]);
  const backedUp = Boolean(track.webSeedUrl);

  async function pin() {
    setBusy(true);
    const svc = await getServices();
    const r =
      l?.pool === 'pinned'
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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" onClick={() => void getPlayer()?.play(track)}>
          ▶ Play
        </button>
        <button className="btn" onClick={() => getPlayer()?.enqueue(track)}>
          ＋ Queue
        </button>
        <button className="btn" disabled={busy} onClick={() => void pin()}>
          {l?.pool === 'pinned' && l.complete ? '✓ Saved offline' : '⤓ Save offline'}
        </button>
        {reportUrl ? (
          <a className="btn" href={reportUrl} target="_blank" rel="noopener noreferrer">
            ⚑ Report
          </a>
        ) : (
          <button className="btn" disabled title="This channel has not published a report address">
            ⚑ Report
          </button>
        )}
        <AvailabilityBadge replicas={peers} backedUp={backedUp} networkSize={netSize} />
      </div>
      {!backedUp && peers === 0 ? (
        <p className="text-warn text-sm">
          Nobody sharing this song is online.{' '}
          <button className="underline" onClick={() => void request()}>
            Add it to your wishlist
          </button>{' '}
          and it downloads when someone is.
        </p>
      ) : null}
      {channel ? <p className="text-muted text-xs">From the channel “{channel.name}”.</p> : null}
    </div>
  );
}
