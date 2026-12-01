// Renders public/favicon.svg's artwork to build/icon.png (1024×1024, sharp on 4K screens) for the Windows app,
// installer and tray. Pure Node (no image libraries): shapes are rasterised with 4×4 supersampling.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const S = SIZE / 32; // favicon viewBox is 32×32
const SS = 4;

const roundRect = (x, y, w, h, r) => (px, py) => {
  const cx = Math.max(x + r, Math.min(px, x + w - r));
  const cy = Math.max(y + r, Math.min(py, y + h - r));
  return px >= x && px <= x + w && py >= y && py <= y + h && (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
};
const circle = (cx, cy, r) => (px, py) => (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
const polygon = (pts) => (px, py) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// Figures, in favicon units, after its translate(4.5 4.5) scale(0.96).
const t = (f) => (px, py) => f((px - 4.5) / 0.96, (py - 4.5) / 0.96);
const solid = [
  circle(6.5, 4.2, 2.1), roundRect(3.9, 7.4, 5.2, 7.6, 1.7), roundRect(4.4, 13, 1.7, 7.6, 0.85), roundRect(6.9, 13, 1.7, 7.6, 0.85),
  circle(17.5, 4.2, 2.1), polygon([[16, 7.4], [19, 7.4], [20.44, 8.48], [22.3, 15], [12.7, 15], [14.56, 8.48]]),
  roundRect(15.4, 14, 1.6, 6.6, 0.8), roundRect(18, 14, 1.6, 6.6, 0.8),
].map(t);
const divider = t(roundRect(11.35, 4, 1.3, 16.5, 0.65));
const bg = roundRect(0, 0, 32, 32, 9);

const px = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const ux = (x + (sx + 0.5) / SS) / S;
        const uy = (y + (sy + 0.5) / SS) / S;
        if (!bg(ux, uy)) continue;
        const k = (ux + uy) / 64; // diagonal gradient #8b7bff → #4f3fd8
        let cr = 0x8b + (0x4f - 0x8b) * k, cg = 0x7b + (0x3f - 0x7b) * k, cb = 0xff + (0xd8 - 0xff) * k;
        if (solid.some((f) => f(ux, uy))) [cr, cg, cb] = [255, 255, 255];
        else if (divider(ux, uy)) [cr, cg, cb] = [cr + (255 - cr) * 0.45, cg + (255 - cg) * 0.45, cb + (255 - cb) * 0.45];
        r += cr; g += cg; b += cb; a += 1;
      }
    }
    const i = (y * SIZE + x) * 4;
    const n = SS * SS;
    px[i] = a ? r / a : 0;
    px[i + 1] = a ? g / a : 0;
    px[i + 2] = a ? b / a : 0;
    px[i + 3] = (a / n) * 255;
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync('build', { recursive: true });
writeFileSync('build/icon.png', png);
console.log('build/icon.png', png.length, 'bytes');
