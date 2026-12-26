import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Download } from '@playwright/test';

const FIXTURE = join(__dirname, '..', '..', '..', '.e2e', 'audio', 'e2e-tone-1.m4a');

test('publish in the app, then a fresh browser subscribes to the exported catalog', async ({
  browser,
}) => {
  // ---- publisher ----
  const pub = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await pub.goto('/publish');
  await pub.getByRole('button', { name: 'Create a new key' }).click();
  const publicKey = (await pub.getByTestId('public-key').innerText()).trim();
  expect(publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);

  await pub.getByLabel('Channel name').fill('Test Publisher');
  await pub.getByLabel('Where people report a song').fill('https://example.org/issues');

  // A song without the rights attestation must be refused.
  await pub.locator('#publish-file').setInputFiles(FIXTURE);
  await pub.getByLabel('Title', { exact: true }).fill('Published Tone');
  await pub.getByLabel('Artist', { exact: true }).fill('Pub Artist');
  await pub
    .getByLabel('Link to the license text')
    .fill('https://creativecommons.org/publicdomain/zero/1.0/');
  await pub.getByLabel(/Where it came from/).fill('https://example.org/source');
  await pub.getByRole('button', { name: 'Add song' }).click();
  await expect(pub.locator('p[role=alert]')).toContainText(/right to share/i);

  await pub.getByLabel(/I have the right to share/).check();
  await pub.getByRole('button', { name: 'Add song' }).click();
  await expect(pub.getByRole('status').filter({ hasText: 'Added' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(pub.getByText('Your songs (1)')).toBeVisible();
  // The browser measured its loudness while adding it (for "Even out volume" on listeners' devices).
  await expect(pub.getByText(/-\d+(\.\d)? LUFS/)).toBeVisible();

  // Export (download mode works in every browser): default.json, channel.json, torrent, audio.
  const downloads: Download[] = [];
  pub.on('download', (d) => downloads.push(d));
  await pub.getByRole('button', { name: 'Download the files' }).click();
  await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(4);
  const names = downloads.map((d) => d.suggestedFilename());
  expect(names).toEqual(expect.arrayContaining(['catalog--default.json', 'catalog--channel.json']));
  expect(names.some((n) => n.startsWith('audio--') && n.endsWith('.m4a'))).toBe(true);
  expect(names.some((n) => n.startsWith('torrents--') && n.endsWith('.m4a.torrent'))).toBe(true);
  const manifestPath = await downloads[names.indexOf('catalog--default.json')]?.path();
  const manifestText = readFileSync(manifestPath as string, 'utf8');
  expect(JSON.parse(manifestText).signature).toBeTruthy();

  // ---- a different listener, fresh browser: subscribes by address + public key ----
  // serviceWorkers: 'block' so Playwright's request mock (not the app's worker) answers the catalog fetch.
  const listener = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await listener.route('http://localhost:3100/published-test.json', (route) =>
    route.fulfill({ contentType: 'application/json', body: manifestText }),
  );
  await listener.goto('/settings');
  await listener
    .getByLabel('Channel address (https)')
    .fill('http://localhost:3100/published-test.json');
  await listener.getByLabel('Channel public key').fill(publicKey);
  await listener.getByRole('button', { name: 'Subscribe' }).click();
  await expect(listener.getByRole('status').filter({ hasText: 'Subscribed' })).toBeVisible();
  await listener.goto('/');
  await expect(
    listener.getByTestId('track-row').filter({ hasText: 'Published Tone' }),
  ).toBeVisible();

  // ...and the same file is rejected under any other key.
  const stranger = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await stranger.route('http://localhost:3100/published-test.json', (route) =>
    route.fulfill({ contentType: 'application/json', body: manifestText }),
  );
  await stranger.goto('/settings');
  await stranger
    .getByLabel('Channel address (https)')
    .fill('http://localhost:3100/published-test.json');
  await stranger.getByLabel('Channel public key').fill('B'.repeat(43));
  await stranger.getByRole('button', { name: 'Subscribe' }).click();
  await expect(stranger.locator('p[role=alert]')).toContainText(/different key|signature/i);
});

test('a file that is not audio is refused with an actionable message', async ({ page }) => {
  await page.goto('/publish');
  await page.getByRole('button', { name: 'Create a new key' }).click();
  await page.locator('#publish-file').setInputFiles({
    name: 'song.m4a',
    mimeType: 'audio/mp4',
    buffer: Buffer.from('this is not audio at all, just text'.repeat(5)),
  });
  await page.getByLabel('Title', { exact: true }).fill('Fake');
  await page.getByLabel('Artist', { exact: true }).fill('x');
  await page.getByLabel('Link to the license text').fill('https://example.org/l');
  await page.getByLabel(/Where it came from/).fill('https://example.org/s');
  await page.getByLabel(/I have the right to share/).check();
  await page.getByRole('button', { name: 'Add song' }).click();
  await expect(page.locator('p[role=alert]')).toContainText(/does not look like an audio file/);
});

test('an MP3 is added as it is (no re-encoding)', async ({ page }) => {
  test.setTimeout(180_000); // the converter (~30 MB) is downloaded on first use
  await page.goto('/publish');
  await page.getByRole('button', { name: 'Create a new key' }).click();
  await page.getByLabel('Channel name').fill('MP3 Test');
  await page
    .locator('#publish-file')
    .setInputFiles(join(__dirname, '..', '..', '..', '.e2e', 'convert', 'tone.mp3'));
  await page.getByLabel('Title', { exact: true }).fill('Converted Tone');
  await page.getByLabel('Artist', { exact: true }).fill('MP3 Artist');
  await page
    .getByLabel('Link to the license text')
    .fill('https://creativecommons.org/publicdomain/zero/1.0/');
  await page.getByLabel(/Where it came from/).fill('https://example.org/source');
  await page.getByLabel(/I have the right to share/).check();
  await page.getByRole('button', { name: 'Add song' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added' })).toBeVisible({
    timeout: 150_000,
  });
  await expect(page.getByText('Your songs (1)')).toBeVisible();
  await expect(page.getByText(/Converted Tone/).first()).toBeVisible();
});

test('Publish to GitHub commits the catalog, torrent and audio in one commit (no terminal)', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const blobs: string[] = [];
  let treeBody: { tree: Array<{ path: string }> } | null = null;
  let commitBody: { parents: string[] } | null = null;
  let refBody: { force: boolean } | null = null;

  // A fake GitHub: the page's real code talks to it exactly as it would to api.github.com.
  await ctx.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/repos/me/site', '');
    const ok = (o: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
    if (req.method() === 'GET' && path === '') return ok({ permissions: { push: true } });
    if (path === '/git/ref/heads/main') return ok({ object: { sha: 'HEAD1' } });
    if (path === '/git/commits/HEAD1') return ok({ tree: { sha: 'TREE0' } });
    if (path === '/git/blobs') {
      blobs.push((req.postDataJSON() as { content: string }).content);
      return ok({ sha: `blob${blobs.length}` });
    }
    if (path === '/git/trees') {
      treeBody = req.postDataJSON();
      return ok({ sha: 'TREE1' });
    }
    if (path === '/git/commits') {
      commitBody = req.postDataJSON();
      return ok({ sha: 'COMMIT1', html_url: 'https://github.com/me/site/commit/COMMIT1' });
    }
    if (path === '/git/refs/heads/main') {
      refBody = req.postDataJSON();
      return ok({});
    }
    return route.fulfill({ status: 500, body: `unexpected ${req.method()} ${path}` });
  });

  await page.goto('/publish');
  await page.getByRole('button', { name: 'Create a new key' }).click();
  await page.getByLabel('Channel name').fill('GH Test');
  await page.locator('#publish-file').setInputFiles(FIXTURE);
  await page.getByLabel('Title', { exact: true }).fill('Gh Tone');
  await page.getByLabel('Artist', { exact: true }).fill('Gh Artist');
  await page
    .getByLabel('Link to the license text')
    .fill('https://creativecommons.org/publicdomain/zero/1.0/');
  await page.getByLabel(/Where it came from/).fill('https://example.org/source');
  await page.getByLabel(/I have the right to share/).check();
  await page.getByRole('button', { name: 'Add song' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added' })).toBeVisible({
    timeout: 30_000,
  });

  // The button stays disabled until a repo and token are given.
  await expect(page.getByRole('button', { name: 'Publish to GitHub' })).toBeDisabled();
  await page.getByLabel('Repository', { exact: true }).fill('me/site');
  await page.getByLabel('GitHub access token').fill('github_pat_test');
  await page.getByRole('button', { name: 'Publish to GitHub' }).click();
  await expect(page.getByRole('link', { name: 'View the commit on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/me/site/commit/COMMIT1',
  );

  // One commit, on top of the branch head, never forced, with every file under apps/web/public.
  const paths =
    (treeBody as { tree: Array<{ path: string }> } | null)?.tree.map((t) => t.path) ?? [];
  expect(paths).toContain('apps/web/public/catalog/default.json');
  expect(paths).toContain('apps/web/public/catalog/channel.json');
  expect(paths.some((p) => /^apps\/web\/public\/audio\/[0-9a-f]{64}\.m4a$/.test(p))).toBe(true);
  expect(
    paths.some((p) => /^apps\/web\/public\/torrents\/[0-9a-f]{64}\.m4a\.torrent$/.test(p)),
  ).toBe(true);
  expect((commitBody as { parents: string[] } | null)?.parents).toEqual(['HEAD1']);
  expect((refBody as { force: boolean } | null)?.force).toBe(false);

  // The uploaded catalog is the signed manifest containing the song.
  const manifest = JSON.parse(
    Buffer.from(
      blobs[paths.indexOf('apps/web/public/catalog/default.json')] ?? '',
      'base64',
    ).toString('utf8'),
  );
  expect(manifest.signature).toBeTruthy();
  expect(manifest.manifest.tracks[0]).toMatchObject({ title: 'Gh Tone', license: 'CC-BY-4.0' });

  // The token is NOT stored unless "Remember" was ticked.
  const stored = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open('swarmplay');
        open.onsuccess = () => {
          const req = open.result.transaction('publisher').objectStore('publisher').get('github');
          req.onsuccess = () => resolve(JSON.stringify(req.result ?? {}));
        };
      }),
  );
  expect(stored).not.toContain('github_pat_test');
});
