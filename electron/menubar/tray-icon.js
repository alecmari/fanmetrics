'use strict';

// ---------------------------------------------------------------------------
// U20 — the menu-bar template icon, drawn in code.
//
// A macOS template image is black + alpha; the system tints it for light/dark
// menu bars. Three rising bars on a 16pt grid, rendered at 2x (32×32 px) and
// handed to nativeImage with scaleFactor 2. Generated rather than shipped as a
// binary asset so there is nothing to package and the glyph is reviewable.
// ---------------------------------------------------------------------------

const zlib = require('zlib');

const SIZE = 32; // px at 2x → 16pt

// Bars in 2x pixel space: [x0, x1) × [y0, 28). Rounded-off by a 1px alpha edge.
const BARS = [
  { x0: 5, x1: 10, y0: 18 },
  { x0: 13, x1: 18, y0: 11 },
  { x0: 21, x1: 26, y0: 5 },
];
const BASE_Y = 27;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function alphaAt(x, y) {
  for (const b of BARS) {
    if (x >= b.x0 && x < b.x1 && y >= b.y0 && y <= BASE_Y) {
      // Soften the top corners by one pixel.
      const corner = y === b.y0 && (x === b.x0 || x === b.x1 - 1);
      return corner ? 110 : 255;
    }
  }
  return 0;
}

/** RGBA PNG bytes for the template glyph (black, alpha-shaped). */
function trayIconPng() {
  const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
  let o = 0;
  for (let y = 0; y < SIZE; y += 1) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < SIZE; x += 1) {
      raw[o++] = 0; raw[o++] = 0; raw[o++] = 0;
      raw[o++] = alphaAt(x, y);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A template nativeImage, or null when nativeImage cannot build one. */
function createTrayImage(nativeImage) {
  try {
    const img = nativeImage.createFromBuffer(trayIconPng(), { scaleFactor: 2 });
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return null;
    if (typeof img.setTemplateImage === 'function') img.setTemplateImage(true);
    return img;
  } catch (_) {
    return null;
  }
}

module.exports = { trayIconPng, createTrayImage, TRAY_ICON_SIZE_PX: SIZE };
