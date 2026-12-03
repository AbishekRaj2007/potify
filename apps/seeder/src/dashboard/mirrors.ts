/**
 * Mirrors: extra web addresses for a song that serve the SAME bytes (docs/multi-source.md). The dashboard can set a
 * song's list; it is written to seed.json and signed into the catalog, so only the channel owner can change it.
 *
 * The check here is a convenience, not the safety net: each mirror must be https, reachable, and report the
 * catalog's size. Listeners never trust a mirror anyway: every download is checked against the catalog's SHA-256,
 * and a source that serves other bytes is skipped.
 */
import { writeFileSync } from 'node:fs';
import { MAX_MIRRORS, isHttpUrl } from '@swarmplay/core';
import { ActionError, type DashCtx } from './actions';
import { readSeed } from '../seed-file';

export async function setMirrors(
  ctx: DashCtx,
  sha256: string,
  input: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ mirrors: string[] }> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ActionError('Not a SHA-256 hash.');
  if (!Array.isArray(input)) throw new ActionError('Mirrors must be a list of links.');
  const seed = readSeed(ctx.seedJson);
  const track = seed.tracks.find((t) => t.sha256 === sha256);
  if (!track) throw new ActionError('That song is not in seed.json.');

  const mirrors: string[] = [];
  for (const raw of input) {
    const url = typeof raw === 'string' ? raw.trim() : '';
    if (!url) continue;
    // https only: the phone apps refuse plain http, and a listener's browser would block mixed content.
    if (!isHttpUrl(url) || !url.startsWith('https://'))
      throw new ActionError(`Not an https link: ${url.slice(0, 80)}`);
    if (url !== track.webSeedUrl && !mirrors.includes(url)) mirrors.push(url);
  }
  if (mirrors.length > MAX_MIRRORS) throw new ActionError(`At most ${MAX_MIRRORS} mirrors.`);

  for (const url of mirrors) {
    let res: Response;
    try {
      res = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new ActionError(`Could not reach ${url}`);
    }
    if (!res.ok) throw new ActionError(`${url} answered ${res.status}.`);
    const len = Number(res.headers.get('content-length'));
    if (track.sizeBytes && len > 0 && len !== track.sizeBytes)
      throw new ActionError(
        `${url} is ${len} bytes but the song is ${track.sizeBytes}: a mirror must be the identical file.`,
      );
  }

  if (mirrors.length) track.mirrors = mirrors;
  else delete track.mirrors;
  writeFileSync(ctx.seedJson, JSON.stringify(seed, null, 2) + '\n');
  await ctx.sign();
  return { mirrors };
}
