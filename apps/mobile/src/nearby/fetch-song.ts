import type { CatalogTrack } from '@swarmplay/core';

/** Fetching a song from a nearby device arrives with the lobby (phase 2). */
export async function fetchFromPeer(
  _t: CatalogTrack,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return { ok: false, message: 'Getting songs from nearby devices is not available yet.' };
}
