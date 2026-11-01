import type { CatalogTrack } from '@swarmplay/core';

/** Local search over the on-device catalog: every word must appear in the title, artist, album or license. */
export function searchTracks(tracks: readonly CatalogTrack[], query: string): CatalogTrack[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length === 0) return [...tracks];
  const scored: Array<[number, CatalogTrack]> = [];
  for (const t of tracks) {
    const title = t.title.toLowerCase();
    const hay = `${title} ${t.artist} ${t.album ?? ''} ${t.license}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    // Title matches rank above artist/album matches; earlier matches rank higher.
    const score = words.reduce(
      (s, w) => s + (title.startsWith(w) ? 3 : title.includes(w) ? 2 : 1),
      0,
    );
    scored.push([score, t]);
  }
  return scored
    .sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title))
    .map(([, t]) => t);
}
