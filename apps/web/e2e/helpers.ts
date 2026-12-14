import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';

const root = join(__dirname, '..', '..', '..');
const isWindows = process.platform === 'win32';

/** Start the real always-on seeder as a child process and wait until it is seeding the catalog. */
export async function startSeeder(): Promise<() => Promise<void>> {
  const args = ['--filter', '@swarmplay/seeder', 'start'];
  // `pnpm` is a .cmd file on Windows, which Node only runs through a shell (given as one command line).
  const child: ChildProcess = spawn(
    isWindows ? `pnpm ${args.join(' ')}` : 'pnpm',
    isWindows ? [] : args,
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows, // its own process group, so stopping it reaches pnpm -> tsx -> node
      shell: isWindows,
      // Serve the fixture library that e2e/fixtures.mjs built (not the real catalog).
      env: {
        ...process.env,
        SEED_JSON: join(root, '.e2e', 'seed.json'),
        LIBRARY_DIR: join(root, '.e2e', 'audio'),
        TORRENTS_DIR: join(root, '.e2e', 'torrents'),
      },
    },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('seeder did not start in time')), 60_000);
    child.stdout?.on('data', (d: Buffer) => {
      // Must actually be seeding the 3 fixture tracks, not an empty catalog.
      if (d.toString().includes('seeding 3 tracks from')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (c) => reject(new Error(`seeder exited early (${c})`)));
  });
  return async () => {
    if (!child.pid) return;
    if (isWindows) {
      // Windows has no process groups to signal; taskkill /T stops the process and everything it started.
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    }
    try {
      process.kill(-child.pid, 'SIGTERM'); // the whole process group (pnpm -> tsx -> node)
    } catch {
      // already gone
    }
  };
}

export const nowPlaying = (page: Page) => page.locator('section[aria-label="Now playing"]');

export async function playTrack(page: Page, title: string): Promise<number> {
  const t0 = Date.now();
  await page
    .getByRole('button', { name: `Play ${title}` })
    .first()
    .click();
  await page.waitForFunction(
    () => (document.querySelector<HTMLAudioElement>('audio[data-active]')?.currentTime ?? 0) > 0.5,
    null,
    { timeout: 30_000 },
  );
  return Date.now() - t0;
}

/** Local cache entries as stored in IndexedDB (the cache index owned by CacheManager). */
export function localTracks(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Array<{ infohash: string; complete: boolean; pool: string; sizeBytes: number }>>(
        (resolve, reject) => {
          const open = indexedDB.open('swarmplay');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction('local_tracks').objectStore('local_tracks').getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          };
        },
      ),
  );
}

export async function waitForCached(page: Page, count = 1) {
  await page.waitForFunction(
    async (n) =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open('swarmplay');
        open.onsuccess = () => {
          const req = open.result.transaction('local_tracks').objectStore('local_tracks').getAll();
          req.onsuccess = () =>
            resolve(
              (req.result as Array<{ complete: boolean }>).filter((t) => t.complete).length >= n,
            );
          req.onerror = () => resolve(false);
        };
        open.onerror = () => resolve(false);
      }),
    count,
    { timeout: 30_000 },
  );
}

export async function debugSnapshot(page: Page) {
  const panel = page.getByTestId('debug-panel');
  if (
    !(await panel
      .getByText(/No active torrents|%/)
      .first()
      .isVisible()
      .catch(() => false))
  )
    await panel.getByRole('button', { name: /debug/ }).click();
  return panel.innerText();
}

export const newContext = (ctx: BrowserContext) => ctx.newPage();

export interface PlayReport {
  infohash: string;
  transport: string;
  cache: number;
  peers: number;
  webseed: number;
  cached: string;
  /** Peer bytes by connection path, e.g. `lan:65536`; `-` when none was measured. */
  paths: string;
}

/** Wait for the debug panel's per-play telemetry to show a finished download, and parse it. */
export async function waitForReport(page: Page, timeout = 60_000): Promise<PlayReport> {
  const panel = page.getByTestId('debug-panel');
  if (
    !(await page
      .getByTestId('play-reports')
      .isVisible()
      .catch(() => false))
  )
    await panel.getByRole('button', { name: /debug/ }).click();
  const line = page
    .getByTestId('play-reports')
    .locator('li')
    .filter({ hasText: /cache=/ })
    .first();
  await line.waitFor({ timeout });
  const t = await line.innerText();
  const num = (k: string) => Number(new RegExp(`${k}=(\\d+)`).exec(t)?.[1] ?? 0);
  return {
    infohash: t.split(' ')[0] ?? '',
    transport: t.split(' ')[1] ?? '',
    cache: num('cache'),
    peers: num('peers'),
    webseed: num('webseed'),
    cached: /cached=(\w+)/.exec(t)?.[1] ?? '',
    paths: /paths=(\S+)/.exec(t)?.[1] ?? '-',
  };
}
