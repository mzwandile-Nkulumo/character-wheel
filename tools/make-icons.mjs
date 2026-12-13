// Generates the LifeForge app icons (PNG + SVG) with no dependencies: node tools/make-icons.mjs
// Mark: a tall hexagon (shield) outline with a diamond inside, white on a dark tile.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [30, 32, 35], FG = [242, 242, 240];
// unit coordinates (0..1), centred; sized to sit inside the maskable safe zone
const HEX = [[0.5, 0.16], [0.745, 0.3], [0.745, 0.7], [0.5, 0.84], [0.255, 0.7], [0.255, 0.3]];
const shrink = (p, k) => p.map(([x, y]) => [0.5 + (x - 0.5) * k, 0.5 + (y - 0.5) * k]);
const HEX_IN = shrink(HEX, 0.8);
const DIAMOND = [[0.5, 0.33], [0.6, 0.5], [0.5, 0.67], [0.4, 0.5]];
const scale = (p, s) => p.map(([x, y]) => [x * s, y * s]);
const inside = (x, y, p) => {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

function png(size) {
  const hex = scale(HEX, size), hexIn = scale(HEX_IN, size), dia = scale(DIAMOND, size);
  const SS = 4, raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        const on = (inside(px, py, hex) && !inside(px, py, hexIn)) || inside(px, py, dia);
        const col = on ? FG : BG;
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
  const s = 512, pts = (p) => p.map(([x, y]) => `${(x * s).toFixed(1)},${(y * s).toFixed(1)}`).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}"><rect width="${s}" height="${s}" rx="112" fill="#1e2023"/>
<path d="M${pts(HEX)}Z M${pts(HEX_IN.slice().reverse())}Z" fill="#f2f2f0" fill-rule="evenodd"/>
<polygon points="${pts(DIAMOND)}" fill="#f2f2f0"/></svg>`;
}

mkdirSync(new URL('../icons/', import.meta.url), { recursive: true });
for (const n of [180, 192, 512]) writeFileSync(new URL(`../icons/icon-${n}.png`, import.meta.url), png(n));
writeFileSync(new URL('../icons/icon.svg', import.meta.url), svg());
console.log('icons written');
