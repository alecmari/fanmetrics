'use strict';

// CSV import pipeline tests (3.5 rewrite, Stage 4).
// Covers: auto-detect, Spotify audience-timeline + songs parsing,
// preview/commit flow, and idempotent re-import.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-import-test-'));

// Mock Electron environment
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
const { buildPreview, commitImport } = require('../electron/csv-import/index');
const { detectFromHeaders, refineSpotifySongsFormat } = require('../electron/csv-import/detect');
const { parseCsvObjects } = require('../electron/csv-import/csv-parse');
const { parseAudienceTimeline, parseSongs } = require('../electron/csv-import/parsers/spotify');
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');
const { upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `csv-import-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const TODAY = NOW.slice(0, 10);

function seedAccount(db, id = 'acc1', name = 'Test Artist') {
  db.prepare(`INSERT INTO accounts (id, name, revision, created_at, updated_at)
    VALUES (?, ?, 0, ?, ?)`).run(id, name, NOW, NOW);
  return id;
}

function writeCsv(content, filename) {
  const p = path.join(TEST_BASE, filename);
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

// ============================================================
// CSV parser unit tests
// ============================================================

test('parseCsvObjects: basic', () => {
  const { headers, rows } = parseCsvObjects('a,b,c\n1,2,3\n4,5,6\n');
  assert.deepEqual(headers, ['a', 'b', 'c']);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['a'], '1');
});

test('parseCsvObjects: quoted fields with commas', () => {
  const { rows } = parseCsvObjects('name,value\n"Smith, Jr.",42\n');
  assert.equal(rows[0]['name'], 'Smith, Jr.');
  assert.equal(rows[0]['value'], '42');
});

// IMP-5: a `"` that is NOT the first character of a field used to open
// quote-mode anyway, with nothing left in the file to close it \u2014 every comma
// and newline for the rest of the CSV was then swallowed as literal field
// content, silently merging every remaining row into one field.
test('IMP-5: a stray quote mid-field (e.g. an inches mark) does NOT swallow the rest of the file', () => {
  const csv = 'song,streams\n6" Speaker,100\nNext Song,200\n';
  const { rows } = parseCsvObjects(csv);
  assert.equal(rows.length, 2, 'both rows survive \u2014 the stray quote did not merge them into one field');
  assert.equal(rows[0]['song'], '6" Speaker', 'the stray quote is kept as a literal character');
  assert.equal(rows[0]['streams'], '100');
  assert.equal(rows[1]['song'], 'Next Song');
  assert.equal(rows[1]['streams'], '200');
});

test('IMP-5: a properly-opened quoted field (quote IS the first character) still works normally', () => {
  const { rows } = parseCsvObjects('name,value\n"Smith, "" Jr.",42\n');
  assert.equal(rows[0]['name'], 'Smith, " Jr.', 'RFC 4180 escaped-quote and embedded comma both still work');
  assert.equal(rows[0]['value'], '42');
});

// IMP-6: a row whose cell count does not match the header (a comma-shifted
// row from an unquoted embedded comma) used to import silently \u2014 extra cells
// dropped, missing cells defaulted to ''. rowErrors now names every such row.
test('IMP-6: a row with a different cell count than the header is reported in rowErrors', () => {
  // Header has 2 columns; the data row's unquoted embedded comma produces 3 cells.
  const csv = 'song,streams\nHello, World,1234\n';
  const { rows, rowErrors } = parseCsvObjects(csv);
  assert.equal(rows.length, 1);
  assert.equal(rowErrors.length, 1);
  assert.match(rowErrors[0], /Row 2: expected 2 columns, got 3/);
});

test('IMP-6: a well-formed CSV reports no rowErrors', () => {
  const { rowErrors } = parseCsvObjects('a,b,c\n1,2,3\n4,5,6\n');
  assert.deepEqual(rowErrors, []);
});

test('parseCsvObjects: BOM stripped', () => {
  const { headers } = parseCsvObjects('\uFEFFdate,listeners\n2024-01-01,100\n');
  assert.equal(headers[0], 'date');
});

// ============================================================
// Auto-detection
// ============================================================

test('detectFromHeaders: Spotify audience-timeline', () => {
  const headers = ['date', 'listeners', 'monthly listeners', 'monthly active listeners',
    'super listeners', 'streams', 'playlist adds', 'saves', 'followers'];
  const detected = detectFromHeaders(headers);
  assert.equal(detected.service, 'spotify');
  assert.equal(detected.format, 'audience-timeline');
});

test('detectFromHeaders: Spotify songs', () => {
  const headers = ['song', 'listeners', 'streams', 'saves', 'release_date'];
  const detected = detectFromHeaders(headers);
  assert.equal(detected.service, 'spotify');
  assert.equal(detected.format, 'songs');
});

test('detectFromHeaders: unknown service', () => {
  const headers = ['foo', 'bar', 'baz'];
  const detected = detectFromHeaders(headers);
  assert.equal(detected.service, null);
  assert.equal(detected.format, null);
});

// ============================================================
// Spotify songs format refinement
// ============================================================

test('refineSpotifySongsFormat: all-time (zeroed listeners+saves)', () => {
  const rows = [
    { listeners: '0', saves: '0', streams: '1000000' },
    { listeners: '0', saves: '0', streams: '500000' },
    { listeners: '0', saves: '0', streams: '250000' },
  ];
  assert.equal(refineSpotifySongsFormat(rows), 'songs-alltime');
});

test('refineSpotifySongsFormat: 28-day (listeners populated)', () => {
  const rows = [
    { listeners: '9000', saves: '150', streams: '15000' },
    { listeners: '5000', saves: '80', streams: '8000' },
    { listeners: '3000', saves: '50', streams: '5000' },
  ];
  assert.equal(refineSpotifySongsFormat(rows), 'songs-28day');
});

// MUS-22: raw Number() treats a grouped-digit string ('1,234') as NaN, which
// is never === 0 — an all-time export whose listeners column happens to be
// formatted with thousands separators (or is absent altogether) used to be
// forced into the 'songs-28day' classification even though it is genuinely
// an all-time (sentinel-zero) export.
test('MUS-22: all-time export with a grouped-digit zero-equivalent column is still classified all-time', () => {
  const rows = [
    { listeners: '0', saves: '0', streams: '1,497,647' },
    { listeners: '0', saves: '0', streams: '274,083' },
  ];
  assert.equal(refineSpotifySongsFormat(rows), 'songs-alltime');
});

test('MUS-22: an ABSENT listeners/saves column (undefined, not "0") is treated like the all-time sentinel', () => {
  // Real all-time exports zero the columns; a degenerate export that omits
  // them entirely must not be forced into 'songs-28day' just because
  // Number(undefined) is NaN.
  const rows = [
    { streams: '1497647' },
    { streams: '274083' },
  ];
  assert.equal(refineSpotifySongsFormat(rows), 'songs-alltime');
});

test('MUS-22: a genuinely windowed export with grouped-digit listeners is still classified 28-day', () => {
  const rows = [
    { listeners: '9,409', saves: '184', streams: '13,560' },
    { listeners: '938', saves: '12', streams: '1,448' },
  ];
  assert.equal(refineSpotifySongsFormat(rows), 'songs-28day', 'a real non-zero grouped value must not be misread as absent/zero');
});

// ============================================================
// Spotify audience-timeline parsing
// ============================================================

test('parseAudienceTimeline: basic', () => {
  const rows = [
    { date: '2024-01-01', listeners: '641', 'monthly listeners': '12151',
      'monthly active listeners': '3726', 'super listeners': '103',
      streams: '854', 'playlist adds': '31', saves: '42', followers: '3689' },
    { date: '2024-01-02', listeners: '715', 'monthly listeners': '12213',
      'monthly active listeners': '3713', 'super listeners': '99',
      streams: '907', 'playlist adds': '36', saves: '23', followers: '3690' },
  ];
  const { snapshots, errors } = parseAudienceTimeline(rows, NOW);
  assert.equal(errors.length, 0);
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].snapshotDate, '2024-01-01');
  assert.equal(snapshots[0].snapshot.monthly_listeners, 12151);
  assert.equal(snapshots[0].snapshot.followers, 3689);
  assert.equal(snapshots[0].snapshot.streams, 854);
});

test('parseAudienceTimeline: bad date skipped with error', () => {
  const rows = [
    { date: 'not-a-date', listeners: '100', 'monthly listeners': '1000',
      streams: '500', saves: '10', 'playlist adds': '5', followers: '500',
      'monthly active listeners': '200', 'super listeners': '10' },
  ];
  const { snapshots, errors } = parseAudienceTimeline(rows, NOW);
  assert.equal(snapshots.length, 0);
  assert.ok(errors.length > 0);
});

// ============================================================
// Spotify songs parsing
// ============================================================

test('parseSongs: all-time', () => {
  const rows = [
    { song: 'Release and Be Still', listeners: '0', streams: '1497647', saves: '0', release_date: '2014-05-20' },
    { song: 'Long Way Round', listeners: '0', streams: '274083', saves: '0', release_date: '2009-07-21' },
  ];
  const { releases, metricPoints, errors, format } = parseSongs(rows, TODAY, 'songs-alltime');
  assert.equal(format, 'songs-alltime');
  assert.equal(errors.length, 0);
  assert.equal(releases.length, 2);
  assert.equal(metricPoints.length, 2);
  assert.equal(metricPoints[0].streams, 1497647);
  assert.equal(metricPoints[0].saves, null); // 0 saves → null for all-time
  assert.equal(metricPoints[0].listeners, null); // 0 listeners → null for all-time
  assert.equal(metricPoints[0].releaseTitle, 'Release and Be Still');
});

test('parseSongs: 28-day — MUS-13 fix: windowed Streams is NOT written into the cumulative column', () => {
  const rows = [
    { song: 'Release and Be Still', listeners: '9409', streams: '13560', saves: '184', release_date: '2014-05-20' },
    { song: 'Long Way Round', listeners: '938', streams: '1448', saves: '12', release_date: '2009-07-21' },
  ];
  const { releases, metricPoints, errors, format } = parseSongs(rows, TODAY, 'songs-28day');
  assert.equal(format, 'songs-28day');
  assert.equal(errors.length, 0);
  assert.equal(releases.length, 2);
  // A 28-day export's Streams is a WINDOW total, not the lifetime cumulative —
  // it must never land in the cumulative `streams` column (that is the exact
  // corruption this pin used to assert as correct: pt.streams===13560, the
  // windowed value, in the cumulative column). It is preserved, unconflated,
  // under payload.signals.windowedStreams.
  assert.equal(metricPoints[0].streams, null);
  assert.equal(metricPoints[0].payload.signals.windowedStreams, 13560);
  assert.equal(metricPoints[0].listeners, 9409);
  assert.equal(metricPoints[0].saves, 184);
});

// ============================================================
// Full preview + commit pipeline
// ============================================================

const TIMELINE_CSV = `\uFEFFdate,listeners,monthly listeners,monthly active listeners,super listeners,streams,playlist adds,saves,followers
2024-01-01,641,12151,3726,103,854,31,42,3689
2024-01-02,715,12213,3713,99,907,36,23,3690
2024-01-03,675,12276,3719,99,922,38,37,3689
`;

const SONGS_ALL_CSV = `\uFEFFsong,listeners,streams,saves,release_date
"Release and Be Still",0,1497647,0,2014-05-20
"Long Way Round",0,274083,0,2009-07-21
"If I Don't Drift",0,172885,0,2009-07-21
`;

const SONGS_28D_CSV = `\uFEFFsong,listeners,streams,saves,release_date
"Release and Be Still",9409,13560,184,2014-05-20
"Long Way Round",938,1448,12,2009-07-21
`;

test('buildPreview: audience-timeline — detects service, returns newSnapshots count', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(TIMELINE_CSV, 'timeline-test.csv');
  const result = buildPreview(accountId, csvPath, {});

  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.detected.service, 'spotify');
  assert.equal(result.detected.format, 'audience-timeline');
  assert.equal(result.preview.newSnapshots, 3);
  assert.equal(result.preview.noops, 0);
  assert.ok(result.token, 'should have a token');
});

test('commitImport: audience-timeline — writes snapshots', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(TIMELINE_CSV, 'timeline-commit.csv');
  const preview = buildPreview(accountId, csvPath, {});
  assert.ok(preview.token, 'must have token');

  const result = commitImport(accountId, preview.token, {});
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.imported, 3);
  assert.equal(result.skipped, 0);
  assert.equal(result.errors.length, 0);

  const rows = db.prepare(
    "SELECT * FROM daily_snapshots WHERE account_id=? AND platform_key='spotify' ORDER BY snapshot_date"
  ).all(accountId);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].snapshot_date, '2024-01-01');
  assert.equal(rows[0].monthly_listeners, 12151);
  assert.equal(rows[0].followers, 3689);
});

test('idempotent re-import: audience-timeline — second import is no-op', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(TIMELINE_CSV, 'timeline-idem.csv');

  // First import
  const p1 = buildPreview(accountId, csvPath, {});
  assert.ok(p1.token);
  const r1 = commitImport(accountId, p1.token, {});
  assert.equal(r1.imported, 3);

  // Second import (same file) — should be detected as alreadyImported
  const p2 = buildPreview(accountId, csvPath, {});
  assert.equal(p2.preview.alreadyImported, true);
  assert.equal(p2.token, null);

  // Commit with null token is a no-op
  const r2 = commitImport(accountId, null, {});
  assert.ok(r2.ok);
  assert.equal(r2.imported, 0);

  // DB still has only 3 rows
  const rows = db.prepare("SELECT COUNT(*) as cnt FROM daily_snapshots WHERE account_id=?").get(accountId);
  assert.equal(rows.cnt, 3);
});

test('buildPreview + commitImport: songs all-time', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(SONGS_ALL_CSV, 'songs-all.csv');
  const preview = buildPreview(accountId, csvPath, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.detected.service, 'spotify');
  assert.ok(['songs-alltime', 'songs'].includes(preview.detected.format));
  assert.equal(preview.preview.newReleases, 3);
  assert.ok(preview.token);

  const result = commitImport(accountId, preview.token, {});
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.imported, 3);

  // Releases created
  const releases = db.prepare('SELECT title FROM releases WHERE account_id=? ORDER BY title').all(accountId);
  assert.equal(releases.length, 3);

  // Metric points created
  const points = db.prepare(
    "SELECT rmp.* FROM release_metric_points rmp JOIN releases r ON r.id=rmp.release_id WHERE r.account_id=? AND rmp.platform_key='spotify'"
  ).all(accountId);
  assert.equal(points.length, 3);
  const rbe = points.find(p => {
    const rel = db.prepare('SELECT title FROM releases WHERE id=?').get(p.release_id);
    return rel && rel.title === 'Release and Be Still';
  });
  assert.ok(rbe, 'metric point for Release and Be Still');
  assert.equal(rbe.streams, 1497647);
});

test('idempotent re-import: songs — second import same file is no-op', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(SONGS_ALL_CSV, 'songs-idem.csv');

  // First import
  const p1 = buildPreview(accountId, csvPath, {});
  assert.ok(p1.token);
  const r1 = commitImport(accountId, p1.token, {});
  assert.equal(r1.imported, 3);

  // Second import (same file)
  const p2 = buildPreview(accountId, csvPath, {});
  assert.equal(p2.preview.alreadyImported, true);
  assert.equal(p2.token, null);

  // DB unchanged
  const points = db.prepare("SELECT COUNT(*) as cnt FROM release_metric_points").get();
  assert.equal(points.cnt, 3);
});

// ============================================================
// FINDING 4 — commitImport records a connection_freshness heartbeat on a
// real import, and records NONE on a no-op (already-imported) re-import.
// ============================================================
test('commitImport: records a connection_freshness heartbeat (ok) on a real streaming import', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(SONGS_ALL_CSV, 'songs-freshness-ok.csv');
  const preview = buildPreview(accountId, csvPath, {});
  assert.ok(preview.token);
  const result = commitImport(accountId, preview.token, {});
  assert.equal(result.imported, 3);

  const beats = db.prepare(
    'SELECT platform_key, source_tier, source_origin, capture_outcome, row_count FROM connection_freshness WHERE account_id=?'
  ).all(accountId);
  assert.equal(beats.length, 1, 'exactly one heartbeat written for the import');
  assert.equal(beats[0].platform_key, 'spotify', 'platformKey derived from the metric points');
  assert.equal(beats[0].source_tier, 'streaming');
  assert.equal(beats[0].source_origin, 'imported');
  assert.equal(beats[0].capture_outcome, 'ok', 'imported+updated>0 → ok');
  assert.equal(beats[0].row_count, 3, 'rowCount is imported+updated (not skewed by skipped)');
});

test('commitImport: no-op already-imported re-import records NO new heartbeat', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(SONGS_ALL_CSV, 'songs-freshness-noop.csv');

  // First import → one heartbeat.
  const p1 = buildPreview(accountId, csvPath, {});
  const r1 = commitImport(accountId, p1.token, {});
  assert.equal(r1.imported, 3);
  const after1 = db.prepare(
    'SELECT capture_outcome, updated_synced_at FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get(accountId, 'spotify');
  assert.ok(after1, 'heartbeat present after first import');
  const firstBeatAt = after1.updated_synced_at;

  // Re-preview same bytes → alreadyImported, null token. commitImport(null) is
  // a no-op and must NOT write or refresh a heartbeat.
  const p2 = buildPreview(accountId, csvPath, {});
  assert.equal(p2.preview.alreadyImported, true);
  assert.equal(p2.token, null);
  const r2 = commitImport(accountId, p2.token, {});
  assert.equal(r2.imported, 0);

  const after2 = db.prepare(
    'SELECT updated_synced_at FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get(accountId, 'spotify');
  assert.equal(after2.updated_synced_at, firstBeatAt, 'no-op re-import did not refresh the heartbeat');

  // And exactly one row still.
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM connection_freshness WHERE account_id=?').get(accountId);
  assert.equal(cnt.c, 1, 'still exactly one heartbeat');
});

test('csv weekly delta: importer-written point + a prior point yield the correct weekDelta via loadDiscography', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // Import "today" → writes a release_metric_point at today's date (110000 streams).
  const csv = `\uFEFFsong,listeners,streams,saves,release_date\n"Song A",0,110000,0,2020-01-01\n`;
  const p = path.join(TEST_BASE, 'weekly-cur.csv');
  fs.writeFileSync(p, csv);
  const prev = buildPreview(accountId, p, {});
  assert.ok(prev.token);
  const r = commitImport(accountId, prev.token, {});
  assert.equal(r.imported, 1);

  const release = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Song A');
  assert.ok(release, 'release created by importer');

  // Simulate "last week's import": a prior insert-only point 8 days earlier (100000).
  const priorDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  upsertReleaseMetricPoint({
    releaseId: release.id, platformKey: 'spotify', capturedAt: priorDate,
    streams: 100000, source: 'imported',
  });

  // The read model differences the two importer-written points: (110000-100000)/100000 = 10.0%.
  const disco = loadDiscography(accountId);
  const rel = disco.releases.find(x => x.title === 'Song A');
  assert.ok(rel, 'release in discography');
  assert.equal(rel.total, 110000, 'Total = latest captured value');
  // 2026-09-24 optimize-16 U26: a 2020 song FIRST captured 8 days ago has no
  // observed prior window, so its percent is guarded ('young' in evidence)
  // even though its release date is old. The absolute gain still renders.
  assert.equal(rel.combinedGain.pct, null, 'percent guarded — the baseline is one week of observation');
  assert.equal(rel.combinedGain.pctReason, 'young');
  assert.equal(rel.combinedGain.gain, 10000, 'the absolute weekly gain is untouched');
  // The absolute weekly gain (10000) surfaces through the "Fastest this week" summary card.
  const fastest = disco.summary.find(s => s.key === 'fastest');
  assert.equal(fastest.value, 10000, 'fastest-release weekly absolute gain = 10000');
  assert.equal(fastest.title, 'Song A');
});

test('commitImport: same-day re-import with changed streams REPLACES the point (corrected re-import)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // First import: Song A at 100000 today.
  const csv1 = `\uFEFFsong,listeners,streams,saves,release_date\n"Song A",0,100000,0,2020-01-01\n`;
  const f1 = path.join(TEST_BASE, 'clobber-1.csv');
  fs.writeFileSync(f1, csv1);
  const p1 = buildPreview(accountId, f1, {});
  assert.ok(p1.token);
  const r1 = commitImport(accountId, p1.token, {});
  assert.equal(r1.imported, 1);

  // Second import: DIFFERENT file (different hash, so not short-circuited as
  // alreadyImported) with the SAME song on the SAME day but 999999 streams.
  const csv2 = `\uFEFFsong,listeners,streams,saves,release_date\n"Song A",0,999999,0,2020-01-01\n`;
  const f2 = path.join(TEST_BASE, 'clobber-2.csv');
  fs.writeFileSync(f2, csv2);
  const p2 = buildPreview(accountId, f2, {});
  assert.ok(p2.token, 'different file hash → new token, not alreadyImported');
  assert.equal(p2.preview.newPoints, 0, 'the existing release+day is not a NEW point');
  assert.equal(p2.preview.updatedPoints, 1, 'it is surfaced as an update in the preview');
  const r2 = commitImport(accountId, p2.token, {});
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(r2.imported, 0, 'no NEW point inserted for the same (release, platform, day)');
  assert.equal(r2.updated, 1, 'the colliding point is overwritten, counted as updated');

  // A corrected same-day re-import OVERWRITES that day's figure (replace mode),
  // while still keeping exactly one point per day so weekly differencing holds.
  const release = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Song A');
  const pts = db.prepare(
    "SELECT streams FROM release_metric_points WHERE release_id=? AND platform_key='spotify'"
  ).all(release.id);
  assert.equal(pts.length, 1, 'exactly one point for the day (no double-count)');
  assert.equal(pts[0].streams, 999999, 'corrected streams overwrite the stale 100000');
});

test('commitImport: songs CSV where every row is missing a title → graceful no-op, errors recorded', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // Every data row has an empty song title → parser errors on each, no releases.
  const csv = `\uFEFFsong,listeners,streams,saves,release_date\n"",0,12345,0,2020-01-01\n"",0,6789,0,2020-02-01\n`;
  const f = path.join(TEST_BASE, 'all-error.csv');
  fs.writeFileSync(f, csv);
  const preview = buildPreview(accountId, f, { service: 'spotify' });
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.preview.newReleases, 0, 'no releases parsed from title-less rows');
  assert.ok(preview.preview.errors.length >= 2, 'a parse error per title-less row');

  // Commit is a safe no-op and still records the batch in the ledger.
  const r = commitImport(accountId, preview.token, {});
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.imported, 0, 'nothing imported');
  const releases = db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id=?').get(accountId);
  assert.equal(releases.n, 0, 'no release rows created');
  const ledger = db.prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id=?').get(accountId);
  assert.equal(ledger.n, 1, 'the import batch is still recorded in stream_imports');
});

test('commitImport: audience-timeline does NOT overwrite existing scraped snapshot (B1 fix)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // Pre-seed a scraped snapshot for 2024-01-01 (simulates a live Spotify scrape)
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, 'spotify', 'spotify', '2024-01-01', ?, 9999, 99999, 888, '{"source":"scraped"}')
  `).run(accountId, new Date().toISOString());

  // Import a CSV that includes 2024-01-01 (same date as scraped row) + two new dates
  const csvPath = writeCsv(TIMELINE_CSV, 'timeline-clobber.csv');
  const preview = buildPreview(accountId, csvPath, {});
  // Preview should see 2 new (01-02, 01-03) and 1 noop (01-01 already exists)
  assert.equal(preview.preview.newSnapshots, 2, 'preview counts 2 new snapshots');
  assert.equal(preview.preview.noops, 1, 'preview counts 1 existing snapshot as noop');
  assert.ok(preview.token);

  const result = commitImport(accountId, preview.token, {});
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.imported, 2, 'only 2 new snapshots written');
  assert.equal(result.skipped, 1, '1 existing snapshot skipped');

  // The scraped row for 2024-01-01 must NOT be overwritten
  const scrapedRow = db.prepare(
    "SELECT followers, monthly_listeners FROM daily_snapshots WHERE account_id=? AND snapshot_date='2024-01-01'"
  ).get(accountId);
  assert.equal(scrapedRow.followers, 9999, 'original scraped followers preserved');
  assert.equal(scrapedRow.monthly_listeners, 99999, 'original scraped monthly_listeners preserved');
});

test('buildPreview: invalid file path returns error', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  const result = buildPreview(accountId, '/nonexistent/file.csv', {});
  assert.ok(!result.ok || (result.preview && result.preview.errors.length > 0) || result.error);
});

test('buildPreview: expired token fails commit gracefully', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const csvPath = writeCsv(SONGS_ALL_CSV, 'songs-expired.csv');
  const preview = buildPreview(accountId, csvPath, {});
  assert.ok(preview.token);

  // Commit with a bogus token
  const result = commitImport(accountId, 'not-a-real-token', {});
  assert.ok(!result.ok);
  assert.ok(result.errors.length > 0);
});

// ---------------------------------------------------------------------------
// Preview edge cases (S0 re-audit coverage warnings)
// ---------------------------------------------------------------------------

test('buildPreview: empty file → honest empty, no token', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  const f = writeCsv('', 'empty.csv');
  const r = buildPreview(accountId, f, {});
  assert.ok(r.ok);
  assert.equal(r.token, null);
  assert.equal(r.preview.totalRows, 0);
  assert.ok(r.preview.errors.length >= 1);
});

test('buildPreview: header-only file → no rows, no token', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  const f = writeCsv('song,listeners,streams,saves,release_date\n', 'header-only.csv');
  const r = buildPreview(accountId, f, {});
  assert.ok(r.ok);
  assert.equal(r.preview.totalRows, 0);
  assert.equal(r.preview.newReleases, 0);
});

test('buildPreview: unknown service (unrecognized headers) → error, no token', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  const f = writeCsv('foo,bar,baz\n1,2,3\n', 'unknown.csv');
  const r = buildPreview(accountId, f, {});
  assert.ok(r.ok);
  assert.equal(r.detected.service, null);
  assert.equal(r.token, null);
  assert.ok(r.preview.errors.some((e) => /detect/i.test(e)));
});

test('buildPreview: truly unsupported service still returns "not yet supported", no token', () => {
  // SoundCloud has no parser yet; force the service via opts so detection is moot.
  freshDb();
  const accountId = seedAccount(getDb());
  const f = writeCsv('track,plays\n"X",5\n', 'soundcloud-ish.csv');
  const r = buildPreview(accountId, f, { service: 'soundcloud' });
  assert.ok(r.ok);
  assert.equal(r.detected.service, 'soundcloud');
  assert.equal(r.token, null);
  assert.ok(r.preview.errors.some((e) => /not yet supported/i.test(e)));
});

// ---------------------------------------------------------------------------
// Apple Music for Artists catalog ("songs") import
// ---------------------------------------------------------------------------

// Real Apple Music for Artists export header + sample rows (capitalised headers
// are lowercased by parseCsvObjects, so the parser keys on lowercase).
const APPLE_CSV =
  'Song,Plays,Avg. Daily Listeners,Shazam Count,Radio Spins,Purchases\n' +
  'Paper Lanterns,7760,26,54,2,22\n' +
  'Rooms I Outgrew,4573,7,52,2,4\n' +
  'Middle of Nowhere,3229,15,8,0,9\n';

test('detect: Apple Music songs export (Song + Plays)', () => {
  const { headers } = parseCsvObjects(APPLE_CSV);
  assert.deepEqual(detectFromHeaders(headers), { service: 'apple', format: 'songs' });
});

test('buildPreview: Apple Music export auto-detects + stages a token', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  const f = writeCsv(APPLE_CSV, 'apple-songs.csv');
  const r = buildPreview(accountId, f, {});
  assert.ok(r.ok);
  assert.equal(r.detected.service, 'apple');
  assert.equal(r.detected.format, 'songs');
  assert.ok(r.token, 'a real token is staged (import is supported)');
  assert.equal(r.preview.newReleases, 3);
  assert.equal(r.preview.newPoints, 3);
  assert.equal(r.preview.errors.length, 0);
});

test('commitImport: Apple maps Plays→streams, Shazam→shazams, Purchases→purchases on applemusic', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f = writeCsv(APPLE_CSV, 'apple-commit.csv');
  const preview = buildPreview(accountId, f, {});
  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok);
  assert.equal(res.imported, 3);

  const row = db.prepare(`
    SELECT p.streams, p.shazams, p.purchases, p.platform_key, p.payload_json
      FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Paper Lanterns'
  `).get(accountId);
  assert.equal(row.platform_key, 'applemusic');
  assert.equal(row.streams, 7760);
  assert.equal(row.shazams, 54);
  assert.equal(row.purchases, 22);
  // Extra metrics with no first-class column are preserved in payload_json.
  // HARD-011: they ride payload.signals.<camelCase> (the discography read model
  // walks payload.signals via SIGNAL_META; the old top-level snake_case keys were
  // never read, so 7 radio-spin / 20 avg-daily-listener values were silently lost).
  const payload = JSON.parse(row.payload_json || '{}');
  assert.equal(payload.signals.avgDailyListeners, 26);
  assert.equal(payload.signals.radioSpins, 2);
});

test('commitImport: re-importing the same Apple file is an idempotent no-op', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  const f = writeCsv(APPLE_CSV, 'apple-idem.csv');

  const first = commitImport(accountId, buildPreview(accountId, f, {}).token, {});
  assert.equal(first.imported, 3);

  // Same file content again → already-imported, nothing staged, nothing written.
  const second = buildPreview(accountId, f, {});
  assert.equal(second.token, null);
  assert.ok(second.preview.alreadyImported);
});

test('Apple: two rows normalizing to the same title merge into one release (plays summed, not dropped)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  // "Café" and "Cafe" both normalize to canonical_key title:cafe. Without the
  // parser's merge the second metric point would collide on (release, applemusic,
  // day) and be dropped; with it they aggregate into one release + summed plays.
  const csv = 'Song,Plays,Shazam Count,Purchases\n"Café",1000,10,2\n"Cafe",500,5,1\n';
  const f = writeCsv(csv, 'apple-merge.csv');

  const preview = buildPreview(accountId, f, {});
  assert.equal(preview.detected.service, 'apple');
  assert.equal(preview.preview.newReleases, 1, 'the two title variants merge to ONE release');
  assert.equal(preview.preview.newPoints, 1, 'one metric point, not two colliding ones');

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 1);

  const row = db.prepare(`
    SELECT p.streams, p.shazams, p.purchases
      FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND p.platform_key = 'applemusic'
  `).all(accountId);
  assert.equal(row.length, 1, 'exactly one applemusic point (no silent drop)');
  assert.equal(row[0].streams, 1500, 'plays summed across the merged rows (1000 + 500)');
  assert.equal(row[0].shazams, 15, 'shazams summed (10 + 5)');
  assert.equal(row[0].purchases, 3, 'purchases summed (2 + 1)');
});

test('buildPreview: unsorted audience-timeline dateRange uses min/max, not first/last row', () => {
  freshDb();
  const accountId = seedAccount(getDb());
  // Rows deliberately out of order: latest first, earliest last.
  const csv = [
    'date,listeners,monthly listeners,monthly active listeners,super listeners,streams,playlist adds,saves,followers',
    '2024-03-15,700,13000,3000,90,900,40,20,3700',
    '2024-01-01,640,12000,3700,100,850,30,40,3680',
    '2024-02-10,660,12500,3650,95,880,33,30,3690',
  ].join('\n');
  const f = writeCsv(csv, 'unsorted-timeline.csv');
  const r = buildPreview(accountId, f, {});
  assert.ok(r.ok);
  assert.equal(r.detected.format, 'audience-timeline');
  assert.equal(r.preview.dateRange.from, '2024-01-01', 'from = min date regardless of row order');
  assert.equal(r.preview.dateRange.to, '2024-03-15', 'to = max date regardless of row order');
});

test('commitImport: all-time 0 sentinel → null saves/listeners persisted (not 0) via release_metric_points', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const csv = `\uFEFFsong,listeners,streams,saves,release_date\n"All Time Song",0,500000,0,2019-01-01\n`;
  const f = writeCsv(csv, 'alltime-null.csv');
  const preview = buildPreview(accountId, f, {});
  assert.ok(preview.token);
  const r = commitImport(accountId, preview.token, {});
  assert.equal(r.imported, 1);
  const release = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'All Time Song');
  const pt = db.prepare("SELECT streams, saves, listeners FROM release_metric_points WHERE release_id=?").get(release.id);
  assert.equal(pt.streams, 500000);
  assert.equal(pt.saves, null, 'all-time 0 saves persisted as null (not measured), not 0');
  assert.equal(pt.listeners, null, 'all-time 0 listeners persisted as null, not 0');
});

// ---------------------------------------------------------------------------
// S6 hardening + edge coverage
// ---------------------------------------------------------------------------

test('commitImport: committing the same file content twice records only ONE ledger row (ledger idempotency)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const content = `﻿song,listeners,streams,saves,release_date\n"Dup Song",0,4242,0,2021-01-01\n`;

  // Two DISTINCT files with IDENTICAL content → same file hash, two preview tokens.
  const fa = writeCsv(content, 'dup-a.csv');
  const fb = writeCsv(content, 'dup-b.csv');
  const pa = buildPreview(accountId, fa, {});
  assert.ok(pa.token);
  const ra = commitImport(accountId, pa.token, {});
  assert.equal(ra.imported, 1);

  // buildPreview on identical content now sees the prior import (hash match).
  const pb = buildPreview(accountId, fb, {});
  assert.equal(pb.preview.alreadyImported, true, 'identical content detected as already imported');
  assert.equal(pb.token, null);

  // Even a stale token from before would be a no-op at commit (hash recheck).
  const ledger = db.prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id=?').get(accountId);
  assert.equal(ledger.n, 1, 'exactly one ledger row for the same content');
});

test('commitImport: 28-day songs CSV writes non-null listeners/saves, but NULL (not windowed) streams, into release_metric_points', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  // Windowed (28-day) data: listeners & saves populated → must persist as real numbers.
  const csv = `﻿song,listeners,streams,saves,release_date\n"Windowed Song",9409,13560,184,2014-05-20\n`;
  const f = writeCsv(csv, '28day-commit.csv');
  const preview = buildPreview(accountId, f, {});
  assert.ok(['songs-28day', 'songs'].includes(preview.detected.format));
  assert.ok(preview.token);
  const r = commitImport(accountId, preview.token, {});
  assert.equal(r.imported, 1);
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Windowed Song');
  const pt = db.prepare("SELECT streams, saves, listeners, payload_json FROM release_metric_points WHERE release_id=?").get(rel.id);
  // MUS-13: the windowed Streams figure must NOT land in the cumulative column.
  assert.equal(pt.streams, null, '28-day streams is a window total, never the cumulative column');
  assert.equal(JSON.parse(pt.payload_json).signals.windowedStreams, 13560, 'raw windowed figure preserved, unconflated');
  assert.equal(pt.saves, 184, '28-day saves persisted as a real number, not null');
  assert.equal(pt.listeners, 9409, '28-day listeners persisted as a real number, not null');
});

// ---------------------------------------------------------------------------
// YouTube Studio "Table data.csv" (per-video table) import
// ---------------------------------------------------------------------------

const { parseSongs: parseYoutubeSongs, normalizeReleaseTitle } =
  require('../electron/csv-import/parsers/youtube');

// Verified YouTube Studio "Table data.csv" header + sample rows. The first data
// row is the aggregate "Total" row (blank title) and must be skipped. Two of the
// video rows ("Ambersignal (Official Audio)" and "Ambersignal (Lyric Video)")
// normalise to the SAME release title ("Ambersignal") and must merge/sum.
const YT_CSV =
  'Content,Video title,Video publish time,Views,Watch time (hours),Subscribers\n' +
  'Total,,,250000,9000,1200\n' +
  'aaaaaaaaaaa,Ambersignal (Official Audio),2022-03-01,100000,4000,1200\n' +
  'bbbbbbbbbbb,Ambersignal (Lyric Video),2022-03-05,40000,1500,1200\n' +
  'ccccccccccc,Nightfall - Topic,2021-11-12,110000,3500,1200\n';

test('detect: YouTube Table data.csv export (content + video title)', () => {
  const { headers } = parseCsvObjects(YT_CSV);
  assert.deepEqual(detectFromHeaders(headers), { service: 'youtube', format: 'songs' });
});

test('normalizeReleaseTitle: strips decorations + "- Topic", merges to bare title', () => {
  assert.equal(normalizeReleaseTitle('Ambersignal (Official Audio)'), 'Ambersignal');
  assert.equal(normalizeReleaseTitle('Ambersignal [Lyric Video]'), 'Ambersignal');
  assert.equal(normalizeReleaseTitle('Ambersignal - Official Music Video'), 'Ambersignal');
  assert.equal(normalizeReleaseTitle('Nightfall - Topic'), 'Nightfall');
  assert.equal(normalizeReleaseTitle('Plain Song'), 'Plain Song');
  // Leading "Artist - " prefix is NOT stripped (we do not guess the artist).
  assert.equal(normalizeReleaseTitle('Artist - Ambersignal (Audio)'), 'Artist - Ambersignal');
  // Falling back to the original when stripping would empty the title.
  assert.equal(normalizeReleaseTitle('(Official Audio)'), '(Official Audio)');
});

test('parseYoutubeSongs: skips Total row, maps Views→streams, merges same-title videos', () => {
  const { releases, metricPoints, errors, format } = parseYoutubeSongs(
    [
      { content: 'Total', 'video title': '', 'video publish time': '', views: '250000',
        'watch time (hours)': '9000', subscribers: '1200' },
      { content: 'aaaaaaaaaaa', 'video title': 'Ambersignal (Official Audio)',
        'video publish time': '2022-03-01', views: '100000', 'watch time (hours)': '4000',
        subscribers: '1200' },
      { content: 'bbbbbbbbbbb', 'video title': 'Ambersignal (Lyric Video)',
        'video publish time': '2022-03-05', views: '40000', 'watch time (hours)': '1500',
        subscribers: '1200' },
      { content: 'ccccccccccc', 'video title': 'Nightfall - Topic',
        'video publish time': '2021-11-12', views: '110000', 'watch time (hours)': '3500',
        subscribers: '1200' },
    ],
    TODAY
  );
  assert.equal(format, 'songs');
  assert.equal(errors.length, 0);
  // Total skipped; two Ambersignal videos merge → 2 releases (Ambersignal, Nightfall).
  assert.equal(releases.length, 2);
  assert.equal(metricPoints.length, 2);

  const green = metricPoints.find((p) => p.releaseTitle === 'Ambersignal');
  assert.ok(green, 'merged Ambersignal metric point exists');
  assert.equal(green.platformKey, 'youtube');
  assert.equal(green.streams, 140000, 'views summed across the two merged videos');
  assert.equal(green.capturedAt, TODAY);
  assert.equal(green.payload.source, 'imported');
  assert.equal(green.payload.watch_time, 5500, 'watch_time summed across merged videos');
  assert.equal(green.payload.subscribers, 1200, 'subscribers kept (max), not summed');
  assert.ok(Array.isArray(green.payload.video_id), 'both video ids preserved for traceability');
  assert.equal(green.payload.video_id.length, 2);

  const greenRelease = releases.find((r) => r.title === 'Ambersignal');
  assert.equal(greenRelease.releaseType, 'single');
  assert.equal(greenRelease.releaseDate, '2022-03-01', 'first publish time wins');
});

test('buildPreview + commitImport: YouTube Table data.csv end-to-end', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const f = writeCsv(YT_CSV, 'youtube-table.csv');
  const preview = buildPreview(accountId, f, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.detected.service, 'youtube');
  assert.equal(preview.detected.format, 'songs');
  assert.equal(preview.preview.newReleases, 2, 'Total skipped, Ambersignal merged → 2 releases');
  assert.equal(preview.preview.newPoints, 2);
  assert.equal(preview.preview.errors.length, 0);
  assert.ok(preview.token);

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 2);

  // Ambersignal release got the SUMMED views into streams on platform_key='youtube'.
  const row = db.prepare(`
    SELECT p.streams, p.platform_key, p.payload_json
      FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Ambersignal' AND p.platform_key = 'youtube'
  `).get(accountId);
  assert.ok(row, 'youtube metric point for merged Ambersignal release');
  assert.equal(row.streams, 140000);
  const payload = JSON.parse(row.payload_json || '{}');
  assert.equal(payload.source, 'imported');
  assert.equal(payload.watch_time, 5500);

  // Exactly two releases created (the Total row produced none).
  const releases = db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id=?').get(accountId);
  assert.equal(releases.n, 2);
});

test('idempotent re-import: YouTube — second import same file is a no-op', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const f = writeCsv(YT_CSV, 'youtube-idem.csv');
  const first = commitImport(accountId, buildPreview(accountId, f, {}).token, {});
  assert.equal(first.imported, 2);

  // Same file content again → already-imported, nothing staged, nothing written.
  const second = buildPreview(accountId, f, {});
  assert.equal(second.token, null);
  assert.ok(second.preview.alreadyImported);

  const points = db.prepare(
    "SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='youtube'"
  ).get();
  assert.equal(points.n, 2, 'still exactly two youtube metric points after re-import');
});

test('commitImport: YouTube — same-day re-import with corrected views REPLACES the point (replace mode)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // First import: Nightfall at 110000 views today.
  const csv1 =
    'Content,Video title,Video publish time,Views,Watch time (hours),Subscribers\n' +
    'Total,,,110000,3500,1200\n' +
    'ccccccccccc,Nightfall - Topic,2021-11-12,110000,3500,1200\n';
  const f1 = writeCsv(csv1, 'yt-replace-1.csv');
  const p1 = buildPreview(accountId, f1, {});
  assert.ok(p1.token);
  const r1 = commitImport(accountId, p1.token, {});
  assert.equal(r1.imported, 1);

  // Second import: DIFFERENT file (different hash → not short-circuited as
  // alreadyImported) with the SAME song on the SAME day but corrected views.
  const csv2 =
    'Content,Video title,Video publish time,Views,Watch time (hours),Subscribers\n' +
    'Total,,,999999,3500,1200\n' +
    'ccccccccccc,Nightfall - Topic,2021-11-12,999999,3500,1200\n';
  const f2 = writeCsv(csv2, 'yt-replace-2.csv');
  const p2 = buildPreview(accountId, f2, {});
  assert.ok(p2.token, 'different file hash → new token, not alreadyImported');
  assert.equal(p2.preview.newPoints, 0, 'the existing release+day is not a NEW point');
  assert.equal(p2.preview.updatedPoints, 1, 'it is surfaced as an update in the preview');

  const r2 = commitImport(accountId, p2.token, {});
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(r2.imported, 0, 'no NEW point inserted for the same (release, youtube, day)');
  assert.equal(r2.updated, 1, 'the colliding point is overwritten, counted as updated');

  // Corrected same-day re-import OVERWRITES the stale figure — still exactly one
  // point per (release, platform_key, day) so weekly differencing stays correct.
  const release = db.prepare(
    'SELECT id FROM releases WHERE account_id=? AND title=?'
  ).get(accountId, 'Nightfall');
  assert.ok(release, 'Nightfall release exists');
  const pts = db.prepare(
    "SELECT streams FROM release_metric_points WHERE release_id=? AND platform_key='youtube'"
  ).all(release.id);
  assert.equal(pts.length, 1, 'exactly one youtube point for the day (no double-count)');
  assert.equal(pts[0].streams, 999999, 'corrected views overwrite the stale 110000');
});

// ===========================================================================
// Amazon Music "Top Songs" import (Phase 1)
// ===========================================================================

const { parseSongs: parseAmazonSongs } = require('../electron/csv-import/parsers/amazon');
const {
  parseArtistMetrics: parsePandoraArtistMetrics,
  parseYear: parsePandoraYear,
  parsePandoraDate,
} = require('../electron/csv-import/parsers/pandora');

// Verified all-time export rows (Elias_Thorne_III_Top_Songs_06022023_06012026.csv);
// sum = 4379. Header is exactly `Song Name,Streams` with a leading BOM.
const AMAZON_ALLTIME_ROWS = [
  ['Paper Lanterns', 1566], ['Rooms I Outgrew', 614], ['Marlow', 511],
  ['Pantomime', 362], ['The Daydreamer', 355], ['Amber Signal', 318],
  ['Watch the Clock', 316], ['Middle of Nowhere', 266], ['Come Around Again', 61],
  ['September', 10],
];
const AMAZON_ALLTIME_CSV = '﻿Song Name,Streams\n' +
  AMAZON_ALLTIME_ROWS.map(([t, s]) => `"${t}","${s}"`).join('\n') + '\n';

// Verified 7-day window export (Elias_Thorne_III_Top_Songs_05252026_06012026.csv);
// 9 rows summing to 49.
const AMAZON_WEEKLY_ROWS = [
  ['Paper Lanterns', 15], ['Rooms I Outgrew', 7], ['Watch the Clock', 6],
  ['Middle of Nowhere', 6], ['The Daydreamer', 5], ['Amber Signal', 4],
  ['Marlow', 3], ['Pantomime', 2], ['Come Around Again', 1],
];
const AMAZON_WEEKLY_CSV = '﻿Song Name,Streams\n' +
  AMAZON_WEEKLY_ROWS.map(([t, s]) => `"${t}","${s}"`).join('\n') + '\n';

test('detect: Amazon Top Songs (song name + streams, no release_date/monthly listeners)', () => {
  const { headers } = parseCsvObjects(AMAZON_ALLTIME_CSV);
  assert.deepEqual(detectFromHeaders(headers), { service: 'amazon', format: 'songs' });
});

test('detect: Amazon does NOT collide with Spotify songs (release_date present → spotify)', () => {
  const { headers } = parseCsvObjects('song,streams,release_date\n"X",5,2020-01-01\n');
  assert.equal(detectFromHeaders(headers).service, 'spotify');
});

test('parseAmazonSongs: parses every row, maps streams, exact all-time values', () => {
  const { rows } = parseCsvObjects(AMAZON_ALLTIME_CSV);
  const { releases, metricPoints, errors } = parseAmazonSongs(rows, '2026-06-01');
  assert.equal(errors.length, 0);
  assert.equal(releases.length, 10);
  assert.equal(metricPoints.length, 10);
  const cooler = metricPoints.find(p => p.releaseTitle === 'Paper Lanterns');
  assert.equal(cooler.streams, 1566);
  assert.equal(cooler.platformKey, 'amazon');
  assert.equal(cooler.capturedAt, '2026-06-01');
  assert.equal(cooler.source, 'imported');
  const total = metricPoints.reduce((a, p) => a + (p.streams || 0), 0);
  assert.equal(total, 4379, 'all-time stream sum');
});

test('buildPreview + commitImport: Amazon all-time → cumulative points, captured_at = filename window-end', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  // Filename window-end 06012026 → captured_at 2026-06-01.
  const f = writeCsv(AMAZON_ALLTIME_CSV, 'Elias_Thorne_III_Top_Songs_06022023_06012026.csv');
  const preview = buildPreview(accountId, f, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.detected.service, 'amazon');
  assert.equal(preview.preview.newReleases, 10);
  assert.equal(preview.preview.newPoints, 10);
  assert.ok(preview.token);

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 10);

  const row = db.prepare(`
    SELECT p.streams, p.captured_at, p.platform_key
      FROM release_metric_points p JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Paper Lanterns' AND p.platform_key = 'amazon'
  `).get(accountId);
  assert.equal(row.streams, 1566);
  assert.equal(row.captured_at, '2026-06-01', 'captured_at = filename window-end, not wall-clock');
});

test('Amazon weekly window is a DELTA reconciled onto the latest cumulative point', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // 1) Import the all-time cumulative as of 2026-06-01.
  const fAll = writeCsv(AMAZON_ALLTIME_CSV, 'Elias_Thorne_III_Top_Songs_06022023_06012026.csv');
  commitImport(accountId, buildPreview(accountId, fAll, {}).token, {});

  // Back-date the stored all-time points to BEFORE the weekly window-end so the
  // reconciliation finds them as the prior cumulative (captured_at < 2026-06-08).
  db.prepare("UPDATE release_metric_points SET captured_at='2026-06-01' WHERE platform_key='amazon'").run();

  // 2) Import a 7-day window file (window-end 06082026) → DELTA reconciled.
  const fWk = writeCsv(AMAZON_WEEKLY_CSV, 'Elias_Thorne_III_Top_Songs_06012026_06082026.csv');
  const preview = buildPreview(accountId, fWk, {});
  assert.ok(preview.token);
  // Paper Lanterns: prior 1566 + delta 15 = 1581 cumulative at the new window-end.
  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));

  const cooler = db.prepare(`
    SELECT p.streams, p.captured_at FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title='Paper Lanterns' AND p.platform_key='amazon'
     ORDER BY p.captured_at DESC LIMIT 1
  `).get(accountId);
  assert.equal(cooler.captured_at, '2026-06-08', 'new point dated at weekly window-end');
  assert.equal(cooler.streams, 1581, 'reconciled cumulative = prior 1566 + weekly delta 15');
});

test('Amazon weekly window with NO prior cumulative reconciles to the delta itself', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const fWk = writeCsv(AMAZON_WEEKLY_CSV, 'Elias_Thorne_III_Top_Songs_05252026_06012026.csv');
  const res = commitImport(accountId, buildPreview(accountId, fWk, {}).token, {});
  assert.ok(res.ok, JSON.stringify(res));
  const total = db.prepare(`
    SELECT SUM(p.streams) AS s FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND p.platform_key='amazon'
  `).get(accountId);
  assert.equal(total.s, 49, 'first-ever delta import stores the window streams (sum 49)');
});

test('idempotent re-import: Amazon — second import same file is a no-op', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f = writeCsv(AMAZON_ALLTIME_CSV, 'amazon-idem_06022023_06012026.csv');
  const first = commitImport(accountId, buildPreview(accountId, f, {}).token, {});
  assert.equal(first.imported, 10);
  const second = buildPreview(accountId, f, {});
  assert.equal(second.token, null);
  assert.ok(second.preview.alreadyImported);
  const n = db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='amazon'").get();
  assert.equal(n.n, 10);
});

// ===========================================================================
// Pandora artist-metrics (daily timeline) import (Phase 1)
// ===========================================================================

test('parsePandoraDate: recovers the true UTC calendar day, NOT the tz-shifted local literal', () => {
  // MUS-24: the token's LOCAL literal date ("Dec 31") is the day BEFORE the
  // true UTC-midnight instant it renders (local 18:00 GMT-0600 = 2026-01-01T00:00:00Z)
  // — the row belongs on Jan 1, not Dec 31.
  assert.equal(
    parsePandoraDate('Wed Dec 31 2025 18:00:00 GMT-0600 (Central Standard Time)'),
    '2026-01-01'
  );
  // CDT side of the DST flip: local 19:00 GMT-0500 = 2026-05-31T00:00:00Z.
  assert.equal(
    parsePandoraDate('Sat May 30 2026 19:00:00 GMT-0500 (Central Daylight Time)'),
    '2026-05-31'
  );
  assert.equal(parsePandoraDate('2026-01-04'), '2026-01-04');
  assert.equal(parsePandoraDate(''), null);
});

// Synthetic artist-metrics modeling the real file's shape: a spike, an interior
// real zero-day that still logged a station add, then a fabricated trailing
// all-zero block that MUST be trimmed. Every literal local date below is one
// calendar day BEHIND the true (UTC) row date parsePandoraDate now returns —
// see the annotations.
const PANDORA_AM_CSV =
  '﻿Date,Streams,Thumbs,Listeners,Station Adds\r\n' +
  'Wed Dec 31 2025 18:00:00 GMT-0600 (Central Standard Time),2,0,0,0\r\n' +         // -> 2026-01-01
  'Sat Jan 03 2026 18:00:00 GMT-0600 (Central Standard Time),4,0,0,1\r\n' +         // -> 2026-01-04
  'Sun Jan 04 2026 18:00:00 GMT-0600 (Central Standard Time),0,0,0,1\r\n' +         // -> 2026-01-05, interior real zero-stream day w/ station add → KEEP
  'Fri Jan 30 2026 18:00:00 GMT-0600 (Central Standard Time),117,0,0,0\r\n' +       // -> 2026-01-31, spike
  'Sat May 30 2026 19:00:00 GMT-0500 (Central Daylight Time),5,0,1,0\r\n' +         // -> 2026-05-31, LAST real row
  'Sun May 31 2026 19:00:00 GMT-0500 (Central Daylight Time),0,0,0,0\r\n' +         // -> 2026-06-01, fabricated trailing zero
  'Mon Jun 01 2026 19:00:00 GMT-0500 (Central Daylight Time),0,0,0,0\r\n' +         // -> 2026-06-02
  'Wed Dec 30 2026 18:00:00 GMT-0600 (Central Standard Time),0,0,0,0\r\n';          // -> 2026-12-31

test('detect: Pandora artist-metrics (date + thumbs + station adds)', () => {
  const { headers } = parseCsvObjects(PANDORA_AM_CSV);
  assert.deepEqual(detectFromHeaders(headers), { service: 'pandora', format: 'artist-metrics' });
});

test('parsePandoraArtistMetrics: trims trailing all-zero block, keeps interior zero-day, parses dates', () => {
  const { rows } = parseCsvObjects(PANDORA_AM_CSV);
  const { snapshots, errors } = parsePandoraArtistMetrics(rows, NOW);
  assert.equal(errors.length, 0);
  // 5 real rows kept (through May 31, corrected); 3 fabricated trailing zeros trimmed.
  assert.equal(snapshots.length, 5);
  const dates = snapshots.map(s => s.snapshotDate);
  assert.equal(dates[dates.length - 1], '2026-05-31', 'last kept row = last real day');
  assert.ok(dates.includes('2026-01-05'), 'interior real zero-stream day with a station add is KEPT');
  const spike = snapshots.find(s => s.snapshotDate === '2026-01-31');
  assert.equal(spike.snapshot.streams, 117, 'Jan 30-token spike preserved (corrected to Jan 31)');
  const jan1 = snapshots.find(s => s.snapshotDate === '2026-01-01');
  assert.equal(jan1.snapshot.streams, 2, 'Dec 31-token row corrected to its true UTC date, Jan 1');
  assert.equal(jan1.platformKey, 'pandora');
});

test('buildPreview + commitImport: Pandora artist-metrics → daily_snapshots(pandora)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f = writeCsv(PANDORA_AM_CSV, 'artist-metrics.csv');
  const preview = buildPreview(accountId, f, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.detected.service, 'pandora');
  assert.equal(preview.detected.format, 'artist-metrics');
  assert.equal(preview.preview.newSnapshots, 5, 'five real days staged');
  assert.equal(preview.preview.dateRange.to, '2026-05-31');
  assert.ok(preview.token);

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 5);

  const rows = db.prepare(
    "SELECT snapshot_date, listeners, payload_json FROM daily_snapshots WHERE account_id=? AND platform_key='pandora' ORDER BY snapshot_date"
  ).all(accountId);
  assert.equal(rows.length, 5);
  const may31 = rows.find(r => r.snapshot_date === '2026-05-31');
  assert.equal(may31.listeners, 1, 'Listeners mapped to daily_snapshots.listeners');
  const pl = JSON.parse(may31.payload_json);
  assert.equal(pl.streams, 5, 'daily Streams stashed in payload');
  assert.equal(pl.source, 'imported');
});

test('Pandora artist-metrics does NOT overwrite an existing scraped pandora snapshot', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  db.prepare(`
    INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, listeners, payload_json)
    VALUES (?, 'pandora', 'pandora', '2026-05-31', ?, 9999, '{"source":"scraped"}')
  `).run(accountId, NOW);
  const f = writeCsv(PANDORA_AM_CSV, 'artist-metrics-clobber.csv');
  const preview = buildPreview(accountId, f, {});
  assert.equal(preview.preview.noops, 1, 'May 31 already present → noop in preview');
  const res = commitImport(accountId, preview.token, {});
  assert.equal(res.skipped, 1);
  const row = db.prepare("SELECT listeners FROM daily_snapshots WHERE account_id=? AND snapshot_date='2026-05-31'").get(accountId);
  assert.equal(row.listeners, 9999, 'scraped value preserved, not clobbered by import');
});

// ===========================================================================
// Pandora Year (per-track cumulative) import (Phase 1)
// ===========================================================================

// Verified base Pandora Year file rows. Note "Marlow" appears under both album
// "The Daydreamer" (26) and single "Marlow" (11) → SUM 37. "Pantomime" appears
// under "The Daydreamer" (13) and single "Pantomime" (1) → SUM 14. "September
// (feat. Ava Lindqvist)" normalizes to "September" (14).
const PANDORA_YEAR_CSV =
  '﻿Track Title,Release Title,Run Time,Lifetime,This year,Last year,Release Date\r\n' +
  'Middle of Nowhere,Middle of Nowhere,2:56,228,228,,"Jan 16, 2026"\r\n' +
  'Paper Lanterns,Paper Lanterns,2:50,330,201,129,"Dec 5, 2025"\r\n' +
  'Amber Signal,Amber Signal,3:29,41,18,23,"Sep 19, 2025"\r\n' +
  'September (feat. Ava Lindqvist),September,2:03,14,14,,"May 8, 2026"\r\n' +
  'Marlow,The Daydreamer,2:09,26,13,13,"Feb 28, 2025"\r\n' +
  'Rooms I Outgrew,The Daydreamer,3:16,22,11,11,"Feb 28, 2025"\r\n' +
  'Watch the Clock,The Daydreamer,3:32,15,9,6,"Feb 28, 2025"\r\n' +
  'Come Around Again,Come Around Again,1:41,9,9,,"Feb 27, 2026"\r\n' +
  'The Daydreamer,The Daydreamer,4:34,17,6,11,"Feb 28, 2025"\r\n' +
  'Pantomime,The Daydreamer,3:22,13,5,8,"Feb 28, 2025"\r\n' +
  'Marlow,Marlow,2:09,11,2,3,"Dec 4, 2024"\r\n' +
  'Pantomime,Pantomime,3:22,1,,1,"Jan 8, 2025"';

test('detect: Pandora Year (track title + release title + lifetime)', () => {
  const { headers } = parseCsvObjects(PANDORA_YEAR_CSV);
  assert.deepEqual(detectFromHeaders(headers), { service: 'pandora', format: 'year' });
});

test('parsePandoraYear: track→release by Track Title; same track under 2 groupings SUMS Lifetime', () => {
  const { rows } = parseCsvObjects(PANDORA_YEAR_CSV);
  const { releases, metricPoints, errors } = parsePandoraYear(rows, '2026-06-01');
  assert.equal(errors.length, 0);
  // 12 rows → 10 distinct tracks (Marlow x2, Pantomime x2 merge).
  assert.equal(releases.length, 10);
  const byTitle = Object.fromEntries(metricPoints.map(p => [p.releaseTitle, p.streams]));
  assert.equal(byTitle['Marlow'], 37, 'Marlow 26 (Daydreamer) + 11 (Marlow) summed');
  assert.equal(byTitle['Pantomime'], 14, 'Pantomime 13 (Daydreamer) + 1 (Pantomime) summed');
  assert.equal(byTitle['Paper Lanterns'], 330);
  assert.equal(byTitle['Middle of Nowhere'], 228);
  assert.equal(byTitle['Amber Signal'], 41);
  // September (feat. …) normalizes to September.
  const sep = metricPoints.find(p => /^September/i.test(p.releaseTitle));
  assert.equal(sep.streams, 14);
  assert.equal(metricPoints[0].platformKey, 'pandora');
});

test('buildPreview + commitImport: Pandora Year → release_metric_points(pandora), filename date', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f = writeCsv(PANDORA_YEAR_CSV, 'Elias Thorne III Pandora Year Jun 01, 2026.csv');
  const preview = buildPreview(accountId, f, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.detected.service, 'pandora');
  assert.equal(preview.detected.format, 'year');
  assert.equal(preview.preview.newReleases, 10);
  assert.equal(preview.preview.newPoints, 10);
  assert.ok(preview.token);

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 10);

  const marlow = db.prepare(`
    SELECT p.streams, p.captured_at, p.platform_key FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Marlow' AND p.platform_key='pandora'
  `).get(accountId);
  assert.equal(marlow.streams, 37, 'merged Marlow Lifetime persisted');
  assert.equal(marlow.captured_at, '2026-06-01', 'captured_at parsed from filename export date');
});

test('idempotent re-import: Pandora Year — second import same file is a no-op', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f = writeCsv(PANDORA_YEAR_CSV, 'pandora-year-idem Jun 01, 2026.csv');
  const first = commitImport(accountId, buildPreview(accountId, f, {}).token, {});
  assert.equal(first.imported, 10);
  const second = buildPreview(accountId, f, {});
  assert.equal(second.token, null);
  assert.ok(second.preview.alreadyImported);
  const n = db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='pandora'").get();
  assert.equal(n.n, 10);
});

// ===========================================================================
// T1b GROUP 4/5/6 — windowed-vs-cumulative, out-of-order Amazon reconcile,
// title-alias collision, encoding honesty.
// ===========================================================================

const { upsertRelease, addReleaseTitleAliases } = require('../electron/v2/write-models/releases');

// MUS-1 (CRIT): Apple's per-song CSV export carries NO signal (no header, no
// filename convention) that says whether "Plays" is the lifetime cumulative
// total or a date-ranged (windowed) export. A windowed re-import must not
// silently overwrite a higher cumulative total with a smaller windowed one.
test('MUS-1: Apple import — a smaller streams value than the prior cumulative is rejected, not silently written', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // Day 1: a genuine lifetime export — 50,000 plays.
  const day1 = writeCsv('﻿song,plays,shazam count,purchases\n"Paper Lanterns",50000,10,2\n', 'apple-day1.csv');
  const r1 = commitImport(accountId, buildPreview(accountId, day1, {}).token, {});
  assert.equal(r1.imported, 1);

  // Day 2 (later captured_at forced past today, so it lands strictly after
  // day 1): a date-ranged export mistaken for lifetime — only 1,200 plays in
  // that window, far below the known cumulative total.
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Paper Lanterns');
  db.prepare("UPDATE release_metric_points SET captured_at='2026-01-01' WHERE release_id=?").run(rel.id);

  const day2 = writeCsv('﻿song,plays,shazam count,purchases\n"Paper Lanterns",1200,1,0\n', 'apple-day2.csv');
  const p2 = buildPreview(accountId, day2, {});
  const r2 = commitImport(accountId, p2.token, {});
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.ok(r2.errors.some((e) => /windowed.*mistaken for a lifetime/.test(e)), 'the corruption is reported: ' + JSON.stringify(r2.errors));

  const rows = db.prepare(
    'SELECT streams, captured_at FROM release_metric_points WHERE release_id=? ORDER BY captured_at'
  ).all(rel.id);
  assert.equal(rows.length, 2, 'a NEW point is written (not merged into day 1), just with null streams');
  assert.equal(rows[0].streams, 50000, 'day 1 cumulative total untouched');
  assert.equal(rows[1].streams, null, 'the smaller windowed value was NOT written into the cumulative column');
});

test('MUS-1: Apple import — a same-day corrected (smaller) re-import is still allowed (not guarded)', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f1 = writeCsv('﻿song,plays\n"Paper Lanterns",99999\n', 'apple-typo.csv');
  commitImport(accountId, buildPreview(accountId, f1, {}).token, {});
  // Same-day correction (different file content so it isn't hash-deduped) —
  // the guard only compares against a STRICTLY EARLIER captured_at.
  const f2 = writeCsv('﻿song,plays,shazam count\n"Paper Lanterns",50000,1\n', 'apple-corrected.csv');
  const res = commitImport(accountId, buildPreview(accountId, f2, {}).token, {});
  assert.ok(res.ok, JSON.stringify(res));
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Paper Lanterns');
  const pt = db.prepare('SELECT streams FROM release_metric_points WHERE release_id=?').get(rel.id);
  assert.equal(pt.streams, 50000, 'same-day correction replaces the value normally — not guarded');
});

// MUS-14: YouTube's per-video export has the SAME structural blind spot as
// Apple (no lifetime-range signal at all) — the guard is shared.
test('MUS-14: YouTube import — a smaller Views value than the prior cumulative is rejected, not silently written', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const day1 = writeCsv(
    'Content,Video title,Video publish time,Views\n'
    + 'Total,,,0\n'
    + 'aaaaaaaaaaa,Ambersignal,2022-03-01,80000\n',
    'yt-day1.csv'
  );
  commitImport(accountId, buildPreview(accountId, day1, {}).token, {});
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Ambersignal');
  db.prepare("UPDATE release_metric_points SET captured_at='2026-01-01' WHERE release_id=?").run(rel.id);

  const day2 = writeCsv(
    'Content,Video title,Video publish time,Views\n'
    + 'Total,,,0\n'
    + 'aaaaaaaaaaa,Ambersignal,2022-03-01,3000\n',
    'yt-day2.csv'
  );
  const res = commitImport(accountId, buildPreview(accountId, day2, {}).token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.ok(res.errors.some((e) => /windowed.*mistaken for a lifetime/.test(e)));
  const latest = db.prepare(
    'SELECT streams FROM release_metric_points WHERE release_id=? ORDER BY captured_at DESC LIMIT 1'
  ).get(rel.id);
  assert.equal(latest.streams, null);
});

// IMP-24: the windowed-vs-cumulative fix (MUS-13) makes this a one-stroke
// resolution — a windowed same-day Spotify import writes streams:null, and
// upsertReleaseMetricPoint's replace-mode COALESCE(excluded.streams, streams)
// means a null incoming value can never clobber a real stored one.
test('IMP-24: a windowed Spotify import committed the SAME DAY as an all-time import no longer overwrites the lifetime value', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const allTime = writeCsv(
    '﻿song,listeners,streams,saves,release_date\n"Release and Be Still",0,1497647,0,2014-05-20\n',
    'imp24-alltime.csv'
  );
  const r1 = commitImport(accountId, buildPreview(accountId, allTime, {}).token, {});
  assert.equal(r1.imported, 1);

  // A windowed (28-day) export for the SAME song, committed the same day.
  const windowed = writeCsv(
    '﻿song,listeners,streams,saves,release_date\n"Release and Be Still",9409,13560,184,2014-05-20\n',
    'imp24-windowed.csv'
  );
  const r2 = commitImport(accountId, buildPreview(accountId, windowed, {}).token, {});
  assert.ok(r2.ok, JSON.stringify(r2));

  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Release and Be Still');
  const pt = db.prepare('SELECT streams FROM release_metric_points WHERE release_id=?').get(rel.id);
  assert.equal(pt.streams, 1497647, 'the lifetime cumulative total survives the same-day windowed import');
});

// IMP-7: Amazon delta-vs-cumulative is decided ONLY by the filename's date
// pair. On any rename that breaks the pattern, it used to fall back to
// "cumulative, dated today" with nothing telling the user that guess was made.
test('IMP-7: an Amazon file whose name does not match the window pattern is disclosed, not silent', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  // Renamed duplicate download — no MMDDYYYY_MMDDYYYY pair in the filename.
  const f = writeCsv('﻿Song Name,Streams\n"Paper Lanterns",1566\n', 'Top_Songs (1).csv');
  const preview = buildPreview(accountId, f, {});
  assert.equal(preview.detected.service, 'amazon');
  assert.ok(preview.preview.errors.some((e) => /Could not read a date window/.test(e)), JSON.stringify(preview.preview.errors));

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 1, 'the conservative fallback (cumulative, dated today) still imports');
});

// IMP-8: reconcileAmazonDelta used to add a delta onto the latest STRICTLY
// EARLIER point with no check for a point already existing on/after this
// window's end — silently computing a cumulative for THIS point while leaving
// that later point (which never re-adds this delta) stale.
test('IMP-8: an out-of-order Amazon delta (a later cumulative point already exists) is refused, not silently guessed', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  // Commit the all-time cumulative first, dated 2026-06-01.
  const allTime = writeCsv(AMAZON_ALLTIME_CSV, 'Elias_Thorne_III_Top_Songs_06022023_06012026.csv');
  commitImport(accountId, buildPreview(accountId, allTime, {}).token, {});

  // Now import an OLDER weekly window (window-end BEFORE the already-committed
  // 2026-06-01 point) — out of order.
  const olderWeek = writeCsv(AMAZON_WEEKLY_CSV, 'Elias_Thorne_III_Top_Songs_05182026_05252026.csv');
  const preview = buildPreview(accountId, olderWeek, {});
  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.ok(res.errors.some((e) => /out of order|later point already exists/.test(e)), JSON.stringify(res.errors));

  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Paper Lanterns');
  const olderPoint = db.prepare(
    "SELECT streams FROM release_metric_points WHERE release_id=? AND platform_key='amazon' AND captured_at='2026-05-25'"
  ).get(rel.id);
  assert.equal(olderPoint.streams, null, 'the out-of-order delta was not silently reconciled into a wrong number');
  // The already-committed later point is untouched (still its original value).
  const laterPoint = db.prepare(
    "SELECT streams FROM release_metric_points WHERE release_id=? AND platform_key='amazon' AND captured_at='2026-06-01'"
  ).get(rel.id);
  assert.equal(laterPoint.streams, 1566);
});

// IMP-9: a permissive UTF-8 decode of a Windows-1252 export (Excel's default
// "CSV" save) silently substitutes U+FFFD for high bytes it can't read,
// mangling titles into a different normalized release key.
test('IMP-9: a Windows-1252-encoded CSV (curly-quote apostrophe) decodes correctly instead of mangling the title', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  // "Artist's Song" with a Windows-1252 right-single-quote (0x92) standing in
  // for the apostrophe — byte 0x92 is NOT valid UTF-8 on its own.
  const header = Buffer.from('song,plays\n', 'utf8');
  const row = Buffer.concat([
    Buffer.from('Artist', 'utf8'), Buffer.from([0x92]), Buffer.from('s Song,5000\n', 'utf8'),
  ]);
  const bomAndBody = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), header, row]);
  const p = path.join(TEST_BASE, 'win1252.csv');
  fs.writeFileSync(p, bomAndBody);

  const preview = buildPreview(accountId, p, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));

  const rel = db.prepare('SELECT title FROM releases WHERE account_id=?').get(accountId);
  assert.ok(rel, 'a release was created');
  assert.equal(rel.title, 'Artist’s Song', 'the Windows-1252 right single quote decoded correctly, not as U+FFFD');
  assert.ok(!rel.title.includes('�'), 'no replacement character in the decoded title');
});

// IMP-20: a short-window Amazon export's CONTENT can be byte-identical across
// two DIFFERENT weeks (the same song earned the same delta both weeks).
// Content-hash dedup alone cannot tell that apart from a genuine re-upload —
// the second week's real delta used to be silently discarded as "already imported".
test('IMP-20: two Amazon short-window files with IDENTICAL content but different window dates both import', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const week1 = writeCsv(AMAZON_WEEKLY_CSV, 'Elias_Thorne_III_Top_Songs_05182026_05252026.csv');
  const p1 = buildPreview(accountId, week1, {});
  assert.ok(p1.token, 'first week has a token');
  const r1 = commitImport(accountId, p1.token, {});
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.equal(r1.imported, 9);

  // Byte-identical content, but a DIFFERENT window (the following week).
  const week2 = writeCsv(AMAZON_WEEKLY_CSV, 'Elias_Thorne_III_Top_Songs_05252026_06012026.csv');
  const p2 = buildPreview(accountId, week2, {});
  assert.ok(p2.token, 'second week is NOT treated as already-imported despite identical bytes');
  assert.equal(p2.preview.alreadyImported, false);
  const r2 = commitImport(accountId, p2.token, {});
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.ok(r2.imported > 0, 'second week\'s delta actually landed, not silently discarded');

  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?').get(accountId, 'Paper Lanterns');
  const points = db.prepare(
    "SELECT captured_at, streams FROM release_metric_points WHERE release_id=? AND platform_key='amazon' ORDER BY captured_at"
  ).all(rel.id);
  assert.equal(points.length, 2, 'both weeks landed as distinct points, not deduped away');
  assert.equal(points[0].streams, 15, 'week 1: delta reconciled with no prior');
  assert.equal(points[1].streams, 30, 'week 2: prior 15 + delta 15 = 30 — the second week\'s growth was NOT discarded');
});

test('IMP-20: re-importing the EXACT SAME Amazon short-window file (same content, same filename) is still an idempotent no-op', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);
  const f = writeCsv(AMAZON_WEEKLY_CSV, 'Elias_Thorne_III_Top_Songs_05182026_05252026.csv');
  const r1 = commitImport(accountId, buildPreview(accountId, f, {}).token, {});
  assert.ok(r1.ok);
  const p2 = buildPreview(accountId, f, {});
  assert.equal(p2.preview.alreadyImported, true, 'the identical file + identical window is still deduped');
  assert.equal(p2.token, null);
  const n = db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='amazon'").get();
  assert.equal(n.n, 9);
});

// IMP-21: two DIFFERENT titles in one import batch that both resolve to the
// SAME release (a titleAliases absorption) both target the same
// (release_id, platform_key, captured_at) point — the second used to silently
// overwrite the first with no trace of the collision.
test('IMP-21: two titles resolving to the same release via a title alias — the collision is reported, not silent', () => {
  freshDb();
  const db = getDb();
  const accountId = seedAccount(db);

  const created = upsertRelease({ accountId, title: 'Paper Lanterns', releaseType: 'single' });
  assert.ok(created.ok);
  const aliasRes = addReleaseTitleAliases({ accountId, releaseId: created.id, aliases: ['Paper Lanterns Remix'] });
  assert.ok(aliasRes.ok);

  // One Apple import batch carrying BOTH the canonical title and its aliased
  // variant — both resolve to the SAME release id.
  const csv = '﻿song,plays\n"Paper Lanterns",1000\n"Paper Lanterns Remix",1500\n';
  const f = writeCsv(csv, 'apple-alias-collision.csv');
  const res = commitImport(accountId, buildPreview(accountId, f, {}).token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.ok(
    res.errors.some((e) => e.includes('Paper Lanterns') && e.includes('Paper Lanterns Remix')),
    'the collision names both titles: ' + JSON.stringify(res.errors)
  );

  // Only ONE metric point exists for this (release, platform, day) — the
  // UNIQUE constraint / upsert still resolves to a single row (last wins,
  // unchanged behavior) — what changed is that it is no longer silent.
  const points = db.prepare(
    "SELECT streams FROM release_metric_points WHERE release_id=? AND platform_key='applemusic'"
  ).all(created.id);
  assert.equal(points.length, 1);
});
