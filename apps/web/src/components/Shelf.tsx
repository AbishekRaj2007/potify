'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';
import { CloseIcon, PauseIcon, PlayIcon } from './icons';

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
        <h2 className="text-[22px] font-bold tracking-tight">{title}</h2>
        {href ? (
          <Link href={href} className="text-accent text-sm font-medium hover:underline">
            Show all
          </Link>
        ) : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-5">{children}</div>
    </section>
  );
}

/** The round play button that slides up over a card's cover on hover. */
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
      className={`glass-thin text-fg absolute bottom-2 left-2 grid h-11 w-11 translate-y-2 place-items-center rounded-full opacity-0 shadow-xl transition-all duration-200 group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100 hover:scale-105 ${playing ? 'translate-y-0 opacity-100' : ''} ${className}`}
    >
      {playing ? <PauseIcon className="h-5 w-5" /> : <PlayIcon className="h-5 w-5" />}
    </button>
  );
}

/** A square card: cover, title, subtitle. Clicking the round button plays; the card links to the song. */
export function TrackCard({
  track,
  subtitle,
  onPlay,
  href,
  onDismiss,
}: {
  track: CatalogTrack;
  subtitle: ReactNode;
  onPlay: () => void;
  href?: string;
  /** Shows a small "Not interested" button on the card (used by suggestions). */
  onDismiss?: () => void;
}) {
  const current = usePlayer(currentTrack);
  const status = usePlayer((s) => s.status);
  const isCurrent = current?.id === track.id;
  const playing = isCurrent && status === 'playing';
  const body = (
    <>
      <div className="relative mb-2.5">
        <Cover
          seed={track.sha256}
          size={160}
          className="aspect-square !h-auto !w-full !rounded-[14px] shadow-lg shadow-black/30"
        />
        <PlayFab
          playing={playing}
          label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
          onClick={() => (isCurrent ? getPlayer()?.toggle() : onPlay())}
        />
      </div>
      <p className={`truncate text-[15px] font-semibold ${isCurrent ? 'text-accent' : 'text-fg'}`}>
        {track.title}
      </p>
      <div className="text-muted line-clamp-2 text-[13px]">{subtitle}</div>
    </>
  );
  return (
    <div
      className="group relative rounded-[18px] p-2 transition-colors hover:bg-surface"
      data-testid="track-card"
    >
      {href ? (
        <Link href={href} className="block">
          {body}
        </Link>
      ) : (
        body
      )}
      {onDismiss ? (
        <button
          type="button"
          className="glass-thin text-fg absolute top-3 right-3 grid h-7 w-7 place-items-center rounded-full opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 hover:scale-105"
          aria-label={`Not interested in ${track.title}`}
          title="Not interested"
          onClick={onDismiss}
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}
