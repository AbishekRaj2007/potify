import { expect, test } from '@playwright/test';
import { nowPlaying, playTrack, waitForCached, waitForReport } from './helpers';

/**
 * The torrent-free path: B cannot reach any torrent tracker (as behind a firewall that blocks them) and has the web
 * seed blocked, so the only way to get the song is from A, who is introduced through Nostr relays (needs internet
 * access to a public relay) and then connected over WebRTC.
 */
test('browser B gets a song from A with torrent trackers blocked (Nostr relays + WebRTC)', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const a = await (await browser.newContext()).newPage();
  await a.goto('/');
  await a.waitForTimeout(1500);
  await playTrack(a, 'E2E Tone Three'); // from the web seed; A then caches it and offers it over WebRTC
  await waitForCached(a, 1);
  await a.waitForTimeout(8000); // time for A to join the song's room on the relays

  const ctxB = await browser.newContext();
  // Pretend this network blocks torrent trackers: every ws://localhost:8000 connection fails.
  await ctxB.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = new Proxy(Native, {
      construct(target, args: [string, ...unknown[]]) {
        if (String(args[0]).includes(':8000')) throw new Error('blocked by firewall');
        return Reflect.construct(target, args);
      },
    });
  });
  const b = await ctxB.newPage();
  await b.route('**/audio/**', (route) => route.abort());
  await b.goto('/');
  await b.waitForTimeout(2500);
  await playTrack(b, 'E2E Tone Three');
  await expect(nowPlaying(b)).toContainText('from a nearby peer', { timeout: 60_000 });
  const report = await waitForReport(b);
  expect(report.transport).toBe('rtc');
  expect(report.peers).toBeGreaterThan(0);
  expect(report.webseed).toBe(0);
  expect(report.cached).toBe('cached');
});
