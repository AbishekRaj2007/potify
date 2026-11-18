import { describe, expect, it } from 'vitest';
import { detectLicense, isPrivateAddress, licenseFromSource } from '../src/dashboard/source';

const page = (body: string) => `<html><head></head><body>${body}</body></html>`;

describe('detectLicense', () => {
  it('reads a rel="license" link', () => {
    expect(
      detectLicense(
        page('<a rel="license" href="https://creativecommons.org/licenses/by/4.0/">CC</a>'),
      ),
    ).toBe('CC-BY-4.0');
    expect(
      detectLicense(
        page('<link rel="license" href="http://creativecommons.org/publicdomain/zero/1.0/">'),
      ),
    ).toBe('CC0');
  });
  it('maps each supported license', () => {
    const cases: Record<string, string> = {
      'licenses/by-sa/4.0': 'CC-BY-SA-4.0',
      'licenses/by-nc/4.0': 'CC-BY-NC-4.0',
      'licenses/by-nc-sa/4.0': 'CC-BY-NC-SA-4.0',
      'publicdomain/mark/1.0': 'public-domain',
    };
    for (const [path, want] of Object.entries(cases))
      expect(detectLicense(page(`<a href="https://creativecommons.org/${path}/">x</a>`))).toBe(
        want,
      );
  });
  it('uses a lone link without rel, but refuses an ambiguous page', () => {
    expect(
      detectLicense(page('<a href="https://creativecommons.org/licenses/by/4.0/">x</a>')),
    ).toBe('CC-BY-4.0');
    expect(
      detectLicense(
        page(
          '<a href="https://creativecommons.org/licenses/by/4.0/">a</a><a href="https://creativecommons.org/licenses/by-nc/4.0/">b</a>',
        ),
      ),
    ).toBeNull();
  });
  it('rejects unsupported versions/licenses and pages with none', () => {
    expect(
      detectLicense(
        page('<a rel="license" href="https://creativecommons.org/licenses/by/3.0/">x</a>'),
      ),
    ).toBeNull();
    expect(
      detectLicense(
        page('<a rel="license" href="https://creativecommons.org/licenses/by-nd/4.0/">x</a>'),
      ),
    ).toBeNull();
    expect(detectLicense(page('All rights reserved'))).toBeNull();
  });
});

describe('licenseFromSource', () => {
  const pub = async () => [{ address: '93.184.216.34' }];
  const html = (s: string) => new Response(s, { status: 200 });

  it('fetches a public https page and reads its license', async () => {
    const f = (async () =>
      html(
        '<a rel="license" href="https://creativecommons.org/licenses/by-sa/4.0/">x</a>',
      )) as unknown as typeof fetch;
    expect(await licenseFromSource('https://example.org/track', f, pub)).toEqual({
      license: 'CC-BY-SA-4.0',
    });
  });
  it('refuses http, localhost and private addresses (also after a redirect)', async () => {
    const never = (async () => html('')) as unknown as typeof fetch;
    await expect(licenseFromSource('http://example.org/', never, pub)).rejects.toThrow(/https/);
    await expect(licenseFromSource('https://localhost/', never, pub)).rejects.toThrow(/public/);
    await expect(licenseFromSource('https://127.0.0.1/', never, pub)).rejects.toThrow(/public/);
    await expect(
      licenseFromSource('https://example.org/', never, async () => [{ address: '10.0.0.5' }]),
    ).rejects.toThrow(/public/);
    const redirect = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://192.168.1.1/admin' },
      })) as unknown as typeof fetch;
    await expect(licenseFromSource('https://example.org/', redirect, pub)).rejects.toThrow(
      /public/,
    );
  });
  it('reports a non-200 answer without a license', async () => {
    const f = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch;
    expect(await licenseFromSource('https://example.org/x', f, pub)).toMatchObject({
      license: null,
    });
  });
  it('classifies private ranges', () => {
    for (const ip of [
      '10.1.2.3',
      '127.0.0.1',
      '169.254.1.1',
      '172.20.0.1',
      '192.168.0.9',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ])
      expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111'])
      expect(isPrivateAddress(ip)).toBe(false);
  });
});
