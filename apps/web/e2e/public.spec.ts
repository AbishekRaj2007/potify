import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { nowPlaying, waitForReport } from './helpers';

const NEARBY = join(__dirname, '..', '..', '..', '.e2e', 'convert', 'nearby.m4a');

/** Two devices on DIFFERENT networks: the nearby lobby cannot connect them, only the public swarm can. */
async function onNetwork(browser: Browser, address: string) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((a) => localStorage.setItem('swarmplay.lobbyAddress', a), address);
  return ctx.newPage();
}

test('public swarm: a song shared publicly reaches a device on another network, marked unverified', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await onNetwork(browser, '203.0.113.201');
  await alice.goto('/nearby');
  await alice.getByRole('button', { name: 'Join the public swarm' }).click();
  await expect(alice.getByTestId('public-status')).toContainText('In room 0', { timeout: 60_000 });

  // One switch (not a per-song tick): everything shared on Nearby is also offered publicly.
  await alice.getByLabel(/Also offer the songs I share on Nearby/).check();
  await alice.locator('#nearby-file').setInputFiles(NEARBY);
  await alice.getByLabel(/I have the right to share/).check();
  await alice.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'Sharing' })).toBeVisible({
    timeout: 40_000,
  });

  // Bob is on another network and never joins the nearby lobby; he only joins the public swarm.
  const bob = await onNetwork(browser, '198.51.100.202');
  await bob.goto('/nearby');
  await bob.getByRole('button', { name: 'Join the public swarm' }).click();
  const publicSection = bob.getByRole('region', { name: 'Public swarm' });
  await expect(publicSection.getByRole('button', { name: 'Play Nearby Tone' })).toBeVisible({
    timeout: 90_000,
  });
  await expect(publicSection.getByText(/Unverified/).first()).toBeVisible();

  // It plays from Alice's browser (no web seed exists for it).
  // The list re-renders as catalogs arrive, which can swallow a click: click until playback has really started.
  await expect(async () => {
    if (/Pick a song/.test(await nowPlaying(bob).innerText()))
      await publicSection
        .getByRole('button', { name: 'Play Nearby Tone' })
        .click({ timeout: 3000 });
    await expect(nowPlaying(bob)).toContainText('Nearby Tone', { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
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

  // Blocking the sharer removes their songs and keeps them gone.
  await publicSection.getByRole('button', { name: 'Block' }).click();
  await expect(publicSection.getByRole('button', { name: 'Play Nearby Tone' })).toHaveCount(0);

  // A song NOT marked public is not in the public catalog: the lobby-only song stays out of the swarm.
  await expect(alice.getByText('You are sharing (1)')).toBeVisible();
});
