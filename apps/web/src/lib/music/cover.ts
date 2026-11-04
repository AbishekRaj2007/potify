'use client';
import {
  MAX_TAG_READ_BYTES,
  coverReason,
  parseCover,
  type CoverArt,
  type CoverReason,
} from '@swarmplay/core';

/** Covers are kept as small square JPEGs: sharp enough for the biggest card and the song page, cheap to store. */
export const COVER_PX = 256;
const MAX_SOURCE_PIXELS = 40_000_000; // refuse absurd images before they are decoded into memory

/**
 * Shrinks a cover to a centred square thumbnail (JPEG, ~15-30 KB). The picture comes from an untrusted file, so it only
 * goes through the browser's own image decoder and is re-encoded: nothing from the original bytes is kept or shown.
 */
export async function toThumbnail(art: CoverArt): Promise<Uint8Array | null> {
  try {
    const bitmap = await createImageBitmap(
      new Blob([art.data as unknown as BlobPart], { type: art.mime }),
    );
    try {
      if (bitmap.width * bitmap.height > MAX_SOURCE_PIXELS) return null;
      const side = Math.min(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = COVER_PX;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        COVER_PX,
        COVER_PX,
      );
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null; // not a decodable image: no cover, never an error for the person adding music
  }
}

/** What reading a song's cover came to: the thumbnail, or the reason there is none. */
export interface CoverOutcome {
  reason: CoverReason | 'unreadable-picture'; // the last one: a picture is there but could not be decoded or was too large
  jpeg: Uint8Array | null;
}

async function inspect(head: Uint8Array, tail?: Uint8Array): Promise<CoverOutcome> {
  const reason = coverReason(head, tail);
  if (reason !== 'found') return { reason, jpeg: null };
  const art = parseCover(head, tail);
  const jpeg = art ? await toThumbnail(art) : null;
  return jpeg ? { reason, jpeg } : { reason: 'unreadable-picture', jpeg: null };
}

/** Reads a song's cover (from its first and, for M4A, last bytes) and says why when there is none. */
export async function inspectFile(file: Blob): Promise<CoverOutcome> {
  const head = new Uint8Array(
    await file.slice(0, Math.min(file.size, MAX_TAG_READ_BYTES)).arrayBuffer(),
  );
  const tail =
    file.size > MAX_TAG_READ_BYTES
      ? new Uint8Array(await file.slice(file.size - MAX_TAG_READ_BYTES).arrayBuffer())
      : undefined;
  return inspect(head, tail);
}

/** Same, for a song already in memory (a downloaded song, before it is cached). */
export function inspectBytes(bytes: Uint8Array): Promise<CoverOutcome> {
  return inspect(
    bytes.subarray(0, MAX_TAG_READ_BYTES),
    bytes.length > MAX_TAG_READ_BYTES
      ? bytes.subarray(bytes.length - MAX_TAG_READ_BYTES)
      : undefined,
  );
}

/** The cover thumbnail inside an audio file, or null. */
export async function coverFromFile(file: Blob): Promise<Uint8Array | null> {
  return (await inspectFile(file)).jpeg;
}

/** The cover thumbnail inside a song held in memory, or null. */
export async function coverFromBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
  return (await inspectBytes(bytes)).jpeg;
}
