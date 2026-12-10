import { expect, test, type Page } from '@playwright/test';
import { nowPlaying, playTrack, startSeeder } from './helpers';

let stopSeeder: () => Promise<void>;
test.beforeAll(async () => {
  stopSeeder = await startSeeder();
});
test.afterAll(async () => {
  await stopSeeder();
});

const sleepButton = (page: Page) => nowPlaying(page).getByRole('button', { name: /^Sleep timer/ });
const audioEl = (page: Page) => page.locator('audio[data-active]');

test('"End of this song" stops instead of advancing to the next song', async ({ page }) => {
  await page.goto('/');
  await playTrack(page, 'E2E Tone One');
  await sleepButton(page).click();
  await page.getByRole('menuitemradio', { name: 'End of this song' }).click();
  await expect(sleepButton(page)).toHaveAccessibleName('Sleep timer: end of this song');

  // Jump close to the end (the tones are 20 s long) and let it finish by itself.
  await page.evaluate(() => {
    const a = document.querySelector<HTMLAudioElement>('audio[data-active]');
    if (a) a.currentTime = a.duration - 1;
  });
  await expect(page.getByText('Sleep timer: stopped at the end of the song.')).toBeVisible();
  await expect(audioEl(page)).toHaveJSProperty('paused', true);
  await expect(nowPlaying(page)).toContainText('E2E Tone One'); // did not move on to Tone Two
  await expect(sleepButton(page)).toHaveAccessibleName('Sleep timer'); // one-shot: now off
});

test('a timed sleep timer counts down, pauses playback and restores the volume', async ({
  page,
}) => {
  // A fake clock that keeps flowing normally, so we can jump 15 minutes ahead on demand.
  await page.clock.install();
  await page.goto('/');
  await playTrack(page, 'E2E Tone Two');
  const volumeBefore = await page
    .locator('audio[data-active]')
    .evaluate((a: HTMLAudioElement) => a.volume);

  await sleepButton(page).click();
  await page.getByRole('menuitemradio', { name: '15 minutes' }).click();
  await expect(sleepButton(page)).toHaveAccessibleName(/^Sleep timer: 1[45]:\d\d left$/);

  // Turn repeat to "one" so the 20 s tone keeps playing across the jump.
  const repeat = page.getByRole('button', { name: /^Repeat/ });
  while (!/Repeat: one/.test((await repeat.getAttribute('aria-label')) ?? '')) await repeat.click();

  await page.clock.fastForward('15:01');
  await expect(page.getByText('Sleep timer: playback paused.')).toBeVisible();
  await expect(audioEl(page)).toHaveJSProperty('paused', true);
  await expect(sleepButton(page)).toHaveAccessibleName('Sleep timer');
  await expect(page.locator('audio[data-active]')).toHaveJSProperty('volume', volumeBefore);
});

test('turning the timer off cancels it', async ({ page }) => {
  await page.goto('/');
  await playTrack(page, 'E2E Tone Three');
  await sleepButton(page).click();
  await page.getByRole('menuitemradio', { name: '30 minutes' }).click();
  await expect(sleepButton(page)).toHaveAccessibleName(/left$/);
  await sleepButton(page).click();
  await expect(page.getByRole('menuitemradio', { name: '30 minutes' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('menuitemradio', { name: 'Off' }).click();
  await expect(sleepButton(page)).toHaveAccessibleName('Sleep timer');
  await expect(audioEl(page)).toHaveJSProperty('paused', false);
});
