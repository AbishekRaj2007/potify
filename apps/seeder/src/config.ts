import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

export interface SeederConfig {
  repoRoot: string;
  /** Directory the seeder serves files from (the audio library). */
  libraryDir: string;
  torrentsDir: string;
  seedJson: string;
  trackers: string[];
  /** Base URL under which the audio files are reachable by HTTP (BEP-19 web seed). */
  webSeedBase: string;
  uploadLimitBytesPerSec: number;
  /**
   * STUN servers for WebRTC. `undefined` (STUN_URLS unset) keeps WebTorrent's built-in public servers; an empty
   * list means none, for runs where every peer is on one machine (E2E), mirroring the web app's NEXT_PUBLIC_STUN_URLS.
   */
  stunUrls: string[] | undefined;
}

const list = (v: string | undefined, fallback: string[]) =>
  v
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : fallback;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SeederConfig {
  return {
    repoRoot,
    libraryDir: resolve(env.LIBRARY_DIR ?? join(repoRoot, 'catalog', 'audio')),
    torrentsDir: resolve(env.TORRENTS_DIR ?? join(repoRoot, 'catalog', 'torrents')),
    seedJson: resolve(env.SEED_JSON ?? join(repoRoot, 'catalog', 'seed.json')),
    trackers: list(env.TRACKERS ?? env.NEXT_PUBLIC_TRACKERS, ['ws://localhost:8000']),
    webSeedBase: (env.WEB_SEED_BASE ?? 'http://localhost:3100/audio').replace(/\/$/, ''),
    uploadLimitBytesPerSec: Number(env.UPLOAD_LIMIT_BPS ?? -1),
    stunUrls: env.STUN_URLS === undefined ? undefined : list(env.STUN_URLS, []),
  };
}
