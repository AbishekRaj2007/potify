'use client';
import { deleteAllCovers } from '../music/covers';
import { idbAll, idbClear, idbDelete } from './idb';

/**
 * "Clear everything" for the parts the cache does not own: covers, the music-folder list, the songs you share, the
 * wishlist and the people seen on Nearby or the public swarm. Settings and the sharing identity (the `keys` row in
 * `publisher`) are kept on purpose: they are not songs. Built-in channels stay: they are the app's own catalog.
 */
export async function wipeLibraryData(): Promise<void> {
  await deleteAllCovers();
  for (const store of ['local_library', 'publisher_files', 'torrents', 'wishlist'] as const)
    await idbClear(store);
  await idbDelete('publisher', 'state'); // the song list; `keys` and `github` stay
  const channels = await idbAll<{ publicKey: string; builtin?: boolean }>('channels');
  for (const c of channels) if (!c.builtin) await idbDelete('channels', c.publicKey);
}
