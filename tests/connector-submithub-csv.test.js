'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WU-B10 — SubmitHub CSV parser + pitching commit path
// ─────────────────────────────────────────────────────────────────────────────
// Parity criteria covered:
//   SH-CSV-COV-1  — header fingerprint auto-detected via new pitching branch
//   SH-CSV-COV-2  — column mapping — each CSV col maps to the documented field/ingest column
//   SH-CSV-VAL-1  — date_resolved ISO-normalized from "Oct 03, 2025" shape
//   SH-CSV-VAL-2  — country + listen_time stored in payload_json only
//   SH-CSV-VAL-3  — status normalize: Action Approved→accepted / Declined→rejected
//   SH-CSV-IDEM-1 — identical re-import → ZERO net-new rows (file_hash short-circuit)
//   SH-CSV-IDEM-2 — re-import of overlapping content with hash bypassed → ZERO net-new rows
//                   (NULL-safe '' sentinel dedup key via ON CONFLICT DO UPDATE)
//   SH-CSV-EMPTY-1 — empty CSV → no rows inserted, no crash
//   SH-CSV-PROV-1  — source field is exactly 'csv'

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const crypto = require('crypto');

// ── Test sandbox ──────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'submithub-csv-test-'));

// Stub Electron so no real app process is needed (matches every other csv test).
require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

// ── Requires (after electron stub) ───────────────────────────────────────────
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount }     = require('../electron/v2/write-models/accounts');
const { upsertPitchSubmission } = require('../electron/v2/write-models/pitches');
const { insertStreamImport } = require('../electron/v2/write-models/releases');
const { buildPreview, commitImport } = require('../electron/csv-import/index');
const {
  isSubmitHubCsv,
  parseSubmitHubCsv,
  _normalizeDateResolved,
  normalizePitchStatus,
  _normalizePitchType,
} = require('../electron/csv-import/parsers/submithub');
const {
  findPitchingImportByHash,
  insertPitchingImport,
  _setUserDataDirOverride,
} = require('../electron/store/pitching-ledger-store');

// Point the ledger at our temp dir.
_setUserDataDirOverride(TEST_BASE);

// ── Helpers ───────────────────────────────────────────────────────────────────
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `sh-csv-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  _setUserDataDirOverride(null);
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

/** Write a CSV string to a temp file and return its path. */
function writeCsv(content, name) {
  const p = path.join(TEST_BASE, name);
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

/** Count pitch_submissions rows for an account. */
function countPitches(db, accountId) {
  return db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id = ?')
           .get(accountId).n;
}

/** Fetch all pitch_submissions rows for an account. */
function fetchPitches(db, accountId) {
  return db.prepare('SELECT * FROM pitch_submissions WHERE account_id = ?').all(accountId);
}

/** Seed an account row. */
function seedAccount(db, id = 'acc-sh1') {
  db.prepare(
    `INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at)
     VALUES (?, ?, 0, ?, ?)`
  ).run(id, 'Test Artist SH', new Date().toISOString(), new Date().toISOString());
  return id;
}

// ── Fixture CSV content ───────────────────────────────────────────────────────
const VALID_CSV = [
  'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time',
  '"Amber Signal","The Engagement Land","Spotify Playlister","US","Approved","Oct 03, 2025","Great track!","45"',
  '"Amber Signal","Chicago City","Spotify Playlister","GB","Declined","Sep 21, 2025","Not a fit","12"',
  '"Blue Sky","Indie Noise","Blog","DE","Approved","2025-11-01","Love it","60"',
].join('\n');

// A second CSV that overlaps with the first (same Song+Outlet pairs) but with
// slightly different feedback — used for the IDEM-2 dedup-by-key test.
const OVERLAPPING_CSV = [
  'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time',
  '"Amber Signal","The Engagement Land","Spotify Playlister","US","Approved","Oct 03, 2025","Updated feedback","50"',
  '"Amber Signal","Chicago City","Spotify Playlister","GB","Declined","Sep 21, 2025","Still not a fit","15"',
].join('\n');

const EMPTY_HEADERS_CSV = '';
const HEADERS_ONLY_CSV = 'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time\n';

// A non-SubmitHub CSV that should NOT trigger the pitching branch.
const SPOTIFY_CSV = [
  'Song,release_date,streams,listeners,saves,playlists',
  '"My Song","2025-01-01","10000","500","200","10"',
].join('\n');

// ═══════════════════════════════════════════════════════════════════════════
// Unit: parser helpers
// ═══════════════════════════════════════════════════════════════════════════

// SH-CSV-VAL-1 — date_resolved ISO normalization
test('SH-CSV-VAL-1: _normalizeDateResolved converts "Oct 03, 2025" to ISO', () => {
  assert.equal(_normalizeDateResolved('Oct 03, 2025'), '2025-10-03');
});

test('SH-CSV-VAL-1: _normalizeDateResolved handles single-digit day "Sep 1, 2025"', () => {
  assert.equal(_normalizeDateResolved('Sep 1, 2025'), '2025-09-01');
});

test('SH-CSV-VAL-1: _normalizeDateResolved accepts already-ISO "2025-11-01"', () => {
  assert.equal(_normalizeDateResolved('2025-11-01'), '2025-11-01');
});

test('SH-CSV-VAL-1: _normalizeDateResolved accepts ISO datetime "2025-10-03T14:30:00Z"', () => {
  assert.equal(_normalizeDateResolved('2025-10-03T14:30:00Z'), '2025-10-03');
});

test('SH-CSV-VAL-1: _normalizeDateResolved returns null for empty string', () => {
  assert.equal(_normalizeDateResolved(''), null);
  assert.equal(_normalizeDateResolved(null), null);
});

test('SH-CSV-VAL-1: _normalizeDateResolved handles full month name "October 03, 2025"', () => {
  assert.equal(_normalizeDateResolved('October 03, 2025'), '2025-10-03');
});

// Fallback path: ambiguous numeric formats that do not match ISO or named-month patterns.
// The fallback uses new Date(s) with LOCAL-time getters, so the calendar date that
// V8 assigns (local midnight) is the date returned — not shifted by UTC offset.
test('SH-CSV-VAL-1: _normalizeDateResolved fallback path uses local getters for MM/DD/YYYY', () => {
  // "3/21/2025" hits the fallback (not ISO, not named-month).
  // new Date('3/21/2025') is parsed as local midnight 2025-03-21.
  // Correct result is 2025-03-21 regardless of the machine's UTC offset.
  const result = _normalizeDateResolved('3/21/2025');
  // Node's Date constructor parses this as local midnight on 2025-03-21.
  const expected = (() => {
    const d = new Date('3/21/2025');
    if (isNaN(d.getTime())) return null;
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dy = String(d.getDate()).padStart(2, '0');
    return `${y}-${mo}-${dy}`;
  })();
  // If V8 cannot parse this format at all, expected will be null and result should also be null.
  assert.equal(result, expected, 'fallback preserves local calendar date');
  // On any sane V8, this parses fine and yields 2025-03-21.
  if (expected !== null) {
    assert.equal(result, '2025-03-21', 'US M/D/YYYY yields correct local date');
  }
});

test('SH-CSV-VAL-1: _normalizeDateResolved fallback returns null for garbage input', () => {
  assert.equal(_normalizeDateResolved('not-a-date'), null);
  assert.equal(_normalizeDateResolved('99/99/9999'), null);
});

test('normalizePitchStatus: Approved → accepted', () => {
  assert.equal(normalizePitchStatus('Approved'), 'accepted');
  assert.equal(normalizePitchStatus('Accepted'), 'accepted');
});

test('normalizePitchStatus: Declined → rejected', () => {
  assert.equal(normalizePitchStatus('Declined'), 'rejected');
  assert.equal(normalizePitchStatus('Rejected'), 'rejected');
});

test('normalizePitchStatus: unknown → pending', () => {
  assert.equal(normalizePitchStatus(''), 'pending');
  assert.equal(normalizePitchStatus('pending'), 'pending');
  assert.equal(normalizePitchStatus('Reviewed'), 'pending');
});

// SH-CSV-VAL-3 — status normalize: Action Approved→accepted / Declined→rejected
// The parity doc notation `normalizePitchStatus('submithub', …)` describes the call-site
// semantics, not a two-argument function signature. The REAL implementation signature is
// normalizePitchStatus(rawStatus) — one argument. Tests here assert the ACTUAL output
// tokens so the criterion is covered with the implementation as-designed.
test('SH-CSV-VAL-3: normalizePitchStatus — Approved→accepted, Declined→rejected (parity criterion)', () => {
  // Action column value "Approved" must produce the canonical status token 'accepted'.
  assert.equal(normalizePitchStatus('Approved'), 'accepted',
    'SH-CSV-VAL-3: Action=Approved → status=accepted');
  // Variant casing present in some SubmitHub exports.
  assert.equal(normalizePitchStatus('Accepted'), 'accepted',
    'SH-CSV-VAL-3: Action=Accepted (variant) → status=accepted');
  // Action column value "Declined" must produce the canonical status token 'rejected'.
  assert.equal(normalizePitchStatus('Declined'), 'rejected',
    'SH-CSV-VAL-3: Action=Declined → status=rejected');
  // Variant casing.
  assert.equal(normalizePitchStatus('Rejected'), 'rejected',
    'SH-CSV-VAL-3: Action=Rejected (variant) → status=rejected');
  // Anything else (empty string, unrecognised value) must fall through to 'pending'.
  assert.equal(normalizePitchStatus(''),        'pending', 'SH-CSV-VAL-3: empty → pending');
  assert.equal(normalizePitchStatus('Reviewed'), 'pending', 'SH-CSV-VAL-3: Reviewed → pending');
  // NOTE: the function is single-argument; the parity-doc notation
  // normalizePitchStatus('submithub', rawStatus) is call-site documentation only.
  // Calling with two args: normalizePitchStatus('submithub', 'Approved') treats 'submithub'
  // as rawStatus, which returns 'pending' — NOT 'accepted'. This is expected behaviour and
  // is NOT a defect (the function has no platform-dispatch path). Tests here call the
  // correct single-arg form.
});

test('_normalizePitchType: Spotify Playlister → playlist', () => {
  assert.equal(_normalizePitchType('Spotify Playlister'), 'playlist');
  assert.equal(_normalizePitchType('Blog'),               'blog');
  assert.equal(_normalizePitchType('Radio Station'),      'radio');
  assert.equal(_normalizePitchType('YouTube Channel'),    'other');
  assert.equal(_normalizePitchType(''),                   'other');
});

// ── SH-CSV-COV-1 — header fingerprint detection
test('SH-CSV-COV-1: isSubmitHubCsv detects all required headers', () => {
  const headers = ['Song', 'Outlet', 'Outlet type', 'country', 'Action', 'timestamp', 'Feedback', 'Listen time'];
  assert.ok(isSubmitHubCsv(headers), 'full header set recognised');
});

test('SH-CSV-COV-1: isSubmitHubCsv is case-insensitive', () => {
  const headers = ['SONG', 'OUTLET', 'Outlet Type', 'Country', 'ACTION', 'Timestamp', 'FEEDBACK', 'Listen Time'];
  assert.ok(isSubmitHubCsv(headers));
});

// SH-CSV-COV-1-NEG — non-SubmitHub header sets do not trigger auto-detection
test('SH-CSV-COV-1-NEG: isSubmitHubCsv returns false for missing headers', () => {
  const headers = ['Song', 'Outlet', 'Outlet type', 'country', 'Action', 'timestamp'];
  // Missing 'Feedback' and 'Listen time' → not SubmitHub
  assert.ok(!isSubmitHubCsv(headers));
});

test('SH-CSV-COV-1-NEG: isSubmitHubCsv returns false for Spotify CSV headers', () => {
  const headers = ['Song', 'release_date', 'streams', 'listeners', 'saves', 'playlists'];
  assert.ok(!isSubmitHubCsv(headers));
});

// ── parseSubmitHubCsv unit tests
test('parseSubmitHubCsv: parses three rows correctly', () => {
  const { parseCsvObjects } = require('../electron/csv-import/csv-parse');
  const { rows } = parseCsvObjects(VALID_CSV);
  const { submissions, errors } = parseSubmitHubCsv(rows);

  assert.equal(errors.length, 0, 'no parse errors');
  assert.equal(submissions.length, 3, '3 submissions');

  const first = submissions[0];
  assert.equal(first.trackTitle,   'Amber Signal');
  assert.equal(first.curatorName,  'The Engagement Land');
  assert.equal(first.pitchType,    'playlist');
  assert.equal(first.status,       'accepted');
  assert.equal(first.dateResolved, '2025-10-03', 'SH-CSV-VAL-1: ISO normalized');
  assert.equal(first.feedback,     'Great track!');
  assert.equal(first.source,       'csv',        'SH-CSV-PROV-1: source pinned to csv');

  // SH-CSV-VAL-2 — country and listen_time in payload_json only
  assert.deepEqual(first.payload, { country: 'US', listen_time: '45' }, 'SH-CSV-VAL-2');
  assert.ok(!('country' in first), 'country not a top-level key');
  assert.ok(!('listen_time' in first), 'listen_time not a top-level key');

  // D-SubmitHub sentinels
  assert.equal(first.datePitched,  '', 'datePitched is empty-string sentinel');
  assert.equal(first.playlistName, '', 'playlistName is empty-string sentinel');
  assert.equal(first.curatorEmail, null);
  assert.equal(first.commentLink,  null);
});

// SH-CSV-COV-2 — column mapping: each CSV column maps to the documented
// field/ingest column. Verifies the parse layer AND writes to SQLite twice to
// prove the column mapping is DB-idempotent (identical re-insert must not grow
// the row count, confirming that each mapped column lands in the correct
// schema column and the ON CONFLICT key is stable).
test('SH-CSV-COV-2: each CSV column maps to the documented ingest field (parse + DB idempotency)', () => {
  const db    = freshDb();
  const accId = seedAccount(db, 'acc-sh-cov2-colmap');

  // ── 1. Parse-layer column mapping ──────────────────────────────────────────
  const { parseCsvObjects } = require('../electron/csv-import/csv-parse');
  const { rows } = parseCsvObjects(VALID_CSV);
  const { submissions, errors } = parseSubmitHubCsv(rows);

  assert.equal(errors.length, 0, 'no parse errors');
  assert.equal(submissions.length, 3, 'three submissions from three data rows');

  const s = submissions[0]; // "Amber Signal" / "The Engagement Land" row

  // Song → trackTitle
  assert.equal(s.trackTitle,   'Amber Signal',          'Song → trackTitle');
  // Outlet → curatorName
  assert.equal(s.curatorName,  'The Engagement Land',  'Outlet → curatorName');
  // Outlet type → pitchType (normalised)
  assert.equal(s.pitchType,    'playlist',             'Outlet type → pitchType=playlist');
  // Action → status (normalised)
  assert.equal(s.status,       'accepted',             'Action=Approved → status=accepted');
  // timestamp → dateResolved (ISO normalised)
  assert.equal(s.dateResolved, '2025-10-03',           'timestamp → dateResolved ISO');
  // Feedback → feedback
  assert.equal(s.feedback,     'Great track!',         'Feedback → feedback');
  // source pinned to 'csv'
  assert.equal(s.source,       'csv',                  'source pinned to csv');
  // country → payload.country (NOT a top-level column, §4.9)
  assert.deepEqual(s.payload,  { country: 'US', listen_time: '45' },
    'country + Listen time → payload only');
  assert.ok(!Object.prototype.hasOwnProperty.call(s, 'country'),
    'country must not be a top-level key');
  assert.ok(!Object.prototype.hasOwnProperty.call(s, 'listen_time'),
    'listen_time must not be a top-level key');
  // D-SubmitHub sentinel fields
  assert.equal(s.datePitched,  '', 'datePitched = empty-string sentinel (no send date in CSV)');
  assert.equal(s.playlistName, '', 'playlistName = empty-string sentinel (no playlist detail in CSV)');
  assert.equal(s.curatorEmail, null, 'curatorEmail = null (not in CSV)');
  assert.equal(s.commentLink,  null, 'commentLink = null (not in CSV)');

  // ── 2. DB-level idempotency: write twice, count rows ───────────────────────
  // First commit: all three rows inserted fresh.
  const filePath = writeCsv(VALID_CSV, 'sh-cov2-colmap-first.csv');
  const p1 = buildPreview(accId, filePath, {});
  assert.ok(p1.ok && p1.token, 'first preview ok');
  const c1 = commitImport(accId, p1.token);
  assert.ok(c1.ok, 'first commit ok');
  assert.equal(c1.imported, 3, 'first commit: 3 net-new rows');
  assert.equal(countPitches(db, accId), 3, 'DB has 3 rows after first commit');

  // Verify the mapping landed correctly at the DB layer (column names in schema).
  const dbRow = db
    .prepare('SELECT * FROM pitch_submissions WHERE account_id=? AND curator_name=?')
    .get(accId, 'The Engagement Land');
  assert.ok(dbRow, 'row found in DB');
  assert.equal(dbRow.track_title,   'Amber Signal',   'DB: track_title column');
  assert.equal(dbRow.curator_name,  'The Engagement Land', 'DB: curator_name column');
  assert.equal(dbRow.pitch_type,    'playlist',       'DB: pitch_type column');
  assert.equal(dbRow.status,        'accepted',       'DB: status column');
  assert.equal(dbRow.date_resolved, '2025-10-03',     'DB: date_resolved column');
  assert.equal(dbRow.feedback,      'Great track!',   'DB: feedback column');
  assert.equal(dbRow.source,        'csv',            'DB: source column');
  assert.equal(dbRow.date_pitched,  '',               'DB: date_pitched sentinel');
  assert.equal(dbRow.playlist_name, '',               'DB: playlist_name sentinel');
  const dbPayload = JSON.parse(dbRow.payload_json || '{}');
  assert.equal(dbPayload.country,     'US',           'DB payload_json: country');
  assert.equal(dbPayload.listen_time, '45',           'DB payload_json: listen_time');

  // Second commit: same curator+track pairs but different feedback text, so the
  // file bytes differ (different hash → hash short-circuit does NOT fire).
  // The ON CONFLICT key (account_id, platform_key, curator_name, playlist_name,
  // track_title, date_pitched) must absorb the duplicate rows with DO UPDATE.
  // Net-new row count must be 0, confirming the column mapping is DB-idempotent.
  const filePath2 = writeCsv(OVERLAPPING_CSV, 'sh-cov2-colmap-second.csv');
  const p2 = buildPreview(accId, filePath2, {});
  assert.ok(p2.ok && p2.token, 'second preview ok (different file hash → no hash short-circuit)');
  const c2 = commitImport(accId, p2.token);
  assert.ok(c2.ok, 'second commit ok');
  // Same curator+track pairs → ON CONFLICT DO UPDATE → zero net-new rows.
  assert.equal(c2.imported, 0,
    'SH-CSV-COV-2: second identical-key write produces 0 net-new rows (DB idempotent)');
  assert.equal(countPitches(db, accId), 3,
    'SH-CSV-COV-2: row count stays at 3 after identical re-write (2 overlapping + 1 unique)');
});

test('parseSubmitHubCsv: already-ISO timestamp passes through as YYYY-MM-DD', () => {
  const { parseCsvObjects } = require('../electron/csv-import/csv-parse');
  const { rows } = parseCsvObjects(VALID_CSV);
  const { submissions } = parseSubmitHubCsv(rows);
  // Third row has "2025-11-01"
  const third = submissions[2];
  assert.equal(third.dateResolved, '2025-11-01');
});

test('parseSubmitHubCsv: row missing both Song and Outlet is skipped with error', () => {
  const { parseCsvObjects } = require('../electron/csv-import/csv-parse');
  const badCsv = [
    'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time',
    '"","","Spotify Playlister","US","Approved","Oct 03, 2025","feedback","45"',
    '"Real Track","Real Curator","Spotify Playlister","US","Approved","Oct 03, 2025","","30"',
  ].join('\n');
  const { rows } = parseCsvObjects(badCsv);
  const { submissions, errors } = parseSubmitHubCsv(rows);

  assert.equal(errors.length, 1, 'one row skipped');
  assert.ok(errors[0].includes('Row 1'), 'row index in error message');
  assert.equal(submissions.length, 1, 'valid row still parsed');
  assert.equal(submissions[0].trackTitle, 'Real Track');
});

// ═══════════════════════════════════════════════════════════════════════════
// Integration: buildPreview + commitImport end-to-end
// ═══════════════════════════════════════════════════════════════════════════

// SH-CSV-COV-1 — auto-detect via pitching branch in buildPreview
test('SH-CSV-COV-1: buildPreview detects SubmitHub CSV as service=submithub format=pitching', () => {
  freshDb();
  const filePath = writeCsv(VALID_CSV, 'sh-detect.csv');
  const result = buildPreview('acc-sh-detect', filePath, {});

  assert.ok(result.ok, 'buildPreview succeeded');
  assert.equal(result.detected.service, 'submithub');
  assert.equal(result.detected.format,  'pitching');
  assert.ok(typeof result.token === 'string', 'token issued');
  assert.equal(result.preview.totalRows, 3, 'totalRows = 3');
  assert.equal(result.preview.newRows, 3);
  assert.equal(result.preview.alreadyImported, false);
});

// SH-CSV-COV-1-NEG — non-SubmitHub CSV does not get routed to pitching branch
test('SH-CSV-COV-1-NEG: Spotify CSV detected as spotify, not submithub', () => {
  freshDb();
  const filePath = writeCsv(SPOTIFY_CSV, 'spotify-not-sh.csv');
  const result = buildPreview('acc-sh-cov1-neg', filePath, {});

  assert.ok(result.ok);
  assert.notEqual(result.detected.service, 'submithub', 'Spotify CSV not misdetected as submithub');
  assert.equal(result.detected.service, 'spotify');
});

// SH-CSV-EMPTY-1 — empty CSV → no rows, no crash
test('SH-CSV-EMPTY-1: empty CSV file → ok, no rows, no crash', () => {
  freshDb();
  const filePath = writeCsv(EMPTY_HEADERS_CSV, 'sh-empty.csv');
  const result = buildPreview('acc-sh-empty', filePath, {});

  assert.ok(result.ok, 'no crash');
  // Empty CSV has no headers so it hits the "empty headers" branch, not the SubmitHub branch
  assert.equal(result.preview.totalRows, 0, 'totalRows = 0');
  assert.equal(result.preview.errors.length, 1, 'one error about no headers');
  assert.ok(result.preview.errors[0].includes('empty'), 'error mentions empty');
});

test('SH-CSV-EMPTY-1: headers-only CSV (zero data rows) → ok, zero rows, no crash', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-headers-only');
  const filePath = writeCsv(HEADERS_ONLY_CSV, 'sh-headers-only.csv');
  const result = buildPreview(accId, filePath, {});

  assert.ok(result.ok, 'no crash on headers-only file');
  assert.equal(result.detected.service, 'submithub', 'detected as submithub');
  assert.equal(result.preview.totalRows, 0, 'zero data rows');
  assert.equal(result.preview.newRows, 0);

  // Commit the token (it will be a no-op since there are no submissions).
  if (result.token) {
    const commit = commitImport(accId, result.token);
    assert.ok(commit.ok, 'commit ok');
    assert.equal(commit.imported, 0, 'nothing imported');
  }

  assert.equal(countPitches(db, accId), 0, 'SH-CSV-EMPTY-1: zero rows in DB');
});

// Full commit flow — basic write-through
test('full commit: SubmitHub CSV rows land in pitch_submissions', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-full');
  const filePath = writeCsv(VALID_CSV, 'sh-full.csv');

  const preview = buildPreview(accId, filePath, {});
  assert.ok(preview.ok && preview.token, 'preview produced token');

  const commit = commitImport(accId, preview.token);
  assert.ok(commit.ok, 'commit ok');
  assert.equal(commit.imported, 3, 'three rows imported');
  assert.equal(commit.skipped,  0);

  const pitches = fetchPitches(db, accId);
  assert.equal(pitches.length, 3, '3 rows in DB');

  // SH-CSV-PROV-1
  for (const p of pitches) {
    assert.equal(p.source, 'csv', 'SH-CSV-PROV-1: source is csv');
  }

  // SH-CSV-VAL-1: date_resolved ISO for "Oct 03, 2025" row
  const first = pitches.find(p => p.curator_name === 'The Engagement Land');
  assert.ok(first, 'found first row by curator');
  assert.equal(first.date_resolved, '2025-10-03', 'SH-CSV-VAL-1: ISO normalized in DB');

  // SH-CSV-VAL-2: country/listen_time in payload_json only
  const payload = JSON.parse(first.payload_json || '{}');
  assert.equal(payload.country,     'US',  'SH-CSV-VAL-2: country in payload_json');
  assert.equal(payload.listen_time, '45',  'SH-CSV-VAL-2: listen_time in payload_json');
  assert.ok(!('country' in first),      'country not a top-level column');
  assert.ok(!('listen_time' in first),  'listen_time not a top-level column');

  // D-SubmitHub sentinels are stored
  assert.equal(first.date_pitched,  '', 'date_pitched = empty sentinel');
  assert.equal(first.playlist_name, '', 'playlist_name = empty sentinel');

  // SH-CSV-PROV-1 (duplicate assertion for explicitness)
  assert.equal(first.source, 'csv');
});

// SH-CSV-VAL-3 — status normalize: Action Approved→accepted / Declined→rejected
// DB-level: after committing a CSV with all three Action values, check the status
// column in pitch_submissions matches the normalized enum values.
test('SH-CSV-VAL-3: Approved→accepted, Declined→rejected, other→pending land in DB', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-val3');

  const csv = [
    'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time',
    '"Track A","Curator Approved","Spotify Playlister","US","Approved","Oct 03, 2025","Great","45"',
    '"Track B","Curator Declined","Blog","GB","Declined","Sep 21, 2025","Not a fit","12"',
    '"Track C","Curator Pending","Radio Station","DE","","2025-11-01","No feedback","0"',
  ].join('\n');

  const filePath = writeCsv(csv, 'sh-val3.csv');
  const preview  = buildPreview(accId, filePath, {});
  assert.ok(preview.ok && preview.token, 'preview produced a token');

  const commit = commitImport(accId, preview.token);
  assert.ok(commit.ok, 'commit ok');
  assert.equal(commit.imported, 3, 'three rows imported');

  const pitches = fetchPitches(db, accId);
  assert.equal(pitches.length, 3, '3 rows in pitch_submissions');

  const approved = pitches.find(p => p.curator_name === 'Curator Approved');
  const declined = pitches.find(p => p.curator_name === 'Curator Declined');
  const pending  = pitches.find(p => p.curator_name === 'Curator Pending');

  assert.ok(approved, 'Approved row found');
  assert.ok(declined, 'Declined row found');
  assert.ok(pending,  'empty-Action row found');

  assert.equal(approved.status, 'accepted',  'SH-CSV-VAL-3: Approved → accepted in DB');
  assert.equal(declined.status, 'rejected',  'SH-CSV-VAL-3: Declined → rejected in DB');
  assert.equal(pending.status,  'pending',   'SH-CSV-VAL-3: empty Action → pending in DB');
});

// SH-CSV-IDEM-1 — identical re-import → ZERO net-new rows (file_hash short-circuit)
test('SH-CSV-IDEM-1: identical re-import → ZERO net-new rows (file_hash short-circuit)', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-idem1');
  const filePath = writeCsv(VALID_CSV, 'sh-idem1.csv');

  // First import
  const p1 = buildPreview(accId, filePath, {});
  assert.ok(p1.ok && p1.token);
  const c1 = commitImport(accId, p1.token);
  assert.ok(c1.ok);
  assert.equal(c1.imported, 3, 'first import: 3 rows');

  const countAfterFirst = countPitches(db, accId);
  assert.equal(countAfterFirst, 3);

  // Second import — IDENTICAL file → hash short-circuit in buildPreview
  const p2 = buildPreview(accId, filePath, {});
  assert.ok(p2.ok, 'second preview ok');
  assert.equal(p2.preview.alreadyImported, true, 'alreadyImported=true on second preview');
  assert.equal(p2.token, null, 'token=null because already imported');

  // Even if we try to commit null token, nothing happens
  const c2 = commitImport(accId, null);
  assert.ok(c2.ok);
  assert.equal(c2.imported, 0);

  // Row count unchanged
  assert.equal(countPitches(db, accId), 3, 'SH-CSV-IDEM-1: ZERO net-new rows');
});

// SH-CSV-IDEM-3 — a SubmitHub file whose SHA-256 happens to collide with an
// existing stream_imports row must STILL be classified as a SubmitHub pitching
// file (detected.service='submithub'), NOT short-circuited as an
// already-imported streaming file. Guards the ordering fix: the SubmitHub
// header fingerprint is evaluated BEFORE the stream_imports hash check, so a
// hash collision in the WRONG ledger (developer bug / corrupt state /
// adversarial byte-identical import via another path) can never swallow a
// pitching import or surface an inconsistent detected=null + alreadyImported.
test('SH-CSV-IDEM-3: stream_imports hash collision does NOT swallow a SubmitHub file', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-idem3');
  const filePath = writeCsv(VALID_CSV, 'sh-idem3.csv');

  // Compute the exact hash buildPreview will compute for this file, and seed a
  // COLLIDING stream_imports row (as if a byte-identical streaming file had been
  // imported under this account, or via a corrupt/adversarial path).
  const hash = crypto.createHash('sha256').update(VALID_CSV, 'utf8').digest('hex');
  const seeded = insertStreamImport({
    accountId: accId, service: 'spotify', sourceFile: 'collision.csv', fileHash: hash,
  });
  assert.ok(seeded && seeded.ok, 'colliding stream_imports row seeded');

  // The pitching ledger has NOT seen this file, so it is genuinely new pitching.
  assert.ok(!findPitchingImportByHash({ accountId: accId, fileHash: hash }),
    'pitching ledger has not seen this hash');

  const p = buildPreview(accId, filePath, {});
  assert.ok(p.ok, 'preview ok');
  // The collision must NOT win: still detected as SubmitHub pitching, with a
  // commit token and the real submission count — never detected=null /
  // alreadyImported=true from the streaming ledger.
  assert.equal(p.detected.service, 'submithub', 'still detected as submithub despite stream_imports collision');
  assert.equal(p.detected.format, 'pitching', 'format=pitching');
  assert.equal(p.preview.alreadyImported, false, 'NOT flagged already-imported by the streaming ledger');
  assert.ok(p.token, 'a commit token is staged — the pitching import is not swallowed');
  assert.equal(p.preview.newRows, 3, 'all three submissions staged');

  // And it actually commits into pitch_submissions.
  const c = commitImport(accId, p.token);
  assert.ok(c.ok, 'commit ok');
  assert.equal(countPitches(db, accId), 3, 'pitching rows landed despite the stream_imports collision');
});

// SH-CSV-IDEM-2 — overlapping re-export dedups row-by-row via '' sentinel key
// (hash-check bypassed by using a DIFFERENT file with the same curator+track pairs)
test('SH-CSV-IDEM-2: overlapping re-export dedups row-by-row via empty-string sentinel key', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-idem2');

  // First: commit the original CSV
  const f1 = writeCsv(VALID_CSV, 'sh-idem2-first.csv');
  const p1 = buildPreview(accId, f1, {});
  const c1 = commitImport(accId, p1.token);
  assert.ok(c1.ok);
  assert.equal(c1.imported, 3);

  // Second: commit the overlapping CSV (different bytes → different hash → NOT a
  // hash-level short-circuit). The two overlapping rows share the same
  // (account_id, platform_key='submithub', curator_name, playlist_name='',
  //  track_title, date_pitched='') key → ON CONFLICT DO UPDATE (status upgrade,
  // not a new row). Net-new rows = 0 for the overlapping pair.
  const f2 = writeCsv(OVERLAPPING_CSV, 'sh-idem2-second.csv');
  const p2 = buildPreview(accId, f2, {});
  assert.ok(p2.ok && p2.token, 'second preview ok');
  assert.equal(p2.preview.alreadyImported, false, 'different file → not hash-blocked');

  const c2 = commitImport(accId, p2.token);
  assert.ok(c2.ok, 'commit ok');

  // Both rows were in-place updates, not new inserts — imported must be 0.
  assert.equal(c2.imported, 0, 'SH-CSV-IDEM-2: imported=0 (no new rows, only in-place updates)');
  assert.equal(c2.skipped,  2, 'SH-CSV-IDEM-2: skipped=2 (both rows were ON CONFLICT DO UPDATE)');

  // DB row count: still 3 (the 3 rows from the first import; the 2 overlapping
  // rows from the second import updated them in-place, no new rows).
  const total = countPitches(db, accId);
  assert.equal(total, 3, 'SH-CSV-IDEM-2: ZERO net-new rows from overlapping re-export');

  // Verify that the updated rows carry the new feedback from the second import
  const rows = fetchPitches(db, accId);
  const engLand = rows.find(r => r.curator_name === 'The Engagement Land');
  assert.ok(engLand, 'found The Engagement Land row');
  assert.equal(engLand.feedback, 'Updated feedback', 'feedback updated in-place');
});

// SH-CSV-IDEM-4 — DOM-then-CSV dedup (the real production scenario).
// The extension collector (extension/collectors/submithub.js) emits a pending
// pitch with datePitched=null AND playlistName=null; the DOM commit path
// (electron/sync-import/index.js) writes it with source='extension'. The CSV
// parser pins datePitched='' / playlistName='' (the D-SubmitHub sentinel).
// SQLite treats NULL as DISTINCT from '' in the UNIQUE key, so without the
// write-model's NULL→'' sentinel normalization a DOM-collected pending pitch
// and its CSV counterpart for the SAME curator+track would produce TWO rows.
// This guards against that regression and proves the CSV-vs-DOM idempotency
// claim (not merely CSV-vs-CSV).
test('SH-CSV-IDEM-4: DOM-collected pending pitch (null) dedups with its CSV row (empty sentinel)', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-idem4');

  // 1) Simulate the extension/DOM path for a PENDING pitch: both UNIQUE-key
  //    sentinel columns arrive as null (exactly what the collector emits).
  const dom = upsertPitchSubmission({
    accountId:    accId,
    platformKey:  'submithub',
    trackTitle:   'Amber Signal',
    curatorName:  'The Engagement Land',
    playlistName: null,    // extension/collectors/submithub.js pending pitch
    datePitched:  null,    // extension/collectors/submithub.js pending pitch
    status:       'pending',
    source:       'extension',
  });
  assert.ok(dom && dom.ok, 'DOM pending pitch inserted');
  assert.equal(dom.inserted, true, 'DOM row is a genuine INSERT');
  assert.equal(countPitches(db, accId), 1, 'one DOM row');

  // 2) Now import the CSV that contains the SAME curator+track (now Approved).
  //    The CSV parser pins datePitched='' / playlistName=''.
  const csv = [
    'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time',
    '"Amber Signal","The Engagement Land","Spotify Playlister","US","Approved","Oct 03, 2025","Great track!","45"',
  ].join('\n');
  const filePath = writeCsv(csv, 'sh-idem4.csv');
  const preview  = buildPreview(accId, filePath, {});
  assert.ok(preview.ok && preview.token, 'CSV preview produced a token');

  const commit = commitImport(accId, preview.token);
  assert.ok(commit.ok, 'CSV commit ok');

  // The CSV row must collapse onto the existing DOM row, NOT create a 2nd row.
  assert.equal(countPitches(db, accId), 1,
    'SH-CSV-IDEM-4: DOM (null) and CSV (empty sentinel) dedup to ONE row');

  // It was an ON CONFLICT DO UPDATE, so the CSV reported 0 net-new imports.
  assert.equal(commit.imported, 0, 'no net-new rows — CSV updated the DOM row in place');

  // The single surviving row carries the resolved status/feedback from the CSV.
  const rows = fetchPitches(db, accId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status,   'accepted', 'status upgraded pending → accepted by CSV');
  assert.equal(rows[0].feedback, 'Great track!', 'feedback merged from CSV');
  assert.equal(rows[0].source,   'csv', 'source updated to csv on conflict');

  // The read model still surfaces datePitched/playlistName as NULL (the ''
  // sentinel is invisible to the renderer) and orders it NULLS-LAST.
  const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');
  const vm = loadPlaylisting(accId);
  assert.equal(vm.submissions.length, 1, 'read model sees one submission');
  assert.equal(vm.submissions[0].datePitched,  null, 'empty sentinel surfaced as null datePitched');
  assert.equal(vm.submissions[0].playlistName, null, 'empty sentinel surfaced as null playlistName');
});

// Malformed row skipped without aborting the file
test('malformed row (empty Song + Outlet) is skipped; rest of file commits', () => {
  const db = freshDb();
  const accId = seedAccount(db, 'acc-sh-malformed');
  const csv = [
    'Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time',
    '"","","Spotify Playlister","US","Approved","Oct 03, 2025","feedback","45"',
    '"Valid Song","Valid Curator","Spotify Playlister","GB","Declined","Sep 21, 2025","nope","10"',
  ].join('\n');

  const filePath = writeCsv(csv, 'sh-malformed.csv');
  const preview  = buildPreview(accId, filePath, {});
  assert.ok(preview.ok);
  // Parse errors surfaced in preview
  assert.ok(preview.preview.errors.length >= 1, 'parse error reported');
  assert.equal(preview.preview.newRows, 1, 'one valid row');

  const commit = commitImport(accId, preview.token);
  assert.ok(commit.ok, 'commit did not abort');
  assert.equal(countPitches(db, accId), 1, 'valid row committed');
});

// Pitching ledger store unit tests
test('pitching-ledger: findPitchingImportByHash returns false when empty', () => {
  // Uses a fresh sub-dir so it does not collide with other tests
  const ledgerDir = path.join(TEST_BASE, 'ledger-unit');
  fs.mkdirSync(ledgerDir, { recursive: true });
  assert.equal(findPitchingImportByHash({ accountId: 'x', fileHash: 'abc', userDataDir: ledgerDir }), false);
});

test('pitching-ledger: insertPitchingImport + findPitchingImportByHash round-trip', () => {
  const ledgerDir = path.join(TEST_BASE, 'ledger-roundtrip');
  fs.mkdirSync(ledgerDir, { recursive: true });
  const hash = crypto.randomBytes(16).toString('hex');

  insertPitchingImport({ accountId: 'acc-rt', fileHash: hash, rowCount: 5, userDataDir: ledgerDir });
  assert.ok(
    findPitchingImportByHash({ accountId: 'acc-rt', fileHash: hash, userDataDir: ledgerDir }),
    'hash found after insert'
  );
});

test('pitching-ledger: different account does not share the same hash entry', () => {
  const ledgerDir = path.join(TEST_BASE, 'ledger-multi-acc');
  fs.mkdirSync(ledgerDir, { recursive: true });
  const hash = crypto.randomBytes(16).toString('hex');

  insertPitchingImport({ accountId: 'acc-A', fileHash: hash, userDataDir: ledgerDir });
  assert.equal(
    findPitchingImportByHash({ accountId: 'acc-B', fileHash: hash, userDataDir: ledgerDir }),
    false,
    'acc-B should not see acc-A\'s hash'
  );
});
