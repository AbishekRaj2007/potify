import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { percentile } from '@swarmplay/core';

/**
 * Real-browser swarm simulation: N Chromium contexts run scripted listeners against a running
 * stack (tracker + web app + optionally the seeder). Measured numbers come from each tab's
 * per-play telemetry (bytes by source, time to first audio), not from a model.
 *
 * Requires the web app built with NEXT_PUBLIC_DEBUG_PANEL=1 (or `pnpm dev`) so telemetry is readable.
 */
export interface BrowserSimOptions {
  baseUrl: string;
  nodes: number;
  scenario: 'cold-start' | 'growing-swarm' | 'popular-burst' | 'churn';
  /** Songs each listener plays. */
  playsPerNode: number;
  /** Throttle each node's connection (KB/s) to emulate slow uplinks; 0 = off. */
  throttleKBps: number;
  log?: (s: string) => void;
}

export interface BrowserSimResult {
  scenario: string;
  nodes: number;
  plays: number;
  failedPlays: number;
  bytes: { cache: number; peers: number; webseed: number };
  peerOffloadPct: number | null;
  ttfaP50: number | null;
  ttfaP95: number | null;
}

interface Report {
  peers: number;
  webseed: number;
  cache: number;
  ttfa: number;
}

const TITLES = [
  'Paper Lanterns',
  'Slow Orbit',
  'Glass Harbor',
  'Night Bus Home',
  'Small Hours',
  'Kite Weather',
  'Copper Rain',
  'Static Bloom',
];

async function newNode(
  browser: Browser,
  opts: BrowserSimOptions,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  if (opts.throttleKBps > 0) {
    // Chrome DevTools Protocol network emulation: per-node throttled throughput.
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 40,
      downloadThroughput: opts.throttleKBps * 1024 * 4,
      uploadThroughput: opts.throttleKBps * 1024,
    });
  }
  await page.goto(opts.baseUrl);
  await page.waitForTimeout(1200);
  return { ctx, page };
}

/** Play one song and return its telemetry line, or null if it never started. */
async function playOne(page: Page, title: string): Promise<Report | null> {
  const t0 = Date.now();
  const before = await page
    .getByTestId('play-reports')
    .locator('li')
    .filter({ hasText: /cache=/ })
    .count()
    .catch(() => 0);
  await page
    .getByRole('button', { name: `Play ${title}` })
    .first()
    .click();
  try {
    await page.waitForFunction(
      () => (document.querySelector('audio')?.currentTime ?? 0) > 0.5,
      null,
      { timeout: 25_000 },
    );
  } catch {
    return null;
  }
  const ttfa = Date.now() - t0;
  if (
    !(await page
      .getByTestId('play-reports')
      .isVisible()
      .catch(() => false))
  )
    await page.getByTestId('debug-panel').getByRole('button', { name: /debug/ }).click();
  const lines = page
    .getByTestId('play-reports')
    .locator('li')
    .filter({ hasText: /cache=/ });
  try {
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll('[data-testid=play-reports] li').length > n &&
        /cache=/.test(document.querySelector('[data-testid=play-reports] li')?.textContent ?? ''),
      before,
      { timeout: 45_000 },
    );
  } catch {
    return { peers: 0, webseed: 0, cache: 0, ttfa };
  }
  const text = await lines.first().innerText();
  const num = (k: string) => Number(new RegExp(`${k}=(\\d+)`).exec(text)?.[1] ?? 0);
  return { peers: num('peers'), webseed: num('webseed'), cache: num('cache'), ttfa };
}

export async function runBrowserSim(opts: BrowserSimOptions): Promise<BrowserSimResult> {
  const log = opts.log ?? (() => undefined);
  const browser = await chromium.launch({
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  });
  const reports: Report[] = [];
  let failed = 0;
  const nodes: Array<{ ctx: BrowserContext; page: Page }> = [];
  try {
    const joinGapMs =
      opts.scenario === 'growing-swarm' ? 2500 : opts.scenario === 'cold-start' ? 0 : 300;
    const run = async (i: number) => {
      const node = await newNode(browser, opts);
      nodes.push(node);
      for (let p = 0; p < opts.playsPerNode; p++) {
        const title =
          opts.scenario === 'popular-burst'
            ? (TITLES[0] as string)
            : (TITLES[(i + p * 3) % TITLES.length] as string);
        const r = await playOne(node.page, title);
        if (r) reports.push(r);
        else failed++;
        log(
          `node ${i} play ${p + 1}/${opts.playsPerNode}: ${r ? `peers=${r.peers} webseed=${r.webseed} ttfa=${r.ttfa}ms` : 'FAILED'}`,
        );
        if (opts.scenario === 'churn' && i % 3 === 0 && p === 0) {
          await node.ctx.close(); // a listener vanishes mid-session; the swarm must carry on
          nodes.splice(nodes.indexOf(node), 1);
          return;
        }
      }
    };
    const startAll = Array.from({ length: opts.nodes }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * joinGapMs));
      await run(i);
    });
    await Promise.all(startAll);
  } finally {
    await browser.close();
  }
  const sum = (k: 'peers' | 'webseed' | 'cache') => reports.reduce((n, r) => n + r[k], 0);
  const net = sum('peers') + sum('webseed');
  return {
    scenario: opts.scenario,
    nodes: opts.nodes,
    plays: reports.length,
    failedPlays: failed,
    bytes: { cache: sum('cache'), peers: sum('peers'), webseed: sum('webseed') },
    peerOffloadPct: net > 0 ? (sum('peers') / net) * 100 : null,
    ttfaP50: percentile(
      reports.map((r) => r.ttfa),
      50,
    ),
    ttfaP95: percentile(
      reports.map((r) => r.ttfa),
      95,
    ),
  };
}
