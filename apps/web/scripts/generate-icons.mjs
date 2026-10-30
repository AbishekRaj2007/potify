#!/usr/bin/env node
// Generates the PWA icons (simple gradient disc with a play triangle) as PNGs using only node:zlib.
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
  const r = maskable ? size * 0.75 : size * 0.46; // maskable icons fill the safe zone edge to edge
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const o = y * (size * 4 + 1) + 1 + x * 4;
      const d = Math.hypot(x - cx, y - cy);
      let px = [14, 15, 19, maskable ? 255 : 0];
      if (maskable || d <= r) {
        const t = (x + y) / (2 * size);
        px = [Math.round(124 - 50 * t), Math.round(156 - 70 * t), Math.round(255 - 40 * t), 255];
      }
      // play triangle
      const tx = (x - cx) / size,
        ty = (y - cy) / size;
      if (tx > -0.12 && tx < 0.2 && Math.abs(ty) < (0.2 - tx) * 0.62 + 0.0) px = [11, 16, 32, 255];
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
