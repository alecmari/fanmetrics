'use strict';

// perf 1.5.2 · unit 3.5b — durability test for the superset-slice equivalence.
//
// _loadPosts / _loadReleases are now called ONCE per profile over a WIDE
// (superset) window, and _slicePostsByWindow / _sliceReleasesByWindow carve out
// each rise's own narrower sub-window in memory. The whole optimisation is only
// safe if slicing a superset load reproduces EXACTLY the rows a direct narrow
// SQL query would return — same rows, same order — for every real spelling
// `published_at` / `release_date` can take in the store: exact-bound
// timestamps, missing milliseconds, an explicit +00:00 offset, and (for
// releases) a bare date with no time component at all.
//
// This is pinned against the real node:sqlite engine (not a JS mock of SQLite's
// string comparison), because the equivalence claim is specifically that
// SQLite's BINARY collation on TEXT agrees with JavaScript's `>=`/`<=` on the
// same strings.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'drivers-slice-eq-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  _loadPosts,
  _loadReleases,
  _slicePostsByWindow,
  _sliceReleasesByWindow,
} = require('../electron/v2/read-models/drivers-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `drivers-slice-eq-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW_ISO = '2026-06-01T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-00000slice1';

function seedAccount(db, id = A1) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, 'Slice Artist', NOW_ISO, NOW_ISO);
}

let _postCounter = 0;
function seedPostAt(db, publishedAt, opts = {}) {
  _postCounter++;
  const platformKey = opts.platformKey || 'instagram';
  const basePlatform = opts.basePlatform || 'instagram';
  const ext = `${platformKey}-slice-${_postCounter}`;
  const info = db.prepare(`INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`)
    .run(A1, platformKey, basePlatform, ext, `ck-slice-${ext}`, opts.postType || 'post',
      opts.caption == null ? `Post ${_postCounter}` : opts.caption,
      publishedAt, NOW_ISO);
  return info.lastInsertRowid;
}

let _relCounter = 0;
function seedReleaseAt(db, title, releaseDate) {
  _relCounter++;
  const id = `bbbbbbbb-0000-0000-0000-${String(_relCounter).padStart(12, '0')}`;
  db.prepare(`INSERT INTO releases
      (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)`)
    .run(id, A1, title, releaseDate, `ck-slice-rel-${_relCounter}`, NOW_ISO, NOW_ISO);
  return id;
}

// ---------------------------------------------------------------------------
// Posts — boundary-hugging published_at spellings
// ---------------------------------------------------------------------------

test('_slicePostsByWindow(superset, narrow) === _loadPosts(db, ..., narrow) across real published_at spellings', () => {
  const db = freshDb();
  seedAccount(db);

  const wideFromMs = Date.parse('2020-01-01T00:00:00.000Z');
  const wideToMs = Date.parse('2030-01-01T00:00:00.000Z');
  const narrowFromMs = Date.parse('2026-05-10T00:00:00.000Z');
  const narrowToMs = Date.parse('2026-05-15T00:00:00.000Z');
  const narrowFromIso = new Date(narrowFromMs).toISOString();
  const narrowToIso = new Date(narrowToMs).toISOString();
  assert.equal(narrowFromIso, '2026-05-10T00:00:00.000Z');
  assert.equal(narrowToIso, '2026-05-15T00:00:00.000Z');

  // Exact bound, canonical ISO spelling — must be INCLUDED (>=/<= are inclusive).
  seedPostAt(db, narrowFromIso, { caption: 'exact lower bound' });
  seedPostAt(db, narrowToIso, { caption: 'exact upper bound' });
  // Missing milliseconds, sitting inside the narrow window — a real spelling a
  // scraper or a hand-edited row can carry.
  seedPostAt(db, '2026-05-12T09:30:00Z', { caption: 'no milliseconds' });
  // Explicit +00:00 offset instead of Z, also inside the narrow window.
  seedPostAt(db, '2026-05-13T18:00:00.500+00:00', { caption: 'explicit offset' });
  // One millisecond after the exact lower-bound instant — inside the window,
  // but not lexicographically identical to the bound string.
  seedPostAt(db, '2026-05-10T00:00:00.001Z', { caption: 'one ms after lower bound instant' });
  // Just outside the narrow window on each side, but inside the wide superset —
  // proves the slice actually excludes, not just "includes everything".
  seedPostAt(db, '2026-05-09T23:59:59.999Z', { caption: 'just before narrow lower bound' });
  seedPostAt(db, '2026-05-15T00:00:00.001Z', { caption: 'just after narrow upper bound' });
  // Comfortably outside the narrow window, comfortably inside the wide one.
  seedPostAt(db, '2026-01-01T00:00:00.000Z', { caption: 'far before, still in wide superset' });
  seedPostAt(db, '2026-12-01T00:00:00.000Z', { caption: 'far after, still in wide superset' });

  const superset = _loadPosts(db, A1, null, wideFromMs, wideToMs);
  assert.equal(superset.length, 9, 'every seeded post must land in the wide superset load');

  const sliced = _slicePostsByWindow(superset, narrowFromMs, narrowToMs);
  const direct = _loadPosts(db, A1, null, narrowFromMs, narrowToMs);

  assert.deepEqual(sliced, direct,
    'slicing the superset must reproduce the direct narrow SQL query exactly — same rows, same order');
  assert.equal(sliced.length, 5, 'exactly the five boundary-inclusive/inside posts should survive the narrow window');
  assert.deepEqual(
    sliced.map((p) => p.caption),
    direct.map((p) => p.caption),
    'row order must match too (both are ORDER BY published_at ASC)',
  );
  closeDatabase();
});

test('_slicePostsByWindow narrow window can itself be an EMPTY sub-range of a non-empty superset', () => {
  const db = freshDb();
  seedAccount(db);
  seedPostAt(db, '2026-05-01T00:00:00.000Z');
  seedPostAt(db, '2026-05-20T00:00:00.000Z');

  const wideFromMs = Date.parse('2020-01-01T00:00:00.000Z');
  const wideToMs = Date.parse('2030-01-01T00:00:00.000Z');
  const superset = _loadPosts(db, A1, null, wideFromMs, wideToMs);
  assert.equal(superset.length, 2);

  const emptyFromMs = Date.parse('2026-05-10T00:00:00.000Z');
  const emptyToMs = Date.parse('2026-05-11T00:00:00.000Z');
  const sliced = _slicePostsByWindow(superset, emptyFromMs, emptyToMs);
  const direct = _loadPosts(db, A1, null, emptyFromMs, emptyToMs);
  assert.deepEqual(sliced, []);
  assert.deepEqual(sliced, direct);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Releases — with/without a time component in release_date
// ---------------------------------------------------------------------------

test('_sliceReleasesByWindow(superset, narrow) === _loadReleases(db, ..., narrow) across bare-date and timestamped release_date spellings', () => {
  const db = freshDb();
  seedAccount(db);

  const wideFromMs = Date.parse('2020-01-01T00:00:00.000Z');
  const wideToMs = Date.parse('2030-01-01T00:00:00.000Z');
  const narrowFromMs = Date.parse('2026-05-10T00:00:00.000Z');
  const narrowToMs = Date.parse('2026-05-15T00:00:00.000Z');

  // Bare date, exactly at the lower bound day — INCLUDED.
  seedReleaseAt(db, 'Bare date at lower bound', '2026-05-10');
  // Bare date, exactly at the upper bound day — INCLUDED.
  seedReleaseAt(db, 'Bare date at upper bound', '2026-05-15');
  // Full timestamp WITH a time component, same calendar day as the lower bound —
  // must still count as "on" that boundary day since both sides compare only
  // the first 10 characters (substr(...,1,10) in SQL, .slice(0,10) in JS).
  seedReleaseAt(db, 'Timestamped, lower bound day', '2026-05-10T23:00:00.000Z');
  // Full timestamp on a day strictly inside the window.
  seedReleaseAt(db, 'Timestamped, inside window', '2026-05-12T08:15:00.000Z');
  // Just outside the window on each side, still inside the wide superset.
  seedReleaseAt(db, 'Bare date, day before window', '2026-05-09');
  seedReleaseAt(db, 'Timestamped, day after window', '2026-05-16T00:00:00.000Z');
  // Comfortably outside, comfortably inside the wide superset.
  seedReleaseAt(db, 'Far before', '2026-01-01');
  seedReleaseAt(db, 'Far after', '2026-12-01T00:00:00.000Z');

  const superset = _loadReleases(db, A1, wideFromMs, wideToMs);
  assert.equal(superset.length, 8, 'every seeded release must land in the wide superset load');

  const sliced = _sliceReleasesByWindow(superset, narrowFromMs, narrowToMs);
  const direct = _loadReleases(db, A1, narrowFromMs, narrowToMs);

  assert.deepEqual(sliced, direct,
    'slicing the superset must reproduce the direct narrow SQL query exactly — same rows, same order');
  assert.equal(sliced.length, 4, 'the four boundary-inclusive/inside releases should survive the narrow window');
  assert.deepEqual(
    sliced.map((r) => r.title),
    direct.map((r) => r.title),
    'row order must match too (both are ORDER BY release_date ASC)',
  );
  closeDatabase();
});

test('_sliceReleasesByWindow narrow window can itself be an EMPTY sub-range of a non-empty superset', () => {
  const db = freshDb();
  seedAccount(db);
  seedReleaseAt(db, 'Early release', '2026-05-01');
  seedReleaseAt(db, 'Late release', '2026-05-20T12:00:00.000Z');

  const wideFromMs = Date.parse('2020-01-01T00:00:00.000Z');
  const wideToMs = Date.parse('2030-01-01T00:00:00.000Z');
  const superset = _loadReleases(db, A1, wideFromMs, wideToMs);
  assert.equal(superset.length, 2);

  const emptyFromMs = Date.parse('2026-05-10T00:00:00.000Z');
  const emptyToMs = Date.parse('2026-05-11T00:00:00.000Z');
  const sliced = _sliceReleasesByWindow(superset, emptyFromMs, emptyToMs);
  const direct = _loadReleases(db, A1, emptyFromMs, emptyToMs);
  assert.deepEqual(sliced, []);
  assert.deepEqual(sliced, direct);
  closeDatabase();
});
