'use client';
import { inspectBytes, inspectFile, type CoverOutcome } from './cover';
import { useCoverReport } from './cover-report';
import { hasCover, putCover } from './covers';

/**
 * Saves the cover found inside a song, in the background and one at a time (decoding a picture is real work, and adding
 * a whole folder must not freeze the page). Never throws and never reports an error: a song with no usable picture just
 * keeps its gradient, and the tally in `useCoverReport` says why. Already-known covers are skipped.
 */
let chain: Promise<void> = Promise.resolve();

function enqueue(key: string, read: () => Promise<CoverOutcome>): void {
  chain = chain.then(async () => {
    try {
      if (await hasCover(key)) return useCoverReport.getState().record('found');
      const { reason, jpeg } = await read();
      if (jpeg) await putCover(key, jpeg);
      useCoverReport.getState().record(reason);
    } catch {
      // storage or decoding failed: the gradient stays
    }
  });
}

export const captureCoverFromFile = (file: Blob, key: string) =>
  enqueue(key, () => inspectFile(file));
export const captureCoverFromBytes = (bytes: Uint8Array, key: string) =>
  enqueue(key, () => inspectBytes(bytes));
