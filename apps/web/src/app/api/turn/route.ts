import { createHmac } from 'node:crypto';
import type { NextRequest } from 'next/server';

const TTL_SECONDS = 3600;

/**
 * OPTIONAL: short-lived TURN credentials (coturn "use-auth-secret" / TURN REST API scheme). Returns an empty
 * list unless TURN_SHARED_SECRET and NEXT_PUBLIC_TURN_URL are set, so the app works with no server config at all.
 * TURN is a CAPPED fallback for the ~15-20% of peers behind restrictive NATs, never the main path; the real caps
 * are enforced by coturn itself (deploy/coturn/turnserver.conf). There are no accounts, so the username is
 * just an expiry timestamp and a random id; the credential is its HMAC. The shared secret never leaves the server.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.TURN_SHARED_SECRET;
  const urls = (process.env.NEXT_PUBLIC_TURN_URL ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const headers = { 'cache-control': 'no-store', 'content-type': 'application/json' };
  if (!secret || urls.length === 0)
    return new Response(JSON.stringify({ iceServers: [] }), { headers });
  // Browsers send Sec-Fetch-Site; refuse cross-site fetches so other sites can't mint credentials from our page.
  if (req.headers.get('sec-fetch-site') === 'cross-site')
    return new Response('Forbidden', { status: 403 });
  const username = `${Math.floor(Date.now() / 1000) + TTL_SECONDS}:${crypto.randomUUID()}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return new Response(
    JSON.stringify({ iceServers: [{ urls, username, credential }], ttl: TTL_SECONDS }),
    { headers },
  );
}
