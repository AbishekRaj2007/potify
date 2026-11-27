import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * True when the module at `metaUrl` (pass `import.meta.url`) is the script Node was started with,
 * so a file can be both imported and run directly.
 *
 * The old check, `import.meta.url === \`file://${process.argv[1]}\``, only works on macOS/Linux:
 * on Windows the URL is `file:///D:/x.ts` and argv holds `D:\x.ts`, so scripts silently did nothing.
 * Comparing resolved file paths works everywhere. Windows paths are case-insensitive (`d:` vs `D:`).
 */
export function isMain(
  metaUrl: string,
  argv1: string | undefined = process.argv[1],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!argv1) return false;
  const self = resolve(fileURLToPath(metaUrl));
  const entry = resolve(argv1);
  return platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry;
}
