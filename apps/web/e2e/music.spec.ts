import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { nowPlaying, waitForReport } from './helpers';

const MUSIC = join(__dirname, '..', '..', '..', '.e2e', 'music');
const ADDRESS = '203.0.113.88';

async function onNetwork(browser: Browser, address: string) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((a) => localStorage.setItem('swarmplay.lobbyAddress', a), address);
  return ctx.newPage();
}

test('welcome: pick a music folder, songs appear with their tags, privately; the welcome only shows once', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Welcome. Add your music/ })).toBeVisible();
  await page.getByTestId('folder-input').setInputFiles(MUSIC);
  // Step 2 is an explicit choice, never a default.
  await expect(page.getByRole('heading', { name: 'Join the nearby lobby?' })).toBeVisible();
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByRole('heading', { name: 'Join the public swarm?' })).toBeVisible();
  await page.getByRole('button', { name: 'No thanks' }).click();
  await expect(page.getByRole('region', { name: 'Welcome' })).toHaveCount(0);

  // Navigate like a user does (a link): a compatibility-mode folder list lives in memory, so a hard reload would drop it.
  await page.getByRole('link', { name: 'My music' }).click();
  const songs = page.getByTestId('local-songs');
  await expect(songs.getByText('Alpha Song')).toBeVisible(); // title from the ID3 tag, not the file name
  await expect(songs.getByText('Beta Song')).toBeVisible(); // title from the MP4 tags
  await expect(songs.getByText('Band One · Album One').first()).toBeVisible();
  await expect(page.getByText('notes')).toHaveCount(0); // non-audio files are ignored

  // Plays straight from the file.
  await page.getByRole('button', { name: 'Play Alpha Song' }).click();
  await page.waitForFunction(
    () => (document.querySelector<HTMLAudioElement>('audio[data-active]')?.currentTime ?? 0) > 0.5,
    null,
    { timeout: 20_000 },
  );
  await expect(nowPlaying(page)).toContainText('from your device');

  // The welcome does not come back.
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Welcome' })).toHaveCount(0);
});

test('"Yes, join nearby" on the welcome card puts you in the lobby', async ({ browser }) => {
  const page = await onNetwork(browser, '203.0.113.89');
  await page.goto('/');
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Yes, join nearby' }).click();
  await page.getByRole('button', { name: 'No thanks' }).click();
  await expect(page.getByTestId('welcome-lobby')).toContainText('You joined the lobby', {
    timeout: 20_000,
  });
  // ...and it is remembered: after a reload the lobby is rejoined by itself.
  await page.goto('/nearby');
  await expect(page.getByTestId('lobby-status')).toContainText('Joined room', { timeout: 30_000 });
});

test('my folder is private until songs are deliberately shared with a license; then others in the lobby get them', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const alice = await onNetwork(browser, ADDRESS);
  await alice.goto('/');
  await alice.getByTestId('folder-input').setInputFiles(MUSIC);
  await alice.getByRole('button', { name: 'Not now' }).click();
  await alice.getByRole('button', { name: 'No thanks' }).click();
  await alice.getByRole('link', { name: 'My music' }).click();
  await alice.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(alice.getByText('You are in the nearby lobby')).toBeVisible({ timeout: 20_000 });

  // Bob is on the same network and in the lobby: he sees NOTHING of Alice's folder.
  const bob = await onNetwork(browser, ADDRESS);
  await bob.goto('/nearby');
  await bob.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(bob.getByTestId('lobby-status')).toContainText('Joined room');
  await bob.waitForTimeout(5000);
  await expect(bob.getByText('Alpha Song')).toHaveCount(0);
  await expect(bob.getByText('Beta Song')).toHaveCount(0);

  // Sharing needs a license, a source and a rights confirmation, once for the batch.
  await alice.getByRole('checkbox', { name: 'Select Alpha Song' }).check();
  // Music from elsewhere needs the page it came from (and nothing else to type: the license link is automatic).
  await alice.getByLabel('Free-licensed music from elsewhere').check();
  await alice.getByLabel('Where it came from').fill('https://example.org/album-one');
  await alice.getByRole('button', { name: 'Share on this network' }).click();
  await expect(alice.locator('p[role=alert]')).toContainText(/right to share/i); // refused without the confirmation
  await alice.getByLabel(/I have the right to share these files/).check();
  await alice.getByRole('button', { name: 'Share on this network' }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'Shared 1 song' })).toBeVisible({
    timeout: 90_000,
  });

  // Only the chosen song arrives, and Bob plays it from Alice's browser.
  await expect(bob.getByRole('button', { name: 'Play Alpha Song' })).toBeVisible({
    timeout: 40_000,
  });
  await expect(bob.getByText('Beta Song')).toHaveCount(0);
  await bob.getByRole('button', { name: 'Play Alpha Song' }).click();
  await bob.waitForFunction(
    () => (document.querySelector<HTMLAudioElement>('audio[data-active]')?.currentTime ?? 0) > 0.5,
    null,
    {
      timeout: 60_000,
    },
  );
  const report = await waitForReport(bob);
  expect(report.peers).toBeGreaterThan(0);
  expect(report.webseed).toBe(0);
});
