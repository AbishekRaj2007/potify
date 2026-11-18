import { describe, expect, it } from 'vitest';
import { S3Client, S3Error } from './client';
import { sha256HexOf, signRequest } from './sigv4';

// Amazon's published SigV4 examples (docs.aws.amazon.com, "Authenticating Requests: Using the Authorization Header").
const creds = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  now: new Date('2013-05-24T00:00:00Z'),
};
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('signRequest (SigV4)', () => {
  it('matches the GET Object example', async () => {
    const h = await signRequest({
      ...creds,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      headers: { Range: 'bytes=0-9' },
      payloadHash: EMPTY,
    });
    expect(h.authorization).toContain(
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('matches the PUT Object example (key with a "$")', async () => {
    const body = 'Welcome to Amazon S3.';
    const h = await signRequest({
      ...creds,
      method: 'PUT',
      url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
      headers: {
        Date: 'Fri, 24 May 2013 00:00:00 GMT',
        'x-amz-storage-class': 'REDUCED_REDUNDANCY',
      },
      payloadHash: await sha256HexOf(body),
    });
    expect(h.authorization).toContain(
      'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  it('matches the list-objects example (sorted query string)', async () => {
    const h = await signRequest({
      ...creds,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J',
      payloadHash: EMPTY,
    });
    expect(h.authorization).toContain(
      'Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    );
  });
});

const cfg = {
  endpoint: 'https://s3.example.test/',
  region: 'us-east-1',
  accessKeyId: 'k',
  secretAccessKey: 's',
};

describe('S3Client', () => {
  it('HEAD: 404 means "not stored", 200 gives the size', async () => {
    const calls: string[] = [];
    const c = new S3Client(cfg, {
      fetch: (async (url: string, init: RequestInit) => {
        calls.push(`${init.method} ${url}`);
        return url.endsWith('a.m4a')
          ? new Response(null, { status: 200, headers: { 'content-length': '42' } })
          : new Response(null, { status: 404 });
      }) as unknown as typeof fetch,
    });
    expect(await c.headObject('music', 'a.m4a')).toEqual({ size: 42 });
    expect(await c.headObject('music', 'b.m4a')).toBeNull();
    expect(calls[0]).toBe('HEAD https://s3.example.test/music/a.m4a');
  });

  it('PUT sends a signed request with the body and content type', async () => {
    let seen: RequestInit | undefined;
    const c = new S3Client(cfg, {
      fetch: (async (_u: string, init: RequestInit) => {
        seen = init;
        return new Response(null, { status: 200 });
      }) as unknown as typeof fetch,
    });
    await c.putObject('music', 'x.m4a', new Uint8Array([1, 2, 3]), 'audio/mp4');
    const h = seen?.headers as Record<string, string>;
    expect(h['content-type']).toBe('audio/mp4');
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=k\//);
    expect(h.host).toBeUndefined();
    expect((seen?.body as ArrayBuffer).byteLength).toBe(3);
  });

  it('turns an S3 error body into a typed error', async () => {
    const c = new S3Client(cfg, {
      fetch: (async () =>
        new Response('<Error><Code>AccessDenied</Code></Error>', {
          status: 403,
        })) as unknown as typeof fetch,
    });
    await expect(c.putObject('music', 'x', new Uint8Array())).rejects.toMatchObject({
      name: 'S3Error',
      status: 403,
      code: 'AccessDenied',
    });
  });

  it('wraps network failures', async () => {
    const c = new S3Client(cfg, {
      fetch: (async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    await expect(c.headObject('music', 'x')).rejects.toBeInstanceOf(S3Error);
  });
});

describe('S3Client.listObjects', () => {
  it('follows continuation tokens and decodes keys', async () => {
    const seen: string[] = [];
    const c = new S3Client(cfg, {
      fetch: (async (url: string) => {
        seen.push(url);
        return new Response(
          url.includes('continuation-token')
            ? '<R><Contents><Key>b&amp;c.m4a</Key><Size>7</Size></Contents></R>'
            : '<R><Contents><Key>a.m4a</Key><Size>5</Size></Contents><NextContinuationToken>T1</NextContinuationToken></R>',
        );
      }) as unknown as typeof fetch,
    });
    expect(await c.listObjects('music')).toEqual([
      { key: 'a.m4a', size: 5 },
      { key: 'b&c.m4a', size: 7 },
    ]);
    expect(seen[0]).toBe('https://s3.example.test/music/?list-type=2');
  });
});
