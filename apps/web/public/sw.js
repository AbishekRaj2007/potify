/* Swarmplay service worker (root scope). One worker does two jobs:
 *  1. WebTorrent streaming: its worker script is imported below. It answers /webtorrent/* requests by
 *     asking the page for bytes, which is how <audio> can play a torrent that is still downloading.
 *  2. PWA offline shell: pages and static assets visited once are served from cache when offline.
 *
 * The two listeners don't conflict: WebTorrent's responds ONLY to /webtorrent/*; ours skips those.
 * (We avoid PWA plugins that generate their own worker, because two workers can't share one scope.)
 */
importScripts('/webtorrent-sw.js');

const SHELL = 'swarmplay-shell-v1';

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('swarmplay-shell-') && k !== SHELL).map((k) => caches.delete(k)))),
  );
});

// The page tells us which URLs make up the app shell right after the worker takes control.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'warm' && Array.isArray(event.data.urls)) {
    event.waitUntil(
      caches.open(SHELL).then((cache) =>
        Promise.all(event.data.urls.map((u) => cache.add(u).catch(() => undefined))),
      ),
    );
  }
});

const NEVER_CACHE = [/^\/webtorrent\//, /^\/api\//, /^\/auth\//, /^\/audio\//, /^\/torrents\//, /^\/catalog\//];

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.some((re) => re.test(url.pathname))) return;

  // Network first (always fresh when online; also avoids serving stale dev chunks), cache as the offline fallback.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put(req, copy)).catch(() => undefined);
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreVary: true });
        if (hit) return hit;
        if (req.mode === 'navigate') {
          // Offline and never visited: the offline library is the one page guaranteed to work with no network.
          const lib = await caches.match('/library');
          if (lib) return lib;
        }
        return new Response('Offline', { status: 503, statusText: 'Offline', headers: { 'content-type': 'text/plain' } });
      }),
  );
});
