/**
 * Work out a song's license from its source page, so the publisher only has to paste the link.
 * Detection is deliberately strict: only the license set the catalog allows (rule 1), and only when the page is
 * unambiguous. Anything else returns null and the dashboard asks the publisher to pick it.
 * The page is untrusted input and the fetch is made from the publisher's machine, so it is limited to public
 * https hosts (no loopback / private addresses, also after redirects), 10 s, 1 MB.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { AllowedLicense } from '@swarmplay/core';

const CC: Record<string, AllowedLicense> = {
  'licenses/by/4.0': 'CC-BY-4.0',
  'licenses/by-sa/4.0': 'CC-BY-SA-4.0',
  'licenses/by-nc/4.0': 'CC-BY-NC-4.0',
  'licenses/by-nc-sa/4.0': 'CC-BY-NC-SA-4.0',
  'publicdomain/zero/1.0': 'CC0',
  'publicdomain/mark/1.0': 'public-domain',
};

const mapCcUrl = (u: string): AllowedLicense | null => {
  const m =
    /^https?:\/\/(?:www\.)?creativecommons\.org\/((?:licenses|publicdomain)\/[a-z-]+\/[0-9.]+)\/?/i.exec(
      u,
    );
  return (m?.[1] && CC[m[1].toLowerCase()]) || null;
};

/** Prefer links marked rel="license"; otherwise accept the page only if it names exactly one supported license. */
export function detectLicense(html: string): AllowedLicense | null {
  for (const tag of html.match(/<(?:a|link)\b[^>]*>/gi) ?? []) {
    if (!/\brel\s*=\s*["']?[^"'>]*\blicense\b/i.test(tag)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const hit = href ? mapCcUrl(href) : null;
    if (hit) return hit;
  }
  const found = new Set<AllowedLicense>();
  for (const u of html.match(
    /https?:\/\/(?:www\.)?creativecommons\.org\/(?:licenses|publicdomain)\/[a-z-]+\/[0-9.]+/gi,
  ) ?? []) {
    const hit = mapCcUrl(u);
    if (hit) found.add(hit);
  }
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a = 0, b = 0] = v4.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const l = ip.toLowerCase();
  return (
    l === '::1' ||
    l === '::' ||
    l.startsWith('fc') ||
    l.startsWith('fd') ||
    l.startsWith('fe8') ||
    l.startsWith('fe9') ||
    l.startsWith('fea') ||
    l.startsWith('feb')
  );
}

type Lookup = (host: string) => Promise<{ address: string }[]>;

async function assertPublicHttps(raw: string, resolve: Lookup): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== 'https:') throw new Error('The source link must be https.');
  if (
    u.hostname === 'localhost' ||
    u.hostname.endsWith('.local') ||
    u.hostname.endsWith('.internal')
  )
    throw new Error('That address is not a public website.');
  const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await resolve(u.hostname);
  if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address)))
    throw new Error('That address is not a public website.');
  return u;
}

export async function licenseFromSource(
  sourceUrl: string,
  fetchFn: typeof fetch = fetch,
  resolve: Lookup = (h) => lookup(h, { all: true }),
): Promise<{ license: AllowedLicense | null; note?: string }> {
  let url = await assertPublicHttps(sourceUrl, resolve);
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetchFn(url, {
      redirect: 'manual',
      headers: { accept: 'text/html', 'user-agent': 'swarmplay-dashboard' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = await assertPublicHttps(new URL(res.headers.get('location') ?? '', url).href, resolve);
      continue;
    }
    if (!res.ok) return { license: null, note: `The page answered HTTP ${res.status}.` };
    const reader = res.body?.getReader();
    let html = '';
    let size = 0;
    const dec = new TextDecoder();
    while (reader && size < 1_000_000) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      html += dec.decode(value, { stream: true });
    }
    void reader?.cancel();
    return { license: detectLicense(html) };
  }
  return { license: null, note: 'Too many redirects.' };
}
