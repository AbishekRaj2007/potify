import type { NextConfig } from 'next';
import { resolve } from 'node:path';

const isDev = process.env.NODE_ENV !== 'production';

/**
 * Content-Security-Policy (static, no nonces, so pages stay cacheable).
 * Because the catalog is a set of signed files from channels the user chooses, and each track names its own
 * web-seed host, connect-src and media-src must allow any https origin. That is safe here by construction:
 * manifests are verified against a pinned key, and downloaded audio is checked against its SHA-256 and the
 * torrent's piece hashes before it is cached or played from the cache. Plain http/ws is only allowed for localhost
 * in development. User-supplied metadata is only ever rendered as text by React.
 *  - media-src blob: because cached tracks play from blob: URLs.
 *  - worker-src 'self': the root-scope service worker and the ffmpeg worker.
 *  - 'wasm-unsafe-eval' exists only for ffmpeg.wasm (audio conversion on the Publish page).
 */
const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const trackerOrigins = list(process.env.NEXT_PUBLIC_TRACKERS ?? 'ws://localhost:8000').map((t) => {
  try {
    return new URL(t).origin.replace(/^http/, 'ws');
  } catch {
    return null;
  }
});
const relayOrigins = list(process.env.NEXT_PUBLIC_NOSTR_RELAYS).map((t) => {
  try {
    return new URL(t).origin.replace(/^http/, 'ws');
  } catch {
    return null;
  }
});
const dev = isDev ? ['http://localhost:*', 'ws://localhost:*', 'http://127.0.0.1:*'] : [];
const connectSrc = ["'self'", 'blob:', 'https:', 'wss:', ...trackerOrigins, ...relayOrigins, ...dev]
  .filter(Boolean)
  .join(' ');
const mediaSrc = ["'self'", 'blob:', 'https:', ...(isDev ? ['http://localhost:*'] : [])].join(' ');

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  `media-src ${mediaSrc}`,
  "font-src 'self'",
  `connect-src ${connectSrc}`,
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  // Mic/camera/geolocation are never used. (No `interest-cohort`: deprecated.)
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const config: NextConfig = {
  // Workspace packages are TypeScript source; Next compiles them.
  transpilePackages: ['@swarmplay/core'],
  turbopack: { root: resolve(import.meta.dirname, '..', '..') },
  poweredByHeader: false,
  // Next can generate an AGENTS.md at the app root; we keep agent guidance in CLAUDE.md only.
  agentRules: false,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The service worker must be served from the root scope and always revalidated.
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
};

export default config;
