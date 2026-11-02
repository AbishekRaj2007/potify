'use client';
import { MAX_TAG_READ_BYTES, parseTags, tagsFromFilename } from '@swarmplay/core';

export interface FileDetails {
  title: string;
  artist: string;
  album?: string;
}

/**
 * Title / artist / album of an audio file, read from its own tags (ID3, MP4, FLAC, Ogg/Opus), falling back to the file
 * name. Used wherever a song is added, so nobody has to type what the file already says.
 */
export async function readFileTags(file: File, name = file.name): Promise<FileDetails> {
  const head = new Uint8Array(
    await file.slice(0, Math.min(file.size, MAX_TAG_READ_BYTES)).arrayBuffer(),
  );
  // MP4 files often keep their index (and tags) at the END, so read the tail too.
  const tail =
    file.size > MAX_TAG_READ_BYTES
      ? new Uint8Array(await file.slice(file.size - MAX_TAG_READ_BYTES).arrayBuffer())
      : undefined;
  const t = parseTags(head, tail);
  const f = tagsFromFilename(name);
  return {
    title: t.title ?? f.title ?? name,
    artist: t.artist ?? f.artist ?? 'Unknown artist',
    album: t.album,
  };
}
