'use client';
import { create } from 'zustand';
import {
  MAX_TAG_READ_BYTES,
  parseTags,
  sha256Hex,
  tagsFromFilename,
  type CatalogTrack,
} from '@swarmplay/core';
import { idbGet, idbPut, idbDelete } from '../p2p/idb';

/**
 * The user's own music folder. PRIVATE: files are read in place and played from the device. Nothing here is uploaded,
 * hashed for sharing, or visible to anyone until the user deliberately shares chosen songs (see the My music page).
 */
export interface LocalTrack {
  /** "local:" + hash of (path, size, modified time) */
  id: string;
  title: string;
  artist: string;
  album?: string;
  /** Path inside the chosen folder, e.g. ["Album", "01 Song.mp3"]. */
  path: string[];
  size: number;
}

export const isLocalId = (id: string): boolean => id.startsWith('local:');
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|webm)$/i;
const MAX_FILES = 5000;

type DirHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
};
type PickerWindow = Window & {
  showDirectoryPicker?: (o?: { mode?: 'read' }) => Promise<DirHandle>;
};

export const canPickFolder = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** Files held in memory for this session (always the case with the compatibility picker). */
const sessionFiles = new Map<string, File>();
let rootHandle: DirHandle | null = null;

/** The track as the player understands it. Local files have no swarm identity; the id doubles as one. */
export const toCatalogTrack = (t: LocalTrack): CatalogTrack => ({
  id: t.id,
  title: t.title,
  artist: t.artist,
  album: t.album ?? null,
  durationS: 0, // unknown until the browser reads the file's header on play
  infohash: t.id,
  sha256: t.id.slice(6).padEnd(64, '0'), // only seeds the cover colours
  sizeBytes: t.size,
  format: 'aac',
  bitrateKbps: 0,
  license: 'local',
  status: 'active',
});

async function readTags(file: File, name: string) {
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

async function toTrack(file: File, path: string[]): Promise<LocalTrack> {
  const id =
    'local:' +
    (
      await sha256Hex(
        new TextEncoder().encode(`${path.join('/')}|${file.size}|${file.lastModified}`),
      )
    ).slice(0, 24);
  sessionFiles.set(id, file);
  return {
    id,
    path,
    size: file.size,
    ...(await readTags(file, path[path.length - 1] ?? file.name)),
  };
}

async function walk(
  dir: DirHandle,
  prefix: string[],
  out: Array<{ handle: FileSystemFileHandle; path: string[] }>,
) {
  for await (const entry of dir.values()) {
    if (out.length >= MAX_FILES) return;
    if (entry.kind === 'directory') await walk(entry as DirHandle, [...prefix, entry.name], out);
    else if (AUDIO_EXT.test(entry.name))
      out.push({ handle: entry as FileSystemFileHandle, path: [...prefix, entry.name] });
  }
}

interface LibraryState {
  loaded: boolean;
  scanning: boolean;
  tracks: LocalTrack[];
  folderName: string | null;
  /** The folder is remembered but the browser wants a click before it may be read again. */
  needsAccess: boolean;
  load(): Promise<void>;
  /** Chromium: native folder picker, remembered across visits. */
  pickFolder(): Promise<number>;
  /** Any browser: files from `<input webkitdirectory>` (this session only). */
  addFiles(files: File[]): Promise<number>;
  grantAccess(): Promise<boolean>;
  clear(): Promise<void>;
}

async function commit(
  set: (p: Partial<LibraryState>) => void,
  tracks: LocalTrack[],
  folderName: string | null,
  persist: boolean,
) {
  tracks.sort(
    (a, b) =>
      a.artist.localeCompare(b.artist) ||
      (a.album ?? '').localeCompare(b.album ?? '') ||
      a.title.localeCompare(b.title),
  );
  set({ tracks, folderName, scanning: false, needsAccess: false });
  if (persist)
    await idbPut('local_library', 'tracks', { tracks, folderName }).catch(() => undefined);
}

export const useLocalLibrary = create<LibraryState>((set, get) => ({
  loaded: false,
  scanning: false,
  tracks: [],
  folderName: null,
  needsAccess: false,

  async load() {
    if (get().loaded) return;
    // A folder picked earlier in THIS visit (compatibility mode keeps it only in memory) must not be replaced by the
    // saved list, which may be empty or older.
    if (get().tracks.length > 0) {
      set({ loaded: true });
      return;
    }
    const saved = await idbGet<{ tracks: LocalTrack[]; folderName: string | null }>(
      'local_library',
      'tracks',
    ).catch(() => undefined);
    rootHandle = ((await idbGet<DirHandle>('local_library', 'root').catch(() => undefined)) ??
      null) as DirHandle | null;
    let needsAccess = false;
    if (rootHandle && saved?.tracks.length)
      needsAccess = (await rootHandle.queryPermission?.({ mode: 'read' })) !== 'granted';
    set({
      loaded: true,
      tracks: saved?.tracks ?? [],
      folderName: saved?.folderName ?? null,
      needsAccess,
    });
  },

  async pickFolder() {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) return 0;
    let dir: DirHandle;
    try {
      dir = await picker.call(window, { mode: 'read' });
    } catch {
      return 0; // cancelled
    }
    set({ scanning: true });
    const found: Array<{ handle: FileSystemFileHandle; path: string[] }> = [];
    await walk(dir, [], found);
    const tracks: LocalTrack[] = [];
    for (let i = 0; i < found.length; i += 8) {
      const batch = await Promise.all(
        found.slice(i, i + 8).map(async (f) => toTrack(await f.handle.getFile(), f.path)),
      );
      tracks.push(...batch);
    }
    rootHandle = dir;
    await idbPut('local_library', 'root', dir).catch(() => undefined); // a folder handle can be stored and reused later
    await commit(set, tracks, dir.name, true);
    return tracks.length;
  },

  async addFiles(files) {
    set({ scanning: true });
    const audio = files.filter((f) => AUDIO_EXT.test(f.name)).slice(0, MAX_FILES);
    const tracks: LocalTrack[] = [];
    for (let i = 0; i < audio.length; i += 8) {
      const batch = await Promise.all(
        audio.slice(i, i + 8).map((f) => {
          const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
          return toTrack(f, rel.split('/').slice(1).length ? rel.split('/').slice(1) : [f.name]);
        }),
      );
      tracks.push(...batch);
    }
    const folder =
      (
        (audio[0] as (File & { webkitRelativePath?: string }) | undefined)?.webkitRelativePath ?? ''
      ).split('/')[0] || 'Your music';
    rootHandle = null;
    await idbDelete('local_library', 'root').catch(() => undefined);
    // Without a folder handle the files can't be reopened later, so only this session's list is kept.
    await commit(set, tracks, folder, false);
    return tracks.length;
  },

  async grantAccess() {
    if (!rootHandle) return false;
    const ok = (await rootHandle.requestPermission?.({ mode: 'read' })) === 'granted';
    if (ok) set({ needsAccess: false });
    return ok;
  },

  async clear() {
    sessionFiles.clear();
    rootHandle = null;
    await idbDelete('local_library', 'tracks').catch(() => undefined);
    await idbDelete('local_library', 'root').catch(() => undefined);
    set({ tracks: [], folderName: null, needsAccess: false });
  },
}));

/** Find the actual File for a local track: in memory, or through the remembered folder (asking permission if needed). */
export async function resolveLocalFile(id: string): Promise<File | null> {
  const mem = sessionFiles.get(id);
  if (mem) return mem;
  const track = useLocalLibrary.getState().tracks.find((t) => t.id === id);
  if (!track || !rootHandle) return null;
  try {
    // A play click is a user gesture, so the browser may show its permission prompt here.
    if (
      (await rootHandle.queryPermission?.({ mode: 'read' })) !== 'granted' &&
      (await rootHandle.requestPermission?.({ mode: 'read' })) !== 'granted'
    )
      return null;
    let dir: FileSystemDirectoryHandle = rootHandle;
    for (const part of track.path.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    const file = await (
      await dir.getFileHandle(track.path[track.path.length - 1] as string)
    ).getFile();
    sessionFiles.set(id, file);
    useLocalLibrary.setState({ needsAccess: false });
    return file;
  } catch {
    return null; // moved or deleted
  }
}
