import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const MUSIC = join(__dirname, '..', '..', '..', '.e2e', 'music');

/** Skip the first-visit welcome card: it is not what these tests are about. */
async function skipWelcome(page: Page) {
  await page
    .context()
    .addCookies([{ name: 'swarmplay_welcome', value: '1', url: 'http://localhost:3100' }]);
}

/**
 * Counted plays need ~30 s of real audio each, which would make this test slow without testing anything more, so the
 * listening history is written straight into the on-device play log, exactly as the player writes it.
 */
async function addPlays(page: Page, artist: string, n: number) {
  await page.evaluate(
    ([a, count]) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('swarmplay');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('play_log', 'readwrite');
          const store = tx.objectStore('play_log');
          for (let i = 0; i < Number(count); i++)
            store.add({
              at: Date.now() - i * 1000,
              infohash: 'f'.repeat(39) + i.toString(16),
              title: `Heard ${i}`,
              artist: a,
              album: 'Heard Album',
              sourceMix: { cache: 0, peers: 0, webseed: 0 },
              ttfaMs: 10,
              rebuffers: 0,
            });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    [artist, n] as const,
  );
}

/** Click a sidebar link and wait until the page really changed (a client-side navigation is not instant). */
async function go(page: Page, link: string, url: RegExp) {
  await page.getByRole('link', { name: link }).first().click();
  await expect(page).toHaveURL(url);
}

const shelf = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title }) });

test('Home suggests more by artists you play, says why, and Not interested sticks', async ({
  page,
}) => {
  await skipWelcome(page);
  await page.goto('/music');
  await page.getByTestId('folder-input').setInputFiles(MUSIC);
  await expect(page.getByTestId('local-songs').getByText('Alpha Song')).toBeVisible();

  // A new listener with only their own songs: nothing is suggested yet, and Home says how it will learn.
  await go(page, 'Home', /localhost:3100\/$/);
  await expect(page.getByText(/Home starts suggesting more of what you enjoy/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'More from artists you play' })).toHaveCount(0);

  // Two counted plays of Band One: Home now leans towards their other songs, with the real reason on each card.
  await go(page, 'My music', /\/music/);
  await addPlays(page, 'Band One', 2);
  await go(page, 'Home', /localhost:3100\/$/);
  const more = shelf(page, 'More from artists you play');
  await expect(more).toBeVisible();
  await expect(more.getByText("You've played Band One 2 times").first()).toBeVisible();
  await expect(more.getByRole('button', { name: /^Play (Alpha|Beta|Gamma) Song$/ })).toHaveCount(2); // at most two per artist

  // "Not interested" removes that song at once and it stays gone the next time Home opens.
  const first = more.getByTestId('track-card').first();
  const label =
    (await first.getByRole('button', { name: /^Play / }).getAttribute('aria-label')) ?? '';
  const title = label.replace('Play ', '');
  expect(title).toMatch(/Song$/);
  await first.getByRole('button', { name: `Not interested in ${title}` }).click();
  await expect(more.getByRole('button', { name: `Play ${title}` })).toHaveCount(0);
  await go(page, 'My music', /\/music/);
  await go(page, 'Home', /localhost:3100\/$/);
  await expect(
    shelf(page, 'More from artists you play').getByRole('button', { name: `Play ${title}` }),
  ).toHaveCount(0);
});

test('hearts fill the Liked page and a shelf; Stats shows what was learned; the switch and reset work', async ({
  page,
}) => {
  await skipWelcome(page);
  await page.goto('/');
  // Like a song from the catalog, from its row in the library table.
  await page.getByRole('button', { name: 'Like E2E Tone One' }).click();
  await expect(page.getByRole('button', { name: 'Unlike E2E Tone One' })).toBeVisible();

  await go(page, 'Liked songs', /\/liked/);
  await expect(page.getByRole('button', { name: 'Play E2E Tone One' })).toBeVisible();

  await go(page, 'Home', /localhost:3100\/$/);
  await expect(
    shelf(page, 'Liked songs').getByRole('button', { name: 'Play E2E Tone One' }),
  ).toBeVisible();

  // Stats explains what the device learned (the like counts, and so do the plays written below).
  await addPlays(page, 'Band One', 3);
  await go(page, 'Stats', /\/stats/);
  const taste = page.getByRole('region', { name: 'What Home has learned' });
  await expect(taste.getByTestId('taste-artists')).toContainText('Band One');
  await expect(taste.getByTestId('taste-artists')).toContainText('3 plays');

  // Reset forgets plays but keeps the like.
  await go(page, 'Settings', /\/settings/);
  await page.getByRole('button', { name: 'Reset what Home learned' }).click();
  await go(page, 'Stats', /\/stats/);
  await expect(page.getByRole('region', { name: 'What Home has learned' })).not.toContainText(
    'Band One',
  );
  await expect(page.getByRole('region', { name: 'What Home has learned' })).toContainText(
    'E2E Tester',
  );

  // Turning suggestions off hides the personal shelves and the new-listener hint (the Liked shelf is yours, so it stays).
  await go(page, 'Settings', /\/settings/);
  await page.getByRole('switch', { name: /Suggest songs on Home/ }).uncheck({ force: true });
  await go(page, 'Home', /localhost:3100\/$/);
  await expect(page.getByText(/Home starts suggesting/)).toHaveCount(0);
  await expect(shelf(page, 'Liked songs')).toBeVisible();

  // Un-liking empties the page again.
  await go(page, 'Liked songs', /\/liked/);
  await page.getByRole('button', { name: 'Unlike E2E Tone One' }).click();
  await expect(page.getByText('No liked songs yet')).toBeVisible();
});
