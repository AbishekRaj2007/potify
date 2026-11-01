'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';
import { PauseIcon, PlayIcon } from './icons';

/** A titled row of cards ("Popular songs", "Shared nearby", …). */
export function Shelf({
  title,
  href,
  children,
}: {
  title: string;
  href?: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-8">
      <div className="mb-3 flex items-end justify-between">
        <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
        {href ? (
          <Link href={href} className="text-muted text-sm font-bold hover:underline">
            Show all
          </Link>
        ) : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4">{children}</div>
    </section>
  );
}

/** The round green play button that slides up over a card's cover on hover. */
export function PlayFab({
  playing,
  label,
  onClick,
  className = '',
}: {
  playing: boolean;
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      aria-label={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={`bg-accent absolute right-2 bottom-2 grid h-12 w-12 translate-y-2 place-items-center rounded-full text-black opacity-0 shadow-xl transition-all duration-200 group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100 hover:scale-105 hover:brightness-110 ${playing ? 'translate-y-0 opacity-100' : ''} ${className}`}
    >
      {playing ? <PauseIcon className="h-5 w-5" /> : <PlayIcon className="h-5 w-5" />}
    </button>
  );
}

/** A square card: cover, title, subtitle. Clicking the green button plays; the card links to the song. */
export function TrackCard({
  track,
  subtitle,
  onPlay,
  href,
}: {
  track: CatalogTrack;
  subtitle: string;
  onPlay: () => void;
  href?: string;
}) {
  const current = usePlayer(currentTrack);
  const status = usePlayer((s) => s.status);
  const isCurrent = current?.id === track.id;
  const playing = isCurrent && status === 'playing';
  const body = (
    <>
      <div className="relative mb-3">
        <Cover
          seed={track.sha256}
          size={160}
          className="aspect-square !h-auto !w-full !rounded-md shadow-lg shadow-black/40"
        />
        <PlayFab
          playing={playing}
          label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
          onClick={() => (isCurrent ? getPlayer()?.toggle() : onPlay())}
        />
      </div>
      <p className={`truncate text-base font-bold ${isCurrent ? 'text-accent' : 'text-white'}`}>
        {track.title}
      </p>
      <p className="text-muted line-clamp-2 text-sm">{subtitle}</p>
    </>
  );
  return (
    <div
      className="group bg-surface hover:bg-surface-2 relative rounded-lg p-4 transition-colors"
      data-testid="track-card"
    >
      {href ? (
        <Link href={href} className="block">
          {body}
        </Link>
      ) : (
        body
      )}
    </div>
  );
}
