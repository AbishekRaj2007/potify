import { expect, test } from '@playwright/test';

test('the built-in channel is verified on this device and lists its songs', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByText(/Verified/)).toBeVisible();
  await expect(page.getByText('3 songs from 1 channel')).toBeVisible();
});

test('a channel is only trusted through its pinned key: a wrong key is rejected', async ({
  page,
}) => {
  await page.goto('/settings');
  await page
    .getByLabel('Channel address (https)')
    .fill('http://localhost:3100/catalog/default.json');
  await page.getByLabel('Channel public key').fill('A'.repeat(43));
  await page.getByRole('button', { name: 'Subscribe' }).click();
  await expect(page.locator('p[role=alert]')).toContainText(/different key|signature/i);
  await expect(page.getByText('3 songs from 1 channel')).toBeVisible(); // nothing was added
});

test('a malformed key is refused before any network request', async ({ page }) => {
  await page.goto('/settings');
  await page
    .getByLabel('Channel address (https)')
    .fill('http://localhost:3100/catalog/default.json');
  await page.getByLabel('Channel public key').fill('not-a-key');
  await page.getByRole('button', { name: 'Subscribe' }).click();
  await expect(page.locator('p[role=alert]')).toContainText(/valid channel key/i);
});

test('tampered catalog data in IndexedDB is not trusted (it is re-verified on load)', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Play / })).toHaveCount(3);
  // Edit the saved manifest: add a fake song without a valid signature.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('swarmplay');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('channels', 'readwrite');
          const store = tx.objectStore('channels');
          const all = store.getAll();
          all.onsuccess = () => {
            for (const rec of all.result as Array<{
              publicKey: string;
              signed: { manifest: { tracks: unknown[] } };
            }>) {
              rec.signed.manifest.tracks.push({ title: 'Injected', artist: 'x' });
              store.put(rec, rec.publicKey);
            }
          };
          tx.oncomplete = () => resolve();
        };
      }),
  );
  // Offline reload so the tampered copy is the only source: the signature check must fail and show nothing.
  await page.context().setOffline(true);
  await page.reload().catch(() => undefined);
  await expect(page.getByText('Injected')).toHaveCount(0);
  await page.context().setOffline(false);
});
