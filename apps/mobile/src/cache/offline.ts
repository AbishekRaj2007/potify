import { formatExt, type CacheManager, type CatalogTrack } from '@swarmplay/core';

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
  sha256(path: string): Promise<string>;
  size(path: string): Promise<number>;
  remove(path: string): Promise<void>;
}

export const audioPath = (dir: string, t: Pick<CatalogTrack, 'infohash' | 'format'>) =>
  `${dir}/${t.infohash}.${formatExt(t.format)}`;

export type SaveResult = { ok: true; path: string } | { ok: false; message: string };

export async function saveOffline(
  track: CatalogTrack,
  deps: { cm: CacheManager; files: FileOps; dir: string; signal?: AbortSignal },
): Promise<SaveResult> {
  const { cm, files, dir } = deps;
  const path = audioPath(dir, track);
  if (cm.get(track.infohash)?.complete) {
    await cm.pin(track.infohash);
    return { ok: true, path };
  }
  if (!track.webSeedUrl?.startsWith('https://'))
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

  try {
    await files.download(track.webSeedUrl, path, deps.signal);
  } catch (e) {
    return fail(
      deps.signal?.aborted
        ? 'Download cancelled.'
        : `Download failed${e instanceof Error ? ` (${e.message})` : ''}. Try again on a better connection.`,
    );
  }
  const [hash, size] = await Promise.all([files.sha256(path), files.size(path)]).catch(
    () => [null, null] as const,
  );
  if (hash !== track.sha256 || size !== track.sizeBytes)
    return fail(
      'The downloaded file did not match the catalog, so it was deleted. Try again later.',
    );

  const done = await cm.markComplete(track.infohash, size);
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
