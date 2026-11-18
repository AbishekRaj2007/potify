/**
 * The channel this app ships with. The public key is pinned *in the app*: a catalog is only accepted if it is signed
 * by this key (CLAUDE.md rule 5), whatever the website serves. Changing the channel key therefore needs an app update.
 * (The web app reads the key from its own origin's /catalog/channel.json; the phone has no origin, so it pins it.)
 */
export const SITE_URL = 'https://swarmplay.vercel.app';

export const BUILTIN_CHANNEL = {
  name: 'Swarmplay',
  publicKey: 'VVk7Fo-B3I-w7jxQDwm84hq4urkKZmkzb7tJrKg1TbU',
  manifestUrl: `${SITE_URL}/catalog/default.json`,
} as const;

/** How long to wait for the catalog before falling back to the saved copy. */
export const CATALOG_TIMEOUT_MS = 15_000;
