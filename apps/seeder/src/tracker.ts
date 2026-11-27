/**
 * Dev tracker with WebSocket support, so browsers (WebRTC) and the Node seeder find each other
 * locally: `pnpm tracker`, then set NEXT_PUBLIC_TRACKERS=ws://localhost:8000.
 * In production use public WSS trackers first and run your own later (plan.md section 10).
 */
import { Server } from 'bittorrent-tracker';
import { isMain } from './is-main';

export function startTracker(port = 8000): Promise<Server> {
  const server = new Server({ udp: false, http: true, ws: true, stats: false });
  server.on('error', (err) => console.error('[tracker] error', (err as Error).message));
  server.on('warning', (err) => console.warn('[tracker] warning', (err as Error).message));
  return new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve(server)));
}

if (isMain(import.meta.url)) {
  const port = Number(process.env.TRACKER_PORT ?? 8000);
  startTracker(port).then(() => console.log(`[tracker] ws+http listening on :${port}`));
}
