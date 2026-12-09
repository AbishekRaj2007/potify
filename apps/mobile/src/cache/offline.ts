import { formatExt, type CacheManager, type CatalogTrack } from '@swarmplay/core';
import { httpsSources } from '../player/source';

/**
 * "Save offline" on the phone. Same rules as the web app:
 *  - rule 4: CacheManager reserves the space first (evicting as needed, never above the cap); nothing is written
 *    without a reservation, and a failed download releases it;
 *  - rule 5: the downloaded file must match the catalog's sha256 (and size) or it is deleted, never played.
 * The file system and network are injected (FileOps), so the whole flow is unit-tested with the real CacheManager.
 */

export interface FileOps {
  /** Download `url` straight to `path` (never through JS memory). Rejects on HTTP errors and when aborted. */
  download(url: string, path: string, signal?: AbortSignal): Promise<void>;
  /** Write bytes received from a nearby peer to `path`. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Read a saved file back, to share it with a nearby peer. */
  read(path: string): Promise<Uint8Array>;
  sha256(path: string): Promise<string>;
  size(path: string): Promise<number>;
  remove(path: string): Promise<void>;
}

export const audioPath = (dir: string, t: Pick<CatalogTrack, 'infohash' | 'format'>) =>
  `${dir}/${t.infohash}.${formatExt(t.format)}`;

export type SaveResult = { ok: true; path: string } | { ok: false; message: string };

export async function saveOffline(
  track: CatalogTrack,
  deps: {
    cm: CacheManager;
    files: FileOps;
    dir: string;
    signal?: AbortSignal;
    /** Order the sources best first (this phone's host health); default: publisher order. */
    rank?: (urls: string[]) => string[];
    /** Told about each source that failed or served the wrong bytes. */
    onSourceFailed?: (url: string) => void;
  },
): Promise<SaveResult> {
  const { cm, files, dir } = deps;
  const path = audioPath(dir, track);
  if (cm.get(track.infohash)?.complete) {
    await cm.pin(track.infohash);
    return { ok: true, path };
  }
  const sources = (deps.rank ?? ((u) => u))(httpsSources(track));
  if (sources.length === 0)
    return { ok: false, message: 'This song has no hosted copy to download yet.' };

  const reserved = await cm.reserve(track.infohash, track.sizeBytes, 'pinned');
  if (!reserved.ok)
    return {
      ok: false,
      message:
        reserved.error === 'pinned-exceeds-cap' || reserved.error === 'does-not-fit'
          ? 'Not enough room under your storage limit. Remove a saved song or raise the limit in Settings.'
          : 'Could not make room for this song.',
    };
  // Space freed for this song: delete the evicted songs' files too.
  await Promise.all(reserved.value.evicted.map((h) => removeAnyFormat(files, dir, h)));

  const fail = async (message: string): Promise<SaveResult> => {
    await files.remove(path).catch(() => undefined);
    await cm.remove(track.infohash);
    return { ok: false, message };
  };

  // Try each hosted source in order (primary, then mirrors). A source that fails or serves the wrong bytes is
  // skipped; the file is kept only once one source's bytes match the catalog (rule 5).
  let lastError: string | null = null;
  let size: number | null = null;
  for (const url of sources) {
    try {
      await files.download(url, path, deps.signal);
    } catch (e) {
      if (deps.signal?.aborted) return fail('Download cancelled.');
      deps.onSourceFailed?.(url);
      lastError = `Download failed${e instanceof Error ? ` (${e.message})` : ''}. Try again on a better connection.`;
      continue;
    }
    const [hash, got] = await Promise.all([files.sha256(path), files.size(path)]).catch(
      () => [null, null] as const,
    );
    if (hash === track.sha256 && got === track.sizeBytes) {
      size = got;
      break;
    }
    await files.remove(path).catch(() => undefined);
    deps.onSourceFailed?.(url);
    lastError =
      'The downloaded file did not match the catalog, so it was deleted. Try again later.';
  }
  if (size === null) return fail(lastError ?? 'Download failed.');

  const done = await cm.markComplete(track.infohash, size);
  if (!done.ok) return fail('Could not finish saving this song.');
  return { ok: true, path };
}

/**
 * Keep a song that arrived from a nearby peer (as bytes, over WebRTC). The same gates as a download: space is
 * reserved through CacheManager first (as `hot`, so it can be evicted like any played song), and the file is kept
 * only if its SHA-256 and size match the catalog. A peer is a stranger: this check is what makes its bytes safe.
 */
export async function saveFromPeer(
  track: CatalogTrack,
  bytes: Uint8Array,
  deps: { cm: CacheManager; files: FileOps; dir: string },
): Promise<SaveResult> {
  const { cm, files, dir } = deps;
  const path = audioPath(dir, track);
  if (cm.get(track.infohash)?.complete) return { ok: true, path };
  if (bytes.length !== track.sizeBytes)
    return { ok: false, message: 'The song from the nearby device was incomplete. Try again.' };
  const reserved = await cm.reserve(track.infohash, track.sizeBytes, 'hot');
  if (!reserved.ok)
    return { ok: false, message: 'Not enough room under your storage limit for this song.' };
  await Promise.all(reserved.value.evicted.map((h) => removeAnyFormat(files, dir, h)));
  const fail = async (message: string): Promise<SaveResult> => {
    await files.remove(path).catch(() => undefined);
    await cm.remove(track.infohash);
    return { ok: false, message };
  };
  try {
    await files.write(path, bytes);
  } catch {
    return fail('Could not save the song on this phone.');
  }
  const hash = await files.sha256(path).catch(() => null);
  if (hash !== track.sha256)
    return fail(
      'The song from the nearby device did not match its fingerprint, so it was deleted.',
    );
  const done = await cm.markComplete(track.infohash, bytes.length);
  if (!done.ok) return fail('Could not finish saving this song.');
  return { ok: true, path };
}

/** Remove a saved song: index first (through CacheManager), then the file. */
export async function removeOffline(
  infohash: string,
  deps: { cm: CacheManager; files: FileOps; dir: string },
): Promise<void> {
  await deps.cm.remove(infohash);
  await removeAnyFormat(deps.files, deps.dir, infohash);
}

/** The index stores no format, so try each extension a song can be saved under. */
async function removeAnyFormat(files: FileOps, dir: string, infohash: string) {
  await Promise.all(
    (['aac', 'mp3', 'flac', 'opus'] as const).map((format) =>
      files.remove(audioPath(dir, { infohash, format })).catch(() => undefined),
    ),
  );
}
