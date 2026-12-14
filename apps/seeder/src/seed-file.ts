import { readFileSync } from 'node:fs';
import type { AudioFormat } from '@swarmplay/core';

/** Shape of one entry in catalog/seed.json (see catalog/README.md). */
export interface SeedTrack {
  id: string;
  slug: string;
  title: string;
  artist: string;
  album?: string;
  durationS: number;
  format: AudioFormat;
  bitrateKbps: number;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  origin?: string;
  file: string;
  infohash: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  torrentUrl: string | null;
  webSeedUrl: string | null;
  /** Mirrors of `webSeedUrl` serving the same bytes (docs/multi-source.md), at most 8, https for phones. */
  mirrors?: string[];
  /** Integrated loudness in LUFS (BS.1770), measured with ffmpeg by catalog:build / the dashboard; signed. */
  loudnessLufs?: number;
}

export interface SeedFile {
  version: number;
  tracks: SeedTrack[];
}

export const readSeed = (path: string): SeedFile =>
  JSON.parse(readFileSync(path, 'utf8')) as SeedFile;
