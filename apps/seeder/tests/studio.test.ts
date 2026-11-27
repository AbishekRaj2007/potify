import { describe, expect, it } from 'vitest';
import {
  LAUNCH_LABEL,
  endpointPort,
  funnelCovers,
  launchAgentPlist,
  serverAnswered,
  studioPaths,
} from '../src/studio/lib';

describe('studio helpers', () => {
  it('reads the port of the S3 endpoint', () => {
    expect(endpointPort('http://127.0.0.1:9000')).toBe(9000);
    expect(endpointPort('https://store.example.org')).toBe(443);
    expect(endpointPort('http://localhost')).toBe(80);
  });

  it('treats any HTTP answer as up, and no answer or a tunnel error as down', () => {
    for (const s of [200, 206, 403, 404, 405]) expect(serverAnswered(s)).toBe(true);
    for (const s of [null, 502, 503, 504]) expect(serverAnswered(s)).toBe(false);
  });

  it('recognises when the Funnel already covers our public host', () => {
    const out =
      '\n# Funnel on:\n#     - https://mac.tail1.ts.net\n\nhttps://mac.tail1.ts.net (Funnel on)\n';
    expect(funnelCovers(out, 'https://mac.tail1.ts.net')).toBe(true);
    expect(funnelCovers(out, 'https://other.tail1.ts.net')).toBe(false);
    expect(funnelCovers('No serve config', 'https://mac.tail1.ts.net')).toBe(false);
  });

  it('uses overridable default paths', () => {
    const p = studioPaths({}, '/Users/me');
    expect(p.butterdbdBin).toBe('/Users/me/projects/ButterDB/bin/butterdbd');
    expect(p.butterdbdConfig).toBe('/Users/me/.butterdb/butterdb.toml');
    expect(p.logDir).toBe('/Users/me/.swarmplay/logs');
    expect(studioPaths({ BUTTERDBD_BIN: '/opt/b' }, '/Users/me').butterdbdBin).toBe('/opt/b');
  });

  it('writes a launchd agent that runs butterdbd serve, keeps it alive and escapes paths', () => {
    const plist = launchAgentPlist({
      butterdbdBin: '/Users/me/My Apps/butterdbd',
      butterdbdConfig: '/Users/me/.butterdb/a&b.toml',
      logDir: '/Users/me/.swarmplay/logs',
    });
    expect(plist).toContain(`<string>${LAUNCH_LABEL}</string>`);
    expect(plist).toContain('<string>/Users/me/My Apps/butterdbd</string>');
    expect(plist).toContain('<string>serve</string>');
    expect(plist).toContain('<string>/Users/me/.butterdb/a&amp;b.toml</string>');
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toContain('/Users/me/.swarmplay/logs/butterdbd.log');
  });
});
