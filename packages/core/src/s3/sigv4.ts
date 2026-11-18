/**
 * AWS Signature Version 4 (header auth) on Web Crypto, no dependency. ButterDB (and R2, MinIO, S3) accept it.
 * Pure: the clock is passed in, so tests can use Amazon's published vectors.
 */

const enc = new TextEncoder();

const hex = (b: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(b instanceof Uint8Array ? b : b)]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');

export async function sha256HexOf(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  // Copy into a plain ArrayBuffer: TS's Uint8Array<ArrayBufferLike> is not a BufferSource.
  return hex(await crypto.subtle.digest('SHA-256', bytes.slice().buffer));
}

async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const raw = key instanceof Uint8Array ? key.slice().buffer : key;
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return crypto.subtle.sign('HMAC', k, enc.encode(msg));
}

/** RFC 3986 encoding, as SigV4 requires (encodeURIComponent leaves !'()* alone). */
const rfc3986 = (s: string): string =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );

/** S3 does not double-encode: each path segment is encoded once. */
const canonicalPath = (pathname: string): string =>
  pathname
    .split('/')
    .map((seg) => rfc3986(decodeURIComponent(seg)))
    .join('/') || '/';

const canonicalQuery = (params: URLSearchParams): string =>
  [...params.entries()]
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

export interface SignInput {
  method: string;
  url: string;
  /** Extra headers to sign (Range, Content-Type, x-amz-*...). host, x-amz-date, x-amz-content-sha256 are added. */
  headers?: Record<string, string>;
  /** Hex SHA-256 of the body ("" body = e3b0c442...). */
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
  now: Date;
}

/** Returns every header the request must carry, including Authorization. */
export async function signRequest(i: SignInput): Promise<Record<string, string>> {
  const url = new URL(i.url);
  const service = i.service ?? 's3';
  const amzDate = i.now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);

  const all: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers ?? {})) all[k.toLowerCase()] = v.trim();
  all.host = url.host;
  all['x-amz-date'] = amzDate;
  all['x-amz-content-sha256'] = i.payloadHash;

  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((n) => `${n}:${all[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = [
    i.method.toUpperCase(),
    canonicalPath(url.pathname),
    canonicalQuery(url.searchParams),
    canonicalHeaders,
    signedHeaders,
    i.payloadHash,
  ].join('\n');

  const scope = `${day}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256HexOf(canonical)].join('\n');

  let key = await hmac(enc.encode('AWS4' + i.secretAccessKey), day);
  key = await hmac(key, i.region);
  key = await hmac(key, service);
  key = await hmac(key, 'aws4_request');
  const signature = hex(await hmac(key, toSign));

  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
