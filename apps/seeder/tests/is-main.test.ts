import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMain } from '../src/is-main';

// Built from real paths so the test holds on Windows, macOS and Linux alike.
const file = resolve('src', 'tracker.ts');
const url = pathToFileURL(file).href;

describe('isMain', () => {
  it('matches the script Node was started with, given as an absolute or relative path', () => {
    expect(isMain(url, file)).toBe(true);
    expect(isMain(url, 'src/tracker.ts')).toBe(true);
  });

  it('is false for another script or when there is no script argument', () => {
    expect(isMain(url, resolve('src', 'relay.ts'))).toBe(false);
    expect(isMain(url, undefined)).toBe(false);
  });

  it('ignores case only on Windows', () => {
    expect(isMain(url, file.toUpperCase(), 'win32')).toBe(true);
    expect(isMain(url, file.toUpperCase(), 'linux')).toBe(false);
  });
});
