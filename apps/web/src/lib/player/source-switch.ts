'use client';
import { nextWebSource, type CatalogTrack } from '@swarmplay/core';

/**
 * Mirror fallover for one <audio> element: when it fails while streaming one web source (e.g. that host went down
 * mid-song), carry on from the same position on the song's next source (primary, then mirrors).
 * Only HTTP sessions stream a web address; cache blobs and the swarm stream are never switched.
 */
export class SourceSwitcher {
  /** Web sources the element already failed on for the current track. */
  private tried = new Set<string>();

  constructor(private readonly audio: HTMLAudioElement) {}

  /** A new track started loading: every source is fair game again. */
  reset(): void {
    this.tried = new Set();
  }

  /**
   * Try the next source. `onResumeFailed` runs if the browser refuses to resume playback (autoplay policy).
   * Returns false if there is nothing to switch to.
   */
  trySwitch(
    track: CatalogTrack | null,
    transport: string | undefined,
    onResumeFailed: () => void,
  ): boolean {
    if (!track || transport !== 'http') return false;
    const a = this.audio;
    const failed = a.currentSrc || a.src;
    this.tried.add(failed);
    const next = nextWebSource(track, failed, this.tried);
    if (!next) return false;
    const at = a.currentTime;
    const resume = () => {
      if (at > 0) a.currentTime = at;
      void a.play().catch(onResumeFailed);
    };
    a.addEventListener('loadedmetadata', resume, { once: true });
    a.src = next;
    return true;
  }
}
