'use strict';

// Minimal read-only ZIP reader for the Files intake engine (PLAN-1.7 §4.2).
// 1.7 Files engine 2026-10-01. Only what sniffing needs: the entry names from
// the central directory (to tell a .docx from a .xlsx from a plain archive)
// and one small entry's bytes (word/document.xml, for the contract check and
// the guess). Never extracts to disk, never follows a name as a path.
//
// A source is { size, readAt(pos, len) -> Promise<Buffer> } so the same code
// reads a Buffer (tests) or an open FileHandle (intake) without loading a
// 50 MB file.

const zlib = require('zlib');

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_ENTRIES = 20000;
const MAX_CD_BYTES = 8 * 1024 * 1024;

function bufferSource(buf) {
  return { size: buf.length, readAt: async (pos, len) => buf.subarray(Math.max(0, pos), Math.min(buf.length, pos + len)) };
}

function fileSource(handle, size) {
  return {
    size,
    readAt: async (pos, len) => {
      const n = Math.max(0, Math.min(len, size - pos));
      const out = Buffer.alloc(n);
      if (n) await handle.read(out, 0, n, pos);
      return out;
    },
  };
}

// The End Of Central Directory record: within the last 64 KB + 22 bytes.
async function _eocd(src) {
  const len = Math.min(src.size, 65535 + 22);
  const tail = await src.readAt(src.size - len, len);
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== EOCD_SIG) continue;
    return { count: tail.readUInt16LE(i + 10), cdSize: tail.readUInt32LE(i + 12), cdOffset: tail.readUInt32LE(i + 16) };
  }
  return null;
}

/**
 * Entry list, or null when the central directory is missing or damaged (a
 * truncated download): [{ name, method, flags, compressedSize, size, localOffset }].
 */
async function listEntries(src) {
  if (!src || src.size < 22) return null;
  const e = await _eocd(src);
  if (!e || e.cdSize > MAX_CD_BYTES || e.cdOffset + e.cdSize > src.size) return null;
  const cd = await src.readAt(e.cdOffset, e.cdSize);
  const out = [];
  let p = 0;
  while (p + 46 <= cd.length && out.length < MAX_ENTRIES) {
    if (cd.readUInt32LE(p) !== CDH_SIG) return out.length ? out : null;
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    if (p + 46 + nameLen > cd.length) break;
    out.push({
      name: cd.toString('utf8', p + 46, p + 46 + nameLen),
      flags: cd.readUInt16LE(p + 8),
      method: cd.readUInt16LE(p + 10),
      compressedSize: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      localOffset: cd.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One entry's bytes (stored or deflated), capped; null when it can't be read. */
async function readEntry(src, entry, maxBytes = 4 * 1024 * 1024) {
  if (!entry || entry.flags & 1 || entry.compressedSize > maxBytes || entry.size > maxBytes) return null;
  const lfh = await src.readAt(entry.localOffset, 30);
  if (lfh.length < 30 || lfh.readUInt32LE(0) !== LFH_SIG) return null;
  const start = entry.localOffset + 30 + lfh.readUInt16LE(26) + lfh.readUInt16LE(28);
  const raw = await src.readAt(start, entry.compressedSize);
  if (raw.length !== entry.compressedSize) return null;
  try {
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: maxBytes });
  } catch (_) { /* damaged entry */ }
  return null;
}

module.exports = { bufferSource, fileSource, listEntries, readEntry };
