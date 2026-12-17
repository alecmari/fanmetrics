'use strict';

// Real file type from the bytes, never the name (PLAN-1.7 §4.2 gate 1,
// §11.1 "wrong or missing extension"). 1.7 Files engine 2026-10-01.
//
// sniffBytes(head, { tail?, size?, name? }) -> result      sync, first/last bytes only
// sniffSource(src, { name? })               -> Promise<result>  adds the container look-inside
// sniffFile(absPath, { name? })             -> Promise<result>
// imageSize(head)                           -> { width, height } | null
//
// result = { kind, mime, family, allowed, encrypted?, lock?, restricted?, damaged? }
//   A PDF's encryption is decided by sniffSource (pdf-encrypt.js), never by
//   the first/last bytes alone: encrypted + lock 'password' needs a password;
//   lock 'unknown' is encrypted in a way the check can't open; restricted is
//   an owner-password-only PDF, which opens freely and is allowed.
//   family: image | pdf | office | text | archive | audio | video | app | markup | unknown
//   kind:   pdf png jpeg heic webp gif tiff docx xlsx pptx pages key numbers doc xls ppt
//           csv tsv ics eml txt md rtf | zip rar 7z gzip bzip2 xz tar pkg dmg epub
//           | audio | video | app | markup | bmp psd avif | unknown
//
// The name is used only to break a tie the bytes can't (plain text vs
// Markdown). A PDF called photo.jpg is a PDF; a file with no extension is
// still recognised.

const fs = require('fs');
const { bufferSource, fileSource, listEntries } = require('./zip');
const { pdfEncryption } = require('./pdf-encrypt');

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 64 * 1024;

const KINDS = Object.freeze({
  pdf: ['application/pdf', 'pdf'],
  png: ['image/png', 'image'],
  jpeg: ['image/jpeg', 'image'],
  heic: ['image/heic', 'image'],
  webp: ['image/webp', 'image'],
  gif: ['image/gif', 'image'],
  tiff: ['image/tiff', 'image'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'office'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'office'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'office'],
  pages: ['application/vnd.apple.pages', 'office'],
  key: ['application/vnd.apple.keynote', 'office'],
  numbers: ['application/vnd.apple.numbers', 'office'],
  doc: ['application/msword', 'office'],
  xls: ['application/vnd.ms-excel', 'office'],
  ppt: ['application/vnd.ms-powerpoint', 'office'],
  csv: ['text/csv', 'text'],
  tsv: ['text/tab-separated-values', 'text'],
  ics: ['text/calendar', 'text'],
  eml: ['message/rfc822', 'text'],
  txt: ['text/plain', 'text'],
  md: ['text/markdown', 'text'],
  rtf: ['application/rtf', 'text'],
  zip: ['application/zip', 'archive'],
  rar: ['application/vnd.rar', 'archive'],
  '7z': ['application/x-7z-compressed', 'archive'],
  gzip: ['application/gzip', 'archive'],
  bzip2: ['application/x-bzip2', 'archive'],
  xz: ['application/x-xz', 'archive'],
  tar: ['application/x-tar', 'archive'],
  epub: ['application/epub+zip', 'archive'],
  pkg: ['application/x-xar', 'app'],
  dmg: ['application/x-apple-diskimage', 'app'],
  app: ['application/octet-stream', 'app'],
  audio: ['audio/*', 'audio'],
  video: ['video/*', 'video'],
  markup: ['text/html', 'markup'],
  bmp: ['image/bmp', 'unknown'],
  psd: ['image/vnd.adobe.photoshop', 'unknown'],
  avif: ['image/avif', 'unknown'],
  unknown: ['application/octet-stream', 'unknown'],
});

const ALLOWED_KINDS = Object.freeze(['pdf', 'png', 'jpeg', 'heic', 'webp', 'gif', 'tiff',
  'docx', 'xlsx', 'pptx', 'pages', 'key', 'numbers', 'doc', 'xls', 'ppt',
  'csv', 'tsv', 'ics', 'eml', 'txt', 'md', 'rtf']);

function _result(kind, extra = {}) {
  const [mime, family] = KINDS[kind] || KINDS.unknown;
  const out = { kind, mime, family, allowed: ALLOWED_KINDS.includes(kind), ...extra };
  if (out.encrypted || out.damaged) out.allowed = false;
  return out;
}

const HEIC_BRANDS = /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/;
const AUDIO_BRANDS = /^(M4A |M4B |M4P |F4A |F4B )$/;
const VIDEO_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'mp71', 'qt\u0020\u0020', 'M4V\u0020', 'M4VH',
  'M4VP', 'avc1', 'dash', 'msnv', 'MSNV', 'mmp4', 'XAVC', 'MQT\u0020', 'CAEP', 'f4v\u0020', 'F4V\u0020', 'f4p\u0020', 'F4P\u0020']);
const VIDEO_BRAND_FAMILIES = /^(3gp\d|3g2[a-c]|3ge\d|3gg\d|ND[SX][CHMPS]|da[0-3][a-z])$/;

function _ftyp(b) {
  if (b.length < 12 || b.toString('latin1', 4, 8) !== 'ftyp') return null;
  const major = b.toString('latin1', 8, 12);
  const boxLen = Math.min(b.readUInt32BE(0), b.length, 256);
  const brands = [major];
  for (let i = 16; i + 4 <= boxLen; i += 4) brands.push(b.toString('latin1', i, i + 4));
  if (brands.includes('avif') || brands.includes('avis')) return 'avif';
  if (brands.some((x) => HEIC_BRANDS.test(x))) return 'heic';
  if (AUDIO_BRANDS.test(major)) return 'audio';
  // Only known movie brands are video: an unknown major brand (a Canon CR3
  // raw photo is 'crx ' + 'isom') is not refused as "link the release".
  if (VIDEO_BRANDS.has(major) || VIDEO_BRAND_FAMILIES.test(major)) return 'video';
  return 'unknown';
}

function _isTar(b) { return b.length >= 262 && b.toString('latin1', 257, 262) === 'ustar'; }

// Bytes that never appear in text (NUL and most C0 controls; tab, LF, FF, CR, ESC allowed).
// eslint-disable-next-line no-control-regex
const BINARY_RE = /[\u0000-\u0008\u000E-\u001A\u001C-\u001F]/;

function _decodeText(b) {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.from(b.subarray(2, b.length - (b.length % 2)));
    return swapped.swap16().toString('utf16le');
  }
  const start = (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) ? 3 : 0;
  // A UTF-8 character cut at the end of the head buffer is not binary.
  for (let cut = 0; cut <= 3 && cut < b.length; cut += 1) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(start, b.length - cut)); } catch (_) { /* try shorter */ }
  }
  return b.toString('latin1', start); // Windows-1252 / Latin-1 text
}

const EMAIL_KEYS = /^(from|to|subject|date|message-id|received|return-path|mime-version|delivered-to|reply-to|cc|content-type|x-[a-z0-9-]+)$/i;

function _isEmail(s) {
  const lines = s.split(/\r?\n/);
  let headers = 0;
  let strong = false;
  for (let i = 0; i < lines.length && i < 200; i += 1) {
    const line = lines[i];
    if (line === '') break;
    if (/^[ \t]/.test(line)) { if (!headers) return false; continue; } // folded header
    const m = /^([A-Za-z][A-Za-z0-9-]*):[ \t]?/.exec(line);
    if (!m) return false;
    if (EMAIL_KEYS.test(m[1])) headers += 1;
    if (/^(from|received|return-path|message-id)$/i.test(m[1])) strong = true;
  }
  return headers >= 2 && strong;
}

// Field count per line for one delimiter, ignoring delimiters inside quotes.
function _fields(line, d) {
  let n = 1;
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === d && !q) n += 1;
  }
  return n;
}

function _delimited(s, truncated) {
  let lines = s.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (truncated && lines.length > 2) lines = lines.slice(0, -1); // the last line may be cut
  lines = lines.slice(0, 25);
  if (lines.length < 2) return null;
  for (const [d, kind] of [['\t', 'tsv'], [',', 'csv'], [';', 'csv']]) {
    const counts = lines.map((l) => _fields(l, d));
    if (counts[0] < 2) continue;
    const same = counts.filter((c) => c === counts[0]).length;
    if (same === lines.length || (lines.length >= 5 && same / lines.length >= 0.9)) {
      // Two lines of prose with one comma each are not a table: the header
      // row of a real table has no sentence punctuation.
      if (lines.length === 2 && /[.!?]\s/.test(lines[0])) continue;
      return kind;
    }
  }
  return null;
}

function _markdownish(s) {
  let n = 0;
  if (/^#{1,6}\s+\S/m.test(s)) n += 1;
  if (/^\s*[-*+]\s+\S/m.test(s)) n += 1;
  if (/\[[^\]\n]+\]\([^)\s]+\)/.test(s)) n += 1;
  if (/^```/m.test(s)) n += 1;
  if (/\*\*[^*\n]+\*\*/.test(s)) n += 1;
  return n;
}

function _text(b, { name, truncated }) {
  const s = _decodeText(b);
  if (BINARY_RE.test(s.slice(0, 8192))) return null;
  const t = s.replace(/^\uFEFF/, '');
  const lead = t.replace(/^\s+/, '');
  if (/^\{\\rtf/.test(lead)) return 'rtf';
  if (/^BEGIN:VCALENDAR/i.test(lead)) return 'ics';
  if (/^(<\?xml|<!doctype\s+html|<html|<svg|<head|<body)/i.test(lead)) return 'markup';
  if (/^#!/.test(t)) return 'app';
  if (_isEmail(t)) return 'eml';
  const table = _delimited(t, truncated);
  if (table) return table;
  const ext = String(name || '').toLowerCase().match(/\.(md|markdown)$/);
  if (ext || _markdownish(t) >= 2) return 'md';
  return 'txt';
}

function _pdfLead(pre) {
  if (!pre.length) return true;
  // Text before %PDF- (a note that mentions it, accented Mac prose included)
  // is a text file: valid UTF-8 with no control bytes is never junk.
  try {
    const u = new TextDecoder('utf-8', { fatal: true }).decode(pre);
    if (!BINARY_RE.test(u) && u.trim() !== '') return false;
  } catch (_) { /* not UTF-8: Latin-1 text or binary junk */ }
  const s = pre.toString('latin1');
  if (s.trim() === '' || BINARY_RE.test(s)) return true;
  // Latin-1 / Windows-1252 prose: mostly printable ASCII with words in it.
  const printable = (s.match(/[\x20-\x7e\t\r\n]/g) || []).length / s.length;
  return !(printable >= 0.7 && /[A-Za-z]{2}/.test(s));
}

function _pdfTail(tail) {
  if (!tail || !tail.length) return {};
  const s = tail.toString('latin1');
  const out = {};
  if (!s.slice(-2048).includes('%%EOF')) out.damaged = true;
  return out;
}

/**
 * The type from the first bytes (and, for a PDF, the last). A ZIP or OLE
 * container comes back as kind 'zip' / 'ole' with needsContainer: true until
 * sniffSource looks inside.
 */
function sniffBytes(head, { tail = null, size = null, name = null } = {}) {
  const b = Buffer.isBuffer(head) ? head : Buffer.from(head || []);
  if (!b.length) return _result('unknown', { empty: true });
  const at = (sig, off = 0) => b.length >= off + sig.length && sig.every((v, i) => b[off + i] === v);
  const ascii = (off, len) => b.toString('latin1', off, off + len);

  // A PDF starts with %PDF-; readers allow junk before it within 1 KB, but
  // only binary or blank junk (a text file that mentions %PDF- is text).
  const pdfAt = b.subarray(0, 1024).indexOf('%PDF-');
  if (pdfAt !== -1 && _pdfLead(b.subarray(0, pdfAt))) return _result('pdf', _pdfTail(tail || (size != null && size <= b.length ? b : null)));
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return _result('png');
  if (at([0xff, 0xd8, 0xff])) return _result('jpeg');
  if (ascii(0, 4) === 'GIF8') return _result('gif');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return _result('webp');
  if (at([0x49, 0x49, 0x2a, 0x00]) || at([0x4d, 0x4d, 0x00, 0x2a])) return _result('tiff');
  const ft = _ftyp(b);
  if (ft) return _result(ft);
  if (at([0x50, 0x4b, 0x03, 0x04])) return _result('zip', { needsContainer: true });
  if (at([0x50, 0x4b, 0x05, 0x06]) || at([0x50, 0x4b, 0x07, 0x08])) return _result('zip');
  if (at([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return _result('unknown', { ole: true, needsContainer: true });
  if (ascii(0, 6) === 'Rar!\x1a\x07') return _result('rar');
  if (at([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return _result('7z');
  if (at([0x1f, 0x8b])) return _result('gzip');
  if (ascii(0, 3) === 'BZh') return _result('bzip2');
  if (at([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return _result('xz');
  if (_isTar(b)) return _result('tar');
  if (ascii(0, 4) === 'xar!') return _result('pkg');
  if (tail && tail.length >= 512 && tail.toString('latin1', tail.length - 512, tail.length - 508) === 'koly') return _result('dmg');
  // Mach-O (thin and fat), ELF, Windows PE.
  if ([[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe],
    [0xca, 0xfe, 0xba, 0xbe], [0x7f, 0x45, 0x4c, 0x46]].some((s) => at(s)) || ascii(0, 2) === 'MZ') return _result('app');
  // Audio.
  if (ascii(0, 3) === 'ID3' || ascii(0, 4) === 'fLaC' || ascii(0, 4) === 'OggS' || ascii(0, 4) === 'caff'
    || (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE')
    || (ascii(0, 4) === 'FORM' && /^AIF[FC]$/.test(ascii(8, 4)))
    || (b[0] === 0xff && b.length > 1 && b[1] !== 0xfe && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return _result('audio');
  // Video.
  if ((ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'AVI ') || at([0x1a, 0x45, 0xdf, 0xa3]) || ascii(0, 3) === 'FLV'
    || /^(moov|mdat|wide|free|skip|pnot)$/.test(ascii(4, 4))) return _result('video');
  if (ascii(0, 2) === 'BM' && b.length >= 26 && b.readUInt32LE(2) === (size ?? b.readUInt32LE(2))) return _result('bmp');
  if (ascii(0, 4) === '8BPS') return _result('psd');
  const t = _text(b, { name, truncated: size == null || size > b.length });
  return _result(t || 'unknown');
}

// Stream names inside an OLE (Compound File) container.
const OLE_NAMES = [['EncryptedPackage', 'encrypted'], ['WordDocument', 'doc'], ['Workbook', 'xls'], ['Book', 'xls'],
  ['PowerPoint Document', 'ppt']];
const OLE_MAX_READ = 4 * 1024 * 1024; // directory + FAT reads, whatever the file size
const OLE_END = 0xfffffffe;

/**
 * The Compound File directory, read through its FAT chain only (never the
 * whole file): [{ name, start, size }] or null when the header is not sane.
 */
async function _oleDirectory(src) {
  const h = await src.readAt(0, 512);
  if (h.length < 512 || h.readUInt16LE(0x1c) !== 0xfffe) return null;
  const shift = h.readUInt16LE(0x1e);
  if (shift !== 9 && shift !== 12) return null;
  const sec = 1 << shift;
  const perSec = sec / 4;
  let budget = OLE_MAX_READ;
  const readSector = async (id) => {
    budget -= sec;
    if (budget < 0 || id < 0 || (id + 1) * sec >= src.size + sec) throw new Error('ole bounds');
    return src.readAt((id + 1) * sec, sec);
  };
  // FAT sector ids: 109 in the header, the rest down the DIFAT chain.
  const difat = [];
  for (let i = 0; i < 109; i += 1) difat.push(h.readUInt32LE(0x4c + i * 4));
  let next = h.readUInt32LE(0x44);
  for (let hops = 0; next < OLE_END && hops < 64; hops += 1) {
    const d = await readSector(next);
    for (let i = 0; i < perSec - 1; i += 1) difat.push(d.readUInt32LE(i * 4));
    next = d.readUInt32LE((perSec - 1) * 4);
  }
  const fatCache = new Map();
  const fatNext = async (id) => {
    const k = Math.floor(id / perSec);
    const fid = difat[k];
    if (fid == null || fid >= OLE_END) throw new Error('ole fat');
    if (!fatCache.has(fid)) fatCache.set(fid, await readSector(fid));
    return fatCache.get(fid).readUInt32LE((id % perSec) * 4);
  };
  const out = [];
  const seen = new Set();
  for (let id = h.readUInt32LE(0x30); id < OLE_END && out.length < 4096; id = await fatNext(id)) {
    if (seen.has(id)) throw new Error('ole loop');
    seen.add(id);
    const d = await readSector(id);
    for (let off = 0; off + 128 <= d.length; off += 128) {
      const len = d.readUInt16LE(off + 0x40);
      const type = d[off + 0x42];
      if (!type || len < 2 || len > 64) continue;
      out.push({ name: d.toString('utf16le', off, off + len - 2), type, start: d.readUInt32LE(off + 0x74), size: d.readUInt32LE(off + 0x78) });
    }
  }
  return { entries: out, sec, readSector };
}

// Password-protected legacy Office: the Word FIB fEncrypted bit, an Excel
// FILEPASS record after BOF, a PowerPoint EncryptedSummary stream.
async function _oleEncrypted(dir, kind) {
  const entry = (n) => dir.entries.find((e) => e.name === n);
  if (kind === 'ppt') return !!entry('EncryptedSummary');
  const stream = kind === 'doc' ? entry('WordDocument') : entry('Workbook') || entry('Book');
  if (!stream || stream.size < 4096 || stream.start >= OLE_END) return false; // tiny streams live in the mini stream
  const first = await dir.readSector(stream.start);
  if (kind === 'doc') return first.length >= 12 && (first.readUInt16LE(0x0a) & 0x0100) !== 0;
  for (let p = 0, i = 0; p + 4 <= first.length && i < 32; i += 1) {
    const type = first.readUInt16LE(p);
    if (type === 0x002f) return true;
    if (type === 0x000a) return false; // EOF of the globals before any FILEPASS
    p += 4 + first.readUInt16LE(p + 2);
  }
  return false;
}

function _oleKindFromNames(has) {
  for (const [n, kind] of OLE_NAMES) if (has(n)) return kind;
  return null;
}

async function _oleKind(src, head, tail) {
  let dir = null;
  try { dir = await _oleDirectory(src); } catch (_) { dir = null; }
  if (dir) {
    const kind = _oleKindFromNames((n) => dir.entries.some((e) => e.name === n));
    if (kind === 'encrypted') return _result('docx', { encrypted: true });
    if (!kind) return _result('unknown');
    let enc = false;
    try { enc = await _oleEncrypted(dir, kind); } catch (_) { enc = false; }
    return _result(kind, enc ? { encrypted: true } : {});
  }
  // A header we can't walk: look for the names in the bytes we already have.
  const buf = Buffer.concat([head, tail]);
  const kind = _oleKindFromNames((n) => buf.indexOf(Buffer.from(n, 'utf16le')) !== -1);
  if (kind === 'encrypted') return _result('docx', { encrypted: true });
  return _result(kind || 'unknown');
}

async function _zipKind(src) {
  const entries = await listEntries(src);
  if (!entries) return _result('zip', { damaged: true });
  const names = entries.map((e) => e.name);
  const has = (p) => names.some((n) => n.startsWith(p));
  if (names[0] === 'mimetype' || names.includes('mimetype')) {
    const mt = entries.find((e) => e.name === 'mimetype');
    if (mt && mt.size < 100) {
      const lfh = await src.readAt(mt.localOffset, 30);
      const start = mt.localOffset + 30 + lfh.readUInt16LE(26) + lfh.readUInt16LE(28);
      const v = (await src.readAt(start, mt.compressedSize)).toString('latin1');
      if (v === 'application/epub+zip') return _result('epub');
    }
  }
  if (names.includes('[Content_Types].xml')) {
    if (has('word/')) return _result('docx');
    if (has('xl/')) return _result('xlsx');
    if (has('ppt/')) return _result('pptx');
  }
  if (has('Index/') || names.includes('index.xml') || names.includes('Index.zip')) {
    if (has('Index/Slide') || has('Index/MasterSlide')) return _result('key');
    if (has('Index/CalculationEngine') || has('Index/Tables/')) return _result('numbers');
    return _result('pages');
  }
  return _result('zip');
}

/** Full sniff of a byte source ({ size, readAt }), including a look inside containers. */
async function sniffSource(src, { name = null } = {}) {
  const head = await src.readAt(0, Math.min(src.size, HEAD_BYTES));
  const tail = src.size > HEAD_BYTES ? await src.readAt(src.size - TAIL_BYTES, TAIL_BYTES) : head;
  const first = sniffBytes(head, { tail, size: src.size, name });
  if (first.kind === 'pdf') return _result('pdf', { ...first, ...(await pdfEncryption(src)) });
  if (!first.needsContainer) return first;
  if (first.ole) return _oleKind(src, head, tail); // bounded: header, FAT and directory sectors only
  return _zipKind(src);
}

async function sniffFile(absPath, { name = null } = {}) {
  const fh = await fs.promises.open(absPath, 'r');
  try {
    const st = await fh.stat();
    return await sniffSource(fileSource(fh, st.size), { name });
  } finally {
    await fh.close();
  }
}

function sniffBuffer(buf, opts = {}) { return sniffSource(bufferSource(buf), opts); }

/** Pixel size from the header, for PNG, GIF, JPEG, WebP and HEIC (largest ispe box). */
function imageSize(head) {
  const b = Buffer.isBuffer(head) ? head : Buffer.from(head || []);
  try {
    if (b.length >= 24 && b[0] === 0x89 && b.toString('latin1', 12, 16) === 'IHDR') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.length >= 10 && b.toString('latin1', 0, 4) === 'GIF8') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
      const chunk = b.toString('latin1', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (chunk === 'VP8L') { const v = b.readUInt32LE(21); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let p = 2;
      while (p + 9 < b.length) {
        if (b[p] !== 0xff) { p += 1; continue; }
        const m = b[p + 1];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { p += m === 0xff ? 1 : 2; continue; }
        const len = b.readUInt16BE(p + 2);
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { width: b.readUInt16BE(p + 7), height: b.readUInt16BE(p + 5) };
        p += 2 + len;
      }
    }
    if (_ftyp(b) === 'heic') {
      let best = null;
      for (let i = b.indexOf('ispe'); i !== -1 && i + 16 <= b.length; i = b.indexOf('ispe', i + 4)) {
        const w = b.readUInt32BE(i + 8);
        const h = b.readUInt32BE(i + 12);
        if (!best || w * h > best.width * best.height) best = { width: w, height: h };
      }
      return best;
    }
  } catch (_) { /* truncated header */ }
  return null;
}

module.exports = {
  ALLOWED_KINDS, KINDS, HEAD_BYTES, TAIL_BYTES,
  sniffBytes, sniffSource, sniffFile, sniffBuffer, imageSize,
};
