'use client';
import type { recommend } from '@swarmplay/core';
import { readPlayLog, type PlayLogEntry } from '../player/play-log';
import { readFeedback, type FeedbackEntry } from './feedback';
import { useLikes, type LikedSong } from './likes';

/** Who made a song, looked up by infohash from whatever the device knows about (the catalog, your folder). */
export type Lookup = (infohash: string) => { artist: string; album?: string | null } | undefined;

/**
 * Turns the three on-device records (counted plays, skips/hides, hearts) into the recommender's signals. Plays logged
 * before artists were recorded have no artist: they are filled in from the lookup when the song is still known, and
 * otherwise kept as plain plays of that song (they still say "not new" even if they say nothing about the artist).
 */
export function toSignals(
  plays: readonly PlayLogEntry[],
  feedback: readonly FeedbackEntry[],
  likes: readonly LikedSong[],
  lookup: Lookup,
): recommend.Signal[] {
  const out: recommend.Signal[] = [];
  for (const p of plays) {
    const known = p.artist ? undefined : lookup(p.infohash);
    out.push({
      kind: 'play',
      at: p.at,
      infohash: p.infohash,
      artist: p.artist ?? known?.artist ?? '',
      album: p.album ?? known?.album ?? null,
    });
  }
  for (const f of feedback)
    out.push({ kind: f.kind, at: f.at, infohash: f.infohash, artist: f.artist, album: f.album });
  for (const l of likes)
    out.push({
      kind: 'like',
      at: l.at,
      infohash: l.track.infohash,
      artist: l.track.artist,
      album: l.track.album ?? null,
    });
  return out;
}

/** Reads everything the device knows about this person's listening. Never throws: an unreadable store counts as empty. */
export async function loadSignals(lookup: Lookup): Promise<recommend.Signal[]> {
  await useLikes.getState().load();
  const [plays, feedback] = await Promise.all([
    readPlayLog().catch(() => [] as PlayLogEntry[]),
    readFeedback().catch(() => [] as FeedbackEntry[]),
  ]);
  return toSignals(plays, feedback, Object.values(useLikes.getState().likes), lookup);
}
