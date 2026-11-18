/**
 * Publisher tooling for a catalog channel (the database-free catalog).
 *   pnpm catalog:keygen   create the channel's Ed25519 key pair (private half stays out of git)
 *   pnpm catalog:sign     turn catalog/seed.json (after catalog:build) into a SIGNED manifest the web app serves
 *
 * The private key signs; devices only ever hold the public key, pinned when a user subscribes.
 * The signing itself lives in catalog-sign.ts so the dashboard and the ButterDB push share it.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { generateChannelKeys } from '@swarmplay/core';
import { keyFile, signCatalog } from './catalog-sign';

async function keygen(): Promise<void> {
  if (existsSync(keyFile))
    throw new Error(
      `${keyFile} already exists. Delete it only if you really want a NEW channel identity (subscribers pin the old key).`,
    );
  const keys = await generateChannelKeys();
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
  console.log(
    `wrote ${keyFile} (keep it private; it is git-ignored)\npublic key: ${keys.publicKey}`,
  );
}

const cmd = process.argv[2];
(cmd === 'keygen'
  ? keygen()
  : cmd === 'sign'
    ? signCatalog().then(() => undefined)
    : Promise.reject(new Error('usage: channel.ts keygen|sign'))
).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
