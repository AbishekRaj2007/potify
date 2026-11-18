/**
 * Minimal S3 client over `fetch`: just what the publisher needs (HEAD to skip files already stored, PUT to upload).
 * Path-style URLs (`<endpoint>/<bucket>/<key>`), which is what ButterDB serves. Publisher-side only: the key it
 * holds must never be shipped to a browser or phone (CLAUDE.md rule 3).
 */
import { sha256HexOf, signRequest } from './sigv4';

export class S3Error extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'S3Error';
  }
}

export interface S3Config {
  /** Where the S3 API listens (the public https address, or http://127.0.0.1:<port> locally). */
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface S3Options {
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}

const objectUrl = (endpoint: string, bucket: string, key: string): string =>
  `${endpoint.replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;

export class S3Client {
  private readonly doFetch: typeof fetch;
  private readonly now: () => Date;
  private readonly timeoutMs: number;

  constructor(
    private readonly cfg: S3Config,
    opts: S3Options = {},
  ) {
    this.doFetch = opts.fetch ?? fetch;
    this.now = opts.now ?? (() => new Date());
    // Uploads go through Telegram, so allow time; callers can lower it.
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  private async send(
    method: string,
    bucket: string,
    key: string,
    body: Uint8Array | undefined,
    headers: Record<string, string>,
    query?: URLSearchParams,
  ): Promise<Response> {
    const url = objectUrl(this.cfg.endpoint, bucket, key) + (query ? `?${query.toString()}` : '');
    const signed = await signRequest({
      method,
      url,
      headers,
      payloadHash: await sha256HexOf(body ?? new Uint8Array()),
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      region: this.cfg.region,
      now: this.now(),
    });
    delete signed.host; // fetch sets Host itself
    try {
      return await this.doFetch(url, {
        method,
        headers: signed,
        body: body ? (body.slice().buffer as ArrayBuffer) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new S3Error(`${method} ${bucket}/${key} failed: ${(e as Error).message}`, null);
    }
  }

  private async fail(what: string, res: Response): Promise<never> {
    const text = await res.text().catch(() => '');
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
    throw new S3Error(`${what}: HTTP ${res.status}${code ? ` ${code}` : ''}`, res.status, code);
  }

  /** Size in bytes if the object exists, null if it does not. */
  async headObject(bucket: string, key: string): Promise<{ size: number } | null> {
    const res = await this.send('HEAD', bucket, key, undefined, {});
    if (res.status === 404) return null;
    if (!res.ok) return this.fail(`HEAD ${bucket}/${key}`, res);
    return { size: Number(res.headers.get('content-length') ?? 0) };
  }

  async putObject(
    bucket: string,
    key: string,
    body: Uint8Array,
    contentType = 'application/octet-stream',
  ): Promise<void> {
    const res = await this.send('PUT', bucket, key, body, { 'content-type': contentType });
    if (!res.ok) await this.fail(`PUT ${bucket}/${key}`, res);
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    const res = await this.send('DELETE', bucket, key, undefined, {});
    if (!res.ok && res.status !== 404) await this.fail(`DELETE ${bucket}/${key}`, res);
  }

  /** Every object in the bucket (ListObjectsV2, following continuation tokens). */
  async listObjects(bucket: string): Promise<{ key: string; size: number }[]> {
    const out: { key: string; size: number }[] = [];
    let token: string | undefined;
    do {
      const q = new URLSearchParams({ 'list-type': '2' });
      if (token) q.set('continuation-token', token);
      const res = await this.send('GET', bucket, '', undefined, {}, q);
      if (!res.ok) return this.fail(`LIST ${bucket}`, res);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = /<Key>([^<]*)<\/Key>/.exec(m[1] ?? '')?.[1];
        const size = /<Size>(\d+)<\/Size>/.exec(m[1] ?? '')?.[1];
        if (key !== undefined) out.push({ key: unescapeXml(key), size: Number(size ?? 0) });
      }
      token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
    } while (token);
    return out;
  }
}

const unescapeXml = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
