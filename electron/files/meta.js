'use strict';

// Cheap facts the guess can use (PLAN-1.7 §4.2 "Guessing what a file is").
// 1.7 Files engine 2026-10-01. Everything here is best-effort and bounded:
// a file that doesn't give up its text or date quickly simply has none (a
// scanned PDF claims no text, §11.1).
//
// exifDate(buf)                  -> { date: 'YYYY-MM-DD', tag } | null   (JPEG / TIFF / HEIC: any 'Exif\0\0' + TIFF block in buf)
// pdfFirstText(src, maxChars?)   -> Promise<string>    text of the first content stream that has any
// docxText(src, maxChars?)       -> Promise<string>    word/document.xml, tags stripped
// plainText(buf, maxChars?)      -> string             head of a text file (BOM / UTF-16 aware)
// emlParts(buf)                  -> { from, fromAddress, subject, date, text, attachments: [{ name, mime, bytes }], skipped }
//                                   bounded MIME walk (plan §11.1): base64 / quoted-printable, at most
//                                   MAX_EML_PARTS leaf parts, nesting depth 5; an attachment over 50 MB is
//                                   skipped and counted, never truncated
// pdfPageCount(buf)              -> number | null      only when every page object is visible (no object
//                                   streams): a count that might be wrong is not given

const zlib = require('zlib');
const { listEntries, readEntry } = require('./zip');

const PDF_SCAN_BYTES = 1024 * 1024;
const MAX_STREAMS = 40;

// ---- EXIF --------------------------------------------------------------------
function _tiffDate(t) {
  if (t.length < 8) return null;
  const le = t.toString('latin1', 0, 2) === 'II';
  if (!le && t.toString('latin1', 0, 2) !== 'MM') return null;
  const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  const ascii = (o, n) => {
    const at = n > 4 ? u32(o) : o;
    if (at + n > t.length) return null;
    return t.toString('latin1', at, at + n).replace(/\0+$/, '');
  };
  const ifd = (off) => {
    const out = new Map();
    if (off + 2 > t.length) return out;
    const n = Math.min(u16(off), 500);
    for (let i = 0; i < n; i += 1) {
      const e = off + 2 + i * 12;
      if (e + 12 > t.length) break;
      out.set(u16(e), { type: u16(e + 2), count: u32(e + 4), valueAt: e + 8 });
    }
    return out;
  };
  const read = (entries, tag) => {
    const e = entries.get(tag);
    return e && e.type === 2 ? ascii(e.valueAt, e.count) : null;
  };
  const ifd0 = ifd(u32(4));
  const exifPtr = ifd0.get(0x8769);
  const exif = exifPtr ? ifd(u32(exifPtr.valueAt)) : new Map();
  for (const [entries, tag, name] of [[exif, 0x9003, 'DateTimeOriginal'], [exif, 0x9004, 'DateTimeDigitized'], [ifd0, 0x0132, 'DateTime']]) {
    const v = read(entries, tag);
    const m = v && /^(\d{4}):(\d{2}):(\d{2})/.exec(v);
    if (!m || m[1] === '0000') continue;
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    if (Number.isNaN(Date.parse(`${iso}T00:00:00Z`))) continue;
    return { date: iso, tag: name };
  }
  return null;
}

function exifDate(buf) {
  if (!buf || !buf.length) return null;
  try {
    // A bare TIFF file is itself the EXIF block.
    if (/^(II\*\0|MM\0\*)$/.test(buf.toString('latin1', 0, 4))) return _tiffDate(buf);
    const marker = Buffer.from('Exif\0\0', 'latin1');
    for (let i = buf.indexOf(marker); i !== -1; i = buf.indexOf(marker, i + 6)) {
      const r = _tiffDate(buf.subarray(i + 6));
      if (r) return r;
    }
  } catch (_) { /* damaged EXIF */ }
  return null;
}

// ---- PDF ---------------------------------------------------------------------
function _pdfString(s, i) {
  // s[i] === '('; returns [text, nextIndex]
  let depth = 0;
  let out = '';
  for (let j = i; j < s.length; j += 1) {
    const c = s[j];
    if (c === '\\') {
      const n = s[j + 1];
      const map = { n: '\n', r: '\n', t: ' ', b: '', f: '', '(': '(', ')': ')', '\\': '\\' };
      if (n in map) { out += map[n]; j += 1; continue; }
      const oct = /^[0-7]{1,3}/.exec(s.slice(j + 1, j + 4));
      if (oct) { out += String.fromCharCode(parseInt(oct[0], 8)); j += oct[0].length; continue; }
      j += 1;
      continue;
    }
    if (c === '(') { depth += 1; if (depth === 1) continue; }
    if (c === ')') { depth -= 1; if (depth === 0) return [out, j + 1]; }
    out += c;
  }
  return [out, s.length];
}

function _contentText(s) {
  if (!/\bBT\b/.test(s) || !/T[Jj]/.test(s)) return '';
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '(') {
      const [t, next] = _pdfString(s, i);
      out += t;
      i = next - 1;
    } else if (c === 'T' && (s[i + 1] === '*' || ((s[i + 1] === 'd' || s[i + 1] === 'D') && /\s/.test(s[i - 1] || ' ')))) {
      out += '\n';
    } else if (c === 'E' && s[i + 1] === 'T') {
      out += '\n';
    }
  }
  // Keep printable text only (custom-encoded fonts come out as noise).
  return out.replace(/[^\p{L}\p{N}\p{P}\p{Zs}\n]/gu, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
}

/** Text of the first page-like content stream (FlateDecode or unfiltered), bounded. */
async function pdfFirstText(src, maxChars = 2000) {
  const buf = await src.readAt(0, Math.min(src.size, PDF_SCAN_BYTES));
  const s = buf.toString('latin1');
  let out = '';
  let streams = 0;
  for (let at = s.indexOf('stream'); at !== -1 && streams < MAX_STREAMS; at = s.indexOf('stream', at + 6)) {
    if (s.slice(at - 3, at) === 'end') continue;
    const dictStart = s.lastIndexOf('<<', at);
    const dict = dictStart === -1 ? '' : s.slice(dictStart, at);
    let start = at + 6;
    if (s[start] === '\r') start += 1;
    if (s[start] === '\n') start += 1;
    const end = s.indexOf('endstream', start);
    if (end === -1) break;
    streams += 1;
    if (/\/Subtype\s*\/Image|\/FontFile|\/Length1|\/Type\s*\/(XRef|ObjStm|Metadata)/.test(dict)) continue;
    let data = buf.subarray(start, end);
    if (/\/Filter/.test(dict)) {
      if (!/\/Filter\s*(\[\s*)?\/FlateDecode\s*\]?/.test(dict)) continue;
      try { data = zlib.inflateSync(data, { maxOutputLength: 2 * 1024 * 1024, finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch (_) { continue; }
    }
    const text = _contentText(data.toString('latin1'));
    if (text) {
      out += (out ? '\n' : '') + text;
      if (out.length >= 40) break; // the first page is enough
    }
  }
  return out.slice(0, maxChars);
}

// ---- DOCX / plain text -------------------------------------------------------
async function docxText(src, maxChars = 4000) {
  const entries = await listEntries(src);
  const doc = entries && entries.find((e) => e.name === 'word/document.xml');
  const xml = doc && await readEntry(src, doc);
  if (!xml) return '';
  return xml.toString('utf8')
    .replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, ' ').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').trim().slice(0, maxChars);
}

function plainText(buf, maxChars = 4000) {
  if (!buf || !buf.length) return '';
  let s;
  if (buf[0] === 0xff && buf[1] === 0xfe) s = buf.toString('utf16le', 2);
  else s = buf.toString('utf8').replace(/^\uFEFF/, '');
  // RTF: drop control words and groups, keep the words.
  if (/^\{\\rtf/.test(s)) s = s.replace(/\\[a-z]+-?\d* ?/gi, ' ').replace(/[{}]/g, '');
  return s.slice(0, maxChars);
}

// ---- email (.eml) -------------------------------------------------------------
const MAX_EML_PARTS = 20;
const MAX_EML_DEPTH = 5;
const MAX_PART_BYTES = 50 * 1024 * 1024;

// RFC 2047 encoded words ("=?utf-8?B?...?=" / "?Q?"); unknown charsets read as latin1.
function _words(v) {
  return String(v || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, txt) => {
    const b = /b/i.test(enc) ? Buffer.from(txt, 'base64')
      : Buffer.from(txt.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    return /^utf-?8$/i.test(cs) ? b.toString('utf8') : b.toString('latin1');
  });
}
function _headers(text) {
  const out = {};
  for (const line of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
    if (m && !Object.hasOwn(out, m[1].toLowerCase())) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}
// RFC 2231 continuations: key*0*=utf-8''Liberty%20Hall%20; key*1*=rider.pdf
// (or key*0="..."; key*1="..."), joined in order before decoding.
function _paramContinued(v, key) {
  const re = new RegExp(`(?:^|;)\\s*${key}\\*(\\d{1,2})(\\*?)=\\s*("([^"]*)"|[^;\\s]+)`, 'gi');
  const parts = [];
  for (let m = re.exec(v); m; m = re.exec(v)) parts.push({ n: Number(m[1]), enc: m[2] === '*', val: m[4] != null ? m[4] : m[3] });
  if (!parts.length) return null;
  parts.sort((a, b) => a.n - b.n);
  let charset = null;
  const bytes = [];
  for (const p of parts) {
    let val = p.val;
    if (p.enc && p.n === 0) {
      const ext = /^([^']*)'[^']*'(.*)$/.exec(val);
      if (ext) { charset = ext[1]; val = ext[2]; }
    }
    if (p.enc) {
      bytes.push(Buffer.from(val.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'));
    } else bytes.push(Buffer.from(val, 'utf8'));
  }
  const b = Buffer.concat(bytes);
  return !charset || /^utf-?8$/i.test(charset) ? b.toString('utf8') : b.toString('latin1');
}
// A header sent as raw 8-bit (RFC 6532 UTF-8, read here as latin1): UTF-8
// again when those bytes are valid UTF-8, otherwise left as it is.
const UTF8 = new TextDecoder('utf-8', { fatal: true });
function _raw8(s) {
  // eslint-disable-next-line no-control-regex
  if (!/[\u0080-\u00ff]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  try { return UTF8.decode(Buffer.from(s, 'latin1')); } catch (_) { return s; }
}
// An attachment's name as a file name: no path or control characters, at
// most 200 characters with its extension kept.
function _fileName(name) {
  // eslint-disable-next-line no-control-regex
  const clean = _raw8(String(name || 'attachment')).replace(/[\\/\u0000-\u001f\u007f-\u009f]/g, '_');
  if (clean.length <= 200) return clean;
  const ext = /\.[0-9A-Za-z]{1,10}$/.exec(clean);
  return ext ? clean.slice(0, 200 - ext[0].length) + ext[0] : clean.slice(0, 200);
}
function _param(v, key) {
  const cont = _paramContinued(String(v || ''), key);
  if (cont != null) return _words(cont);
  const m = new RegExp(`(?:^|;)\\s*${key}\\*?=\\s*("([^"]*)"|[^;\\s]+)`, 'i').exec(String(v || ''));
  if (!m) return null;
  let val = m[2] != null ? m[2] : m[1];
  // RFC 2231: utf-8''name%20here
  const ext = /^([^']*)'[^']*'(.*)$/.exec(val);
  if (ext && /\*=/.test(m[0])) { try { val = decodeURIComponent(ext[2]); } catch (_) { val = ext[2]; } }
  return _words(val);
}
function _split(buf) {
  const s = buf.toString('latin1');
  const m = /\r?\n\r?\n/.exec(s);
  if (!m) return { head: s, body: Buffer.alloc(0) };
  return { head: s.slice(0, m.index), body: buf.subarray(m.index + m[0].length) };
}
function _decode(body, enc) {
  const e = String(enc || '').trim().toLowerCase();
  if (e === 'base64') return Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (e === 'quoted-printable') {
    return Buffer.from(body.toString('latin1').replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  }
  return body;
}
function _charsetText(buf, ctype) {
  const cs = _param(ctype, 'charset');
  return !cs || /^utf-?8$|^us-ascii$/i.test(cs) ? buf.toString('utf8') : buf.toString('latin1');
}
// A base64 body's decoded size, from its length, without decoding it.
function _decodedSize(body, enc) {
  return String(enc || '').trim().toLowerCase() === 'base64' ? Math.floor(body.length * 3 / 4) : body.length;
}

function emlParts(buf) {
  const out = { from: null, fromAddress: null, subject: null, date: null, text: '', attachments: [], skipped: 0 };
  if (!buf || !buf.length) return out;
  const top = _split(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
  const h = _headers(top.head);
  const from = _words(h.from || '');
  const addr = /<([^>]+)>/.exec(from);
  out.fromAddress = addr ? addr[1].trim() : (from.trim() || null);
  out.from = (addr ? from.slice(0, addr.index).replace(/^\s*"|"\s*$/g, '').trim() : '') || out.fromAddress;
  out.subject = h.subject ? _words(h.subject).trim() : null;
  const d = h.date ? new Date(h.date) : null;
  out.date = d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
  out.inline = 0;
  let leaves = 0;
  const walk = (headers, body, depth, parent = null) => {
    if (leaves >= MAX_EML_PARTS) { out.skipped += 1; return; }
    const ctype = headers['content-type'] || 'text/plain';
    const mime = ctype.split(';')[0].trim().toLowerCase();
    if (mime.startsWith('multipart/')) {
      const boundary = _param(ctype, 'boundary');
      if (!boundary || depth >= MAX_EML_DEPTH) { out.skipped += 1; return; }
      const s = body.toString('latin1');
      const marker = `--${boundary}`;
      let at = s.indexOf(marker);
      while (at !== -1) {
        const start = s.indexOf('\n', at) + 1;
        if (start <= 0 || s.startsWith(`${marker}--`, at)) break;
        const next = s.indexOf(`\n${marker}`, start);
        const end = next === -1 ? s.length : next;
        const part = _split(body.subarray(start, end > start && s[end - 1] === '\r' ? end - 1 : end));
        walk(_headers(part.head), part.body, depth + 1, mime);
        at = next === -1 ? -1 : next + 1;
      }
      return;
    }
    leaves += 1;
    const disp = headers['content-disposition'] || '';
    const name = _param(disp, 'filename') || _param(ctype, 'name');
    const enc = headers['content-transfer-encoding'];
    // A body image (a signature logo, an inline picture: a Content-ID inside
    // multipart/related, or shown inline) is part of the message, not an
    // attachment: "1 attachment found" must not count a logo.
    if (headers['content-id'] && !/^attachment/i.test(disp) && (parent === 'multipart/related' || /^inline/i.test(disp))) {
      out.inline += 1;
      return;
    }
    if (name || /^attachment/i.test(disp)) {
      if (_decodedSize(body, enc) > MAX_PART_BYTES) { out.skipped += 1; return; }
      const bytes = _decode(body, enc);
      if (bytes.length > MAX_PART_BYTES) { out.skipped += 1; return; }
      out.attachments.push({ name: _fileName(name), mime, bytes });
      return;
    }
    if (mime === 'text/plain' && !out.text) out.text = _charsetText(_decode(body, enc), ctype).slice(0, 65536);
    else if (mime === 'text/html' && !out.text) {
      out.text = _charsetText(_decode(body, enc), ctype).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').trim().slice(0, 65536);
    }
  };
  walk(h, top.body, 0);
  return out;
}

// ---- PDF page count ------------------------------------------------------------
// The page tree's /Count, read through the newest definitions: the last
// /Root reference (trailer or xref stream) -> the catalog's /Pages -> /Count.
// An incremental update (a signature, an annotation) appends a newer copy of
// an object, and the later definition wins, so a rewritten page is not
// counted twice. Null (no claim) whenever that chain can't be read plainly:
// objects inside compressed object streams, a missing link, or a /Count that
// disagrees with the visible page objects of a file with no updates.
function pdfPageCount(buf) {
  if (!buf || !buf.length) return null;
  const s = buf.toString('latin1');
  if (/\/ObjStm\b/.test(s)) return null;
  const defs = new Map();
  let dup = false;
  const re = /(?:^|[\r\n\s])(\d{1,7})\s+(\d{1,5})\s+obj\b/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const key = `${m[1]} ${m[2]}`;
    if (defs.has(key)) dup = true;
    const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start);
    defs.set(key, s.slice(start, end === -1 ? Math.min(s.length, start + 4096) : end));
  }
  const roots = [...s.matchAll(/\/Root\s+(\d{1,7})\s+(\d{1,5})\s+R\b/g)];
  const root = roots.length ? defs.get(`${roots[roots.length - 1][1]} ${roots[roots.length - 1][2]}`) : null;
  const pref = root && /\/Pages\s+(\d{1,7})\s+(\d{1,5})\s+R\b/.exec(root);
  const pages = pref ? defs.get(`${pref[1]} ${pref[2]}`) : null;
  const cm = pages && /\/Count\s+(\d{1,6})\b/.exec(pages);
  const count = cm ? Number(cm[1]) : null;
  if (!(count > 0 && count <= 100000)) return null;
  // With no updates, every page object is visible: the two must agree.
  if (!dup && (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length !== count) return null;
  return count;
}

module.exports = { exifDate, pdfFirstText, docxText, plainText, emlParts, pdfPageCount, MAX_EML_PARTS };
