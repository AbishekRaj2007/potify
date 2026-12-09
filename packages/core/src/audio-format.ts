import type { AudioFormat } from './types';

/**
 * What each stored format is called on disk and on the wire. The extension matters: WebTorrent's service-worker stream
 * picks the Content-Type from the torrent's file name, and static hosts do the same for the web seed.
 */
const FORMATS: Record<AudioFormat, { ext: string; mime: string }> = {
  aac: { ext: 'm4a', mime: 'audio/mp4' },
  mp3: { ext: 'mp3', mime: 'audio/mpeg' },
  flac: { ext: 'flac', mime: 'audio/flac' },
  opus: { ext: 'ogg', mime: 'audio/ogg' },
};

export const formatExt = (f: AudioFormat): string => FORMATS[f].ext;
export const formatMime = (f: AudioFormat): string => FORMATS[f].mime;
export const isAudioFormat = (v: unknown): v is AudioFormat =>
  typeof v === 'string' && Object.hasOwn(FORMATS, v);

/** The MIME type for a torrent's file name (`<sha256>.flac`); the m4a type is the safe default for anything else. */
export const mimeForFileName = (name: string): string => {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const hit = (Object.keys(FORMATS) as AudioFormat[]).find((f) => FORMATS[f].ext === ext);
  return formatMime(hit ?? 'aac');
};

/** What a file's first bytes say it is. `wav` is listed so it can be refused: it is never a catalog format. */
export type DetectedAudio = AudioFormat | 'wav';

/**
 * The container a file really is, read from its first bytes (null if unrecognised). Never trusts the file name or
 * the declared format: this is how a WAV uploaded under a .flac name is caught.
 */
export function detectAudio(head: Uint8Array): DetectedAudio | null {
  const at = (i: number): number => head[i] ?? 0;
  const text = (i: number, s: string): boolean =>
    [...s].every((c, k) => at(i + k) === c.charCodeAt(0));
  if (text(0, 'fLaC')) return 'flac';
  if (text(0, 'OggS')) return 'opus';
  if (text(4, 'ftyp')) return 'aac';
  if (text(0, 'RIFF') && text(8, 'WAVE')) return 'wav';
  if (text(0, 'ID3') || (at(0) === 0xff && (at(1) & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

/**
 * The MIME type of audio bytes, read from their first bytes (null if unrecognised). Needed when a stored file comes
 * back without a type: Chrome then guesses the format, but Safari cannot and refuses the file ("source not supported").
 */
export function sniffAudioMime(head: Uint8Array): string | null {
  const kind = detectAudio(head);
  return kind && kind !== 'wav' ? formatMime(kind) : null;
}

/** How many leading bytes `detectAudio` needs. */
export const AUDIO_HEAD_BYTES = 16;

/**
 * Why a file must not be published under `declared`, or null if its bytes match. A mismatch means listeners would
 * get a Content-Type and extension that lie about the bytes (Safari refuses them; FLAC players choke on WAV).
 */
export function formatMismatch(head: Uint8Array, declared: AudioFormat): string | null {
  const real = detectAudio(head);
  if (real === declared) return null;
  if (real === null) return `This file is not a recognised audio format (expected ${declared}).`;
  if (real === 'wav')
    return `This file is WAV, not ${declared}. Convert it to FLAC (lossless) before publishing.`;
  return `This file is ${real}, but it is listed as ${declared}. Publish it under its real format.`;
}
