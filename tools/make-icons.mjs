// Generates the app icons (PNG + SVG) with no dependencies: node tools/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [11, 13, 14], RING = [35, 41, 43], FILL = [47, 143, 131], EDGE = [103, 194, 180];
const N = 8, SHAPE = [0.92, 0.7, 0.85, 0.55, 0.95, 0.6, 0.78, 0.66]; // a lived-in wheel
const SCALE = 0.36; // radius as fraction of size (fits the maskable safe zone)

const poly = (size, fr) => Array.from({ length: N }, (_, i) => {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / N, r = size * SCALE * fr[i];
  return [size / 2 + Math.cos(a) * r, size / 2 + Math.sin(a) * r];
});
const inside = (x, y, p) => {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

function png(size) {
  const outer = poly(size, Array(N).fill(1)), outerIn = poly(size, Array(N).fill(0.95));
  const mid = poly(size, Array(N).fill(0.5)), midIn = poly(size, Array(N).fill(0.47));
  const shape = poly(size, SHAPE), shapeIn = poly(size, SHAPE.map((v) => v - 0.05));
  const SS = 4, raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        let col = BG;
        if ((inside(px, py, outer) && !inside(px, py, outerIn)) || (inside(px, py, mid) && !inside(px, py, midIn))) col = RING;
        if (inside(px, py, shape)) col = inside(px, py, shapeIn) ? FILL : EDGE;
        acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2];
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = acc[0] / SS / SS; raw[o + 1] = acc[1] / SS / SS; raw[o + 2] = acc[2] / SS / SS; raw[o + 3] = 255;
    }
  }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function svg() {
  const s = 512, pts = (p) => p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}"><rect width="${s}" height="${s}" rx="112" fill="#0b0d0e"/>
<polygon points="${pts(poly(s, Array(N).fill(1)))}" fill="none" stroke="#23292b" stroke-width="10"/>
<polygon points="${pts(poly(s, Array(N).fill(0.5)))}" fill="none" stroke="#23292b" stroke-width="7"/>
<polygon points="${pts(poly(s, SHAPE))}" fill="#2f8f83" stroke="#67c2b4" stroke-width="14" stroke-linejoin="round"/></svg>`;
}

mkdirSync(new URL('../icons/', import.meta.url), { recursive: true });
for (const n of [180, 192, 512]) writeFileSync(new URL(`../icons/icon-${n}.png`, import.meta.url), png(n));
writeFileSync(new URL('../icons/icon.svg', import.meta.url), svg());
console.log('icons written');
