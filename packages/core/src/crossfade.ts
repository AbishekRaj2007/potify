/**
 * Crossfade between songs: the next song starts while the current one fades out, so there is no silence between
 * them. The player does the audio work with two <audio> elements; the decisions are here, pure and tested.
 */

/** Longest crossfade offered (seconds). Longer ones blur songs together more than most people want. */
export const MAX_CROSSFADE_S = 12;

export interface CrossfadeStartInput {
  /** The listener's setting; 0 = off. */
  crossfadeS: number;
  durationS: number;
  currentTimeS: number;
  paused: boolean;
  currentId: string | null;
  /** What plays after this song when it ends by itself (queue peekNext), or null at the end of the queue. */
  nextId: string | null;
  /** The sleep timer stops at the end of this song: let it end normally instead. */
  sleepStopsAtEnd: boolean;
}

/**
 * Start fading into the next song now? Only near the end of a song that is really playing, when there is a different
 * song to go to (not repeat-one, not the end of the queue), and when the song is long enough that a fade does not
 * eat most of it (at least twice the fade).
 */
export function shouldStartCrossfade(i: CrossfadeStartInput): boolean {
  const fade = Math.min(MAX_CROSSFADE_S, i.crossfadeS);
  if (!(fade > 0) || i.paused || i.sleepStopsAtEnd) return false;
  if (!i.nextId || i.nextId === i.currentId) return false;
  if (!Number.isFinite(i.durationS) || i.durationS < 2 * fade) return false;
  const remaining = i.durationS - i.currentTimeS;
  return i.currentTimeS > 0 && remaining > 0 && remaining <= fade;
}

/**
 * Equal-power gains (0..1) for the song fading out and the one fading in. Each follows its OWN position: the outgoing
 * song by how much of it is left, the incoming one by how much of it has played, so a next song that takes a moment
 * to start fades in from silence instead of jumping in at full volume.
 */
export function crossfadeGains(p: { outRemainingS: number; inElapsedS: number; fadeS: number }): {
  out: number;
  in: number;
} {
  const curve = (x: number) =>
    !Number.isFinite(x) || x <= 0 ? 0 : x >= 1 ? 1 : Math.sin((Math.PI / 2) * x);
  if (!(p.fadeS > 0)) return { out: 0, in: 1 };
  return { out: curve(p.outRemainingS / p.fadeS), in: curve(p.inElapsedS / p.fadeS) };
}
