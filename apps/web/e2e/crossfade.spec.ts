import { expect, test } from '@playwright/test';
import { nowPlaying, playTrack, startSeeder } from './helpers';

let stopSeeder: () => Promise<void>;
test.beforeAll(async () => {
  stopSeeder = await startSeeder();
});
test.afterAll(async () => {
  await stopSeeder();
});

test('crossfade: the next song starts under the last seconds of this one, then takes over', async ({
  page,
}) => {
  await page.goto('/settings');
  const slider = page.getByRole('slider', { name: /Crossfade between songs/ });
  await slider.fill('4');
  await expect(page.getByText(/Crossfade between songs:\s*4 s/)).toBeVisible();

  await page.goto('/');
  await playTrack(page, 'E2E Tone One');
  // Watch for a moment where BOTH elements play, each partly faded: that is the crossfade.
  await page.evaluate(() => {
    const w = window as unknown as { overlap: { seen: boolean; out: number; in: number } };
    w.overlap = { seen: false, out: 1, in: 0 };
    const timer = setInterval(() => {
      const [a, b] = [...document.querySelectorAll('audio')];
      if (!a || !b || a.paused || b.paused) return;
      const active = a.hasAttribute('data-active') ? a : b;
      const fading = active === a ? b : a;
      // Mid-fade: both audible, neither at full level (the listener's volume is 0.9).
      const mid = (v: number) => v > 0.05 && v < 0.85;
      if (mid(fading.volume) && mid(active.volume)) {
        w.overlap = { seen: true, out: fading.volume, in: active.volume };
        clearInterval(timer);
      }
    }, 50);
  });
  await page.locator('audio[data-active]').evaluate((a: HTMLAudioElement) => {
    a.currentTime = a.duration - 7;
  });
  await page.waitForFunction(
    () => (window as unknown as { overlap: { seen: boolean } }).overlap.seen,
    null,
    { timeout: 20_000 },
  );
  const o = await page.evaluate(
    () => (window as unknown as { overlap: { out: number; in: number } }).overlap,
  );
  console.log(`mid-fade levels: out ${o.out.toFixed(2)}, in ${o.in.toFixed(2)}`);

  await expect(nowPlaying(page)).not.toContainText('E2E Tone One');
  // When the fade is over, only one element is left playing.
  await page.waitForFunction(
    () => [...document.querySelectorAll('audio')].filter((a) => !a.paused).length === 1,
    null,
    { timeout: 20_000 },
  );
});
