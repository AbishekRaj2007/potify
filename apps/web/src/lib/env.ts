/**
 * PUBLIC environment values only: safe to import from client components. There are no
 * secrets in the browser bundle: the app has no accounts or database. (The optional TURN route reads its own
 * server-only secret directly, and nothing secret may ever get a NEXT_PUBLIC_ prefix.)
 */

export const publicEnv = {
  trackers: (process.env.NEXT_PUBLIC_TRACKERS ?? 'ws://localhost:8000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  /** Nostr relays that introduce peers on the torrent-free path. Empty = the library's built-in public relays. */
  nostrRelays: (process.env.NEXT_PUBLIC_NOSTR_RELAYS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  turnUrl: process.env.NEXT_PUBLIC_TURN_URL ?? '',
};
