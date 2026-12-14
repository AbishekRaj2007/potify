import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { nowPlaying, waitForReport } from './helpers';

const NEARBY = join(__dirname, '..', '..', '..', '.e2e', 'convert', 'nearby.m4a');

/** A browser that believes it is on the network with this public address (the lobby's room comes from it). */
async function onNetwork(browser: Browser, address: string) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((a) => localStorage.setItem('swarmplay.lobbyAddress', a), address);
  return ctx.newPage();
}

test('two devices on one network share a song through the lobby; another network sees nothing', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const alice = await onNetwork(browser, '203.0.113.50');
  await alice.goto('/nearby');
  await alice.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(alice.getByTestId('lobby-status')).toContainText('Joined room');

  // First share: one question (license + rights), asked once. Everything else comes from the file's tags.
  await alice.locator('#nearby-file').setInputFiles(NEARBY);
  await alice.getByLabel(/I have the right to share/).check();
  await alice.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'Sharing' })).toBeVisible({
    timeout: 40_000,
  });
  await expect(alice.getByText('You are sharing (1)')).toBeVisible();
  await expect(alice.getByText('Nearby Tone · Alice Band')).toBeVisible(); // title and artist were read from the file

  // Next time there is no question at all: picking files starts sharing straight away (this one is a duplicate).
  // Wait until the first share has fully finished: the picker is disabled meanwhile, and files put into it then
  // (only a test can) are dropped. The "Sharing" status above also matches the in-progress message.
  await expect(alice.locator('#nearby-file')).toBeEnabled();
  await alice.locator('#nearby-file').setInputFiles(NEARBY);
  await expect(alice.locator('p[role=alert]')).toContainText(/already in your catalog/i);
  await expect(alice.getByLabel(/I have the right to share/)).toHaveCount(0);

  // Bob, on the same network, joins and the song shows up with no hosting and no link.
  const bob = await onNetwork(browser, '203.0.113.50');
  await bob.goto('/nearby');
  await bob.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(bob.getByRole('button', { name: 'Play Nearby Tone' })).toBeVisible({
    timeout: 40_000,
  });

  // Playing it fetches the audio from Alice's browser (there is no web seed at all).
  await bob.getByRole('button', { name: 'Play Nearby Tone' }).click();
  await bob.waitForFunction(
    () => (document.querySelector<HTMLAudioElement>('audio[data-active]')?.currentTime ?? 0) > 0.5,
    null,
    {
      timeout: 60_000,
    },
  );
  await expect(nowPlaying(bob)).toContainText(/from (the swarm|a nearby peer)/);
  const report = await waitForReport(bob);
  expect(report.peers).toBeGreaterThan(0);
  expect(report.webseed).toBe(0);

  // Someone on a different network never hears about it.
  const stranger = await onNetwork(browser, '198.51.100.77');
  await stranger.goto('/nearby');
  await stranger.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(stranger.getByTestId('lobby-status')).toContainText('Joined room');
  await stranger.waitForTimeout(6000);
  await expect(stranger.getByText('Nearby Tone')).toHaveCount(0);

  // Bob can block a publisher: their songs disappear and stay gone.
  await bob.getByRole('button', { name: 'Block' }).click();
  await expect(bob.getByRole('button', { name: 'Play Nearby Tone' })).toHaveCount(0);
});

test('without a way to tell which network it is on, the lobby says so instead of guessing', async ({
  page,
}) => {
  // No override and no STUN reachable in this context: simulate by removing WebRTC.
  await page.addInitScript(() => {
    (window as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection = undefined;
  });
  await page.route('https://api.ipify.org/**', (route) => route.abort()); // the HTTPS fallback is blocked too
  await page.goto('/nearby');
  await page.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(page.locator('p[role=alert]')).toContainText(/which network you are on/i);
});
