/**
 * A tiny in-memory Nostr relay for local development and E2E tests (`pnpm relay`, then build the web app with
 * NEXT_PUBLIC_NOSTR_RELAYS=ws://localhost:8001). It implements just what Trystero uses to introduce peers:
 * REQ / EVENT / CLOSE with kind and "#x" tag filters. Events are not stored (they are ephemeral) and signatures are
 * not checked: this is a signalling mailbox for tests, never a production relay.
 */
import { WebSocketServer, type WebSocket } from 'ws';
import { isMain } from './is-main';

interface Filter {
  kinds?: number[];
  '#x'?: string[];
}
interface NostrEvent {
  kind?: number;
  tags?: string[][];
}

const matches = (f: Filter, e: NostrEvent): boolean => {
  if (f.kinds && !f.kinds.includes(e.kind ?? -1)) return false;
  const wanted = f['#x'];
  if (wanted && !(e.tags ?? []).some((t) => t[0] === 'x' && wanted.includes(t[1] ?? '')))
    return false;
  return true;
};

export function startRelay(port = 8001): Promise<WebSocketServer> {
  const subs = new Map<WebSocket, Map<string, Filter[]>>();
  const wss = new WebSocketServer({ port });
  wss.on('connection', (ws) => {
    subs.set(ws, new Map());
    ws.on('close', () => subs.delete(ws));
    ws.on('message', (raw) => {
      let msg: unknown;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!Array.isArray(msg)) return;
      const [type, a, ...rest] = msg as [string, unknown, ...unknown[]];
      if (type === 'REQ' && typeof a === 'string') {
        subs.get(ws)?.set(a, rest as Filter[]);
        ws.send(JSON.stringify(['EOSE', a]));
      } else if (type === 'CLOSE' && typeof a === 'string') {
        subs.get(ws)?.delete(a);
      } else if (type === 'EVENT' && a && typeof a === 'object') {
        const event = a as NostrEvent & { id?: string };
        for (const [peer, bySub] of subs)
          for (const [subId, filters] of bySub)
            if (filters.some((f) => matches(f, event)) && peer.readyState === peer.OPEN)
              peer.send(JSON.stringify(['EVENT', subId, event]));
        ws.send(JSON.stringify(['OK', event.id ?? '', true, '']));
      }
    });
  });
  return new Promise((resolve) => wss.on('listening', () => resolve(wss)));
}

if (isMain(import.meta.url)) {
  const port = Number(process.env.RELAY_PORT ?? 8001);
  startRelay(port).then(() => console.log(`[relay] nostr relay listening on :${port}`));
}
