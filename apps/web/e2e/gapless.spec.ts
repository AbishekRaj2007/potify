import { expect, test } from '@playwright/test';
import { nowPlaying, playTrack, startSeeder } from './helpers';

let stopSeeder: () => Promise<void>;
test.beforeAll(async () => {
  stopSeeder = await startSeeder();
});
test.afterAll(async () => {
  await stopSeeder();
});

type GapLog = Array<{ ev: string; el: number; at: number }>;

test('gapless: the next song loads early on the second element and starts the moment this one ends', async ({
  page,
}) => {
  await page.goto('/');
  await playTrack(page, 'E2E Tone One');
  // Note when each <audio> element ends or starts playing.
  await page.evaluate(() => {
    const log: GapLog = [];
    (window as unknown as { gapLog: GapLog }).gapLog = log;
    document.querySelectorAll('audio').forEach((a, el) => {
      for (const ev of ['ended', 'playing'])
        a.addEventListener(ev, () => log.push({ ev, el, at: performance.now() }));
    });
  });
  const firstEl = await page
    .locator('audio[data-active]')
    .evaluate((a) => [...document.querySelectorAll('audio')].indexOf(a as HTMLAudioElement));

  // In the last 15 s the next song is loaded on the other element, paused at the start.
  await page.locator('audio[data-active]').evaluate((a: HTMLAudioElement) => {
    a.currentTime = a.duration - 6;
  });
  await page.waitForFunction(
    () => {
      const idle = document.querySelector<HTMLAudioElement>('audio:not([data-active])');
      return !!idle?.getAttribute('src') && idle.paused && idle.readyState >= 3;
    },
    null,
    { timeout: 20_000 },
  );

  // Let the song end by itself: the other element takes over.
  await page.waitForFunction(
    (el) => {
      const log = (window as unknown as { gapLog: GapLog }).gapLog;
      const end = log.find((e) => e.ev === 'ended' && e.el === el);
      return !!end && log.some((e) => e.ev === 'playing' && e.el !== el && e.at >= end.at);
    },
    firstEl,
    { timeout: 20_000 },
  );
  const gapMs = await page.evaluate((el) => {
    const log = (window as unknown as { gapLog: GapLog }).gapLog;
    const end = log.find((e) => e.ev === 'ended' && e.el === el);
    const start = log.find((e) => e.ev === 'playing' && e.el !== el && end && e.at >= end.at);
    return end && start ? start.at - end.at : Infinity;
  }, firstEl);
  console.log(`gap between songs: ${gapMs.toFixed(0)} ms`);
  expect(gapMs).toBeLessThan(200);
  await expect(nowPlaying(page)).not.toContainText('E2E Tone One');
  const nowEl = await page
    .locator('audio[data-active]')
    .evaluate((a) => [...document.querySelectorAll('audio')].indexOf(a as HTMLAudioElement));
  expect(nowEl).not.toBe(firstEl);
});
