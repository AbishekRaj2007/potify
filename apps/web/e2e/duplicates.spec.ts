import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';

const NEARBY = join(__dirname, '..', '..', '..', '.e2e', 'convert', 'nearby.m4a');

async function onNetwork(browser: Browser, address: string) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((a) => localStorage.setItem('swarmplay.lobbyAddress', a), address);
  return ctx.newPage();
}

test('the same song shared by two people is one row that says how many share it, and the second sharer is told', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await onNetwork(browser, '203.0.113.171');
  await alice.goto('/nearby');
  await alice.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(alice.getByTestId('lobby-status')).toContainText('Joined room');
  await alice.locator('#nearby-file').setInputFiles(NEARBY);
  await alice.getByLabel(/I have the right to share/).check();
  await alice.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(alice.getByText('You are sharing (1)')).toBeVisible({ timeout: 60_000 });

  // Bob joins, sees Alice's song, then picks the very same file.
  const bob = await onNetwork(browser, '203.0.113.171');
  await bob.goto('/nearby');
  await bob.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(bob.getByRole('button', { name: 'Play Nearby Tone' })).toBeVisible({
    timeout: 40_000,
  });
  await bob.locator('#nearby-file').setInputFiles(NEARBY);
  await bob.getByLabel(/I have the right to share/).check();
  await bob.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(bob.getByRole('status').filter({ hasText: /already shared by others/ })).toBeVisible(
    { timeout: 60_000 },
  );

  // Carol arrives later: one row for the song, and it says two people share it.
  const carol = await onNetwork(browser, '203.0.113.171');
  await carol.goto('/nearby');
  await carol.getByRole('button', { name: 'Join the lobby' }).click();
  await expect(carol.getByRole('button', { name: 'Play Nearby Tone' })).toHaveCount(1, {
    timeout: 40_000,
  });
  await expect(carol.getByText(/shared by 2 people/)).toBeVisible({ timeout: 40_000 });
  await expect(carol.getByRole('button', { name: 'Play Nearby Tone' })).toHaveCount(1);
});
