/**
 * `pnpm catalog:watch`: makes songs you upload in the ButterDB app appear in Swarmplay by themselves.
 * Every minute it syncs the bucket (see sync.ts). When something new was added it signs the catalog. Then it commits
 * only the catalog files and pushes, so Vercel redeploys and the phone and website see the song on their next refresh.
 * New songs get the license you chose once in ~/.swarmplay/gateway.json ("autoAdd"); nothing is added without it.
 * Started automatically by `pnpm studio` when "autoAdd" is set.
 *
 * A failed commit or push is not lost: the state below stays set, and the next minute tries the same step again.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../config';
import { loadGatewayConfig, runSync } from './sync';

const git = promisify(execFile);
export const CATALOG_PATHS = ['apps/web/public/catalog', 'catalog/seed.json'];

/** What the watcher still owes GitHub. Kept between minutes so a failed commit or push is retried. */
export interface PublishState {
  /** Songs added to the catalog whose commit has not been made yet. */
  titles: string[];
  /** A catalog commit exists locally that has not been pushed yet. */
  unpushed: boolean;
}

/**
 * Commit any catalog changes (never other files you have staged), then push to origin/main.
 * Returns a short note for the log, or null when there was nothing to do. Throws on git failure; the state then
 * still says what is owed, so the next call retries it.
 */
export async function publishCatalog(
  repoRoot: string,
  state: PublishState,
): Promise<string | null> {
  const g = async (...args: string[]): Promise<string> =>
    (await git('git', ['-C', repoRoot, ...args])).stdout;

  // `status` lists changed AND untracked files under the catalog paths (e.g. a new .torrent).
  const dirty = (await g('status', '--porcelain', '--', ...CATALOG_PATHS)).trim() !== '';
  if (dirty) {
    await g('add', '--', ...CATALOG_PATHS);
    const titles = state.titles.length ? state.titles : ['songs'];
    const msg = `Add ${titles.join(', ')} to the catalog (auto-sync from ButterDB)`.slice(0, 200);
    // `commit -- <paths>` commits only the catalog, never anything else you have staged.
    await g('commit', '-m', msg, '--', ...CATALOG_PATHS);
    state.titles = [];
    state.unpushed = true;
  }
  if (!state.unpushed) return null;

  const branch = (await g('rev-parse', '--abbrev-ref', 'HEAD')).trim();
  if (branch !== 'main') {
    state.unpushed = false;
    return `committed on "${branch}" (not pushed: Vercel deploys main)`;
  }
  await g('push', 'origin', 'main');
  state.unpushed = false;
  return 'committed and pushed; Vercel is redeploying';
}

export interface Watcher {
  stop: () => void;
}

export function startWatcher(
  opts: { intervalMs?: number; log?: (s: string) => void } = {},
): Watcher {
  const log = opts.log ?? ((s: string) => console.log(s));
  const interval = opts.intervalMs ?? 60_000;
  const g = loadGatewayConfig();
  if (!g.autoAdd)
    throw new Error(
      'Set "autoAdd" in ~/.swarmplay/gateway.json first (see docs/guide/gateway.md).',
    );
  const { repoRoot } = loadConfig();
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const state: PublishState = { titles: [], unpushed: false };

  const tick = async () => {
    try {
      const r = await runSync({ autoAdd: g.autoAdd, quiet: true });
      if (r.changed) {
        const titles = r.added.length ? r.added : ['songs'];
        state.titles.push(...titles);
        log(`♪ Catalog updated${r.added.length ? `: ${r.added.join(', ')}` : ''}.`);
      }
    } catch (e) {
      log(`! Bucket sync failed (will retry): ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const note = await publishCatalog(repoRoot, state);
      if (note) log(`♪ ${note}`);
    } catch (e) {
      log(`! Publish failed (will retry): ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (!stopped) timer = setTimeout(() => void tick(), interval);
    }
  };
  void tick();
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const w = startWatcher();
    console.log('Watching your ButterDB bucket for new songs (every minute). Ctrl-C stops.');
    process.on('SIGINT', () => {
      w.stop();
      process.exit(0);
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
