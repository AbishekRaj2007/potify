'use client';
import { sha256Hex } from '@swarmplay/core';
import { publicEnv } from '../env';

/** Torrent piece length: small pieces start playback sooner and make a bad piece cheap to re-fetch. */
const PIECE_LENGTH = 64 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export class PublishError extends Error {}

/** AAC in an MP4/M4A container (the canonical format) starts with an `ftyp` box. */
export const looksLikeM4a = (b: Uint8Array): boolean =>
  b.length > 12 && String.fromCharCode(b[4] ?? 0, b[5] ?? 0, b[6] ?? 0, b[7] ?? 0) === 'ftyp';

export interface PreparedFile {
  bytes: Uint8Array;
  sha256: string;
  durationS: number;
  infohash: string;
}

export async function prepareFile(file: File): Promise<PreparedFile> {
  if (file.size === 0) throw new PublishError('That file is empty.');
  if (file.size > MAX_FILE_BYTES) throw new PublishError('Files must be under 100 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  // The extension and MIME type are not trustworthy: look at the file's own header.
  if (!looksLikeM4a(bytes)) {
    throw new PublishError(
      'This tool takes AAC audio in an .m4a file (the one format every browser plays). Convert first, e.g.: ffmpeg -i in.mp3 -c:a aac -b:a 128k -movflags +faststart -map_metadata -1 out.m4a',
    );
  }
  const durationS = await probeDuration(bytes);
  const sha256 = await sha256Hex(bytes);
  // The infohash depends only on the file name + piece hashes, not on where it is hosted.
  const { infohash } = await buildTorrent(bytes, sha256, 'https://placeholder.invalid/x.m4a');
  return { bytes, sha256, durationS, infohash };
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
  webSeedUrl: string,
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
        urlList: [webSeedUrl],
        createdBy: 'swarmplay',
      },
      (err, buf) => (err ? reject(err) : resolve(buf)),
    );
  });
  return { torrent, infohash: (await parseTorrent(torrent)).infoHash };
}
