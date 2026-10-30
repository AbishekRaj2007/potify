import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

/** Remove the synthesized test tracks and restore the real signed catalog. */
export default function globalTeardown() {
  spawnSync('node', [join(__dirname, 'fixtures.mjs'), 'teardown'], { stdio: 'inherit' });
}
