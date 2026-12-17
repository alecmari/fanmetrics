'use strict';

// history:inspect (README-drop §3): what is in a dropped CSV/XLSX, before anything is
// mapped. 1.7 night run 2026-10-01. Reads the file, writes nothing.
//
//   inspect({ path? | buffer?, name?, sheet?, separator? }, ctx?)
//     -> { rows, format, encoding, separator, decimal: '.'|','|null, decimalProven, sheets, sheet,
//          signature, fileSha,
//          columns: [{ name, samples[], kind: 'date'|'number'|'text', dateFormat?: {fmt, proven},
//                      decimal?: {mark, proven} (number columns), suggested: target|null,
//                      confidence: 0..1|null, why: 'remembered'|'header'|'kind'|null }],
//          remembered: { mapping, options } | null,
//          suggestedAccount: { accountId, platformKey|null, confidence, why } | null }
//
// `suggested` is the auto-pairing: the remembered mapping for this column signature
// when there is one (confidence 1), else a guess from the header name and the column's
// kind (0.8), else, for the day column only, from the kind alone (0.4). The screen shows
// every pairing and the owner can change any of them.
//
// `suggestedAccount` guesses the artist and platform account: the remembered mapping's
// account (confidence 1), else the file name and header words matched against artist
// names, handles and platform words ('delia_instagram_history.csv' -> Delia's
// Instagram). Only accounts that exist are suggested; a guess the words cannot single
// out is null, never a coin toss.

const fs = require('fs');
const crypto = require('crypto');
const pathMod = require('path');
const { fail, resolveDb } = require('../../write-models/_local-tx');
const M = require('../../write-models/import-mappings');
const P = require('./parse');

const MAX_BYTES = 25 * 1024 * 1024;
const SAMPLE_N = 3;
const CONF = Object.freeze({ remembered: 1, header: 0.8, kind: 0.4 });
// Words a file name or header uses for a platform, beyond the base platform's own name.
const PLATFORM_WORDS = Object.freeze({
  instagram: ['ig', 'insta'], facebook: ['fb'], youtube: ['yt'], tiktok: ['tt'],
  twitter: ['tweets'], applemusic: ['apple', 'itunes'], soundcloud: ['sc'],
});

// Header words -> target, first match wins; each target is suggested once.
const GUESS = [
  ['date', /^(date|day|datum|fecha|time|timestamp)$|\bdate\b/, 'date'],
  ['monthly_listeners', /monthly\s*listeners/, 'number'],
  ['listeners', /listeners/, 'number'],
  ['following', /\bfollowing\b|\bfollows\b/, 'number'],
  ['followers', /followers?|\bfans\b|subscribers?|\bsubs\b/, 'number'],
  ['total_posts', /\bposts?\b|post count|media count|uploads|\bvideos\b/, 'number'],
  ['note', /\bnotes?\b|comments?|memo/, 'any'], // a mostly empty Notes column can look numeric
];

/** The file's bytes, from a path the main process was handed or a buffer (tests). */
function loadFile({ path, buffer, name } = {}) {
  let buf = buffer;
  if (buf == null) {
    if (typeof path !== 'string' || !path) fail('File is required.');
    const st = fs.statSync(path);
    if (!st.isFile()) fail('That is not a file.');
    if (st.size > MAX_BYTES) fail('This file is over 25 MB.', 'too_large');
    buf = fs.readFileSync(path);
  }
  if (!Buffer.isBuffer(buf)) fail('File is required.');
  if (buf.length > MAX_BYTES) fail('This file is over 25 MB.', 'too_large');
  return { buf, name: name || (path ? pathMod.basename(path) : ''), fileSha: crypto.createHash('sha256').update(buf).digest('hex') };
}

function _kind(values, decimal, header) {
  const cells = values.filter((v) => v !== '');
  if (!cells.length) return { kind: 'text' };
  const df = P.detectDateFormat(cells, { header });
  if (df) return { kind: 'date', dateFormat: df };
  const nums = cells.filter((c) => P.parseCount(c, decimal) !== null).length;
  return { kind: nums >= Math.ceil(cells.length * 0.8) ? 'number' : 'text' };
}

function _words(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/([a-z])(\d)/g, '$1 $2').split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
}

// The artist + platform account the file's name and headers point at, or null.
function _suggestAccount(db, fileName, headers, remembered, columns) {
  if (remembered && remembered.accountId) {
    return { accountId: remembered.accountId, platformKey: (remembered.options && remembered.options.platformKey) || null, confidence: CONF.remembered, why: 'remembered' };
  }
  let rows;
  try {
    rows = db.prepare(`SELECT a.id AS account_id, a.name, ap.platform_key, ap.base_platform, ap.username, ap.label
                         FROM accounts a JOIN account_platforms ap ON ap.account_id = a.id`).all();
  } catch (_) { return null; }
  if (!rows.length) return null;
  const words = new Set([..._words(fileName.replace(/\.[a-z0-9]+$/i, '')), ...headers.flatMap(_words)]);
  const joined = [...words].join('');
  const hasWord = (w) => w && (words.has(w) || (w.length >= 4 && joined.includes(w)));
  const nameHit = (name) => { const ws = _words(name); return ws.length > 0 && ws.every(hasWord); };
  const handleHit = (u) => { const h = String(u || '').replace(/^@/, '').toLowerCase().replace(/[^a-z0-9]/g, ''); return h.length >= 3 && joined.includes(h); };
  const platformHit = (r) => {
    const base = String(r.base_platform || '').toLowerCase();
    return hasWord(base) || (PLATFORM_WORDS[base] || []).some((w) => words.has(w));
  };
  // A Monthly listeners column is a Spotify-for-Artists export.
  const listenersHint = columns.some((c) => c.suggested === 'monthly_listeners');
  const scored = rows.map((r) => {
    const handle = handleHit(r.username);
    const artist = handle || nameHit(r.name);
    const platform = platformHit(r) || (listenersHint && r.base_platform === 'spotify');
    let confidence = 0;
    let why = null;
    if (handle) { confidence = 0.9; why = 'handle'; }
    else if (artist && platform) { confidence = 0.8; why = 'name+platform'; }
    else if (artist) { confidence = 0.5; why = 'name'; }
    else if (platform) { confidence = 0.3; why = 'platform'; }
    return { r, artist, platform, confidence, why };
  }).filter((s) => s.confidence > 0);
  if (!scored.length) return null;
  const top = Math.max(...scored.map((s) => s.confidence));
  const best = scored.filter((s) => s.confidence === top);
  const artists = new Set(best.map((s) => s.r.account_id));
  if (artists.size > 1) return null; // the words fit two artists: ask
  const accountId = best[0].r.account_id;
  // The artist is clear; the platform only when exactly one of their accounts fits.
  const platformKey = best.length === 1 ? best[0].r.platform_key : null;
  return { accountId, platformKey, confidence: platformKey ? top : Math.min(top, 0.5), why: best[0].why };
}

function inspect(args = {}, ctx = {}) {
  const file = loadFile(args);
  const separator = args.separator ?? (args.options && args.options.separator) ?? null;
  const t = P.readTable(file.buf, { name: file.name, sheet: args.sheet ?? null, separator });
  const decOpts = { separator: t.separator, format: t.format };
  let remembered = null;
  let signature = null;
  try {
    signature = M.headerSignature(t.headers);
    const hit = M.lookupMapping({ headers: t.headers }, ctx);
    if (hit) remembered = { mapping: hit.mapping, options: hit.options, accountId: hit.accountId };
  } catch (e) {
    if (e && e.code === 'no-db') throw e;
    // A file with no usable header row has no signature; it is still inspected.
  }
  const resolved = remembered ? M.resolveColumns(t.headers, remembered.mapping) : null;
  const taken = new Set();
  const rememberedDecimal = (remembered && remembered.options.decimal) || null;
  const columns = t.headers.map((name, i) => {
    const values = t.rows.map((r) => r[i]);
    // Each column's own mark: a Notes cell like '2,50' never decides how Followers reads.
    const own = P.detectDecimal(values, decOpts);
    const k = _kind(values, rememberedDecimal || own.mark || '.', name);
    let suggested = null;
    let why = null;
    if (resolved) { suggested = resolved[i].target; why = suggested ? 'remembered' : null; }
    else {
      const h = M.normalizeHeader(name);
      for (const [target, re, kind] of GUESS) {
        if (taken.has(target) || (kind !== k.kind && !(kind === 'any' && k.kind !== 'date')) || !re.test(h)) continue;
        suggested = target;
        why = 'header';
        break;
      }
    }
    if (suggested) taken.add(suggested);
    const col = { name, samples: values.filter((v) => v !== '').slice(0, SAMPLE_N), kind: k.kind, suggested, confidence: why ? CONF[why] : null, why };
    if (k.dateFormat) col.dateFormat = k.dateFormat;
    if (k.kind === 'number') col.decimal = { mark: own.mark, proven: own.proven };
    col._values = values;
    return col;
  });
  // The file's mark, from the columns paired with a count (else every number column), never
  // a note or the date. Not proven: the sheet asks (1,234 or 1.234?), as preview would.
  const counts = columns.filter((c) => c.suggested && c.suggested !== 'date' && c.suggested !== 'note');
  const numberCells = (counts.length ? counts : columns.filter((c) => c.kind === 'number')).flatMap((c) => c._values);
  // No header named the day: the first date-kind column is a low-confidence guess.
  if (!resolved && !taken.has('date')) {
    const d = columns.find((c) => c.kind === 'date' && !c.suggested);
    if (d) { d.suggested = 'date'; d.why = 'kind'; d.confidence = CONF.kind; }
  }
  for (const c of columns) delete c._values;
  const dec = rememberedDecimal ? { mark: rememberedDecimal, proven: true } : P.detectDecimal(numberCells, decOpts);
  return {
    rows: t.rows.length, format: t.format, encoding: t.encoding, separator: t.separator,
    decimal: dec.mark, decimalProven: dec.proven,
    sheets: t.sheets, sheet: t.sheet, signature, fileSha: file.fileSha, sourceName: file.name, columns, remembered,
    suggestedAccount: _suggestAccount(resolveDb(ctx), file.name, t.headers, remembered, columns),
  };
}

module.exports = { inspect, loadFile, MAX_BYTES };
