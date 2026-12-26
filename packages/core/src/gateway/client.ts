/**
 * Small ButterGateway client over `fetch`: what the publisher's sync needs (list a bucket, fix an object's content
 * type in place). Publisher-side only: the key it holds must never reach a browser or phone (CLAUDE.md rule 3).
 * Listeners never need it: objects in a public-read bucket are plain GETs.
 */
import { canonicalQuery, objectPath, signButterRequest } from './sign';

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code?: string,
    /** Seconds to wait before retrying, when the gateway says so (e.g. Telegram still connecting). */
    readonly retryAfter = 0,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export interface GatewayConfig {
  /** Where this machine reaches the gateway, e.g. http://127.0.0.1:8787. */
  baseUrl: string;
  keyId: string;
  secret: string;
}

export interface GatewayObject {
  key: string;
  size: number;
  etag: string;
  contentType: string;
}

export interface GatewayOptions {
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}

/** Public link of an object in a public-read bucket (what the catalog lists as a web seed). */
export const publicObjectUrl = (publicUrl: string, bucket: string, key: string): string =>
  `${publicUrl.replace(/\/+$/, '')}${objectPath(bucket, key)}`;

export class GatewayClient {
  private readonly doFetch: typeof fetch;
  private readonly now: () => Date;
  private readonly timeoutMs: number;

  constructor(
    private readonly cfg: GatewayConfig,
    opts: GatewayOptions = {},
  ) {
    this.doFetch = opts.fetch ?? fetch;
    this.now = opts.now ?? (() => new Date());
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  private async send(
    method: string,
    path: string,
    query: Record<string, string> = {},
    json?: unknown,
  ): Promise<unknown> {
    const q = canonicalQuery(query);
    const body = json === undefined ? undefined : new TextEncoder().encode(JSON.stringify(json));
    const headers = await signButterRequest({
      method,
      path,
      query: q,
      body,
      contentType: body ? 'application/json' : undefined,
      keyId: this.cfg.keyId,
      secret: this.cfg.secret,
      now: this.now(),
    });
    const url = `${this.cfg.baseUrl.replace(/\/+$/, '')}${path}${q ? `?${q}` : ''}`;
    let res: Response;
    try {
      res = await this.doFetch(url, {
        method,
        headers,
        body: body ? (body.slice().buffer as ArrayBuffer) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new GatewayError(`${method} ${path} failed: ${(e as Error).message}`, null);
    }
    const text = await res.text();
    if (!res.ok) {
      let code: string | undefined;
      let retryAfter = 0;
      try {
        const err = (JSON.parse(text) as { error?: { code?: string; retryAfter?: number } }).error;
        code = err?.code;
        retryAfter = err?.retryAfter ?? 0;
      } catch {
        // not JSON: keep the status only
      }
      throw new GatewayError(
        `${method} ${path}: HTTP ${res.status}${code ? ` ${code}` : ''}`,
        res.status,
        code,
        retryAfter,
      );
    }
    return text ? (JSON.parse(text) as unknown) : null;
  }

  /** Every object in the bucket (follows continuation tokens). */
  async listObjects(bucket: string): Promise<GatewayObject[]> {
    const out: GatewayObject[] = [];
    let token: string | undefined;
    do {
      const page = (await this.send('GET', `/v1/buckets/${encodeURIComponent(bucket)}/objects`, {
        ...(token ? { continuationToken: token } : {}),
      })) as {
        contents?: { key: string; size: number; etag: string; contentType: string }[];
        isTruncated?: boolean;
        nextContinuationToken?: string;
      };
      for (const o of page.contents ?? [])
        out.push({ key: o.key, size: o.size, etag: o.etag, contentType: o.contentType });
      token = page.isTruncated ? page.nextContinuationToken : undefined;
    } while (token);
    return out;
  }

  /**
   * Re-label an object's content type in place: a copy onto the same key with REPLACE metadata. The gateway reuses the
   * Telegram file (no re-upload); only the stored type changes.
   */
  async setContentType(
    bucket: string,
    key: string,
    contentType: string,
  ): Promise<{ etag: string | null }> {
    const res = (await this.send(
      'POST',
      `/v1/buckets/${encodeURIComponent(bucket)}/copy`,
      {},
      {
        key,
        source: { bucket, key },
        metadataDirective: 'REPLACE',
        contentType,
      },
    )) as { etag?: string } | null;
    // The new version's ETag (the copy is a new version of the same key), so callers can update their caches.
    return { etag: res?.etag ?? null };
  }
}
