import type { CatalogTrack } from '@swarmplay/core';
import { useCatalog } from '../state/catalog-store';
import { useOffline } from '../state/offline-store';
import { requestSong } from './rtc';

/** A whole song can take a while over a slow connection; give up rather than hang. */
const FETCH_TIMEOUT_MS = 120_000;

/**
 * Get a song from whoever nearby has it (the fetch order's last step), then keep it only if it matches its
 * fingerprint. Blocked songs are never fetched (rule 5).
 */
export async function fetchFromPeer(
  t: CatalogTrack,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (useCatalog.getState().blocked.includes(t.sha256))
    return { ok: false, message: 'This song is blocked by your channel.' };
  await useOffline.getState().init();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const bytes = await requestSong(t.infohash, ctl.signal);
    if (!bytes)
      return {
        ok: false,
        message:
          'Nobody nearby could send this song right now. They may have left or closed the app.',
      };
    const kept = await useOffline.getState().keepFromPeer(t, bytes);
    return kept.ok
      ? { ok: true }
      : { ok: false, message: kept.message ?? 'Could not keep the song.' };
  } catch {
    return { ok: false, message: 'Getting the song from the nearby device failed. Try again.' };
  } finally {
    clearTimeout(timer);
  }
}
