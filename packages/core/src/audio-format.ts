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
