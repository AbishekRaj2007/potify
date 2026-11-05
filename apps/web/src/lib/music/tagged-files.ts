'use client';
import { useCallback, useState } from 'react';
import { readFileTags, type FileDetails } from './tags';

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|webm)$/i;

export interface TaggedFile extends FileDetails {
  file: File;
}

/** The files a person picked, each with title/artist/album already read from the file (editable if wrong). */
export function useTaggedFiles() {
  const [items, setItems] = useState<TaggedFile[]>([]);
  const pick = useCallback(async (list: ArrayLike<File> | null) => {
    // A picked folder can hold covers, notes, etc.: keep only audio.
    const files = Array.from(list ?? [])
      .filter((f) => AUDIO_EXT.test(f.name))
      .slice(0, 200);
    const read = await Promise.all(
      files.map(async (file) => ({ file, ...(await readFileTags(file).catch(() => null)) })),
    );
    setItems(
      read.map((r) => ({
        file: r.file,
        title: r.title ?? r.file.name,
        artist: r.artist ?? 'Unknown artist',
        album: r.album,
      })),
    );
  }, []);
  const edit = useCallback(
    (i: number, patch: Partial<FileDetails>) =>
      setItems((cur) => cur.map((it, j) => (j === i ? { ...it, ...patch } : it))),
    [],
  );
  const clear = useCallback(() => setItems([]), []);
  return { items, pick, edit, clear };
}
