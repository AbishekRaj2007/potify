'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useCatalog } from '@/lib/catalog/store';
import { isLocalId, toCatalogTrack, useLocalLibrary } from '@/lib/music/local-library';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { likedTracks, useLikes } from '@/lib/taste/likes';
import { useRecommendations } from '@/lib/taste/use-recommendations';
import { Cover } from './Cover';
import { PauseIcon, PlayIcon } from './icons';
import { RecommendedShelves } from './RecommendedShelves';
import { Shelf, TrackCard } from './Shelf';
import { TrackList } from './TrackList';

const greeting = (h: number) =>
  h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';

/** Home: greeting, quick-play tiles, shelves, then the whole library as a table. */
export function HomeView() {
  const { tracks, nearbyTracks, publicTracks, ready: catalogReady } = useCatalog();
  const rec = useRecommendations();
  // wait for both, so the personal shelves never push the rest of the page down after it has shown
  const ready = catalogReady && rec.ready;
  const local = useLocalLibrary();
  const current = usePlayer(currentTrack);
  const status = usePlayer((s) => s.status);
  const [hello, setHello] = useState('Welcome');
  useEffect(() => {
    setHello(greeting(new Date().getHours())); // after mount, so the server's time zone can't mismatch
    void useLocalLibrary.getState().load();
    void useLikes.getState().load();
  }, []);

  const likes = useLikes((s) => s.likes);
  const liked = useMemo(() => likedTracks(likes), [likes]);
  const mine = useMemo(() => local.tracks.map(toCatalogTrack), [local.tracks]);
  const quick = tracks.slice(0, 6);
  const empty =
    ready &&
    tracks.length === 0 &&
    nearbyTracks.length === 0 &&
    publicTracks.length === 0 &&
    mine.length === 0;

  return (
    <>
      <h1 className="mb-5 text-3xl font-bold tracking-tight">{hello}</h1>

      {!ready ? (
        <div aria-hidden>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-16 !rounded-md" />
            ))}
          </div>
          <div className="mt-8">
            <div className="skeleton mb-3 h-8 w-48" />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4">
              {[0, 1, 2].map((i) => (
                <div key={i} className="glass rounded-[22px] p-4">
                  <div className="skeleton mb-3 aspect-square w-full" />
                  <div className="skeleton mb-2 h-4 w-2/3" />
                  <div className="skeleton h-5 w-1/2" />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {quick.length > 0 ? (
        <div
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
          aria-label="Quick play"
        >
          {quick.map((t) => {
            const isCurrent = current?.id === t.id;
            const playing = isCurrent && status === 'playing';
            return (
              <div
                key={t.id}
                className="group relative flex h-16 items-center glass-thin overflow-hidden rounded-2xl transition-colors hover:bg-surface-2"
                data-testid="quick-tile"
              >
                <Link href={`/track/${t.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                  <Cover seed={t.sha256} size={64} className="!rounded-none" />
                  <span
                    className={`truncate pr-14 font-bold ${isCurrent ? 'text-accent' : 'text-fg'}`}
                  >
                    {t.title}
                  </span>
                </Link>
                <button
                  aria-label={playing ? `Pause ${t.title}` : `Play ${t.title}`}
                  onClick={() =>
                    isCurrent ? getPlayer()?.toggle() : void getPlayer()?.play(t, tracks)
                  }
                  className={`bg-accent absolute right-3 grid h-10 w-10 place-items-center rounded-full text-white opacity-0 shadow-lg transition group-focus-within:opacity-100 group-hover:opacity-100 hover:scale-105 ${playing ? 'opacity-100' : ''}`}
                >
                  {playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {ready && rec.enabled && rec.signalCount === 0 && (tracks.length > 0 || mine.length > 0) ? (
        <p className="text-muted mb-2 max-w-xl text-sm">
          Play a few songs, or press the heart on ones you like, and Home starts suggesting more of
          what you enjoy. It learns on this device only.
        </p>
      ) : null}

      <RecommendedShelves sections={rec.sections} />

      {liked.length > 0 ? (
        <Shelf title="Liked songs" href="/liked">
          {liked.slice(0, 12).map((t) => (
            <TrackCard
              key={t.id}
              track={t}
              subtitle={t.artist}
              href={isLocalId(t.id) ? undefined : `/track/${t.id}`}
              onPlay={() => void getPlayer()?.play(t, liked)}
            />
          ))}
        </Shelf>
      ) : null}

      {mine.length > 0 ? (
        <Shelf title="Your music" href="/music">
          {mine.slice(0, 12).map((t) => (
            <TrackCard
              key={t.id}
              track={t}
              subtitle={t.artist}
              onPlay={() => void getPlayer()?.play(t, mine)}
            />
          ))}
        </Shelf>
      ) : null}

      {nearbyTracks.length > 0 ? (
        <Shelf title="Shared nearby" href="/nearby">
          {nearbyTracks.slice(0, 12).map((t) => (
            <TrackCard
              key={t.id}
              track={t}
              subtitle={t.artist}
              href={`/track/${t.id}`}
              onPlay={() => void getPlayer()?.play(t, nearbyTracks)}
            />
          ))}
        </Shelf>
      ) : null}

      {publicTracks.length > 0 ? (
        <Shelf title="Public swarm (unverified)" href="/nearby">
          {publicTracks.slice(0, 12).map((t) => (
            <TrackCard
              key={t.id}
              track={t}
              subtitle={t.artist}
              href={`/track/${t.id}`}
              onPlay={() => void getPlayer()?.play(t, publicTracks)}
            />
          ))}
        </Shelf>
      ) : null}

      {tracks.length > 0 ? (
        <Shelf title="Popular songs">
          {tracks.slice(0, 12).map((t) => (
            <TrackCard
              key={t.id}
              track={t}
              subtitle={`${t.artist} · ${t.license}`}
              href={`/track/${t.id}`}
              onPlay={() => void getPlayer()?.play(t, tracks)}
            />
          ))}
        </Shelf>
      ) : null}

      {/* Not rendered before the catalog is ready: a visible Library that later gets pushed down is the layout shift. */}
      {ready ? (
        <section className="mt-10">
          <h2 className="mb-3 text-2xl font-bold tracking-tight">Library</h2>
          {empty ? (
            <div className="glass rounded-[22px] p-8 text-center">
              <p className="text-xl font-bold">Nothing to play yet</p>
              <p className="text-muted mx-auto mt-2 max-w-md text-sm">
                Add your own music folder, join the nearby lobby to hear what people on your network
                share, or subscribe to a channel.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <Link href="/music" className="btn btn-primary">
                  Add your music
                </Link>
                <Link href="/nearby" className="btn">
                  Open Nearby
                </Link>
                <Link href="/settings" className="btn">
                  Add a channel
                </Link>
              </div>
            </div>
          ) : (
            <TrackList
              tracks={tracks}
              emptyText="No songs in your channels yet. Add a channel in Settings."
            />
          )}
        </section>
      ) : null}
    </>
  );
}
