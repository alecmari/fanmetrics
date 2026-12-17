'use strict';

// Minimal synchronous ZIP reader/writer used by workspace-transfer.
//
// Scope: a handful of files per bundle, all of them small enough to fit
// comfortably in memory. Streaming would buy us nothing and complicates the
// surface. Produces plain DEFLATE (method=8) entries; the `.zip` output is
// readable by `unzip`, Finder, 7-Zip, and the `yauzl` reader that already
// ships as a transitive dep.
//
// No third-party dep on purpose: `electron-builder` already pulls `yauzl`
// for reading and we do not want to take on a full archiver for writing.
// The PKZIP format is small enough to implement here directly.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { atomicWriteSync } = require('../atomic-write');

// ---- CRC32 (polynomial 0xEDB88320) -----------------------------------------

const _CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = _CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ---- DOS time/date conversion ----------------------------------------------

function dosTime(d) {
  return ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() / 2) & 0x1F);
}
function dosDate(d) {
  return (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
}

// ---- Writer ----------------------------------------------------------------

/**
 * writeZip(outPath, entries)
 *   entries: Array<{ name: string, data: Buffer }>
 *     - `name` uses forward slashes, no leading slash, no `..` components.
 *     - `data` is the uncompressed content.
 *
 * Synchronous; writes the full archive to `outPath`. Returns the total number
 * of bytes written.
 */
function writeZip(outPath, entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dtime = dosTime(now);
  const ddate = dosDate(now);

  for (const entry of entries) {
    const name = String(entry.name).replace(/\\/g, '/').replace(/^\/+/, '');
    if (name.split('/').some((seg) => seg === '..')) {
      throw new Error(`zip: refusing to pack path traversal entry "${entry.name}"`);
    }
    const nameBuf = Buffer.from(name, 'utf8');
    const uncompressed = entry.data || Buffer.alloc(0);
    const compressed = uncompressed.length > 0 ? zlib.deflateRawSync(uncompressed) : Buffer.alloc(0);
    const crc = crc32(uncompressed);
    const method = uncompressed.length > 0 ? 8 : 0;

    // Local File Header
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);              // version needed
    lfh.writeUInt16LE(0x0800, 6);          // general purpose (UTF-8 name)
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dtime, 10);
    lfh.writeUInt16LE(ddate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(uncompressed.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);              // no extra
    parts.push(lfh, nameBuf, compressed);

    // Central Directory entry
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);              // version made by
    cdh.writeUInt16LE(20, 6);              // version needed
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dtime, 12);
    cdh.writeUInt16LE(ddate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(uncompressed.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);              // extra length
    cdh.writeUInt16LE(0, 32);              // comment length
    cdh.writeUInt16LE(0, 34);              // disk #
    cdh.writeUInt16LE(0, 36);              // internal attrs
    cdh.writeUInt32LE(0, 38);              // external attrs
    cdh.writeUInt32LE(offset, 42);         // offset of local header
    central.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const centralStart = offset;
  const centralSize = central.reduce((n, b) => n + b.length, 0);

  // End of Central Directory record
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);               // this disk
  eocd.writeUInt16LE(0, 6);               // disk with central dir
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  eocd.writeUInt16LE(0, 20);              // comment length

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // 2026-09-25 optimize-16 (store audit): atomic — tmp + fsync + rename, so a
  // re-export never destroys the previous file before the new one is whole,
  // and the import's rollback zip is durable before the marker that names it.
  const whole = Buffer.concat([...parts, ...central, eocd]);
  atomicWriteSync(outPath, whole);
  return whole.length;
}

// ---- Reader ----------------------------------------------------------------

function _findEOCD(buf) {
  // EOCD must be within the last 65557 bytes (max comment 65535 + 22).
  const limit = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= limit; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  throw new Error('zip: end-of-central-directory record not found (truncated or not a zip)');
}

/**
 * readZipEntries(zipPath) → Array<{ name: string, data: Buffer }>
 *
 * Decompresses everything eagerly into memory. Fine for our bundles; anything
 * sensitive we'd stream would be broken by the memory cost of the SQLite file
 * anyway.
 */
function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const eocdOff = _findEOCD(buf);
  const total = buf.readUInt16LE(eocdOff + 10);
  const cdStart = buf.readUInt32LE(eocdOff + 16);

  const entries = [];
  let p = cdStart;
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`zip: bad central directory signature at offset ${p}`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');

    // Read local file header to locate actual data
    if (buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new Error(`zip: bad local file header signature for "${name}"`);
    }
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const compressed = buf.slice(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`zip: unsupported compression method ${method} for "${name}"`);
    }

    if (data.length !== uncompSize) {
      throw new Error(`zip: size mismatch for "${name}" (expected ${uncompSize}, got ${data.length})`);
    }
    const actualCrc = crc32(data);
    const expectedCrc = buf.readUInt32LE(p + 16);
    if (actualCrc !== expectedCrc) {
      throw new Error(`zip: CRC mismatch for "${name}"`);
    }

    entries.push({ name, data });

    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

module.exports = { writeZip, readZipEntries, crc32 };
