import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GatewayClient, GatewayError, publicObjectUrl } from './client';
import { EMPTY_SHA256, canonicalQuery, escapeSegment, objectPath, signButterRequest } from './sign';

const now = new Date('2026-11-19T16:00:00Z');
const unix = String(now.getTime() / 1000);

describe('BUTTER1 signing', () => {
  it('builds the 8-line canonical string the README describes and signs it with the raw secret', async () => {
    const h = await signButterRequest({
      method: 'get',
      path: '/v1/buckets/movies/objects',
      query: canonicalQuery({ maxKeys: '1' }),
      keyId: 'BKEXAMPLEKEYID234567',
      secret: 'shhh',
      now,
    });
    const canonical = [
      'BUTTER1-HMAC-SHA256',
      'GET',
      '/v1/buckets/movies/objects',
      'maxKeys=1',
      unix,
      EMPTY_SHA256,
      '',
      '',
    ].join('\n');
    const expected = createHmac('sha256', 'shhh').update(canonical).digest('hex');
    expect(h['x-butter-date']).toBe(unix);
    expect(h['x-butter-content-sha256']).toBe(EMPTY_SHA256);
    expect(h.authorization).toBe(
      `BUTTER1-HMAC-SHA256 Credential=BKEXAMPLEKEYID234567, Signature=${expected}`,
    );
  });

  it('signs the body hash and the lower-cased content type', async () => {
    const body = new TextEncoder().encode('{"a":1}');
    const h = await signButterRequest({
      method: 'POST',
      path: '/v1/x',
      query: '',
      body,
      contentType: 'Application/JSON',
      keyId: 'K',
      secret: 's',
      now,
    });
    const sha = createHash('sha256').update('{"a":1}').digest('hex');
    const canonical = [
      'BUTTER1-HMAC-SHA256',
      'POST',
      '/v1/x',
      '',
      unix,
      sha,
      'application/json',
      '',
    ].join('\n');
    expect(
      (h.authorization ?? '').endsWith(createHmac('sha256', 's').update(canonical).digest('hex')),
    ).toBe(true);
    expect(h['content-type']).toBe('Application/JSON');
  });

  it('escapes keys the way the server rebuilds the path, including parentheses', () => {
    expect(escapeSegment('Vivek - Radhimaa (From _Think Indie_).flac')).toBe(
      'Vivek%20-%20Radhimaa%20%28From%20_Think%20Indie_%29.flac',
    );
    expect(objectPath('songs', 'a/b c.mp3')).toBe('/v1/buckets/songs/objects/a/b%20c.mp3');
    expect(canonicalQuery({ prefix: 'x y', maxKeys: '5' })).toBe('maxKeys=5&prefix=x+y');
    expect(publicObjectUrl('https://h:8443/', 'songs', 'a (1).flac')).toBe(
      'https://h:8443/v1/buckets/songs/objects/a%20%281%29.flac',
    );
  });
});

describe('GatewayClient', () => {
  it('lists every page and sends signed requests', async () => {
    const urls: string[] = [];
    const c = new GatewayClient(
      { baseUrl: 'http://127.0.0.1:8787/', keyId: 'K', secret: 's' },
      {
        now: () => now,
        fetch: (async (url: string, init: RequestInit) => {
          urls.push(url);
          expect((init.headers as Record<string, string>).authorization).toMatch(
            /^BUTTER1-HMAC-SHA256 Credential=K, Signature=[0-9a-f]{64}$/,
          );
          const page2 = url.includes('continuationToken');
          return new Response(
            JSON.stringify({
              contents: [
                {
                  key: page2 ? 'b.flac' : 'a.flac',
                  size: 5,
                  etag: '"e"',
                  contentType: 'audio/x-flac',
                },
              ],
              isTruncated: !page2,
              ...(page2 ? {} : { nextContinuationToken: 'T1' }),
            }),
          );
        }) as unknown as typeof fetch,
      },
    );
    expect((await c.listObjects('songs')).map((o) => o.key)).toEqual(['a.flac', 'b.flac']);
    expect(urls[1]).toBe('http://127.0.0.1:8787/v1/buckets/songs/objects?continuationToken=T1');
  });

  it('re-labels a content type with a REPLACE copy onto the same key', async () => {
    let sent: unknown;
    const c = new GatewayClient(
      { baseUrl: 'http://g', keyId: 'K', secret: 's' },
      {
        fetch: (async (_u: string, init: RequestInit) => {
          sent = JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer));
          return new Response('{}');
        }) as unknown as typeof fetch,
      },
    );
    await c.setContentType('songs', 'x.flac', 'audio/flac');
    expect(sent).toEqual({
      key: 'x.flac',
      source: { bucket: 'songs', key: 'x.flac' },
      metadataDirective: 'REPLACE',
      contentType: 'audio/flac',
    });
  });

  it('turns a gateway error body into a typed error with retryAfter', async () => {
    const c = new GatewayClient(
      { baseUrl: 'http://g', keyId: 'K', secret: 's' },
      {
        fetch: (async () =>
          new Response(JSON.stringify({ error: { code: 'TelegramUnavailable', retryAfter: 10 } }), {
            status: 503,
          })) as unknown as typeof fetch,
      },
    );
    await expect(c.listObjects('songs')).rejects.toMatchObject({
      name: 'GatewayError',
      status: 503,
      code: 'TelegramUnavailable',
      retryAfter: 10,
    });
    await expect(c.listObjects('songs')).rejects.toBeInstanceOf(GatewayError);
  });
});
