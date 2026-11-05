'use client';
import { useEffect } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { useIsLiked, useLikes } from '@/lib/taste/likes';
import { HeartIcon, HeartOutline } from './icons';

/** The heart. Liked songs feed the recommendations and appear on the Liked page; all of it stays on this device. */
export function HeartButton({
  track,
  className = '',
  iconClass = 'h-4 w-4',
}: {
  track: CatalogTrack;
  className?: string;
  iconClass?: string;
}) {
  const liked = useIsLiked(track.infohash);
  useEffect(() => void useLikes.getState().load(), []);
  return (
    <button
      type="button"
      className={`${liked ? 'text-accent' : ''} ${className}`}
      aria-pressed={liked}
      aria-label={liked ? `Unlike ${track.title}` : `Like ${track.title}`}
      title={liked ? 'Liked. Click to remove' : 'Like'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void useLikes.getState().toggle(track);
      }}
    >
      {liked ? <HeartIcon className={iconClass} /> : <HeartOutline className={iconClass} />}
    </button>
  );
}
