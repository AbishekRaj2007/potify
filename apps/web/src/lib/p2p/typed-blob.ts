import { sniffAudioMime } from '@swarmplay/core';

/**
 * Give a stored audio file its true type, read from its bytes. Files come back from OPFS typed by their NAME, and every
 * saved song is named `<id>.m4a`, so Safari labels a saved FLAC "audio/x-m4a" and refuses to decode it (error 4, "source
 * not supported"). Chrome ignores the label and sniffs the content; Safari trusts it. The bytes are the truth, so a
 * label that disagrees with them is replaced. Songs saved before this fix are repaired too. Wrapping a File in a Blob
 * does not copy it into memory.
 */
export async function withAudioType(blob: Blob): Promise<Blob> {
  const mime = sniffAudioMime(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
  if (!mime || blob.type === mime) return blob;
  return new Blob([blob], { type: mime });
}
