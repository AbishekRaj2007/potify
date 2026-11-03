#!/usr/bin/env node
// Generates the PWA icons (a red rounded square with sound-wave bars, matching the in-app logo) as PNGs using only node:zlib.
// Output is committed in public/icons, so this only needs re-running if you change the artwork.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(out, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

function png(size, { maskable }) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2,
    cy = size / 2;

  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const o = y * (size * 4 + 1) + 1 + x * 4;
      // a rounded square (a "squircle-ish" icon shape): inside when within half-size minus a corner radius
      const half = size * 0.46;
      const rad = size * 0.2;
      const qx = Math.max(Math.abs(x - cx) - (half - rad), 0);
      const qy = Math.max(Math.abs(y - cy) - (half - rad), 0);
      const inside = maskable || Math.hypot(qx, qy) <= rad;
      let px = [0, 0, 0, 0];
      if (inside) {
        const t = y / size; // vertical gradient #ff6a7a -> #fa243c
        px = [255 - 5 * t, Math.round(106 - 70 * t), Math.round(122 - 62 * t), 255];
      }
      // three vertical bars (the "swarm wave" mark)
      const u = (x - cx) / size;
      const v = (y - cy) / size;
      const bars = [
        [-0.17, 0.2],
        [-0.06, 0.3],
        [0.05, 0.36],
        [0.16, 0.2],
      ];
      for (const [bx, h] of bars)
        if (inside && Math.abs(u - bx) < 0.035 && Math.abs(v) < h / 2) px = [255, 255, 255, 255];
      raw.set(px, o);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync(join(out, 'icon-192.png'), png(192, { maskable: false }));
writeFileSync(join(out, 'icon-512.png'), png(512, { maskable: false }));
writeFileSync(join(out, 'icon-maskable-512.png'), png(512, { maskable: true }));
console.log('icons written to public/icons');
