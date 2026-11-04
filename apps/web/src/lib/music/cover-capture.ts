'use client';
import { coverFromBytes, coverFromFile } from './cover';
import { hasCover, putCover } from './covers';

/**
 * Saves the cover found inside a song, in the background and one at a time (decoding a picture is real work, and adding
 * a whole folder must not freeze the page). Never throws and never reports: a song with no usable picture just keeps
 * its gradient. Already-known covers are skipped.
 */
let chain: Promise<void> = Promise.resolve();

function enqueue(key: string, read: () => Promise<Uint8Array | null>): void {
  chain = chain.then(async () => {
    try {
      if (await hasCover(key)) return;
      const jpeg = await read();
      if (jpeg) await putCover(key, jpeg);
    } catch {
      // storage or decoding failed: the gradient stays
    }
  });
}

export const captureCoverFromFile = (file: Blob, key: string) =>
  enqueue(key, () => coverFromFile(file));
export const captureCoverFromBytes = (bytes: Uint8Array, key: string) =>
  enqueue(key, () => coverFromBytes(bytes));
