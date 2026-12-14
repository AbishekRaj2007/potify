/** Join what is in the bucket with the local seed and the signed catalog into one list for the Songs screen. */
import type { SeedTrack } from '../seed-file';

export interface StoredObject {
  key: string;
  size: number;
}

export type SongState =
  | 'published' // stored in the bucket and in the signed catalog
  | 'uploaded' // stored, but the signed catalog does not list it yet
  | 'not-uploaded' // in seed.json, not in the bucket
  | 'orphan' // in the bucket, but nothing in seed.json describes it
  | 'blocked'; // its hash is on the blocklist

export interface SongRow {
  title: string;
  artist: string;
  license: string;
  sha256: string | null;
  sizeBytes: number | null;
  state: SongState;
  /** Public link of the audio, when it is stored. */
  url: string | null;
  hasTorrent: boolean;
  /** Extra sources (same bytes) from seed.json, tried after the primary. */
  mirrors: string[];
  /** Measured loudness (LUFS) from seed.json; null = not measured, so "Even out volume" leaves it as it is. */
  loudnessLufs: number | null;
}

const HASH_KEY = /^([0-9a-f]{64})\.[a-z0-9]+$/;

export function joinSongs(input: {
  objects: StoredObject[];
  seed: SeedTrack[];
  catalogHashes: ReadonlySet<string>;
  blocked: ReadonlySet<string>;
  publicBase: string;
}): SongRow[] {
  const audio = new Map<string, StoredObject>(); // sha -> object
  const torrents = new Set<string>();
  for (const o of input.objects) {
    if (o.key.endsWith('.torrent')) torrents.add(o.key.slice(0, -'.torrent'.length));
    else {
      const m = HASH_KEY.exec(o.key);
      if (m?.[1]) audio.set(m[1], o);
    }
  }

  const rows: SongRow[] = [];
  const seen = new Set<string>();
  for (const t of input.seed) {
    const sha = t.sha256;
    const stored = sha ? audio.get(sha) : undefined;
    if (sha) seen.add(sha);
    rows.push({
      title: t.title,
      artist: t.artist,
      license: t.license,
      sha256: sha,
      sizeBytes: stored?.size ?? t.sizeBytes,
      state:
        sha && input.blocked.has(sha)
          ? 'blocked'
          : !stored
            ? 'not-uploaded'
            : input.catalogHashes.has(sha as string)
              ? 'published'
              : 'uploaded',
      url: stored ? `${input.publicBase}/${stored.key}` : null,
      hasTorrent: stored ? torrents.has(stored.key) : false,
      mirrors: t.mirrors ?? [],
      loudnessLufs: t.loudnessLufs ?? null,
    });
  }
  for (const [sha, o] of audio) {
    if (seen.has(sha)) continue;
    rows.push({
      title: o.key,
      artist: '',
      license: '',
      sha256: sha,
      sizeBytes: o.size,
      state: input.blocked.has(sha) ? 'blocked' : 'orphan',
      url: `${input.publicBase}/${o.key}`,
      hasTorrent: torrents.has(o.key),
      mirrors: [],
      loudnessLufs: null,
    });
  }
  return rows;
}
