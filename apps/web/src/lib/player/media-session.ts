'use client';
import type { CatalogTrack } from '@swarmplay/core';
import { COVER_CHANGED, getCoverUrl } from '../music/covers';
import { COVER_PX } from '../music/cover';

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

/** The artwork list for the lock screen: the song's own cover when there is one, else its listed cover, else the app icon. */
export function artworkFor(own: string | null, listed?: string | null): MediaImage[] {
  if (own) return [{ src: own, sizes: `${COVER_PX}x${COVER_PX}`, type: 'image/jpeg' }];
  return [
    { src: listed ?? '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: listed ?? '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
  ];
}

let shown: CatalogTrack | null = null;
let coverListener: ((e: Event) => void) | null = null;

function paint(track: CatalogTrack, own: string | null): void {
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album ?? '',
    artwork: artworkFor(own, track.coverUrl),
  });
}

export function updateMediaMetadata(track: CatalogTrack | null): void {
  if (!('mediaSession' in navigator)) return;
  shown = track;
  if (coverListener) window.removeEventListener(COVER_CHANGED, coverListener);
  coverListener = null;
  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }
  paint(track, null); // show the title straight away; the picture follows when it has been read from storage
  const addCover = () =>
    void getCoverUrl(track.sha256).then((url) => {
      if (url && shown === track) paint(track, url);
    });
  addCover();
  // a cover can arrive after the song starts playing (a download that just finished)
  coverListener = (e) => {
    if ((e as CustomEvent<string>).detail === track.sha256) addCover();
  };
  window.addEventListener(COVER_CHANGED, coverListener);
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
