import { sniffAudioMime } from '@swarmplay/core';

/**
 * Give a stored audio file its type. OPFS hands files back with an empty type, and Safari will not play a `blob:` URL
 * of untyped FLAC/Ogg ("source not supported", error 4) because, unlike Chrome, it does not guess the format.
 * The type is read from the bytes, so songs saved before this fix are repaired too. Wrapping a File in a Blob does not
 * copy it into memory.
 */
export async function withAudioType(blob: Blob): Promise<Blob> {
  if (blob.type) return blob;
  const mime = sniffAudioMime(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
  return mime ? new Blob([blob], { type: mime }) : blob;
}
