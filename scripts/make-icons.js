// Renders the app icons (a little cribbage board on felt) to PNG with no dependencies.
// Run with: npm run icons
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public', 'icons');
fs.mkdirSync(OUT, { recursive: true });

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
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (x) => Math.max(0, Math.min(1, x));
const sdRoundRect = (x, y, cx, cy, hw, hh, r) => {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdCircle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;

// Scene in unit coordinates (0..1).
const holeCols = 10;
const holes = [];
for (let row = 0; row < 3; row++)
  for (let i = 0; i < holeCols; i++) holes.push([0.25 + i * 0.05 + Math.floor(i / 5) * 0.03, 0.4 + row * 0.1]);
const pegs = [
  { x: holes[7][0], y: 0.4, c: hex('#ff8a65') },
  { x: holes[13][0], y: 0.5, c: hex('#5cc8ff') },
];

function shade(x, y, aa) {
  // felt background with a soft vignette
  const d = Math.hypot(x - 0.5, y - 0.42);
  let col = mix(hex('#17684e'), hex('#0a3024'), clamp(d * 1.5));
  // board shadow
  const sh = sdRoundRect(x, y, 0.5, 0.53, 0.33, 0.18, 0.06);
  col = mix(col, [0, 0, 0], 0.35 * clamp(1 - (sh + 0.005) / 0.05) * 0.8);
  // board
  const b = sdRoundRect(x, y, 0.5, 0.5, 0.33, 0.18, 0.06);
  const wood = mix(hex('#b9844c'), hex('#7a4b22'), clamp((y - 0.32) / 0.36));
  const grain = 0.05 * Math.sin(x * 90 + Math.sin(y * 40) * 2);
  col = mix(col, wood.map((v) => v * (1 + grain)), clamp(0.5 - b / aa));
  // holes
  for (const [hx, hy] of holes) {
    const h = sdCircle(x, y, hx, hy, 0.011);
    col = mix(col, hex('#2c1a0b'), clamp(0.5 - h / aa));
  }
  // pegs with highlight
  for (const p of pegs) {
    const s = sdCircle(x, y + 0.012, p.x, p.y, 0.028);
    col = mix(col, [0, 0, 0], 0.4 * clamp(0.5 - s / (aa * 3)));
    const pc = sdCircle(x, y, p.x, p.y, 0.026);
    col = mix(col, p.c, clamp(0.5 - pc / aa));
    const hl = sdCircle(x, y, p.x - 0.008, p.y - 0.009, 0.008);
    col = mix(col, [255, 255, 255], 0.6 * clamp(0.5 - hl / aa));
  }
  return col;
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const aa = 1.2 / size;
  const S = 3; // supersampling
  for (let py = 0; py < size; py++)
    for (let qx = 0; qx < size; qx++) {
      let acc = [0, 0, 0];
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          const c = shade((qx + (sx + 0.5) / S) / size, (py + (sy + 0.5) / S) / size, aa);
          acc = acc.map((v, i) => v + c[i]);
        }
      const o = (py * size + qx) * 4;
      px[o] = acc[0] / (S * S);
      px[o + 1] = acc[1] / (S * S);
      px[o + 2] = acc[2] / (S * S);
      px[o + 3] = 255;
    }
  return png(size, px);
}

for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  fs.writeFileSync(path.join(OUT, name), render(size));
  console.log('wrote', name);
}
