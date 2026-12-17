'use strict';

// Release windows (migration 059) — the owner's own per-release period
// (DESIGN-1.6 decision 19; unit 1.5, optimize-16 w1e 2026-09-25).
//
// A window is a first and a last calendar day, plus an optional hashtag. It
// replaces Campaign mode as a per-release object. Nothing here writes a
// figure, and nothing is ever written on the owner's behalf: the editor's
// "Suggested: first 28 days" is a suggestion the owner must Save. The one
// automated source is 'converted-campaign', and it too runs only when the
// owner presses "Convert to release window".
//
// Validators live beside the write model (the journal.js convention): each
// throws an Error whose message is safe to show, and the IPC handlers turn a
// throw into `{ error }`. Every write is one parameterized statement or one
// short transaction; the handlers still serialize per artist (withLock) so a
// double-click can never race the partial UNIQUE index.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

const SOURCES = Object.freeze(['owner', 'converted-campaign']);
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Release ids are app-minted opaque strings (uuids today) — the journal's
// RELEASE_REF_RE, so a ref can never carry a path, a quote or whitespace.
const RELEASE_REF_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One tag: letters, digits and underscore (what every platform accepts).
const HASHTAG_RE = /^#?([\p{L}\p{N}_]{1,100})$/u;
// A push longer than a year is almost certainly a typo'd year.
const MAX_WINDOW_DAYS = 366;
const SET_KEYS = Object.freeze(['releaseRef', 'startDay', 'endDay', 'hashtag', 'source']);
// 059's CHECK on release_title (length <= 300). A catalog title can be longer
// (a long feature list); the window keeps the first 300 characters rather
// than failing the Save.
const TITLE_MAX = 300;

// _clipTitle(title) → at most TITLE_MAX characters (code points, as SQLite's
// length() counts them, so a surrogate pair is never split), or null.
function _clipTitle(title) {
  if (title == null) return null;
  const t = String(title);
  if (!t) return null;
  const chars = Array.from(t);
  return chars.length > TITLE_MAX ? chars.slice(0, TITLE_MAX).join('') : t;
}

function _fail(msg) { throw new Error(msg); }
function _isPlainObject(v) { return v != null && typeof v === 'object' && !Array.isArray(v); }

function _dayNum(day) {
  const m = DAY_RE.exec(String(day || ''));
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (y < 1970 || y > 2200) return null;
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return Math.round(t / 86400000);
}

/** validateReleaseRef(ref) → ref. */
function validateReleaseRef(ref) {
  if (typeof ref !== 'string' || !RELEASE_REF_RE.test(ref)) _fail('Pick a release for this window.');
  return ref;
}

/** validateReleaseWindowId(id) → lower-cased uuid. */
function validateReleaseWindowId(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) _fail('Invalid release window id.');
  return id.toLowerCase();
}

/** validateDay(day, label) → the day string, or throws when it is not a real calendar day. */
function validateDay(day, label = 'Date') {
  if (typeof day !== 'string' || _dayNum(day) === null) _fail(`${label} must be a real calendar day (YYYY-MM-DD).`);
  return day;
}

/** validateHashtag(tag) → '#tag' | null. Empty means none. */
function validateHashtag(tag) {
  if (tag == null) return null;
  if (typeof tag !== 'string') _fail('The hashtag must be text.');
  const t = tag.normalize('NFC').trim();
  if (!t) return null;
  const m = HASHTAG_RE.exec(t);
  if (!m) _fail('Use one hashtag: letters, numbers and underscores only.');
  return `#${m[1]}`;
}

/**
 * validateReleaseWindowSet(payload) → { releaseRef, startDay, endDay, hashtag, source }.
 * Unknown keys are refused (a renderer can never smuggle a column).
 */
function validateReleaseWindowSet(payload) {
  if (!_isPlainObject(payload)) _fail('A release window needs a release, a first day and a last day.');
  for (const k of Object.keys(payload)) {
    if (!SET_KEYS.includes(k)) _fail(`Unknown release window field: ${k}`);
  }
  const releaseRef = validateReleaseRef(payload.releaseRef);
  const startDay = validateDay(payload.startDay, 'The first day');
  const endDay = validateDay(payload.endDay, 'The last day');
  const span = _dayNum(endDay) - _dayNum(startDay);
  if (span < 0) _fail('The last day is before the first day.');
  if (span + 1 > MAX_WINDOW_DAYS) _fail(`A release window can be at most ${MAX_WINDOW_DAYS} days.`);
  const hashtag = validateHashtag(payload.hashtag);
  const source = payload.source == null ? 'owner' : payload.source;
  if (!SOURCES.includes(source)) _fail('Unknown release window source.');
  return { releaseRef, startDay, endDay, hashtag, source };
}

function _tableExists(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  } catch (_) { return false; }
}

/**
 * setReleaseWindow({ accountId, releaseRef, startDay, endDay, hashtag, source })
 *   → { ok, id, created } | { error } | null (no database).
 * Upserts the release's ONE live window: an existing live row is updated in
 * place (same id), otherwise a new row is inserted. The release must belong
 * to this artist; its current title is kept for the "release is gone" line.
 */
function setReleaseWindow({ accountId, releaseRef, startDay, endDay, hashtag = null, source = 'owner', now = null } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableExists(db, 'release_windows')) return { error: 'Release windows are not available on this database yet.' };
  const rel = db.prepare('SELECT id, title FROM releases WHERE id = ? AND account_id = ?').get(releaseRef, accountId);
  if (!rel) return { error: 'That release is not in this artist’s catalog.' };
  const title = _clipTitle(rel.title);
  const at = now || nowIso();
  const live = db.prepare(
    'SELECT id FROM release_windows WHERE account_id = ? AND release_ref = ? AND cleared_at IS NULL',
  ).get(accountId, releaseRef);
  if (live) {
    db.prepare(
      `UPDATE release_windows
          SET start_day = ?, end_day = ?, hashtag = ?, source = ?, release_title = ?, updated_at = ?
        WHERE id = ? AND account_id = ?`,
    ).run(startDay, endDay, hashtag, source, title, at, live.id, accountId);
    return { ok: true, id: live.id, created: false };
  }
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO release_windows
       (id, account_id, release_ref, release_title, start_day, end_day, hashtag, source, created_at, updated_at, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
  ).run(id, accountId, releaseRef, title, startDay, endDay, hashtag, source, at, at);
  return { ok: true, id, created: true };
}

/**
 * clearReleaseWindow({ accountId, releaseRef }) → { ok, cleared } | null.
 * Soft clear: the live row gets cleared_at and stays for the record. Clearing
 * a release with no live window is a no-op (cleared: 0), never an error.
 */
function clearReleaseWindow({ accountId, releaseRef, now = null } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableExists(db, 'release_windows')) return { ok: true, cleared: 0 };
  const at = now || nowIso();
  const r = db.prepare(
    `UPDATE release_windows SET cleared_at = ?, updated_at = ?
      WHERE account_id = ? AND release_ref = ? AND cleared_at IS NULL`,
  ).run(at, at, accountId, releaseRef);
  return { ok: true, cleared: r.changes };
}

module.exports = {
  SOURCES,
  MAX_WINDOW_DAYS,
  TITLE_MAX,
  validateReleaseRef,
  validateReleaseWindowId,
  validateReleaseWindowSet,
  validateDay,
  validateHashtag,
  setReleaseWindow,
  clearReleaseWindow,
  _dayNum,
};
