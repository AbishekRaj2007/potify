'use client';
import type { CatalogTrack } from '@swarmplay/core';
import { isLocalId, resolveLocalFile } from '../music/local-library';
import { getServices } from '../p2p/services';
import { unload, type PlayerDeck } from './deck-set';
import { NowPlaying } from './now-playing';

/** The next song, loaded and paused on the idle deck. */
export interface Prepared {
  deck: PlayerDeck;
  now: NowPlaying;
}

/**
 * Gapless playback (core `gapless.ts`): shortly before a song ends, fetch the next one and give it to the idle
 * <audio> element, paused at 0:00. When the queue reaches it, the player switches elements and presses play
 * instead of starting a fetch and a decoder from nothing. One song at a time; anything else cancels it.
 */
export class Preroller {
  private slot: (Prepared & { ready: boolean }) | null = null;

  /** The song being prepared, if any. */
  get trackId(): string | null {
    return this.slot?.now.track.id ?? null;
  }

  async start(track: CatalogTrack, deck: PlayerDeck): Promise<void> {
    this.cancel();
    const slot = { deck, now: new NowPlaying(track), ready: false };
    this.slot = slot;
    let src: string | null = null;
    try {
      src = await source(slot.now);
    } catch {
      // Best effort: if it fails here, the song loads the usual way when its turn comes.
    }
    if (this.slot !== slot || src === null) {
      // Cancelled meanwhile (skip, queue change), or nothing to play: let go of what the fetch opened.
      slot.now.release();
      if (this.slot === slot) this.slot = null;
      return;
    }
    deck.sources.reset();
    deck.el.src = src;
    slot.ready = true;
  }

  /**
   * Hand over the prepared song if it is `trackId` and its source is set; otherwise null (load it as usual).
   * An element that already failed (it could not decode the file) is not handed over: its error event fired while it
   * was idle, so nobody saw it, and loading the usual way gets mirror fallover and a clear error message.
   */
  take(trackId: string): Prepared | null {
    const s = this.slot;
    if (!s || !s.ready || s.now.track.id !== trackId) return null;
    if (s.deck.el.error) {
      this.cancel();
      return null;
    }
    this.slot = null;
    s.now.markRequested();
    return { deck: s.deck, now: s.now };
  }

  cancel(): void {
    const s = this.slot;
    this.slot = null;
    if (!s) return;
    s.now.release();
    if (s.ready) unload(s.deck.el);
  }
}

async function source(now: NowPlaying): Promise<string | null> {
  if (isLocalId(now.track.id)) {
    // A song from the listener's own folder: no fetch. If the browser wants folder access again, this fails
    // quietly and the song opens on its turn instead.
    const file = await resolveLocalFile(now.track.id);
    if (!file) return null;
    now.localUrl = URL.createObjectURL(file);
    return now.localUrl;
  }
  const svc = await getServices();
  now.handle = await svc.fetcher.fetch(now.track, { signal: now.fetchAbort.signal });
  return now.handle.src;
}
