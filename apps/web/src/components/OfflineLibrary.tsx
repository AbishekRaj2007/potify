'use client';
import { useEffect, useMemo, useState } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { readWishlist, removeFromWishlist } from '@/lib/catalog/wishlist';
import { StorageBar } from './StorageBar';
import { TrackList } from './TrackList';
import { useLocalTracks } from './use-local-tracks';

/** Lists tracks from the local index + stored metadata, so it works with the network disabled. */
export function OfflineLibrary() {
  const { local, meta, ready } = useLocalTracks();
  const [wishlist, setWishlist] = useState<CatalogTrack[]>([]);
  useEffect(() => {
    void readWishlist().then(setWishlist);
  }, []);
  const pinned = useMemo(
    () =>
      local
        .filter((l) => l.pool === 'pinned' && l.complete)
        .map((l) => meta[l.infohash])
        .filter((x): x is CatalogTrack => x !== undefined),
    [local, meta],
  );
  const cached = useMemo(
    () =>
      local
        .filter((l) => l.pool !== 'pinned' && l.complete)
        .map((l) => meta[l.infohash])
        .filter((x): x is CatalogTrack => x !== undefined),
    [local, meta],
  );
  if (!ready) return <p className="text-muted">Loading…</p>;
  return (
    <div className="space-y-8">
      <StorageBar />
      <section>
        <h2 className="mb-3 text-2xl font-bold tracking-tight">
          Saved for offline ({pinned.length})
        </h2>
        <TrackList tracks={pinned} emptyText="Nothing saved yet. Press “Save” on any song." />
      </section>
      <section>
        <h2 className="mb-3 text-2xl font-bold tracking-tight">
          Recently played, kept on this device ({cached.length})
        </h2>
        <p className="text-muted mb-3 text-sm">
          These can be removed automatically when space is needed.
        </p>
        <TrackList tracks={cached} emptyText="Songs you play are kept here for a while." />
      </section>
      {wishlist.length > 0 ? (
        <section>
          <h2 className="mb-3 text-2xl font-bold tracking-tight">Wishlist ({wishlist.length})</h2>
          <p className="text-muted mb-3 text-sm">
            Nobody is sharing these right now. They download automatically when someone is.
          </p>
          <ul className="divide-y divide-white/10 text-sm">
            {wishlist.map((t) => (
              <li key={t.infohash} className="flex items-center justify-between py-2">
                <span>
                  {t.title} <span className="text-muted">· {t.artist}</span>
                </span>
                <button
                  className="text-muted hover:text-fg text-xs underline"
                  onClick={() =>
                    void removeFromWishlist(t.infohash).then(() =>
                      setWishlist((w) => w.filter((x) => x.infohash !== t.infohash)),
                    )
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
