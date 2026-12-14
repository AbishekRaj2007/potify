import { expect, test } from '@playwright/test';
import { nowPlaying, playTrack, waitForCached, waitForReport } from './helpers';

/**
 * Phase 2 AC: "With 2 browsers: the second gets > 0 bytes from the first (visible in the debug panel)".
 * No seeder runs here, and browser B has the HTTP web seed BLOCKED, so the only way B can get the
 * song is from browser A over WebRTC.
 */
test('browser B downloads a song from browser A (no seeder, web seed blocked for B)', async ({
  browser,
}) => {
  const a = await (await browser.newContext()).newPage();
  await a.goto('/');
  await a.waitForTimeout(1500);
  await playTrack(a, 'E2E Tone Two'); // A gets it from the web seed (the only source), then caches + re-seeds it
  await waitForCached(a, 1);
  // Give A a moment to start seeding from its cache.
  await a.waitForTimeout(3000);

  const ctxB = await browser.newContext();
  const b = await ctxB.newPage();
  await b.route('**/audio/**', (route) => route.abort());
  await b.goto('/');
  await b.waitForTimeout(1500);
  const ms = await playTrack(b, 'E2E Tone Two');
  console.log(`B started in ${ms} ms, served by A`);
  await expect(nowPlaying(b)).toContainText('from the swarm');

  // The telemetry for B's download: every byte came from a peer (A), none from the web seed.
  const report = await waitForReport(b);
  console.log('B report:', report);
  expect(report.peers).toBeGreaterThan(0);
  expect(report.webseed).toBe(0);
  expect(report.cached).toBe('cached');
  // The connection to A was measured, so the Stats page can say how those bytes arrived.
  expect(report.paths).toMatch(/^(lan|direct|relay):\d+/);
});
