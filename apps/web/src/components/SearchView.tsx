'use client';
import Link from 'next/link';
import { useMemo } from 'react';
import { searchTracks } from '@/lib/catalog/search';
import { useCatalog } from '@/lib/catalog/store';
import { Cover } from './Cover';
import { ListSkeleton } from './ListSkeleton';
import { PlayFab } from './Shelf';
import { TrackList } from './TrackList';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';

/** "Browse all" tiles: licenses make natural categories for a catalog of freely shared music. */
const BROWSE: Array<{ label: string; href: string; color: string }> = [
  { label: 'CC0', href: '/search?q=CC0', color: '#8d67ab' },
  { label: 'CC BY', href: '/search?q=CC-BY-4.0', color: '#e8115b' },
  { label: 'CC BY-SA', href: '/search?q=CC-BY-SA-4.0', color: '#1e3264' },
  { label: 'CC BY-NC', href: '/search?q=CC-BY-NC-4.0', color: '#dc148c' },
  { label: 'Public domain', href: '/search?q=public-domain', color: '#477d95' },
  { label: 'Artist granted', href: '/search?q=artist-granted', color: '#e13300' },
  { label: 'Your music', href: '/music', color: '#509bf5' },
  { label: 'Shared nearby', href: '/nearby', color: '#0d7377' },
  { label: 'Saved offline', href: '/library', color: '#4000f4' },
  { label: 'Publish', href: '/publish', color: '#b49bc8' },
];

export function SearchView({ query = '' }: { query?: string }) {
  const { tracks, nearbyTracks, publicTracks, ready } = useCatalog();
  const current = usePlayer(currentTrack);
  const status = usePlayer((s) => s.status);
  const all = useMemo(
    () => [...tracks, ...nearbyTracks, ...publicTracks],
    [tracks, nearbyTracks, publicTracks],
  );
  const shown = useMemo(() => searchTracks(all, query), [all, query]);
  const q = query.trim().slice(0, 100);

  if (!q) {
    return (
      <section>
        <h1 className="mb-4 text-2xl font-bold tracking-tight">Browse all</h1>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
          {BROWSE.map((b) => (
            <Link
              key={b.label}
              href={b.href}
              className="relative aspect-[1.6] overflow-hidden rounded-lg p-4 text-xl font-bold transition hover:brightness-110"
              style={{ background: b.color }}
            >
              <span className="[overflow-wrap:anywhere]">{b.label}</span>
              <span
                aria-hidden
                className="absolute -right-5 -bottom-2 h-20 w-20 rotate-[25deg] rounded-md bg-black/25 shadow-xl"
              />
            </Link>
          ))}
        </div>
      </section>
    );
  }

  const top = shown[0];
  const topPlaying = top && current?.id === top.id && status === 'playing';
  return (
    <>
      <h1 className="sr-only">Search results</h1>
      {!ready ? <ListSkeleton /> : null}
      {ready && shown.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-2xl font-bold">No results found for “{q}”</p>
          <p className="text-muted mt-2 text-sm">
            Please check your spelling, or try fewer or different words.
          </p>
        </div>
      ) : null}
      {top ? (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
          <section aria-label="Top result">
            <h2 className="mb-3 text-2xl font-bold tracking-tight">Top result</h2>
            <div className="group bg-surface hover:bg-surface-2 relative rounded-lg p-5 transition-colors">
              <Cover
                seed={top.sha256}
                size={92}
                className="mb-5 !rounded-md shadow-lg shadow-black/40"
              />
              <Link
                href={`/track/${top.id}`}
                className="block truncate text-3xl font-bold hover:underline"
              >
                {top.title}
              </Link>
              <p className="mt-2 flex items-center gap-2 text-sm">
                <span className="text-muted">{top.artist}</span>
                <span className="rounded-full bg-black/40 px-3 py-1 text-xs font-bold">Song</span>
              </p>
              <PlayFab
                playing={Boolean(topPlaying)}
                label={topPlaying ? `Pause ${top.title}` : `Play ${top.title}`}
                onClick={() =>
                  current?.id === top.id
                    ? getPlayer()?.toggle()
                    : void getPlayer()?.play(top, shown)
                }
                className="!right-5 !bottom-5"
              />
            </div>
          </section>
          <section aria-label="Songs">
            <h2 className="mb-3 text-2xl font-bold tracking-tight">Songs</h2>
            <TrackList tracks={shown} />
          </section>
        </div>
      ) : null}
    </>
  );
}
