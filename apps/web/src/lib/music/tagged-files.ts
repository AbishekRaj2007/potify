'use client';
import { useCallback, useState } from 'react';
import { readFileTags, type FileDetails } from './tags';

export interface TaggedFile extends FileDetails {
  file: File;
}

/** The files a person picked, each with title/artist/album already read from the file (editable if wrong). */
export function useTaggedFiles() {
  const [items, setItems] = useState<TaggedFile[]>([]);
  const pick = useCallback(async (list: FileList | null) => {
    const files = [...(list ?? [])].slice(0, 50);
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
