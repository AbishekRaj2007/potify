/**
 * `pnpm studio:login install | uninstall | status`: start ButterDB automatically when you log in to this Mac,
 * and restart it if it stops, using a per-user launchd agent (~/Library/LaunchAgents). Nothing system-wide changes,
 * and `uninstall` removes it completely.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadButterConfig } from '../push-butterdb';
import { LAUNCH_LABEL, launchAgentPlist, serverAnswered, studioPaths } from './lib';

const run = promisify(execFile);
const plistPath = join(homedir(), 'Library', 'LaunchAgents', `${LAUNCH_LABEL}.plist`);
const uid = process.getuid?.() ?? 0;
const target = `gui/${uid}`;

const loaded = (): Promise<boolean> =>
  run('launchctl', ['print', `${target}/${LAUNCH_LABEL}`]).then(
    () => true,
    () => false,
  );

async function answers(endpoint: string): Promise<boolean> {
  try {
    const r = await fetch(`${endpoint}/`, { signal: AbortSignal.timeout(5000) });
    await r.body?.cancel();
    return serverAnswered(r.status);
  } catch {
    return false;
  }
}

async function install(): Promise<void> {
  const p = studioPaths();
  if (!existsSync(p.butterdbdBin)) throw new Error(`butterdbd not found at ${p.butterdbdBin}.`);
  if (await loaded()) return void console.log('Already installed: ButterDB starts at login.');
  const { endpoint } = loadButterConfig();
  // A ButterDB started by hand holds the data-directory lock; launchd's copy would fail and retry forever.
  if (await answers(endpoint))
    throw new Error(
      'ButterDB is already running (started by hand). Stop it first (Ctrl-C in its terminal tab), then run install again.',
    );
  mkdirSync(p.logDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  writeFileSync(plistPath, launchAgentPlist(p), { mode: 0o644 });
  await run('launchctl', ['bootstrap', target, plistPath]);
  process.stdout.write('Installed. Waiting for ButterDB to answer');
  for (let i = 0; i < 60; i++) {
    if (await answers(endpoint)) {
      console.log(
        `\n✓ ButterDB is running and will start at every login. Log: ${join(p.logDir, 'butterdbd.log')}`,
      );
      return;
    }
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(
    `\n! Installed, but ButterDB has not answered yet. Check the log: ${join(p.logDir, 'butterdbd.log')}`,
  );
}

async function uninstall(): Promise<void> {
  if (await loaded())
    await run('launchctl', ['bootout', `${target}/${LAUNCH_LABEL}`]).catch(() => undefined);
  if (existsSync(plistPath)) rmSync(plistPath);
  console.log('Removed: ButterDB no longer starts at login (and the copy it started is stopped).');
}

async function status(): Promise<void> {
  const { endpoint } = loadButterConfig();
  console.log(
    `start at login: ${existsSync(plistPath) ? 'installed' : 'not installed'}${(await loaded()) ? ' (loaded)' : ''}`,
  );
  console.log(
    `ButterDB:       ${(await answers(endpoint)) ? 'answering' : 'not answering'} at ${endpoint}`,
  );
}

const cmd = process.argv[2];
(cmd === 'install'
  ? install()
  : cmd === 'uninstall'
    ? uninstall()
    : cmd === 'status' || cmd === undefined
      ? status()
      : Promise.reject(new Error('usage: pnpm studio:login install | uninstall | status'))
).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
