import { newerRelease } from '../src/state/update-store';

describe('update check', () => {
  it('offers only a valid, newer release', () => {
    expect(newerRelease({ versionName: '1.1.0', versionCode: 2 }, 1)).toEqual({
      versionName: '1.1.0',
      versionCode: 2,
    });
    expect(newerRelease({ versionName: '1.0.0', versionCode: 1 }, 1)).toBeNull();
    expect(newerRelease({ versionName: '0.9.0', versionCode: 0 }, 1)).toBeNull();
  });
  it('ignores junk from the network', () => {
    for (const junk of [
      null,
      'x',
      {},
      { versionName: 'evil', versionCode: 9 },
      { versionName: '2.0.0', versionCode: '9' },
      { versionName: '2.0.0', versionCode: 2.5 },
    ])
      expect(newerRelease(junk, 1)).toBeNull();
  });
});
