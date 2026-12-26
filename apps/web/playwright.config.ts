import { defineConfig } from '@playwright/test';

/**
 * E2E runs against the real stack: a local WebSocket tracker + a production Next build. Specs that need
 * the always-on seeder start it themselves (see e2e/helpers.ts) so "no seeder" scenarios are possible.
 * Existing servers are reused, so `pnpm dev` can stay running while you iterate.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  workers: 1, // the specs share one tracker and one dev server
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3100',
    // Kept only for failing tests (CI uploads them): what the page did, step by step.
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        '--autoplay-policy=no-user-gesture-required',
        // A fake audio sink: tests read playback positions, never the sound, and a machine with no or a
        // stalled sound device would otherwise never advance currentTime.
        '--disable-audio-output',
        // Let two headless pages find each other over loopback WebRTC.
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    },
  },
  globalTeardown: './e2e/global-teardown.ts',
  webServer: [
    {
      command: 'pnpm --filter @swarmplay/seeder tracker',
      port: 8000,
      reuseExistingServer: true,
      timeout: 30_000,
    },
    // A local Nostr relay, so the torrent-free peer path is tested without depending on public relays.
    {
      command: 'pnpm --filter @swarmplay/seeder relay',
      port: 8001,
      reuseExistingServer: true,
      timeout: 30_000,
    },
    // A PRODUCTION build: offline/PWA behavior must be tested the way users get it (the dev server's HMR socket breaks offline pages).
    {
      command: 'node e2e/fixtures.mjs setup && pnpm build && pnpm start',
      // Set here rather than as `VAR=1 cmd` in the command, which Windows' cmd.exe cannot run.
      env: {
        NEXT_PUBLIC_DEBUG_PANEL: '1',
        NEXT_PUBLIC_NOSTR_RELAYS: 'ws://localhost:8001',
      },
      port: 3100,
      reuseExistingServer: true,
      timeout: 240_000,
    },
  ],
});
