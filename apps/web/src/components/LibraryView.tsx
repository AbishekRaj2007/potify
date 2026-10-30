'use client';
import Link from 'next/link';
import { useMemo } from 'react';
import { searchTracks } from '@/lib/catalog/search';
import { useCatalog } from '@/lib/catalog/store';
import { SearchBox } from './SearchBox';
import { TrackList } from './TrackList';

/** The catalog lives on this device, so listing and search are plain local work (no server, no database). */
export function LibraryView({ query = '' }: { query?: string }) {
  const { tracks, ready, channels } = useCatalog();
  const shown = useMemo(() => searchTracks(tracks, query), [tracks, query]);
  const q = query.slice(0, 100);
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">{query ? 'Search' : 'Library'}</h1>
      <p className="text-muted mb-5 text-sm">
        Free-to-share music. Audio comes from your device, other listeners, or an always-on seeder,
        whichever is fastest.
      </p>
      <SearchBox defaultValue={q} />
      {query ? (
        <p className="text-muted mb-3 text-sm">
          {shown.length} result{shown.length === 1 ? '' : 's'} for “{q}”
        </p>
      ) : null}
      {!ready ? (
        <p className="text-muted py-8 text-center">Loading…</p>
      ) : (
        <TrackList
          tracks={shown}
          emptyText={
            tracks.length === 0
              ? `No songs yet${channels.length ? ' in your channels' : ''}. Add a channel in Settings, or publish your own (see catalog/README.md).`
              : 'No songs match. Try another search.'
          }
        />
      )}
      {ready && tracks.length === 0 ? (
        <p className="mt-4 text-center text-sm">
          <Link className="text-accent underline" href="/settings">
            Open Settings to add a channel
          </Link>
        </p>
      ) : null}
    </>
  );
}
