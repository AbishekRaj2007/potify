import type { AudioFormat } from '@swarmplay/core';

/** AAC in an MP4/M4A container (the canonical format) starts with an `ftyp` box. */
export const looksLikeM4a = (b: Uint8Array): boolean =>
  b.length > 12 && String.fromCharCode(b[4] ?? 0, b[5] ?? 0, b[6] ?? 0, b[7] ?? 0) === 'ftyp';

/** Other audio containers we can convert, recognised by their header (never by file name). */
export function sniffOtherAudio(b: Uint8Array): 'mp3' | 'wav' | 'flac' | 'ogg' | 'webm' | null {
  const s = (at: number, str: string) =>
    str.split('').every((c, i) => b[at + i] === c.charCodeAt(0));
  if (b.length < 12) return null;
  if (s(0, 'ID3') || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0)) return 'mp3';
  if (s(0, 'RIFF') && s(8, 'WAVE')) return 'wav';
  if (s(0, 'fLaC')) return 'flac';
  if (s(0, 'OggS')) return 'ogg';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  return null;
}

/**
 * ALAC (Apple Lossless) also lives in an `.m4a` file, so the `ftyp` check above cannot tell it from AAC. Chrome cannot
 * play it, so it must be converted: look for a sample description (`stsd`) whose first entry's format is `alac`.
 * A false positive only costs one needless conversion, so a plain scan is enough.
 */
export function isAlacM4a(b: Uint8Array): boolean {
  const tag = (at: number, str: string) =>
    str.split('').every((c, i) => b[at + i] === c.charCodeAt(0));
  for (let i = b.indexOf(0x73); i !== -1 && i + 16 <= b.length; i = b.indexOf(0x73, i + 1))
    if (tag(i, 'stsd') && tag(i + 16, 'alac')) return true;
  return false;
}

/**
 * What to do with an added file. Lossless rule: share the bytes untouched whenever every browser can play them
 * (AAC in M4A, MP3, FLAC); otherwise convert to FLAC, which loses nothing. Ogg and WebM are often Opus/Vorbis, which
 * Safari cannot all play, so they go to FLAC too (bigger, but no further loss). Null = not audio we recognise.
 */
export function planFor(b: Uint8Array): { format: AudioFormat; convert: boolean } | null {
  if (looksLikeM4a(b))
    return isAlacM4a(b) ? { format: 'flac', convert: true } : { format: 'aac', convert: false };
  switch (sniffOtherAudio(b)) {
    case 'mp3':
      return { format: 'mp3', convert: false };
    case 'flac':
      return { format: 'flac', convert: false };
    case 'wav':
    case 'ogg':
    case 'webm':
      return { format: 'flac', convert: true };
    default:
      return null;
  }
}
