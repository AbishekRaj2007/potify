import { describe, expect, it } from 'vitest';
import { checkAccess, commitFiles, GithubError, toBase64 } from '@/lib/publisher/github';

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
  auth: string | null;
}

/** A tiny fake of the GitHub Git Data API. */
function fakeGithub(opts: { failAt?: { path: RegExp; status: number } } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const impl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
    calls.push({ method, url: url.replace('https://api.github.com', ''), body, auth });
    const path = url.replace('https://api.github.com/repos/o/r', '');
    if (opts.failAt?.path.test(path))
      return new Response('{"message":"nope"}', { status: opts.failAt.status });
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (method === 'GET' && path.startsWith('/git/ref/'))
      return json({ object: { sha: 'PARENT' } });
    if (method === 'GET' && path.startsWith('/git/commits/'))
      return json({ tree: { sha: 'BASETREE' } });
    if (path === '/git/blobs') return json({ sha: `blob${++n}` });
    if (path === '/git/trees') return json({ sha: 'NEWTREE' });
    if (path === '/git/commits')
      return json({ sha: 'NEWCOMMIT', html_url: 'https://github.com/o/r/commit/NEWCOMMIT' });
    if (method === 'PATCH' && path.startsWith('/git/refs/')) return json({});
    if (method === 'GET' && path === '') return json({ permissions: { push: true } });
    return new Response('?', { status: 500 });
  }) as typeof fetch;
  return { impl, calls };
}

const target = { repo: 'o/r', branch: 'main', token: 'tok', pathPrefix: 'apps/web/public/' };

describe('commitFiles (GitHub Git Data API)', () => {
  it('makes ONE commit with every file, under the path prefix, on top of the current branch head', async () => {
    const gh = fakeGithub();
    const files = [
      { path: 'catalog/default.json', data: '{"a":1}\n' },
      { path: 'audio/x.m4a', data: Uint8Array.from([1, 2, 3, 250]) },
    ];
    const r = await commitFiles(target, files, 'msg', gh.impl);
    expect(r).toEqual({
      commitUrl: 'https://github.com/o/r/commit/NEWCOMMIT',
      commitSha: 'NEWCOMMIT',
    });

    const tree = gh.calls.find((c) => c.url.endsWith('/git/trees'));
    expect(tree?.body).toMatchObject({ base_tree: 'BASETREE' });
    expect((tree?.body?.tree as Array<{ path: string }>).map((t) => t.path)).toEqual([
      'apps/web/public/catalog/default.json',
      'apps/web/public/audio/x.m4a',
    ]);
    const commit = gh.calls.find((c) => c.url.endsWith('/git/commits') && c.method === 'POST');
    expect(commit?.body).toMatchObject({ message: 'msg', tree: 'NEWTREE', parents: ['PARENT'] });
    const ref = gh.calls.find((c) => c.method === 'PATCH');
    expect(ref?.body).toEqual({ sha: 'NEWCOMMIT', force: false }); // never force-pushes
    expect(gh.calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  it('sends file contents as base64 (binary-safe)', async () => {
    const gh = fakeGithub();
    await commitFiles(
      target,
      [{ path: 'a.bin', data: Uint8Array.from([0, 255, 128, 1]) }],
      'm',
      gh.impl,
    );
    const blob = gh.calls.find((c) => c.url.endsWith('/git/blobs'));
    expect(blob?.body).toEqual({ content: 'AP+AAQ==', encoding: 'base64' });
    expect(await toBase64('hi')).toBe('aGk=');
  });

  it('maps GitHub failures to actionable messages and stops before moving the branch', async () => {
    for (const [status, re] of [
      [401, /rejected the token/],
      [403, /not allowed to write/],
      [404, /not found/],
      [422, /refused the update/],
    ] as const) {
      const gh = fakeGithub({ failAt: { path: /\/git\/trees/, status } });
      await expect(commitFiles(target, [{ path: 'a', data: 'x' }], 'm', gh.impl)).rejects.toThrow(
        re,
      );
      expect(gh.calls.some((c) => c.method === 'PATCH')).toBe(false);
    }
  });

  it('validates the repo name and token before any request', async () => {
    const gh = fakeGithub();
    await expect(
      commitFiles({ ...target, repo: 'not a repo' }, [], 'm', gh.impl),
    ).rejects.toBeInstanceOf(GithubError);
    await expect(commitFiles({ ...target, token: '  ' }, [], 'm', gh.impl)).rejects.toThrow(
      /token/,
    );
    expect(gh.calls).toHaveLength(0);
  });
});

describe('checkAccess', () => {
  it('passes with push permission and fails without', async () => {
    await expect(checkAccess(target, fakeGithub().impl)).resolves.toBeUndefined();
    const readOnly = (async () =>
      new Response(JSON.stringify({ permissions: { push: false } }), {
        status: 200,
      })) as typeof fetch;
    await expect(checkAccess(target, readOnly)).rejects.toThrow(/not write/);
  });
});
