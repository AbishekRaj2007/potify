'use client';
import type { CatalogTrack } from '@swarmplay/core';
import { getBlobStore } from '../p2p/blob-store';
import { blobName } from '../p2p/cache-storage';
import { idbAll } from '../p2p/idb';
import { captureCoverFromFile } from './cover-capture';
import { useCoverReport } from './cover-report';
import { hasCover } from './covers';
import { resolveLocalFile, useLocalLibrary } from './local-library';

/**
 * Covers only used to be read when a song was added or downloaded, so songs that were already on this device had none.
 * This looks at the songs already here (your music folder and the saved/cached songs) and fills in the missing covers in
 * the background. It is safe to run any number of times: songs that have a cover are skipped, and it never asks the
 * browser for folder permission unless the person pressed the button (`mayPrompt`).
 */
let running: Promise<void> | null = null;

export function backfillCovers(mayPrompt = false): Promise<void> {
  running ??= run(mayPrompt).finally(() => (running = null));
  return running;
}

async function run(mayPrompt: boolean): Promise<void> {
  const report = useCoverReport.getState();
  report.reset();

  await useLocalLibrary.getState().load();
  for (const t of useLocalLibrary.getState().tracks) {
    const key = t.id.slice(6).padEnd(64, '0'); // the seed Cover uses for your own songs
    const file = await resolveLocalFile(t.id, mayPrompt);
    if (file) captureCoverFromFile(file, key);
  }

  const store = await getBlobStore();
  for (const t of await idbAll<CatalogTrack>('local_meta').catch(() => [] as CatalogTrack[])) {
    if (await hasCover(t.sha256)) {
      report.record('found');
      continue;
    }
    const blob = await store.read(blobName(t.infohash)).catch(() => null);
    if (blob) captureCoverFromFile(blob, t.sha256);
  }
}
