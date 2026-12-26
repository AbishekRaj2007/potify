import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/** The catalog validator CI runs (tools/validate-seed.mjs), on a throwaway seed file. */
const VALIDATOR = join(__dirname, '..', '..', '..', 'tools', 'validate-seed.mjs');
const dir = mkdtempSync(join(tmpdir(), 'validate-seed-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const good = {
  id: 'a',
  title: 'Tone A',
  artist: 'Test',
  license: 'CC0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  sourceUrl: 'https://example.org/a',
};

function validate(tracks: Array<Record<string, unknown>>) {
  const file = join(dir, `seed-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ tracks }));
  const r = spawnSync(process.execPath, [VALIDATOR, file], { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}

describe('catalog validator', () => {
  it('accepts a licensed track with a source and a measured loudness', () => {
    const r = validate([{ ...good, loudnessLufs: -14.2 }]);
    expect(r.ok).toBe(true);
    expect(r.out).toContain('OK: 1 tracks');
  });

  it('rejects a missing license or source', () => {
    expect(validate([{ ...good, license: 'All rights reserved' }]).out).toContain('not allowed');
    expect(validate([{ ...good, sourceUrl: undefined }]).out).toContain('source_url');
  });

  it('rejects loudness devices would refuse', () => {
    for (const loudnessLufs of [12, -71, 'loud']) {
      const r = validate([{ ...good, loudnessLufs }]);
      expect(r.ok).toBe(false);
      expect(r.out).toContain('loudnessLufs must be a number from -70 to 0');
    }
  });

  it('rejects mirrors that are not https', () => {
    const r = validate([{ ...good, mirrors: ['http://example.org/a.mp3'] }]);
    expect(r.ok).toBe(false);
    expect(r.out).toContain('must be an https URL');
  });
});
