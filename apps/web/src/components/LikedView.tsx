'use client';
import { useEffect, useMemo } from 'react';
import { likedTracks, useLikes } from '@/lib/taste/likes';
import { TrackList } from './TrackList';

/** The songs you hearted, newest first. They come from the saved snapshot, so they list even if no catalog has them now. */
export function LikedView() {
  const likes = useLikes((s) => s.likes);
  const loaded = useLikes((s) => s.loaded);
  useEffect(() => void useLikes.getState().load(), []);
  const tracks = useMemo(() => likedTracks(likes), [likes]);
  if (!loaded) return <p className="text-muted">Loading…</p>;
  return (
    <TrackList
      tracks={tracks}
      emptyText="No liked songs yet. Press the heart on a song to add it here."
    />
  );
}
