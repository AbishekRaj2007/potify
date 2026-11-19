/**
 * `pnpm studio`: everything the publisher needs, from one command.
 *   1. ButterDB (butterdbd): reuse it if it is already running, otherwise start it and wait until it answers.
 *   2. Tailscale Funnel: make sure the public https address is on, so listeners can stream.
 *   3. The dashboard: start it and open it in the browser.
 * Ctrl-C stops only what this command started. The Funnel is left on (it is a background setting, cheap to keep).
 * Flags: --no-open (do not open the browser).
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { startDashboard, type RunningDashboard } from '../dashboard/server';
import { loadButterConfig } from '../push-butterdb';
import { endpointPort, funnelCovers, serverAnswered, studioPaths } from './lib';

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function probe(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    await res.body?.cancel();
    return res.status;
  } catch {
    return null;
  }
}

async function waitUntilUp(url: string, seconds: number, child?: ChildProcess): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    if (child && child.exitCode !== null) return false;
    if (serverAnswered(await probe(url))) return true;
    await sleep(1000);
  }
  return false;
}

async function ensureButterdb(endpoint: string): Promise<ChildProcess | null> {
  const local = `${endpoint}/`;
  if (serverAnswered(await probe(local))) {
    console.log('✓ ButterDB      already running');
    return null;
  }
  const p = studioPaths();
  if (!existsSync(p.butterdbdBin))
    throw new Error(`butterdbd not found at ${p.butterdbdBin} (set BUTTERDBD_BIN to its path).`);
  mkdirSync(p.logDir, { recursive: true, mode: 0o700 });
  const logFile = join(p.logDir, 'butterdbd.log');
  const log = openSync(logFile, 'a', 0o600);
  const child = spawn(p.butterdbdBin, ['serve', '--config', p.butterdbdConfig], {
    cwd: dirname(dirname(p.butterdbdBin)),
    stdio: ['ignore', log, log],
  });
  process.stdout.write('… ButterDB      starting');
  const up = await waitUntilUp(local, 60, child);
  if (!up) {
    child.kill('SIGINT');
    throw new Error(`\nButterDB did not start. See the log: ${logFile}`);
  }
  console.log(`\r✓ ButterDB      started (log: ${logFile})`);
  return child;
}

async function ensureFunnel(endpoint: string, publicUrl: string): Promise<void> {
  const host = new URL(publicUrl).hostname;
  if (host.endsWith('.ts.net')) {
    const bin = studioPaths().tailscaleBin;
    const status = await run(bin, ['funnel', 'status']).then(
      (r) => r.stdout,
      () => '',
    );
    if (!funnelCovers(status, publicUrl)) {
      await run(bin, ['funnel', '--bg', String(endpointPort(endpoint))]);
      console.log('✓ Tunnel        turned on (Tailscale Funnel)');
    } else console.log('✓ Tunnel        on (Tailscale Funnel)');
  }
  const status = await probe(`${publicUrl}/`);
  if (serverAnswered(status)) console.log(`✓ Public link   ${publicUrl} reachable`);
  else
    console.log(
      `! Public link   ${publicUrl} not reachable yet (${status ?? 'no answer'}); listeners cannot stream until it is`,
    );
}

async function main(): Promise<void> {
  const open = !process.argv.includes('--no-open');
  const b = loadButterConfig();
  const child = await ensureButterdb(b.endpoint);
  let dashboard: RunningDashboard | null = null;

  const stop = async () => {
    process.stdout.write('\nStopping… ');
    await dashboard?.close();
    if (child && child.exitCode === null) {
      child.kill('SIGINT');
      for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(500);
    }
    console.log(
      child
        ? 'dashboard and ButterDB stopped.'
        : 'dashboard stopped (ButterDB was already running; left on).',
    );
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());

  try {
    await ensureFunnel(b.endpoint, b.publicUrl);
  } catch (e) {
    console.log(
      `! Tunnel        could not check or start: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  try {
    dashboard = await startDashboard();
  } catch (e) {
    child?.kill('SIGINT'); // do not leave a ButterDB we started running in the background
    throw e;
  }
  console.log(`✓ Dashboard     ${dashboard.url}`);
  if (open) spawn('open', [dashboard.url], { stdio: 'ignore', detached: true }).unref();
  console.log('\nSwarmplay studio is running. Keep this window open; Ctrl-C stops it.');
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
