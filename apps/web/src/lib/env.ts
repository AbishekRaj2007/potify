/**
 * PUBLIC environment values only: safe to import from client components. There are no
 * secrets in the browser bundle: the app has no accounts or database. (The optional TURN route reads its own
 * server-only secret directly, and nothing secret may ever get a NEXT_PUBLIC_ prefix.)
 */

const DEFAULT_STUN = ['stun:stun.l.google.com:19302', 'stun:global.stun.twilio.com:3478'];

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
  /**
   * STUN servers for WebRTC (finding your public address). Unset = public Google/Twilio servers. Set it to an
   * empty value to use none: then only same-network peers can connect, which is what the E2E run wants (every
   * peer is on one machine, and waiting on an outside server made its timing test flaky).
   */
  stunUrls:
    process.env.NEXT_PUBLIC_STUN_URLS === undefined
      ? DEFAULT_STUN
      : process.env.NEXT_PUBLIC_STUN_URLS.split(',')
          .map((s) => s.trim())
          .filter(Boolean),
};
