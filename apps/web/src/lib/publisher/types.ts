import type { ManifestTrack } from '@swarmplay/core';

/** Shapes the in-app Publish tool keeps in this device's storage (see store.ts). */
export interface PubTrack {
  track: ManifestTrack;
  /** The audio file is stored in this browser (so it can be exported/re-packaged). Imported tracks have none. */
  hasFile: boolean;
  /** Already written out by a previous export (its audio is skipped next time unless "include all"). */
  exported: boolean;
  /** Shared with people on the same network (the nearby lobby) instead of being exported to a site. */
  nearby?: boolean;
  /** Also offered to the public swarm (strangers anywhere). Off by default: it is a separate, deliberate choice per song. */
  public?: boolean;
}

export interface PubConfig {
  name: string;
  description: string;
  reportUrl: string;
  /** Where the audio will be served from, e.g. https://yoursite.example/audio (no trailing slash). */
  webSeedBase: string;
}

export interface PubKeys {
  publicKey: string;
  privateKey: string;
}

export interface GithubConfig {
  repo: string;
  branch: string;
  pathPrefix: string;
  /** Keep the token in this browser's storage. Off by default: then it only lives in memory until you leave the page. */
  remember: boolean;
}

export interface AddMeta {
  title: string;
  artist: string;
  album?: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  attested: boolean;
  /** Also keep a copy here and start seeding it right away. */
  seedNow: boolean;
}
