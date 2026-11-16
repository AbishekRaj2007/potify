'use client';
import { sha256Hex } from '@swarmplay/core';
import { publicEnv } from '../env';
import { coverFromBytes } from '../music/cover';
import { isAlacM4a } from './sniff';

/** Torrent piece length: small pieces start playback sooner and make a bad piece cheap to re-fetch. */
const PIECE_LENGTH = 64 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export class PublishError extends Error {}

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

/** The slice of @ffmpeg/ffmpeg's API we use (loaded at runtime from /ffmpeg/lib, so there are no bundled types). */
interface FFmpegLike {
  load(opts: { coreURL: string; wasmURL: string }): Promise<boolean>;
  writeFile(name: string, data: Uint8Array): Promise<boolean>;
  exec(args: string[]): Promise<number>;
  readFile(name: string): Promise<Uint8Array | string>;
  terminate(): void;
}

/**
 * Convert to the canonical format: AAC-LC 128 kbps in M4A with the index first (`+faststart`), tags stripped. The cover
 * thumbnail (if the original had one) is written back in as the M4A `covr` picture, so whoever downloads the song
 * can show its cover: it travels inside the file, there is nothing else to host.
 */
async function transcodeToAac(input: Uint8Array, cover?: Uint8Array | null): Promise<Uint8Array> {
  // ffmpeg.wasm is ~30 MB, so it is only fetched when a conversion is actually needed.
  const { FFmpeg } = (await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ '/ffmpeg/lib/index.js' as string
  )) as { FFmpeg: new () => FFmpegLike };
  const ff = new FFmpeg();
  try {
    await ff.load({ coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL: '/ffmpeg/ffmpeg-core.wasm' });
    await ff.writeFile('in', input);
    const common = [
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-map_metadata',
      '-1',
    ];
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
        'out.m4a',
      ]);
    }
    // No cover, or the picture could not be muxed in: convert the audio alone rather than fail the whole add.
    if (code !== 0) code = await ff.exec(['-i', 'in', '-vn', ...common, 'out.m4a']);
    if (code !== 0)
      throw new PublishError(
        'Could not convert that file. It may be damaged or use an unusual encoding.',
      );
    const out = await ff.readFile('out.m4a');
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
  const alac = looksLikeM4a(bytes) && isAlacM4a(bytes);
  if (!looksLikeM4a(bytes) || alac) {
    if (!alac && !sniffOtherAudio(bytes))
      throw new PublishError(
        'That does not look like an audio file. Use MP3, M4A, WAV, FLAC, OGG or WebM.',
      );
    onStatus('Converting to AAC (first time downloads the converter, about 30 MB)…');
    bytes = await transcodeToAac(bytes, await coverFromBytes(bytes).catch(() => null));
    converted = true;
    if (bytes.length > MAX_FILE_BYTES)
      throw new PublishError('The converted file is over 100 MB. Try a shorter track.');
  }
  onStatus('Reading track length…');
  const durationS = await probeDuration(bytes);
  onStatus('Fingerprinting and packaging…');
  const sha256 = await sha256Hex(bytes);
  // The infohash depends only on the file name + piece hashes, not on where it is hosted.
  const { infohash } = await buildTorrent(bytes, sha256, 'https://placeholder.invalid/x.m4a');
  return { bytes, sha256, durationS, infohash, converted };
}

function probeDuration(bytes: Uint8Array): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(
      new Blob([bytes as unknown as BlobPart], { type: 'audio/mp4' }),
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

/** Single-file torrent named `<sha256>.m4a` (never a user-chosen name), with trackers and the HTTP web seed (BEP-19). */
export async function buildTorrent(
  bytes: Uint8Array,
  sha256: string,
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
        name: `${sha256}.m4a`,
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
