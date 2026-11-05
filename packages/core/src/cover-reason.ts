import { parseCover } from './tags';

/** Why a song has (or has no) cover: shown to the person so a gradient is never a mystery. */
export type CoverReason =
  | 'found' // a real picture was found in the file
  | 'no-picture' // a format we read, but the file has no picture inside
  | 'unsupported-format'; // a format we do not read covers from (Ogg/Opus, WAV, ...)

/**
 * Same input as `parseCover` (the first and, for M4A, last bytes of the file), and the same rule that nothing is trusted.
 * It only classifies; it never decodes or returns the picture.
 */
export function coverReason(head: Uint8Array, tail?: Uint8Array): CoverReason {
  if (parseCover(head, tail)) return 'found';
  const at = (i: number) => head[i] ?? 0;
  const text = (i: number, n: number) =>
    String.fromCharCode(...Array.from(head.subarray(i, i + n)));
  const readable =
    text(0, 3) === 'ID3' || // MP3 with a tag
    text(4, 4) === 'ftyp' || // M4A/MP4
    text(0, 4) === 'fLaC' || // FLAC
    (at(0) === 0xff && (at(1) & 0xe0) === 0xe0); // MP3 frames with no tag at all
  return readable ? 'no-picture' : 'unsupported-format';
}
