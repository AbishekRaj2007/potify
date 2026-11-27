'use client';
import { publicEnv } from '../env';
import type { WtClient, WtConstructor } from './wt-types';

/**
 * Browser-only WebTorrent bootstrap (CLAUDE.md rule 3a). Never import this from server code.
 *
 * - The WebTorrent bundle is loaded at runtime from /vendor (copied by scripts/copy-vendor-assets.mjs)
 *   so Next's bundler never touches its Node-oriented dependency tree.
 * - Streaming to <audio> needs a service worker at root scope: /sw.js (which importScripts WebTorrent's worker).
 */

let clientPromise: Promise<WtClient> | null = null;

/** STUN (public servers unless NEXT_PUBLIC_STUN_URLS says otherwise); TURN credentials are fetched from our server (short-lived, see /api/turn) when TURN is configured. */
export async function iceServers(): Promise<RTCIceServer[]> {
  const servers: RTCIceServer[] = publicEnv.stunUrls.length ? [{ urls: publicEnv.stunUrls }] : [];
  if (publicEnv.turnUrl) {
    try {
      const res = await fetch('/api/turn', { cache: 'no-store' });
      if (res.ok) {
        const body = (await res.json()) as { iceServers?: RTCIceServer[] };
        servers.push(...(body.iceServers ?? []));
      }
    } catch {
      // No TURN: direct connections (the ~80% case) still work.
    }
  }
  return servers;
}

async function registerWorker(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator))
    throw new Error('Service workers are not supported in this browser.');
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  if (!reg.active || reg.active.state !== 'activated') {
    await new Promise<void>((resolve, reject) => {
      const worker = reg.installing ?? reg.waiting ?? reg.active;
      if (!worker) return reject(new Error('Service worker did not install.'));
      if (worker.state === 'activated') return resolve();
      const onChange = () => {
        if (worker.state === 'activated') {
          worker.removeEventListener('statechange', onChange);
          resolve();
        }
      };
      worker.addEventListener('statechange', onChange);
    });
  }
  return reg;
}

export function getWebTorrentClient(): Promise<WtClient> {
  clientPromise ??= (async () => {
    // webpackIgnore/turbopackIgnore: load the prebuilt ESM bundle as-is at runtime.
    const mod = (await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ '/vendor/webtorrent.min.js' as string
    )) as { default: WtConstructor };
    const client = new mod.default({
      tracker: { rtcConfig: { iceServers: await iceServers() } },
      maxConns: 40,
    });
    client.on('error', (e: never) => console.error('[webtorrent]', e));
    const registration = await registerWorker();
    client.createServer({ controller: registration });
    return client;
  })().catch((e) => {
    clientPromise = null; // allow a retry (e.g. SW blocked once)
    throw e;
  });
  return clientPromise;
}

export const peekWebTorrentClient = (): Promise<WtClient> | null => clientPromise;
