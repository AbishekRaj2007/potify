import { expect, test } from '@playwright/test';
import { localTracks, nowPlaying, playTrack, startSeeder, waitForCached } from './helpers';

let stopSeeder: () => Promise<void>;
test.beforeAll(async () => {
  stopSeeder = await startSeeder();
});
test.afterAll(async () => {
  await stopSeeder();
});

test('library lists the catalog and search filters it', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  await expect(page.getByTestId('track-row')).toHaveCount(3);
  await page.goto('/search?q=tone%20two');
  await expect(page.getByTestId('track-row')).toHaveCount(1);
  await expect(page.getByTestId('track-row').filter({ hasText: 'E2E Tone Two' })).toBeVisible();
});

test('plays from the swarm with the seeder only, in under 3 s (AC: < 2 s on broadband)', async ({
  page,
}) => {
  await page.goto('/');
  await page.waitForTimeout(1500); // let services + service worker come up, as a returning visitor would
  const ms = await playTrack(page, 'E2E Tone One');
  console.log(`time to first audio: ${ms} ms`);
  expect(ms).toBeLessThan(3000);
  await expect(nowPlaying(page)).toContainText('from the swarm');
  await expect(page.locator('audio[data-active]')).toHaveJSProperty('paused', false);
});

test('queue: next/prev, shuffle and keyboard shortcuts work', async ({ page }) => {
  await page.goto('/');
  await playTrack(page, 'E2E Tone One');
  await expect(nowPlaying(page)).toContainText('E2E Tone One');
  await page.getByRole('button', { name: /^Next/ }).click();
  await expect(nowPlaying(page)).toContainText('E2E Tone Two');
  // Previous goes back only within the first 3 s of a song (later it restarts the song). A slow CI runner can be
  // past 3 s by the time the click lands, so pin the position: wait until Tone Two plays, pause it, rewind to 0.
  await page.waitForFunction(() => {
    const a = document.querySelector<HTMLAudioElement>('audio[data-active]');
    return !!a && !a.paused && a.currentTime > 0.3;
  });
  await page.keyboard.press(' ');
  await expect(page.locator('audio[data-active]')).toHaveJSProperty('paused', true);
  await page.locator('audio[data-active]').evaluate((a: HTMLAudioElement) => {
    a.currentTime = 0;
  });
  await page.getByRole('button', { name: /^Previous/ }).click(); // < 3 s in: goes to the previous track
  await expect(nowPlaying(page)).toContainText('E2E Tone One');
  await page.waitForFunction(() => {
    const a = document.querySelector<HTMLAudioElement>('audio[data-active]');
    return !!a && !a.paused && a.currentTime > 0.3;
  });
  await page.keyboard.press(' ');
  await expect(page.locator('audio[data-active]')).toHaveJSProperty('paused', true);
  await page.keyboard.press(' ');
  await expect(page.locator('audio[data-active]')).toHaveJSProperty('paused', false);
  await page.getByRole('button', { name: /^Shuffle/ }).click();
  await expect(page.getByRole('button', { name: /^Shuffle/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('playback survives navigation between pages (audio element lives in the root layout)', async ({
  page,
}) => {
  await page.goto('/');
  await playTrack(page, 'E2E Tone Three');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings/);
  await page.waitForTimeout(1500);
  await expect(page.locator('audio[data-active]')).toHaveJSProperty('paused', false);
  await expect(nowPlaying(page)).toContainText('E2E Tone Three');
});

test('a played song is cached, and a SAVED song plays with the network disabled (AC)', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await page.waitForTimeout(1500);
  // Save "E2E Tone Three" for offline: goes through CacheManager as a pinned track.
  const row = page.getByTestId('track-row').filter({ hasText: 'E2E Tone Three' });
  await row.getByRole('button', { name: /Save/ }).click();
  await expect(row.getByRole('button', { name: /Offline/ })).toBeVisible({ timeout: 30_000 });
  await waitForCached(page, 1);
  const pinned = (await localTracks(page)).filter((t) => t.pool === 'pinned' && t.complete);
  expect(pinned).toHaveLength(1);

  // Let the shell worker cache /library, then cut the network.
  await page.goto('/library');
  await page.waitForTimeout(2000);
  await context.setOffline(true);
  await page.goto('/library');
  await expect(page.getByText('E2E Tone Three')).toBeVisible();
  await page.getByRole('button', { name: 'Play E2E Tone Three' }).first().click();
  await page.waitForFunction(
    () => (document.querySelector<HTMLAudioElement>('audio[data-active]')?.currentTime ?? 0) > 0.5,
    null,
    { timeout: 20_000 },
  );
  await expect(nowPlaying(page)).toContainText('from your device');
  await context.setOffline(false);
});
