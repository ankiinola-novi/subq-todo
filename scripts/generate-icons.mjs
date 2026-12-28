/**
 * Generates the PWA icons with zero dependencies: a minimal PNG encoder
 * (zlib + CRC32) and a tiny anti-aliased rasterizer.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const OUT = join(process.cwd(), 'assets', 'icons');
const BG = [109, 74, 255]; // #6d4aff
const FG = [255, 255, 255]; // #ffffff

/* ---------------- PNG encoding ---------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------------- Rasterizer ---------------- */

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function roundedRectDistance(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - (halfW - radius);
  const qy = Math.abs(y - cy) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy || 1;
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / lengthSq);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function renderIcon(size, { maskable = false } = {}) {
  const pixels = Buffer.alloc(size * size * 4);
  const radius = maskable ? 0 : size * 0.235;
  const margin = maskable ? size * 0.12 : 0;
  const inner = size - margin * 2;
  const strokeWidth = inner * 0.082;

  // Check mark coordinates inside the safe area.
  const p1 = [margin + inner * 0.255, margin + inner * 0.53];
  const p2 = [margin + inner * 0.43, margin + inner * 0.695];
  const p3 = [margin + inner * 0.755, margin + inner * 0.335];

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      let bgAlpha = 1;
      if (!maskable) {
        const dist = roundedRectDistance(px, py, size / 2, size / 2, size / 2, size / 2, radius);
        bgAlpha = clamp01(0.5 - dist);
      }
      const checkDist = Math.min(
        segmentDistance(px, py, p1[0], p1[1], p2[0], p2[1]),
        segmentDistance(px, py, p2[0], p2[1], p3[0], p3[1]),
      );
      const checkAlpha = clamp01(strokeWidth / 2 - checkDist + 0.5);
      // Optional subtle ring around the mark for depth.
      const offset = (y * size + x) * 4;
      const bg = bgAlpha;
      const fg = checkAlpha * bgAlpha;
      pixels[offset] = Math.round(BG[0] * (1 - fg) + FG[0] * fg);
      pixels[offset + 1] = Math.round(BG[1] * (1 - fg) + FG[1] * fg);
      pixels[offset + 2] = Math.round(BG[2] * (1 - fg) + FG[2] * fg);
      pixels[offset + 3] = Math.round(255 * bg);
    }
  }
  return encodePng(size, size, pixels);
}

mkdirSync(OUT, { recursive: true });

const targets = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['icon-1024.png', 1024, {}],
  ['icon-180.png', 180, {}],
  ['icon-maskable-512.png', 512, { maskable: true }],
];

for (const [name, size, options] of targets) {
  writeFileSync(join(OUT, name), renderIcon(size, options));
  // eslint-disable-next-line no-console
  console.log(`wrote assets/icons/${name}`);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Subq Todo">
  <rect width="64" height="64" rx="15" fill="#6d4aff"/>
  <path d="M17 33.5l10 10 20-23" fill="none" stroke="#ffffff" stroke-width="5.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
writeFileSync(join(OUT, 'icon.svg'), svg);
// eslint-disable-next-line no-console
console.log('wrote assets/icons/icon.svg');
