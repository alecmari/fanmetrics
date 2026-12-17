'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// held-run — 1.9 C7: nothing is lost. An unsaved capture run is held in a local
// file until it is saved or discarded.
//
//   <userData>/capture-held/<accountId>--<platform>.json   (mode 0600)
//
//   held = { v: 2, runId, accountId, platform, localDay, startedAt, updatedAt,
//            only, sum, run, session }
//     localDay  'YYYY-MM-DD' in the Mac's time zone when the run started
//     only      null (the top-up run, Task 9, is not built; the field keeps the
//               file format stable for it)
//     run       CaptureRun.toHeld().run      the shaped state and counts
//     session   CaptureRun.toHeld().session  CaptureSession.snapshot()
//     sum       R77: SHA-256 (hex) of the encoded { v, runId, accountId,
//               platform, startedAt, updatedAt, run, session }: everything the
//               restore reads. A file whose sum is missing or does not match is
//               damaged (set aside). This guards against damage and hand edits
//               of the file; it is NOT a security boundary (anyone who can
//               write the file can recompute the sum).
//
// The file holds only what the open run already held in memory, minus what the
// run keeps for diagnostics (CaptureRun.toHeld names it). It never holds a raw
// answer the app could not read, a request or response header, a cookie, a
// token or a password: the run holds none of these (the shaper state is what
// the shapers made of answers they read; the session's fragments are presence
// flags). Pure Node: no Electron, no request, nothing read from a site.
//
// One file per artist and site. A file is only ever loaded for the artist and
// site it names: the accountId and platform inside it (header, run and
// session) must equal its own name; anything else, a file that fails to
// decode, an unknown `v`, a state whose shape is not what this build's shaper
// makes, something that is not a regular file, or a file larger than
// HELD_MAX_BYTES, is moved aside to `<name>.unreadable` and reported once in
// the log. A file that merely cannot be read right now (EACCES, EIO, EMFILE)
// is left where it is. Nothing is ever deleted because a move failed. Nothing
// here throws into the host.
//
// The day a run belongs to is worked out from `startedAt` in the Mac's present
// time zone (heldDayOf); the header's `localDay` is information only.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWriteSync } = require('../atomic-write');
const { isCapturePlatform } = require('./contract');
const { CaptureSession } = require('../internal-tier/observer/capture-session');

// R77: 2 since the checksum. A build that changes the nested shape of a site's
// held state must bump this (tests/r19-c-held-run.test.js pins each site's
// state signature). No build shipped version 1; a v1 file is set aside.
const HELD_VERSION = 2;
const HELD_DIR_NAME = 'capture-held';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
// R73: 32 MB. The recorded runs cannot size this: the fixtures trim long
// lists to 10 entries (Apple's time series was cut from 4,065, Spotify's from
// 365, Groover's from 118), so their largest held file (pandora's, 106,323
// bytes) says nothing about a real run. A file larger than this is never read,
// and never written (the run's status then says 'too-large').
const HELD_MAX_BYTES = 32 * 1024 * 1024;

// R70: the times a held file is dated by. A run older than this, or one
// stamped later than now plus the skew, is not saved or resumed (it stays
// listed and can be discarded).
const HELD_MAX_AGE_MS = 366 * 24 * 60 * 60 * 1000;
const HELD_CLOCK_SKEW_MS = 5 * 60 * 1000;

// ── Encoding ────────────────────────────────────────────────────────────────
//
// JSON plus tags for what shaper state uses and JSON loses:
//   { $t: 'Map', v: [[k, v], …] }  { $t: 'Set', v: [...] }  { $t: 'Date', v: iso|null }
//   { $t: 'U' } (undefined)        { $t: 'N', v: 'NaN'|'Infinity'|'-Infinity'|'-0' }
//   { $t: 'O', v: [[k, v], …] }    a plain object that has its own `$t` key
//   { $t: 'O0', v: [[k, v], …] }   a plain object with no prototype
// Anything else (a function, a symbol, a bigint, a class instance) refuses to
// encode with E_HELD_UNENCODABLE, so a shaper that starts keeping one is seen
// in the round-trip tests instead of losing it silently.

function _unencodable(what) {
  const err = new Error(`E_HELD_UNENCODABLE: ${what}`);
  err.code = 'E_HELD_UNENCODABLE';
  return err;
}

function _tagNumber(n) {
  if (Number.isNaN(n)) return 'NaN';
  if (n === Infinity) return 'Infinity';
  if (n === -Infinity) return '-Infinity';
  if (Object.is(n, -0)) return '-0';
  return null;
}

/**
 * @param {*} value
 * @returns {string}
 */
function encodeHeld(value) {
  return JSON.stringify(value, function replacer(key, _jsonValue) {
    const raw = this[key];
    if (raw === undefined) return { $t: 'U' };
    if (raw === null) return null;
    const t = typeof raw;
    if (t === 'number') {
      const tag = _tagNumber(raw);
      return tag ? { $t: 'N', v: tag } : raw;
    }
    if (t === 'string' || t === 'boolean') return raw;
    if (t !== 'object') throw _unencodable(t);
    if (Array.isArray(raw)) return raw;
    if (raw instanceof Map) return { $t: 'Map', v: [...raw.entries()] };
    if (raw instanceof Set) return { $t: 'Set', v: [...raw] };
    // By tag, not instanceof: a Date made under another Date class (a test
    // clock, another realm) is still a Date.
    if (Object.prototype.toString.call(raw) === '[object Date]') {
      const ms = raw.getTime();
      return { $t: 'Date', v: Number.isFinite(ms) ? raw.toISOString() : null };
    }
    const proto = Object.getPrototypeOf(raw);
    if (proto === null) return { $t: 'O0', v: Object.entries(raw) };
    if (proto !== Object.prototype) throw _unencodable(`object of type ${(proto.constructor && proto.constructor.name) || 'unknown'}`);
    if (Object.prototype.hasOwnProperty.call(raw, '$t')) return { $t: 'O', v: Object.entries(raw) };
    return raw;
  });
}

function _entries(list) {
  if (!Array.isArray(list)) throw new Error('E_HELD_DECODE: entries are not a list');
  return list.map((e) => {
    if (!Array.isArray(e) || e.length !== 2) throw new Error('E_HELD_DECODE: bad entry');
    return [_revive(e[0]), _revive(e[1])];
  });
}

// Object.fromEntries defines own properties, so a key named __proto__ stays a
// plain key and never reaches a prototype.
function _plain(pairs) { return Object.fromEntries(pairs); }

function _revive(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(_revive);
  if (typeof v.$t === 'string') {
    switch (v.$t) {
      case 'U': return undefined;
      case 'N': {
        const map = { NaN, Infinity, '-Infinity': -Infinity, '-0': -0 };
        if (!Object.prototype.hasOwnProperty.call(map, v.v)) throw new Error('E_HELD_DECODE: bad number');
        return map[v.v];
      }
      case 'Map': return new Map(_entries(v.v));
      case 'Set': {
        if (!Array.isArray(v.v)) throw new Error('E_HELD_DECODE: bad set');
        return new Set(v.v.map(_revive));
      }
      case 'Date': return new Date(v.v == null ? NaN : Date.parse(v.v));
      case 'O': return _plain(_entries(v.v));
      case 'O0': return Object.assign(Object.create(null), _plain(_entries(v.v)));
      default: throw new Error(`E_HELD_DECODE: unknown tag ${v.$t}`);
    }
  }
  return _plain(Object.keys(v).map((k) => [k, _revive(v[k])]));
}

/**
 * @param {string} text
 * @returns {*}
 * @throws on text that is not a held encoding
 */
function decodeHeld(text) {
  return _revive(JSON.parse(String(text)));
}

// ── Names, days ─────────────────────────────────────────────────────────────

/** An account id that names exactly one file: letters, digits, `_` and single `-`. */
function isHeldKey(accountId, platform) {
  return typeof accountId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(accountId)
    && !accountId.includes('--') && !accountId.startsWith('-') && !accountId.endsWith('-')
    && typeof platform === 'string' && isCapturePlatform(platform);
}

function heldFileName(accountId, platform) { return `${accountId}--${platform}.json`; }

function heldPath(dir, accountId, platform) { return path.join(dir, heldFileName(accountId, platform)); }

/** 'YYYY-MM-DD' of `ms` in the Mac's time zone. */
function localDayOf(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The local day a held run belongs to: from its startedAt, in the present zone. */
function heldDayOf(h) {
  return h && typeof h.startedAt === 'string' ? localDayOf(Date.parse(h.startedAt)) : null;
}

/**
 * True once the run's day is over at `now`: today (present zone) is after the
 * day the run started. R81: a clock that steps back (a today before the start
 * day) counts as the run's day. An unknown day is over (never resumed).
 */
function heldDayOver(h, now) {
  const started = heldDayOf(h);
  const today = localDayOf(now);
  if (!started || !today) return true;
  // 'YYYY-MM-DD' strings order as the days do.
  return today > started;
}

/** The last millisecond of a local day ('YYYY-MM-DD'). */
function endOfLocalDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1, 0, 0, 0, 0).getTime() - 1;
}

// ── Building and checking ───────────────────────────────────────────────────

/**
 * The held record of an open run.
 * @param {import('./capture-session').CaptureRun} run
 * @param {{ only?: null }} [opts]
 */
function buildHeld(run, { only = null } = {}) {
  const parts = run.toHeld();
  const h = {
    v: HELD_VERSION,
    runId: run.runId,
    accountId: run.accountId,
    platform: run.platform,
    localDay: localDayOf(Date.parse(run.startedAt)),
    startedAt: run.startedAt,
    updatedAt: parts.run.updatedAt,
    only: only == null ? null : only,
    sum: null,
    run: parts.run,
    session: parts.session,
  };
  h.sum = heldSum(h);
  return h;
}

/**
 * R77: the checksum of what the restore reads (see the header). Throws only
 * on a value that cannot be encoded (never one decodeHeld made).
 */
function heldSum(h) {
  const body = {
    v: h.v, runId: h.runId, accountId: h.accountId, platform: h.platform,
    startedAt: h.startedAt, updatedAt: h.updatedAt, run: h.run, session: h.session,
  };
  return crypto.createHash('sha256').update(encodeHeld(body)).digest('hex');
}

/** R77: true when the file carries the checksum of its own body. */
function heldSumOk(h) {
  if (!h || typeof h.sum !== 'string' || !/^[0-9a-f]{64}$/.test(h.sum)) return false;
  try { return heldSum(h) === h.sum; } catch (_) { return false; }
}

/** An ISO instant exactly as Date#toISOString writes it (R70). */
function _isIsoInstant(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)) return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v;
}

/**
 * R70: null when the run's times are in range for `now`; otherwise a short
 * reason. Out of range is not damage (a clock correction must not hide a
 * real run): the file stays, listed, and can be discarded.
 */
function heldTimeProblem(h, now) {
  const started = Date.parse(h.startedAt);
  const updated = Date.parse(h.updatedAt);
  if (!Number.isFinite(started) || !Number.isFinite(updated)) return 'bad-time';
  if (started < now - HELD_MAX_AGE_MS) return 'too-old';
  if (started > now + HELD_CLOCK_SKEW_MS || updated > now + HELD_CLOCK_SKEW_MS) return 'in-the-future';
  if (updated < started) return 'updated-before-start';
  return null;
}

/** The instant a held run is dated by: its last change, never past its own day. */
function heldAsOf(h) {
  return Math.min(Date.parse(h.updatedAt), endOfLocalDay(heldDayOf(h)));
}

/** True when `held` is a record of this version, intact (R77), for exactly this artist and site. */
function heldMatches(h, accountId, platform) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return false;
  if (h.v !== HELD_VERSION) return false;
  if (h.accountId !== accountId || h.platform !== platform) return false;
  if (!heldSumOk(h)) return false;
  if (typeof h.runId !== 'string' || !h.runId) return false;
  if (typeof h.localDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(h.localDay)) return false;
  // R70: both times are ISO instants, and the header agrees with the run.
  if (!_isIsoInstant(h.startedAt) || !_isIsoInstant(h.updatedAt)) return false;
  if (h.only !== null) return false; // top-up runs are not built (Task 9)
  const r = h.run; const s = h.session;
  if (!r || typeof r !== 'object' || !s || typeof s !== 'object') return false;
  if (r.platform !== platform || r.accountId !== accountId || r.runId !== h.runId || r.startedAt !== h.startedAt) return false;
  if (r.updatedAt !== h.updatedAt) return false;
  if (s.platformKey !== platform || (s.accountId != null && s.accountId !== accountId)) return false;
  if (!(s.fragments instanceof Map) || !(s.coverage instanceof Map)) return false;
  if (!r.state || typeof r.state !== 'object') return false;
  return heldShapeProblem(h) === null;
}

// ── Shape ───────────────────────────────────────────────────────────────────

function _kind(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return 'array';
  if (v instanceof Map) return 'map';
  if (v instanceof Set) return 'set';
  if (Object.prototype.toString.call(v) === '[object Date]') return 'date';
  return typeof v;
}

// A key the shaper creates as null is filled later with what the site answers.
const _FILLED_LATER = new Set(['null', 'string', 'number', 'boolean', 'array', 'object']);

/**
 * Null when the held state and session have the shape this build makes:
 * run.state has every key shaper.createState() makes (less the ones the file
 * leaves out, HELD_STATE_OMIT), each of the same kind (a key created as null
 * may hold any plain value), and no other key except the ones a shaper adds
 * while it runs (HELD_STATE_EXTRA); the session is a snapshot() of the same
 * shape. Otherwise a short reason.
 */
function heldShapeProblem(h) {
  try {
    const { getShaper } = require('./shapers');
    const { HELD_STATE_OMIT, HELD_STATE_EXTRA } = require('./capture-session');
    const created = getShaper(h.platform).createState();
    const omit = new Set(HELD_STATE_OMIT[h.platform] || []);
    const extra = new Set(HELD_STATE_EXTRA[h.platform] || []);
    const state = h.run.state;
    if (_kind(state) !== 'object' || Object.getPrototypeOf(state) !== Object.prototype) return 'state is not an object';
    for (const k of Object.keys(created)) {
      if (omit.has(k)) continue;
      if (!Object.prototype.hasOwnProperty.call(state, k)) return `state has no ${k}`;
      const want = _kind(created[k]);
      const got = _kind(state[k]);
      if (want === 'null' ? !_FILLED_LATER.has(got) : got !== want) return `state ${k} is ${got}, not ${want}`;
    }
    for (const k of Object.keys(state)) {
      if (omit.has(k)) return `state holds ${k}`;
      if (!Object.prototype.hasOwnProperty.call(created, k) && !extra.has(k)) return `state has an unknown key ${k}`;
    }
    const s = h.session;
    const sk = Object.keys(s).sort().join(',');
    if (sk !== 'accountId,coverage,fragments,platformKey,state') return 'session keys';
    if (typeof s.state !== 'string') return 'session state';
    for (const v of s.fragments.values()) if (v !== true) return 'session fragment';
    for (const rec of s.coverage.values()) {
      if (_kind(rec) !== 'object' || !(rec.parts instanceof Set)) return 'session coverage';
      for (const n of [rec.observed, rec.expected]) if (n !== null && typeof n !== 'number') return 'session coverage count';
    }
    return null;
  } catch (_) {
    return 'shape could not be checked';
  }
}

// ── The files ───────────────────────────────────────────────────────────────

const _quiet = { warn() {}, info() {} };

// Files already reported (a file that cannot be moved or read right now is
// reported once, not on every read).
const _reported = new Set();
function _reportOnce(log, file, text) {
  const k = `${file}\n${text}`;
  if (_reported.has(k)) return;
  _reported.add(k);
  log.warn(text);
}

/**
 * Move a damaged file aside to <name>.unreadable; logged once (the move is the
 * once). A move that fails leaves the file where it is: it is never deleted.
 */
function setAsideHeld(file, log = _quiet, why = 'unreadable') {
  try {
    fs.renameSync(file, `${file}.unreadable`);
    log.warn(`[capture] held run ${path.basename(file)} set aside (${why}); it is kept as ${path.basename(file)}.unreadable`);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    _reportOnce(log, file, `[capture] held run ${path.basename(file)} could not be set aside (${why}): ${(err && err.code) || 'error'}; it is left where it is`);
    return false;
  }
}

/**
 * R72: null when the held run restores and its payload builds (dated as
 * captured); otherwise a short reason. Nothing is written; no page is read.
 */
function heldLoadProblem(h) {
  try {
    const { CaptureRun } = require('./capture-session');
    const run = CaptureRun.fromHeld(h);
    run.getStatus();
    run.buildPayload({ asOf: heldAsOf(h) });
    return null;
  } catch (_) {
    return 'could not be loaded';
  }
}

/**
 * Who holds this artist and site's path (R71): 'none' (nothing there),
 * { runId } (a held file of that run), or 'other' (something that is not a
 * readable held file). Reads the file only when one is there.
 */
function heldPathOwner(dir, accountId, platform) {
  if (!dir || !isHeldKey(accountId, platform)) return 'other';
  const file = heldPath(dir, accountId, platform);
  const fc = _fileCheck(file);
  if (fc.status === 'none') return 'none';
  if (fc.status !== 'ok') return 'other';
  try {
    const h = decodeHeld(fs.readFileSync(file, 'utf8'));
    return h && typeof h.runId === 'string' && h.runId ? { runId: h.runId } : 'other';
  } catch (_) { return 'other'; }
}

/**
 * 'none' (no file), 'ok' (a regular file within the size cap), 'unavailable'
 * (cannot be looked at right now; left alone), or a reason to set it aside.
 */
function _fileCheck(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) {
    return err && err.code === 'ENOENT' ? { status: 'none' } : { status: 'unavailable', why: (err && err.code) || 'error' };
  }
  if (!st.isFile()) return { status: 'aside', why: 'not a regular file' };
  if (st.size > HELD_MAX_BYTES) return { status: 'aside', why: `larger than ${HELD_MAX_BYTES} bytes` };
  return { status: 'ok' };
}

/**
 * @returns {{ status: 'none', unavailable?: true } | { status: 'held', held: object } | { status: 'damaged' }}
 *   'damaged': the file was there and has been set aside (or could not be).
 *   unavailable: a file is there but cannot be read right now; it is left
 *   where it is and reads as no held run for now (reported once).
 */
function readHeld(accountId, platform, { dir, log = _quiet, setAside = true } = {}) {
  if (!dir || !isHeldKey(accountId, platform)) return { status: 'none' };
  const file = heldPath(dir, accountId, platform);
  const aside = (why) => (setAside ? setAsideOutcome(file, log, why) : { status: 'damaged', kept: true });
  const fc = _fileCheck(file);
  if (fc.status === 'none') return { status: 'none' };
  if (fc.status === 'unavailable') {
    _reportOnce(log, file, `[capture] held run ${path.basename(file)} cannot be read right now (${fc.why}); it is left where it is`);
    return { status: 'none', unavailable: true };
  }
  if (fc.status === 'aside') return aside(fc.why);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 'none' };
    _reportOnce(log, file, `[capture] held run ${path.basename(file)} cannot be read right now (${(err && err.code) || 'error'}); it is left where it is`);
    return { status: 'none', unavailable: true };
  }
  let h = null;
  try { h = decodeHeld(text); } catch (_) { h = null; }
  if (!h || typeof h !== 'object') return aside('could not be decoded');
  if (!heldMatches(h, accountId, platform)) {
    let why = 'does not name this artist and site';
    if (h.v !== HELD_VERSION) why = `unknown version ${String(h.v)}`;
    else if (h.accountId === accountId && h.platform === platform && !heldSumOk(h)) why = 'its checksum does not match what this app wrote';
    else if (h.accountId === accountId && h.platform === platform && h.run && h.session && h.run.state) {
      const shape = heldShapeProblem(h);
      if (shape) why = `not the shape this version makes: ${shape}`;
    }
    return aside(why);
  }
  const load = heldLoadProblem(h);
  if (load) return aside(load);
  return { status: 'held', held: h };
}

/**
 * R78: set a damaged file aside and say what happened. Moved: 'damaged'.
 * Gone meanwhile: 'none'. The move failed (the file is still there): it is
 * not called set aside; it reads as a file that cannot be read right now.
 */
function setAsideOutcome(file, log, why) {
  if (setAsideHeld(file, log, why)) return { status: 'damaged' };
  let there = false;
  try { fs.lstatSync(file); there = true; } catch (_) { there = false; }
  return there ? { status: 'none', unavailable: true } : { status: 'none' };
}

/**
 * Write the held record (atomic, 0600). Throws on a write failure; the host
 * catches and logs it.
 */
function writeHeld(h, { dir } = {}) {
  if (!dir || !isHeldKey(h.accountId, h.platform)) return false;
  const text = encodeHeld(h);
  if (Buffer.byteLength(text) > HELD_MAX_BYTES) {
    const err = new Error(`E_HELD_TOO_LARGE: ${Buffer.byteLength(text)} bytes`);
    err.code = 'E_HELD_TOO_LARGE';
    throw err;
  }
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  atomicWriteSync(heldPath(dir, h.accountId, h.platform), text, { mode: FILE_MODE });
  return true;
}

/** Hold an open run. */
function saveHeld(run, { dir, only = null } = {}) {
  return writeHeld(buildHeld(run, { only }), { dir });
}

/**
 * Remove one artist and site's held file. With `runId`, only when the file
 * holds that run (a file that cannot be read is left for readHeld to set aside).
 * @returns {boolean} removed
 */
function removeHeld(accountId, platform, { dir, runId = null, log = _quiet } = {}) {
  if (!dir || !isHeldKey(accountId, platform)) return false;
  const file = heldPath(dir, accountId, platform);
  if (runId) {
    if (_fileCheck(file).status !== 'ok') return false;
    let h = null;
    try { h = decodeHeld(fs.readFileSync(file, 'utf8')); } catch (_) { return false; }
    if (!h || h.runId !== runId) return false;
  }
  try { fs.unlinkSync(file); return true; } catch (err) {
    if (err && err.code !== 'ENOENT') log.warn(`[capture] held run ${path.basename(file)} could not be removed: ${err.code || err.message}`);
    return false;
  }
}

/**
 * What a list row says about a held run. The Save count is the observer
 * session's one count (part-needs saveCount); canSave is the Save button's rule.
 */
const HELD_REASONS = Object.freeze({
  'bad-time': 'This run\u2019s times are out of range for this Mac\u2019s clock, so it cannot be saved or resumed. Check the date and time, or discard it.',
  unavailable: 'The unsaved run for this artist and site can\u2019t be read right now. Try again in a moment, or discard it.',
  'maybe-saved': 'This run looks saved already. Choose Save to check with the team, or discard it.',
});

// ── 1.9 C Task 10 (R88): a held run is judged by the rule its window used ──
// The window applied the slow-part history (CaptureRun.setSlowPartHistory)
// as of the run's start; a held run is judged the same way everywhere its
// complete, canSave or "Save as is" is decided: this list's summary, the
// resume and the held save. Nothing here changes the held file or what a
// shaper's state holds, and a failure only falls back to the full rule (every
// slow part asked for), never to setting a file aside.

/**
 * { role: lastGoodDaysAgo|null } for a run's slow parts, as of the run's
 * start: the one measure the window (capture-host) and a held run use.
 * {} on any failure (every slow part asked for).
 */
function slowPartAgesAtStart({ accountId, platform, startedAt } = {}) {
  try {
    return require('./capture-history-context').slowPartsAsOf({ accountId, platform, asOf: startedAt }) || {};
  } catch (_) { return {}; }
}

/** { role: lastGoodDaysAgo|null } for the held run's slow parts, as of its start. */
function heldSlowPartAges(h) {
  return slowPartAgesAtStart({ accountId: h.accountId, platform: h.platform, startedAt: h.startedAt });
}

/** The held run's slow parts that were not due on its own day. */
function heldNotDue(h) {
  try {
    const { slowParts, isAskedFor } = require('../internal-tier/observer/part-feeds');
    const ages = heldSlowPartAges(h);
    return slowParts(h.platform).filter((item) => !isAskedFor(item, {
      lastGoodDaysAgo: Object.prototype.hasOwnProperty.call(ages, item.role) ? ages[item.role] : null,
    })).map((item) => item.role);
  } catch (_) { return []; }
}

/**
 * The run a held file holds (CaptureRun.fromHeld), judged by its window's
 * rule (R88). Throws only as fromHeld throws.
 */
function restoreHeldRun(h, opts) {
  const { CaptureRun } = require('./capture-session');
  const run = CaptureRun.fromHeld(h, opts);
  try { run.setSlowPartHistory(heldSlowPartAges(h)); } catch (_) { /* the full rule */ }
  return run;
}

function summarizeHeld(h, now) {
  const session = new CaptureSession(h.platform, h.accountId);
  session.restore(h.session);
  try { session.setNotDue(heldNotDue(h)); } catch (_) { /* the full rule */ }
  const st = session.getState();
  const badTime = heldTimeProblem(h, now) !== null;
  return {
    accountId: h.accountId,
    platform: h.platform,
    // The day the run belongs to, from startedAt in the present zone (R62).
    localDay: heldDayOf(h),
    updatedAt: h.updatedAt || h.startedAt,
    save: { parts: st.saveCount.parts, total: st.saveCount.total },
    canSave: !badTime && !!st.canSave,
    canResume: !badTime && !heldDayOver(h, now),
    // R70/R71: why the run cannot be saved or resumed as it stands, in plain
    // words (null when nothing stands in the way).
    problem: badTime ? 'bad-time' : null,
    reason: badTime ? HELD_REASONS['bad-time'] : null,
    // R75: a save of this artist and site is in flight (busy), or a clean
    // local ledger row says this run may already be saved (maybeSaved).
    busy: false,
    maybeSaved: false,
  };
}

/** R75: a list row for a run whose artist and site has a save in flight. */
function busyRow(accountId, platform, h, now) {
  let base = null;
  if (h) { try { base = summarizeHeld(h, now); } catch (_) { base = null; } }
  if (!base) {
    base = { accountId, platform, localDay: null, updatedAt: null, save: null, problem: null, reason: null, maybeSaved: false };
  }
  return { ...base, canSave: false, canResume: false, busy: true };
}

/** A list row for a file that is there but cannot be read right now (R71). */
function unavailableRow(accountId, platform) {
  return {
    accountId, platform, localDay: null, updatedAt: null, save: null,
    canSave: false, canResume: false, problem: 'unavailable', reason: HELD_REASONS.unavailable,
    busy: false, maybeSaved: false,
  };
}

/**
 * Every readable held run, newest first. Damaged files are set aside.
 * @returns {object[]}
 */
function listHeld({ dir, now = Date.now(), log = _quiet, isSaved = null, isBusy = null } = {}) {
  if (!dir) return [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    const m = /^(.+)--([a-z]+)\.json$/.exec(name);
    if (!m) continue;
    const [, accountId, platform] = m;
    if (!isHeldKey(accountId, platform)) { setAsideHeld(path.join(dir, name), log, 'not a held run name'); continue; }
    // R75: a save in flight for this artist and site: shown as it is, with
    // no saved check, nothing removed and nothing set aside.
    let busy = false;
    try { busy = typeof isBusy === 'function' && isBusy(accountId, platform) === true; } catch (_) { busy = false; }
    if (busy) {
      const b = readHeld(accountId, platform, { dir, log, setAside: false });
      out.push(busyRow(accountId, platform, b.status === 'held' ? b.held : null, now));
      continue;
    }
    const r = readHeld(accountId, platform, { dir, log });
    if (r.status === 'none' && r.unavailable) { out.push(unavailableRow(accountId, platform)); continue; }
    if (r.status !== 'held') continue;
    // R69/R75: 'saved' (no team lease needed): the run is not listed and its
    // file goes. 'maybe' (a team lease is needed): only a save, inside the
    // lease after the catch-up, can tell; the run is listed as maybe saved.
    // R85: { maybe: true, reason } is maybe saved with the caller's words.
    // R95: with canSave: false as well, Save as is is off for that row too.
    let saved = null;
    try { saved = typeof isSaved === 'function' ? isSaved(r.held) : null; } catch (_) { saved = null; }
    if (saved === 'saved') { removeHeld(accountId, platform, { dir, runId: r.held.runId, log }); continue; }
    let row;
    try { row = summarizeHeld(r.held, now); } catch (_) {
      setAsideHeld(heldPath(dir, accountId, platform), log, 'could not be summarized');
      continue;
    }
    const maybeWords = saved === 'maybe' ? HELD_REASONS['maybe-saved']
      : (saved && typeof saved === 'object' && saved.maybe === true ? (saved.reason || HELD_REASONS['maybe-saved']) : null);
    if (maybeWords) {
      const bad = row.problem === 'bad-time';
      const saveOff = !!(saved && typeof saved === 'object' && saved.canSave === false);
      row = { ...row, maybeSaved: true, canResume: false, canSave: !bad && !saveOff, reason: bad ? row.reason : maybeWords };
    }
    out.push(row);
  }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.accountId.localeCompare(b.accountId) || a.platform.localeCompare(b.platform));
  return out;
}

module.exports = {
  HELD_VERSION,
  HELD_DIR_NAME,
  HELD_MAX_BYTES,
  HELD_MAX_AGE_MS,
  HELD_CLOCK_SKEW_MS,
  HELD_REASONS,
  encodeHeld,
  decodeHeld,
  isHeldKey,
  heldFileName,
  heldPath,
  localDayOf,
  heldDayOf,
  heldDayOver,
  endOfLocalDay,
  buildHeld,
  heldMatches,
  heldShapeProblem,
  heldTimeProblem,
  heldLoadProblem,
  heldAsOf,
  heldPathOwner,
  unavailableRow,
  busyRow,
  heldSum,
  heldSumOk,
  setAsideOutcome,
  readHeld,
  writeHeld,
  saveHeld,
  removeHeld,
  setAsideHeld,
  summarizeHeld,
  listHeld,
  slowPartAgesAtStart,
  heldSlowPartAges,
  heldNotDue,
  restoreHeldRun,
};
