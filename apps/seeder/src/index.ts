/** `pnpm seeder`: always-on seeder for the base library (the swarm is never empty, even with one listener). */
import { EventEmitter } from 'node:events';
import { loadConfig } from './config';
import { Seeder } from './seeder';

// One tracker socket is shared by every torrent, so many torrents add a listener each: that is expected.
EventEmitter.defaultMaxListeners = 100;

async function main(): Promise<void> {
  const cfg = loadConfig();
  const seeder = new Seeder(cfg);
  const { seeding, missing } = await seeder.seedLibrary();
  console.log(`[seeder] seeding ${seeding} tracks from ${cfg.libraryDir}`);
  if (seeding === 0 && missing.length === 0)
    console.log(
      '[seeder] the catalog is empty: add licensed tracks (catalog/README.md), then `pnpm catalog:publish`',
    );
  if (missing.length)
    console.warn(
      `[seeder] ${missing.length} files missing (run pnpm catalog:build): ${missing.slice(0, 3).join(', ')}...`,
    );

  const report = setInterval(() => {
    const s = seeder.stats();
    const peers = s.reduce((n, t) => n + t.peers, 0);
    console.log(
      `[seeder] ${s.length} torrents, ${peers} peer connections, ${(seeder.client.uploadSpeed / 1024).toFixed(0)} KiB/s up`,
    );
  }, 60_000);

  const shutdown = async () => {
    clearInterval(report);
    await seeder.destroy();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
