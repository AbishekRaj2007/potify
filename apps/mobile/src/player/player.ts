import TrackPlayer, {
  AppKilledPlaybackBehavior,
  Capability,
  State,
} from 'react-native-track-player';
import type { CatalogTrack } from '@swarmplay/core';
import { buildQueue } from './source';

let setup: Promise<void> | null = null;

/** Start the native player once, with the controls the lock screen and notification should offer. */
export function ensurePlayer(): Promise<void> {
  setup ??= (async () => {
    try {
      await TrackPlayer.setupPlayer({ autoHandleInterruptions: true });
    } catch (e) {
      // Already set up (e.g. after a JS reload while the native service kept running): that is fine.
      if (!(e instanceof Error && /already been initialized/i.test(e.message))) throw e;
    }
    await TrackPlayer.updateOptions({
      capabilities: [
        Capability.Play,
        Capability.Pause,
        Capability.SkipToNext,
        Capability.SkipToPrevious,
        Capability.SeekTo,
        Capability.Stop,
      ],
      compactCapabilities: [Capability.Play, Capability.Pause, Capability.SkipToNext],
      android: {
        appKilledPlaybackBehavior: AppKilledPlaybackBehavior.StopPlaybackAndRemoveNotification,
      },
      progressUpdateEventInterval: 1,
    });
  })().catch((e: unknown) => {
    setup = null; // let the next tap try again
    throw e;
  });
  return setup;
}

/** Play `startId` from a list (the rest becomes the queue). Returns false when nothing in the list can play. */
export async function playFrom(
  tracks: readonly CatalogTrack[],
  startId: string,
  localPathOf: (t: CatalogTrack) => string | null,
): Promise<boolean> {
  const { queue, startIndex } = buildQueue(tracks, startId, localPathOf);
  if (queue.length === 0) return false;
  await ensurePlayer();
  await TrackPlayer.reset();
  await TrackPlayer.add(queue);
  await TrackPlayer.skip(startIndex);
  await TrackPlayer.play();
  return true;
}

export async function togglePlay(): Promise<void> {
  const { state } = await TrackPlayer.getPlaybackState();
  if (state === State.Playing || state === State.Buffering || state === State.Loading)
    await TrackPlayer.pause();
  else await TrackPlayer.play();
}

export const next = () => TrackPlayer.skipToNext().catch(() => undefined);
export const previous = () => TrackPlayer.skipToPrevious().catch(() => undefined);
export const seekTo = (s: number) => TrackPlayer.seekTo(s);
