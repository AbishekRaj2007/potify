/**
 * Swarm-derived availability, with no presence service: ask the WebSocket tracker how many peers hold
 * each infohash (BEP-48-style scrape over the tracker's WebSocket protocol). `complete` = seeders.
 * A tracker only answers counts; it can't list what exists, which is why the signed catalog is needed.
 */
export interface ScrapeResult {
  /** infohash (hex) -> seeders currently announced to the tracker */
  seeders: Map<string, number>;
}

type WS = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
};

const hexToBinary = (hex: string) =>
  hex
    .match(/../g)
    ?.map((h) => String.fromCharCode(parseInt(h, 16)))
    .join('') ?? '';
const binaryToHex = (bin: string) =>
  Array.from(bin, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

export function scrapeTracker(
  trackerUrl: string,
  infohashes: readonly string[],
  opts: { timeoutMs?: number; WebSocketImpl?: new (url: string) => WS } = {},
): Promise<ScrapeResult> {
  const Impl =
    opts.WebSocketImpl ??
    (globalThis as unknown as { WebSocket: new (url: string) => WS }).WebSocket;
  return new Promise((resolve) => {
    const seeders = new Map<string, number>();
    if (infohashes.length === 0) return resolve({ seeders });
    let ws: WS;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      resolve({ seeders });
    };
    const timer = setTimeout(finish, opts.timeoutMs ?? 5000);
    try {
      ws = new Impl(trackerUrl);
    } catch {
      return finish();
    }
    ws.onopen = () =>
      ws.send(JSON.stringify({ action: 'scrape', info_hash: infohashes.map(hexToBinary) }));
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data)) as {
          action?: string;
          files?: Record<string, { complete?: number }>;
        };
        if (msg.action === 'scrape' && msg.files) {
          for (const [bin, v] of Object.entries(msg.files))
            seeders.set(binaryToHex(bin), Math.max(0, Math.floor(v.complete ?? 0)));
        }
      } catch {
        // ignore malformed tracker replies
      }
      finish();
    };
    ws.onerror = finish;
    ws.onclose = finish;
  });
}
