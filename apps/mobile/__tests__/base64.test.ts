import { base64ToBytes, bytesToBase64 } from '../src/util/base64';

describe('base64 for song files', () => {
  it('matches Node for every length remainder and round-trips', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 100, 12_289, 70_001]) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 131 + 7) & 255);
      const s = bytesToBase64(b);
      expect(s).toBe(Buffer.from(b).toString('base64'));
      expect(Buffer.from(base64ToBytes(s)).equals(Buffer.from(b))).toBe(true);
    }
  });
});
