import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';

const ROOT = join(__dirname, '..', '..', '..', '.e2e');
const MUSIC = join(ROOT, 'music', 'Album One');
const ART_MP3 = join(ROOT, 'convert', 'art.mp3');

async function onNetwork(browser: Browser, address: string) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((a) => localStorage.setItem('swarmplay.lobbyAddress', a), address);
  return ctx.newPage();
}

test('a song in your own folder shows the cover found inside its file; the others keep the gradient', async ({
  page,
}) => {
  await page.goto('/music');
  await page.getByTestId('folder-input').setInputFiles(MUSIC);
  const gamma = page.getByRole('listitem').filter({ hasText: 'Gamma Song' });
  await expect(gamma.locator('img')).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole('listitem').filter({ hasText: 'Alpha Song' }).locator('img'),
  ).toHaveCount(0);
  // The songs without a picture are explained, not silent.
  await expect(page.getByTestId('cover-report')).toContainText(/found/);
  await expect(page.getByTestId('cover-report')).toContainText(/no picture inside/);
});

test('a converted MP3 keeps its cover through sharing: the person who downloads it sees the picture', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await onNetwork(browser, '203.0.113.151');
  await alice.goto('/nearby');
  await alice.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(alice.getByTestId('lobby-status')).toContainText('Joined room');
  await alice.locator('#nearby-file').setInputFiles(ART_MP3);
  await alice.getByLabel(/I have the right to share/).check();
  await alice.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(alice.getByText('You are sharing (1)')).toBeVisible({ timeout: 120_000 });

  const bob = await onNetwork(browser, '203.0.113.151');
  await bob.goto('/nearby');
  await bob.getByRole('button', { name: 'Join the lobby' }).click();
  const play = bob.getByRole('button', { name: 'Play Art Tone' });
  await expect(play).toBeVisible({ timeout: 40_000 });
  // Before the download Bob only has the gradient...
  const row = bob.getByRole('listitem').filter({ hasText: 'Art Tone' }).first();
  await expect(row.locator('img')).toHaveCount(0);
  // ...and after the song has arrived and been verified, the picture that rode inside the file appears.
  await expect(async () => {
    await play.click({ timeout: 3000 });
    await expect(row.locator('img')).toBeVisible({ timeout: 8000 });
  }).toPass({ timeout: 90_000 });
});
