'use client';
import type { CatalogTrack } from '@swarmplay/core';

export interface MediaSessionHandlers {
  play(): void;
  pause(): void;
  next(): void;
  prev(): void;
  seekTo(s: number): void;
  seekBy(delta: number): void;
}

/** Lock-screen / media-key controls + artwork. Best effort: unsupported browsers just skip it. */
export function bindMediaSession(h: MediaSessionHandlers): void {
  if (!('mediaSession' in navigator)) return;
  const set = (a: MediaSessionAction, fn: MediaSessionActionHandler) => {
    try {
      navigator.mediaSession.setActionHandler(a, fn);
    } catch {
      // action not supported
    }
  };
  set('play', () => h.play());
  set('pause', () => h.pause());
  set('nexttrack', () => h.next());
  set('previoustrack', () => h.prev());
  set('seekto', (d) => d.seekTime != null && h.seekTo(d.seekTime));
  set('seekbackward', (d) => h.seekBy(-(d.seekOffset ?? 10)));
  set('seekforward', (d) => h.seekBy(d.seekOffset ?? 10));
}

export function updateMediaMetadata(track: CatalogTrack | null): void {
  if (!('mediaSession' in navigator)) return;
  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album ?? '',
    artwork: [
      { src: track.coverUrl ?? '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: track.coverUrl ?? '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  });
}

export function updatePositionState(
  duration: number,
  position: number,
  playbackRate: number,
): void {
  if (!('mediaSession' in navigator) || !Number.isFinite(duration) || duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      position: Math.min(position, duration),
      playbackRate,
    });
  } catch {
    // invalid state during seeks; ignore
  }
}

export function setMediaPlaybackState(state: 'playing' | 'paused' | 'none'): void {
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = state;
}
