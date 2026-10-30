import type { OutFile } from './export';

/**
 * Commit files to a GitHub repo straight from the browser (GitHub's REST API allows cross-origin requests),
 * so publishing needs no terminal. One commit holds every file (Git Data API: blobs -> tree -> commit -> ref).
 * If the Vercel project is connected to the repo, that commit redeploys the site automatically.
 *
 * The access token is used only for these calls to api.github.com and is never sent anywhere else.
 */
export interface GithubTarget {
  /** "owner/name" */
  repo: string;
  branch: string;
  token: string;
  /** Where the site's static files live in the repo, e.g. "apps/web/public". */
  pathPrefix: string;
}

export class GithubError extends Error {}

type Fetch = typeof fetch;

const API = 'https://api.github.com';

export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Bytes -> base64 without building one giant string of char codes (audio files are megabytes).
 * Chunks are a multiple of 3 bytes so the pieces concatenate into valid base64 with no padding in the middle.
 */
export async function toBase64(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const CHUNK = 3 * 8192;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK)
    out += btoa(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  return out;
}

function friendly(status: number, body: string): string {
  if (status === 401) return 'GitHub rejected the token (expired or wrong). Create a new one.';
  if (status === 403)
    return /rate limit/i.test(body)
      ? 'GitHub rate limit reached. Try again in a few minutes.'
      : 'The token is not allowed to write to this repository. It needs "Contents: Read and write" for this repo.';
  if (status === 404)
    return 'Repository or branch not found, or the token cannot see it. Check the name (owner/repo) and the branch.';
  if (status === 409 || status === 422)
    return 'GitHub refused the update (the branch may have changed or be protected). Try again.';
  return `GitHub returned an error (${status}).`;
}

export async function commitFiles(
  target: GithubTarget,
  files: OutFile[],
  message: string,
  fetchImpl: Fetch = fetch,
): Promise<{ commitUrl: string; commitSha: string }> {
  if (!REPO_RE.test(target.repo))
    throw new GithubError('The repository must look like owner/name.');
  if (!target.token.trim()) throw new GithubError('Paste a GitHub token first.');
  const prefix = target.pathPrefix.replace(/^\/+|\/+$/g, '');
  const repoUrl = `${API}/repos/${target.repo}`;
  const headers = {
    Authorization: `Bearer ${target.token.trim()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${repoUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new GithubError('Could not reach GitHub. Check your connection.');
    }
    if (!res.ok) throw new GithubError(friendly(res.status, await res.text().catch(() => '')));
    return (await res.json()) as T;
  }

  const ref = await call<{ object: { sha: string } }>(
    'GET',
    `/git/ref/heads/${encodeURIComponent(target.branch).replace(/%2F/g, '/')}`,
  );
  const parent = ref.object.sha;
  const parentCommit = await call<{ tree: { sha: string } }>('GET', `/git/commits/${parent}`);

  const tree: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  for (const f of files) {
    const blob = await call<{ sha: string }>('POST', '/git/blobs', {
      content: await toBase64(f.data),
      encoding: 'base64',
    });
    tree.push({
      path: prefix ? `${prefix}/${f.path}` : f.path,
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
    });
  }
  const newTree = await call<{ sha: string }>('POST', '/git/trees', {
    base_tree: parentCommit.tree.sha,
    tree,
  });
  const commit = await call<{ sha: string; html_url: string }>('POST', '/git/commits', {
    message,
    tree: newTree.sha,
    parents: [parent],
  });
  // No force: if someone pushed in the meantime GitHub refuses, and we report it instead of overwriting their work.
  await call('PATCH', `/git/refs/heads/${encodeURIComponent(target.branch).replace(/%2F/g, '/')}`, {
    sha: commit.sha,
    force: false,
  });
  return { commitUrl: commit.html_url, commitSha: commit.sha };
}

/** Check the token can see the repo and push to it, before we build anything. */
export async function checkAccess(target: GithubTarget, fetchImpl: Fetch = fetch): Promise<void> {
  if (!REPO_RE.test(target.repo))
    throw new GithubError('The repository must look like owner/name.');
  let res: Response;
  try {
    res = await fetchImpl(`${API}/repos/${target.repo}`, {
      headers: {
        Authorization: `Bearer ${target.token.trim()}`,
        Accept: 'application/vnd.github+json',
      },
    });
  } catch {
    throw new GithubError('Could not reach GitHub. Check your connection.');
  }
  if (!res.ok) throw new GithubError(friendly(res.status, ''));
  const repo = (await res.json()) as { permissions?: { push?: boolean } };
  if (repo.permissions && repo.permissions.push === false)
    throw new GithubError(
      'This token can read the repository but not write to it. Give it "Contents: Read and write".',
    );
}
