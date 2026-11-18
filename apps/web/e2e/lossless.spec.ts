import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CONVERT = join(__dirname, '..', '..', '..', '.e2e', 'convert');

/** Add one file on /publish and return what the browser stored for it (MIME type, SHA-256 and the first four bytes). */
const seen = new Set<string>();
async function addAndInspect(page: Page, file: string, title: string) {
  await page.locator('#publish-file').setInputFiles(join(CONVERT, file));
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Artist', { exact: true }).fill('Lossless Artist');
  await page
    .getByLabel('Link to the license text')
    .fill('https://creativecommons.org/publicdomain/zero/1.0/');
  await page.getByLabel(/Where it came from/).fill('https://example.org/source');
  await page.getByLabel(/I have the right to share/).check();
  await page.getByRole('button', { name: 'Add song' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added' })).toBeVisible({
    timeout: 150_000,
  });
  const rows = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('swarmplay');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = await new Promise<Array<{ type: string; bytes: ArrayBuffer }>>((res, rej) => {
      const r = db.transaction('publisher_files').objectStore('publisher_files').getAll();
      r.onsuccess = () => res(r.result as Array<{ type: string; bytes: ArrayBuffer }>);
      r.onerror = () => rej(r.error);
    });
    return Promise.all(
      all.map(async (row) => ({
        type: row.type,
        sha256: [...new Uint8Array(await crypto.subtle.digest('SHA-256', row.bytes))]
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        magic: new TextDecoder().decode(new Uint8Array(row.bytes, 0, 4)),
      })),
    );
  });
  // Rows come back sorted by key, not insertion order: the new song is the one not seen before.
  const fresh = rows.filter((r) => !seen.has(r.sha256));
  expect(fresh).toHaveLength(1);
  const [row] = fresh;
  if (!row) throw new Error('nothing stored');
  seen.add(row.sha256);
  return row;
}

test('lossless sources are never re-encoded to a lossy format', async ({ page }) => {
  test.setTimeout(240_000); // ALAC and WAV need the converter (~30 MB), downloaded on first use
  await page.goto('/publish');
  await page.getByRole('button', { name: 'Create a new key' }).click();
  await page.getByLabel('Channel name').fill('Lossless Test');

  // FLAC and MP3 are shared byte for byte: the stored file hashes to the same SHA-256 as the original.
  const sha = (f: string) =>
    createHash('sha256')
      .update(readFileSync(join(CONVERT, f)))
      .digest('hex');
  const flac = await addAndInspect(page, 'lossless.flac', 'Kept FLAC');
  expect(flac).toMatchObject({ type: 'audio/flac', sha256: sha('lossless.flac') });
  const mp3 = await addAndInspect(page, 'tone.mp3', 'Kept MP3');
  expect(mp3).toMatchObject({ type: 'audio/mpeg', sha256: sha('tone.mp3') });

  // ALAC (Chrome cannot play it) and WAV become FLAC.
  for (const [file, title] of [
    ['lossless-alac.m4a', 'ALAC to FLAC'],
    ['lossless.wav', 'WAV to FLAC'],
  ] as const) {
    const out = await addAndInspect(page, file, title);
    expect(out).toMatchObject({ type: 'audio/flac', magic: 'fLaC' });
  }
});
