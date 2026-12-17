'use strict';

// Does an encrypted PDF need a password to open? (PLAN-1.7 §11.1, rev 2.)
//
// A PDF with an /Encrypt dictionary is not always locked: a PDF restricted
// only by an owner password (no printing, no copying) opens in Preview and
// Quick Look with no prompt, because its user password is empty. So the
// sniffer only says "password-protected" when the empty user password fails.
//
// pdfEncryption(src) -> {}                                        not encrypted
//                     | { encrypted: false, restricted: true }    owner password only (opens freely)
//                     | { encrypted: true, lock: 'password' }     needs a password to open
//                     | { encrypted: true, lock: 'unknown' }      encrypted, check could not run
//
// RULES
//   * /Encrypt counts only as a key of the trailer dictionary or of a
//     cross-reference stream's dictionary, parsed as a real dictionary. The
//     word inside page text (an uncompressed content stream) is not a key.
//   * The newest trailer wins (incremental updates repeat the key).
//   * Standard security handler only, revisions 2 to 6 (Algorithms 2, 4, 5,
//     the R5 SHA-256 check and Algorithm 2.B). Anything else (a public-key
//     handler, a dictionary inside an object stream) is 'unknown', so the
//     refusal reason stays true.
//   * Reads: one streaming pass over the file for '/Encrypt' (and a second
//     for the dictionary's object only when it is indirect), plus small
//     windows. Nothing is decrypted; no page content is read.

const crypto = require('crypto');

const CHUNK = 1024 * 1024;
const WINDOW = 8 * 1024;
const MAX_HITS = 64;
const PAD = Buffer.from('28bf4e5e4e758a416400' + '4e56fffa01082e2e00b6' + 'd0683e802f0ca9fe6453697a', 'hex');

// ---- a small PDF object parser (enough for trailer and encryption dictionaries) ----

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

function _skip(b, i) {
  for (;;) {
    while (i < b.length && WS.has(b[i])) i += 1;
    if (b[i] !== 0x25) return i; // '%' comment to end of line
    while (i < b.length && b[i] !== 0x0a && b[i] !== 0x0d) i += 1;
  }
}

function _token(b, i) {
  const s = i;
  while (i < b.length && !WS.has(b[i]) && !DELIM.has(b[i])) i += 1;
  return [b.toString('latin1', s, i), i];
}

function _literal(b, i) {
  const out = [];
  let depth = 1;
  i += 1;
  while (i < b.length) {
    const c = b[i];
    if (c === 0x5c) { // backslash escape
      const n = b[i + 1];
      const map = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
      if (n in map) { out.push(map[n]); i += 2; continue; }
      if (n >= 0x30 && n <= 0x37) {
        let j = i + 1;
        let v = 0;
        while (j < i + 4 && b[j] >= 0x30 && b[j] <= 0x37) { v = v * 8 + (b[j] - 0x30); j += 1; }
        out.push(v & 0xff); i = j; continue;
      }
      if (n === 0x0d) { i += b[i + 2] === 0x0a ? 3 : 2; continue; } // line continuation
      if (n === 0x0a) { i += 2; continue; }
      i += 1; continue;
    }
    if (c === 0x28) depth += 1;
    if (c === 0x29 && --depth === 0) return [Buffer.from(out), i + 1];
    out.push(c);
    i += 1;
  }
  throw new Error('unterminated string');
}

/** Parse one object at b[i]. Returns [value, end]. Names are '/Name' strings; refs { ref: [n, g] }. */
function parseObject(b, i) {
  i = _skip(b, i);
  if (i >= b.length) throw new Error('end of data');
  const c = b[i];
  if (c === 0x3c && b[i + 1] === 0x3c) {
    const d = {};
    i += 2;
    for (;;) {
      i = _skip(b, i);
      if (b[i] === 0x3e && b[i + 1] === 0x3e) return [d, i + 2];
      if (b[i] !== 0x2f) throw new Error('dictionary key expected');
      const [k, ki] = _token(b, i + 1);
      const [v, vi] = parseObject(b, ki);
      d[k] = v;
      i = vi;
    }
  }
  if (c === 0x3c) {
    const e = b.indexOf(0x3e, i);
    if (e < 0) throw new Error('unterminated hex string');
    let hex = b.toString('latin1', i + 1, e).replace(/[^0-9a-fA-F]/g, '');
    if (hex.length % 2) hex += '0';
    return [Buffer.from(hex, 'hex'), e + 1];
  }
  if (c === 0x28) return _literal(b, i);
  if (c === 0x5b) {
    const a = [];
    i += 1;
    for (;;) {
      i = _skip(b, i);
      if (b[i] === 0x5d) return [a, i + 1];
      const [v, vi] = parseObject(b, i);
      a.push(v);
      i = vi;
    }
  }
  if (c === 0x2f) { const [n, ni] = _token(b, i + 1); return [`/${n}`, ni]; }
  const [t, ti] = _token(b, i);
  if (!t) throw new Error('unexpected byte');
  if (t === 'true' || t === 'false') return [t === 'true', ti];
  if (t === 'null') return [null, ti];
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) {
    // "N G R" is a reference.
    const m = /^\s*(\d+)\s+R(?![^\s<>[\]()/%{}])/.exec(b.toString('latin1', ti, ti + 24));
    if (/^\d+$/.test(t) && m) return [{ ref: [Number(t), Number(m[1])] }, ti + m[0].length];
    return [Number(t), ti];
  }
  return [t, ti]; // a bare keyword (obj, stream, R…) — callers ignore it
}

// ---- the file scan ----------------------------------------------------------------

/** Byte offsets of every needle in the source (newest MAX_HITS kept), one streaming pass. */
async function _findAll(src, needle) {
  const n = Buffer.from(needle, 'latin1');
  const hits = [];
  let carry = Buffer.alloc(0);
  for (let off = 0; off < src.size; off += CHUNK) {
    const chunk = await src.readAt(off, Math.min(CHUNK, src.size - off));
    const joined = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const base = off - carry.length;
    for (let p = joined.indexOf(n); p !== -1; p = joined.indexOf(n, p + 1)) {
      hits.push(base + p);
      if (hits.length > MAX_HITS) hits.shift();
    }
    carry = Buffer.from(joined.subarray(Math.max(0, joined.length - (n.length - 1))));
  }
  return hits;
}

/** The dictionary that holds the /Encrypt at `pos`, when it is a trailer or an XRef stream's dictionary. */
async function _container(src, pos) {
  const start = Math.max(0, pos - WINDOW);
  const before = (await src.readAt(start, pos - start)).toString('latin1');
  const t = before.lastIndexOf('trailer');
  let objAt = -1;
  for (const m of before.matchAll(/(?:^|[^\d])\d+\s+\d+\s+obj\b/g)) objAt = m.index;
  const at = Math.max(t, objAt);
  if (at < 0) return null;
  // Between the keyword and the /Encrypt: a stream's data (page text) or the
  // object's end means this /Encrypt is not a key of that dictionary.
  const between = before.slice(at === t ? at + 7 : before.indexOf('obj', at) + 3);
  if (/\bstream\b|\bendobj\b|\btrailer\b/.test(between)) return null;
  const dictAt = before.indexOf('<<', at);
  if (dictAt < 0) return null;
  const buf = await src.readAt(start + dictAt, Math.min(WINDOW * 2, src.size - start - dictAt));
  let dict;
  try { [dict] = parseObject(buf, 0); } catch (_) { return null; }
  if (!dict || typeof dict !== 'object' || !('Encrypt' in dict)) return null;
  if (at === objAt && dict.Type !== '/XRef') return null; // an ordinary object that happens to say /Encrypt
  return dict;
}

/** The newest "n g obj" in the file (one streaming pass), parsed; null when there is none. */
async function _resolve(src, ref) {
  const [n, g] = ref;
  const re = new RegExp(`(?:^|[^\\d])${n}\\s+${g}\\s+obj\\b`, 'g');
  let last = -1;
  let carry = '';
  for (let off = 0; off < src.size; off += CHUNK) {
    const chunk = (await src.readAt(off, Math.min(CHUNK, src.size - off))).toString('latin1');
    const joined = carry + chunk;
    const base = off - carry.length;
    for (const m of joined.matchAll(re)) last = base + m.index + m[0].length;
    carry = joined.slice(-32);
  }
  if (last < 0) return null;
  const buf = await src.readAt(last, Math.min(WINDOW * 2, src.size - last));
  try { const [v] = parseObject(buf, 0); return v; } catch (_) { return null; }
}

// ---- the empty user password check -----------------------------------------------

function _rc4(key, data) {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

const _md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts)).digest();

/** Algorithm 2.B (ISO 32000-2), the revision 6 password hash. */
function _hash2B(pwd, salt, udata = Buffer.alloc(0)) {
  let k = crypto.createHash('sha256').update(Buffer.concat([pwd, salt, udata])).digest();
  let e = Buffer.alloc(1);
  for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i += 1) {
    const k1 = Buffer.concat(Array(64).fill(Buffer.concat([pwd, k, udata])));
    const c = crypto.createCipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32));
    c.setAutoPadding(false);
    e = Buffer.concat([c.update(k1), c.final()]);
    let sum = 0;
    for (let j = 0; j < 16; j += 1) sum += e[j];
    k = crypto.createHash(['sha256', 'sha384', 'sha512'][sum % 3]).update(e).digest();
  }
  return k.subarray(0, 32);
}

/** true when the empty user password opens the file, false when it doesn't, null when the check can't run. */
function emptyUserPasswordOpens(enc, id0) {
  const R = enc.R;
  const O = Buffer.isBuffer(enc.O) ? enc.O : null;
  const U = Buffer.isBuffer(enc.U) ? enc.U : null;
  if (!U || !Number.isInteger(R)) return null;
  if (R === 5) return U.length >= 40 && crypto.createHash('sha256').update(U.subarray(32, 40)).digest().equals(U.subarray(0, 32));
  if (R === 6) return U.length >= 40 && _hash2B(Buffer.alloc(0), U.subarray(32, 40)).equals(U.subarray(0, 32));
  if (R < 2 || R > 4 || !O || O.length < 32 || U.length < 32 || !Number.isFinite(enc.P)) return null;
  const n = R === 2 ? 5 : enc.V === 4 ? 16 : Math.max(5, Math.min(16, Math.floor((enc.Length || 40) / 8)));
  const p = Buffer.alloc(4);
  p.writeUInt32LE(Number(BigInt.asUintN(32, BigInt(Math.trunc(enc.P)))));
  const parts = [PAD, O.subarray(0, 32), p, id0 || Buffer.alloc(0)];
  if (R >= 4 && enc.EncryptMetadata === false) parts.push(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  let key = _md5(...parts);
  if (R >= 3) for (let i = 0; i < 50; i += 1) key = _md5(key.subarray(0, n));
  key = key.subarray(0, n);
  if (R === 2) return _rc4(key, PAD).equals(U.subarray(0, 32));
  let x = _rc4(key, _md5(PAD, id0 || Buffer.alloc(0)));
  for (let i = 1; i <= 19; i += 1) x = _rc4(Buffer.from(key.map((b) => b ^ i)), x);
  return x.equals(U.subarray(0, 16));
}

/** See the header. `src` is a byte source ({ size, readAt }). */
async function pdfEncryption(src) {
  const hits = await _findAll(src, '/Encrypt');
  for (const pos of hits.reverse()) { // newest first
    const dict = await _container(src, pos);
    if (!dict) continue;
    let enc = dict.Encrypt;
    if (enc === null) continue; // '/Encrypt null': this trailer says not encrypted
    if (enc && enc.ref) enc = await _resolve(src, enc.ref);
    if (!enc || typeof enc !== 'object' || Array.isArray(enc)) return { encrypted: true, lock: 'unknown' };
    if (enc.Filter !== '/Standard') return { encrypted: true, lock: 'unknown' };
    const id0 = Array.isArray(dict.ID) && Buffer.isBuffer(dict.ID[0]) ? dict.ID[0] : null;
    let opens = null;
    try { opens = emptyUserPasswordOpens(enc, id0); } catch (_) { opens = null; }
    if (opens === true) return { encrypted: false, restricted: true };
    return { encrypted: true, lock: opens === false ? 'password' : 'unknown' };
  }
  return {};
}

module.exports = { pdfEncryption, emptyUserPasswordOpens, parseObject };
