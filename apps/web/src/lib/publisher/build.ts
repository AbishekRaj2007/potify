'use client';
import {
  catalogLoudness,
  formatExt,
  formatMime,
  integratedLoudness,
  sha256Hex,
  type AudioFormat,
} from '@swarmplay/core';
import { publicEnv } from '../env';
import { coverFromBytes } from '../music/cover';
import { planFor } from './sniff';

/** Torrent piece length: small pieces start playback sooner and make a bad piece cheap to re-fetch. */
const PIECE_LENGTH = 64 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export class PublishError extends Error {}

/** The slice of @ffmpeg/ffmpeg's API we use (loaded at runtime from /ffmpeg/lib, so there are no bundled types). */
interface FFmpegLike {
  load(opts: { coreURL: string; wasmURL: string }): Promise<boolean>;
  writeFile(name: string, data: Uint8Array): Promise<boolean>;
  exec(args: string[]): Promise<number>;
  readFile(name: string): Promise<Uint8Array | string>;
  terminate(): void;
}

/**
 * Convert to FLAC, which is lossless: the decoded audio is stored bit for bit, so nothing is lost (ALAC, WAV) and
 * nothing more is lost for formats that were already lossy (Ogg, WebM). Tags are stripped; the cover thumbnail (if the
 * original had one) is written back in as the FLAC picture, so it travels inside the file and there is nothing else to host.
 */
async function transcodeToFlac(input: Uint8Array, cover?: Uint8Array | null): Promise<Uint8Array> {
  // ffmpeg.wasm is ~30 MB, so it is only fetched when a conversion is actually needed.
  const { FFmpeg } = (await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ '/ffmpeg/lib/index.js' as string
  )) as { FFmpeg: new () => FFmpegLike };
  const ff = new FFmpeg();
  try {
    await ff.load({ coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL: '/ffmpeg/ffmpeg-core.wasm' });
    await ff.writeFile('in', input);
    const common = ['-c:a', 'flac', '-map_metadata', '-1'];
    let code = 1;
    if (cover) {
      await ff.writeFile('cover.jpg', cover);
      code = await ff.exec([
        '-i',
        'in',
        '-i',
        'cover.jpg',
        '-map',
        '0:a',
        '-map',
        '1:v',
        ...common,
        '-c:v',
        'copy',
        '-disposition:v:0',
        'attached_pic',
        'out.flac',
      ]);
    }
    // No cover, or the picture could not be muxed in: convert the audio alone rather than fail the whole add.
    if (code !== 0) code = await ff.exec(['-i', 'in', '-vn', ...common, 'out.flac']);
    if (code !== 0)
      throw new PublishError(
        'Could not convert that file. It may be damaged or use an unusual encoding.',
      );
    const out = await ff.readFile('out.flac');
    if (typeof out === 'string') throw new PublishError('Conversion failed.');
    return out;
  } finally {
    ff.terminate();
  }
}

export interface PreparedFile {
  bytes: Uint8Array;
  sha256: string;
  durationS: number;
  infohash: string;
  converted: boolean;
  /** What the bytes are: `aac` (m4a), `mp3` or `flac`. Decides the torrent's file name and the MIME type. */
  format: AudioFormat;
  /** Integrated loudness (LUFS), or null if this browser could not decode it or the song is very long. */
  loudnessLufs: number | null;
}

export async function prepareFile(
  file: File,
  onStatus: (s: string) => void = () => undefined,
): Promise<PreparedFile> {
  if (file.size === 0) throw new PublishError('That file is empty.');
  if (file.size > MAX_FILE_BYTES) throw new PublishError('Files must be under 100 MB.');
  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  let converted = false;
  // The extension and MIME type are not trustworthy: look at the file's own header.
  const plan = planFor(bytes);
  if (!plan)
    throw new PublishError(
      'That does not look like an audio file. Use MP3, M4A, WAV, FLAC, OGG or WebM.',
    );
  let format = plan.format;
  if (plan.convert) {
    onStatus(
      'Converting to FLAC, which keeps full quality (first time downloads the converter, about 30 MB)…',
    );
    bytes = await transcodeToFlac(bytes, await coverFromBytes(bytes).catch(() => null));
    format = 'flac';
    converted = true;
    if (bytes.length > MAX_FILE_BYTES)
      throw new PublishError('The converted file is over 100 MB. Try a shorter track.');
  }
  onStatus('Reading track length…');
  const durationS = await probeDuration(bytes, format);
  onStatus('Measuring loudness…');
  const loudnessLufs = await measureLoudness(bytes, durationS);
  onStatus('Fingerprinting and packaging…');
  const sha256 = await sha256Hex(bytes);
  // The infohash depends only on the file name + piece hashes, not on where it is hosted.
  const { infohash } = await buildTorrent(bytes, sha256, format, 'https://placeholder.invalid/x');
  return { bytes, sha256, durationS, infohash, converted, format, loudnessLufs };
}

/** Decoding holds the whole song as samples (about 23 MB a minute), so very long files are not measured. */
const MAX_MEASURE_S = 20 * 60;

/**
 * Loudness for the catalog (core `loudness.ts`), decoded with the browser's own decoder at 48 kHz. Best effort: a
 * file this browser cannot decode, or a very long one, simply has no loudness, and listeners hear it unchanged.
 */
async function measureLoudness(bytes: Uint8Array, durationS: number): Promise<number | null> {
  if (!(durationS > 0) || durationS > MAX_MEASURE_S || typeof OfflineAudioContext === 'undefined')
    return null;
  try {
    const ctx = new OfflineAudioContext(2, 1, 48_000);
    const audio = await ctx.decodeAudioData(bytes.slice().buffer);
    const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, i) =>
      audio.getChannelData(i),
    );
    return catalogLoudness(integratedLoudness(channels, audio.sampleRate));
  } catch {
    return null;
  }
}

function probeDuration(bytes: Uint8Array, format: AudioFormat): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(
      new Blob([bytes as unknown as BlobPart], { type: formatMime(format) }),
    );
    const audio = new Audio();
    const done = (fn: () => void) => {
      URL.revokeObjectURL(url);
      fn();
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () =>
      done(() =>
        Number.isFinite(audio.duration) && audio.duration > 0
          ? resolve(Math.round(audio.duration))
          : reject(new PublishError('Could not read the track length.')),
      );
    audio.onerror = () =>
      done(() =>
        reject(
          new PublishError(
            'This browser cannot play that file, so listeners may not be able to either.',
          ),
        ),
      );
    audio.src = url;
  });
}

/** Single-file torrent named `<sha256>.<ext>` (never a user-chosen name), with trackers and the HTTP web seed (BEP-19). */
export async function buildTorrent(
  bytes: Uint8Array,
  sha256: string,
  format: AudioFormat,
  webSeedUrl?: string,
): Promise<{ torrent: Uint8Array; infohash: string }> {
  const [{ default: createTorrent }, { default: parseTorrent }] = await Promise.all([
    import('create-torrent'),
    import('parse-torrent'),
  ]);
  const torrent = await new Promise<Uint8Array>((resolve, reject) => {
    createTorrent(
      bytes,
      {
        name: `${sha256}.${formatExt(format)}`,
        pieceLength: PIECE_LENGTH,
        announceList: publicEnv.trackers.map((t) => [t]),
        ...(webSeedUrl ? { urlList: [webSeedUrl] } : {}),
        createdBy: 'swarmplay',
      },
      (err, buf) => (err ? reject(err) : resolve(buf)),
    );
  });
  return { torrent, infohash: (await parseTorrent(torrent)).infoHash };
}
