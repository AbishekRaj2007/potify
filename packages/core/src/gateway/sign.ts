/**
 * Request signing for ButterGateway (`BUTTER1-HMAC-SHA256`), on Web Crypto with no dependency.
 *
 * The signature is hex(HMAC-SHA256(secret, canonical)), where `canonical` is these 8 lines joined with "\n":
 *   BUTTER1-HMAC-SHA256 / METHOD / escaped path / sorted query / X-Butter-Date / body SHA-256 / content type / idempotency key
 * (ButterGateway README, section 8.2). Pure: the clock is passed in.
 */
import { sha256HexOf } from '../s3/sigv4';

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/**
 * Strict RFC 3986 percent-encoding of one path segment. The gateway rebuilds the escaped path the way Go does, which
 * also escapes ( ) ! * ', so a key like "Radhimaa (From X).flac" must be sent and signed with those escaped too.
 */
export const escapeSegment = (s: string): string =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );

/** `/v1/buckets/{bucket}/objects/{key}`, each `/`-separated part of the key escaped. */
export const objectPath = (bucket: string, key: string): string =>
  `/v1/buckets/${escapeSegment(bucket)}/objects/${key.split('/').map(escapeSegment).join('/')}`;

/** Query string with keys sorted and values form-encoded, as the canonical string wants. */
export function canonicalQuery(params: Record<string, string> = {}): string {
  const sorted = new URLSearchParams();
  for (const k of Object.keys(params).sort()) sorted.append(k, params[k] ?? '');
  return sorted.toString();
}

export interface ButterSignInput {
  method: string;
  /** Already escaped, e.g. from `objectPath`. */
  path: string;
  /** Already canonical, e.g. from `canonicalQuery` (may be ''). */
  query: string;
  body?: Uint8Array;
  contentType?: string;
  idempotencyKey?: string;
  keyId: string;
  secret: string;
  now: Date;
}

export async function canonicalString(
  i: ButterSignInput,
  date: string,
  sha: string,
): Promise<string> {
  return [
    'BUTTER1-HMAC-SHA256',
    i.method.toUpperCase(),
    i.path,
    i.query,
    date,
    sha,
    (i.contentType ?? '').toLowerCase(),
    i.idempotencyKey ?? '',
  ].join('\n');
}

/** The headers a signed request must carry (Authorization, X-Butter-Date, X-Butter-Content-SHA256). */
export async function signButterRequest(i: ButterSignInput): Promise<Record<string, string>> {
  const date = String(Math.floor(i.now.getTime() / 1000));
  const sha = i.body && i.body.length > 0 ? await sha256HexOf(i.body) : EMPTY_SHA256;
  const canonical = await canonicalString(i, date, sha);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(i.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(canonical)),
  );
  const signature = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  return {
    'x-butter-date': date,
    'x-butter-content-sha256': sha,
    authorization: `BUTTER1-HMAC-SHA256 Credential=${i.keyId}, Signature=${signature}`,
    ...(i.contentType ? { 'content-type': i.contentType } : {}),
    ...(i.idempotencyKey ? { 'idempotency-key': i.idempotencyKey } : {}),
  };
}
