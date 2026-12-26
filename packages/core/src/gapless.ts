/**
 * Gapless playback: the next song is fetched and loaded on the player's second <audio> element shortly before the
 * current one ends, so at the end the player only switches elements and presses play. Without it the next song
 * starts with a fetch and a fresh decoder: from a few hundred ms of silence to seconds on a slow peer.
 *
 * Limit: two <audio> elements cannot join songs sample-accurately, and AAC files carry a little encoder padding at
 * each end. "Gapless" here means no fetch or decoder delay between songs, which is what listeners hear as a gap.
 */
import { MAX_CROSSFADE_S } from './crossfade';

/** How long before the end of a song (plus any crossfade) the next one starts loading, in seconds. */
export const PREROLL_LEAD_S = 15;
/**
 * The lead when the listener saves data (data saver, a metered or cellular connection): if they stop listening in
 * the last seconds, less of the next song was downloaded for nothing. Not used for slow connections, which need MORE
 * time, not less.
 */
export const PREROLL_LEAD_SAVING_S = 5;

/** Does this connection ask us to save data? (Network Information API fields; missing = no.) */
export function isDataSaving(
  net?: { saveData?: boolean; metered?: boolean; type?: string } | null,
): boolean {
  return Boolean(net && (net.saveData || net.metered || net.type === 'cellular'));
}

export interface PrerollInput {
  /** The listener's "no gap between songs" setting. */
  gapless: boolean;
  /** Crossfade setting (seconds, 0 = off). A crossfade also needs the next song early, so it prerolls too. */
  crossfadeS: number;
  durationS: number;
  currentTimeS: number;
  paused: boolean;
  currentId: string | null;
  /** What plays after this song when it ends by itself (queue peekNext), or null at the end of the queue. */
  nextId: string | null;
  /** The sleep timer stops at the end of this song: nothing plays next, so load nothing. */
  sleepStopsAtEnd: boolean;
  /** The connection saves data (`isDataSaving`): use the shorter lead. */
  dataSaving?: boolean;
}

/** How many seconds before the end to start loading the next song (the lead plus the crossfade, if any). */
export function prerollLeadS(crossfadeS: number, dataSaving = false): number {
  const fade = Number.isFinite(crossfadeS) ? Math.min(MAX_CROSSFADE_S, Math.max(0, crossfadeS)) : 0;
  return (dataSaving ? PREROLL_LEAD_SAVING_S : PREROLL_LEAD_S) + fade;
}

/**
 * Load the next song on the idle element now? Only while a song is really playing near its end, when a different
 * song comes next (not repeat-one, not the end of the queue, not a sleep stop), and when gapless or crossfade is on.
 */
export function shouldPreroll(i: PrerollInput): boolean {
  if (!i.gapless && !(i.crossfadeS > 0)) return false;
  if (i.paused || i.sleepStopsAtEnd) return false;
  if (!i.nextId || i.nextId === i.currentId) return false;
  if (!Number.isFinite(i.durationS) || !(i.durationS > 0)) return false;
  const remaining = i.durationS - i.currentTimeS;
  return (
    i.currentTimeS > 0 && remaining > 0 && remaining <= prerollLeadS(i.crossfadeS, i.dataSaving)
  );
}
