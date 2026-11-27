/**
 * Pure helpers for `pnpm studio` and `pnpm studio:login`, kept free of side effects so they are unit-tested.
 * The studio starts what the publisher needs (butterdbd, the Tailscale Funnel, the dashboard) and never touches
 * anything it did not start.
 */
import { homedir } from 'node:os';
// The studio drives macOS tools (launchd, Tailscale.app), so its paths are always POSIX, even when the code
// (or its tests) run elsewhere; `path.join` would write backslashes on Windows.
import { posix } from 'node:path';

const { join } = posix;

export interface StudioPaths {
  butterdbdBin: string;
  butterdbdConfig: string;
  tailscaleBin: string;
  logDir: string;
}

/** Defaults match where the tools are installed on this Mac; each can be overridden with an environment variable. */
export function studioPaths(env: NodeJS.ProcessEnv = process.env, home = homedir()): StudioPaths {
  return {
    butterdbdBin: env.BUTTERDBD_BIN ?? join(home, 'projects', 'ButterDB', 'bin', 'butterdbd'),
    butterdbdConfig: env.BUTTERDB_CONFIG ?? join(home, '.butterdb', 'butterdb.toml'),
    tailscaleBin: env.TAILSCALE_BIN ?? '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    logDir: join(home, '.swarmplay', 'logs'),
  };
}

/** Port of the S3 endpoint (`http://127.0.0.1:9000` → 9000). */
export function endpointPort(endpoint: string): number {
  const u = new URL(endpoint);
  if (u.port) return Number(u.port);
  return u.protocol === 'https:' ? 443 : 80;
}

/** Any HTTP answer means the server is up (even 403/405); no answer, or a tunnel error (502-504), means it is not. */
export function serverAnswered(status: number | null): boolean {
  return status !== null && ![502, 503, 504].includes(status);
}

/** True when `tailscale funnel status` output shows the public host of our store as funnelled. */
export function funnelCovers(statusOutput: string, publicUrl: string): boolean {
  const host = new URL(publicUrl).host;
  return statusOutput.includes(host) && /funnel on/i.test(statusOutput);
}

export const LAUNCH_LABEL = 'app.swarmplay.butterdbd';

const xml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A launchd agent that starts butterdbd at login and restarts it if it stops. It runs only butterdbd (the part that
 * must stay up for listeners); the dashboard is opened on demand with `pnpm studio`.
 */
export function launchAgentPlist(
  p: Pick<StudioPaths, 'butterdbdBin' | 'butterdbdConfig' | 'logDir'>,
): string {
  const log = join(p.logDir, 'butterdbd.log');
  const args = [p.butterdbdBin, 'serve', '--config', p.butterdbdConfig]
    .map((a) => `    <string>${xml(a)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}
