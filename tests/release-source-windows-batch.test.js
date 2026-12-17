'use strict';

// PERF: the release source-mix report used to issue one date lookup plus one
// row lookup per capture date, once for every selected release. This fixture
// keeps the old per-release algorithm as an independent reference and pins
// the batched implementation to the same VM plus a single SELECT.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'release-source-windows-batch-'));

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
} catch (_) { /* electron-log may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadReleaseSourceWindows,
  loadReleaseSourceWindowsForReleases,
} = require('../electron/v2/read-models/discography-read-model');

let dbCounter = 0;
function freshDb() {
  closeDatabase();
  dbCounter++;
  bootstrap(path.join(TEST_BASE, `release-source-windows-${dbCounter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const ACCOUNT_ID = 'acc-source-batch';
const RELEASE_IDS = ['release-source-1', 'release-source-2', 'release-source-empty'];
const NOW = '2026-08-31T12:00:00.000Z';

function seedFixture() {
  const db = freshDb();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(ACCOUNT_ID, 'Source Batch Artist', NOW, NOW);

  for (const id of RELEASE_IDS) {
    db.prepare(`
      INSERT INTO releases
        (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
    `).run(id, ACCOUNT_ID, id, `title:${id}`, NOW, NOW);
  }

  const insert = db.prepare(`
    INSERT INTO release_sources
      (account_id, release_id, platform_key, captured_at, period, kind, ref, name,
       category, source_type, pct, streams, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fixture', '{}')
  `);
  const addWindow = (releaseId, capturedAt, organicPct, organicStreams, algorithmicPct, algorithmicStreams) => {
    insert.run(ACCOUNT_ID, releaseId, 'pandora', capturedAt, 'lifetime', 'category',
      `cat:ORGANIC:${capturedAt}`, 'ORGANIC', 'ORGANIC', null,
      organicPct, organicStreams);
    insert.run(ACCOUNT_ID, releaseId, 'pandora', capturedAt, 'lifetime', 'category',
      `cat:ALGORITHMIC:${capturedAt}`, 'ALGORITHMIC', 'ALGORITHMIC', null,
      algorithmicPct, algorithmicStreams);
    insert.run(ACCOUNT_ID, releaseId, 'pandora', capturedAt, 'lifetime', 'source',
      `src:organic:${capturedAt}`, 'Organic Station', 'ORGANIC', 'Station',
      null, organicStreams);
    insert.run(ACCOUNT_ID, releaseId, 'pandora', capturedAt, 'lifetime', 'source',
      `src:algorithmic:${capturedAt}`, 'Algorithmic Station', 'ALGORITHMIC', 'Station',
      null, algorithmicStreams);
  };

  // Release 1 has three dates; release 2 has two shared dates; release 3 has
  // zero rows. The old path therefore does 4 + 3 + 1 = 8 prepared SELECTs.
  addWindow(RELEASE_IDS[0], '2026-08-01', 60, 100, 40, 50);
  addWindow(RELEASE_IDS[0], '2026-08-15', 55, 120, 45, 80);
  addWindow(RELEASE_IDS[0], '2026-08-30', 51, 160, 49, 150);
  addWindow(RELEASE_IDS[1], '2026-08-15', 70, 90, 30, 30);
  addWindow(RELEASE_IDS[1], '2026-08-30', 65, 110, 35, 60);
  return db;
}

function shapeWindow(rows) {
  const byPeriod = new Map();
  for (const row of rows) {
    if (!byPeriod.has(row.period)) byPeriod.set(row.period, []);
    byPeriod.get(row.period).push(row);
  }
  let chosen = byPeriod.has('lifetime') ? 'lifetime' : null;
  if (!chosen) {
    let best = -1;
    for (const [period, periodRows] of byPeriod) {
      if (periodRows.length > best) { best = periodRows.length; chosen = period; }
    }
  }
  const selected = byPeriod.get(chosen) || [];
  const categories = selected
    .filter((row) => row.kind === 'category' && row.category)
    .map((row) => ({
      category: row.category,
      pct: row.pct != null ? Number(row.pct) : null,
      streams: row.streams != null ? Number(row.streams) : null,
    }))
    .sort((a, b) => (b.pct != null ? b.pct : -1) - (a.pct != null ? a.pct : -1));
  const topSources = selected
    .filter((row) => row.kind === 'source' && row.name)
    .map((row) => ({
      name: row.name,
      sourceType: row.source_type || null,
      streams: row.streams != null ? Number(row.streams) : null,
      category: row.category || null,
    }))
    .sort((a, b) => (b.streams != null ? b.streams : -1) - (a.streams != null ? a.streams : -1));
  if (!categories.length && !topSources.length) return null;
  return { period: chosen, categories, topSources };
}

// Independent copy of the pre-batch algorithm: one date query and one row
// query per date, with the exact old SELECT projections and shaping rules.
function legacyLoadReleaseSourceWindows(db, accountId, releaseId) {
  const dates = db.prepare(`
    SELECT DISTINCT captured_at FROM release_sources
     WHERE account_id = ? AND release_id = ?
     ORDER BY captured_at DESC
  `).all(accountId, releaseId);
  if (!dates.length) return { available: false, windows: [] };

  const windows = [];
  for (const { captured_at: capturedAt } of dates) {
    const rows = db.prepare(`
      SELECT period, kind, name, category, source_type, pct, streams
        FROM release_sources
       WHERE account_id = ? AND release_id = ? AND captured_at = ?
    `).all(accountId, releaseId, capturedAt);
    if (!rows.length) continue;
    const shaped = shapeWindow(rows);
    if (!shaped) continue;
    windows.push({ capturedAt, period: shaped.period, categories: shaped.categories, topSources: shaped.topSources });
  }
  if (!windows.length) return { available: false, windows: [] };
  return { available: true, windows };
}

function measurePreparedStatements(fn) {
  const db = getDb();
  const realPrepare = db.prepare.bind(db);
  const statements = [];
  db.prepare = (sql) => {
    statements.push(String(sql));
    return realPrepare(sql);
  };
  try {
    return { value: fn(), statements };
  } finally {
    db.prepare = realPrepare;
  }
}

test('release source windows: batched output is equivalent and reduces fixture SELECTs from 8 to 1', () => {
  const db = seedFixture();

  const legacy = measurePreparedStatements(() => Object.fromEntries(
    RELEASE_IDS.map((releaseId) => [releaseId, legacyLoadReleaseSourceWindows(db, ACCOUNT_ID, releaseId)])
  ));
  assert.equal(legacy.statements.length, 8, 'before: 3 releases × (1 + capture dates)');

  const wrappers = Object.fromEntries(
    RELEASE_IDS.map((releaseId) => [releaseId, loadReleaseSourceWindows(ACCOUNT_ID, releaseId)])
  );
  for (const releaseId of RELEASE_IDS) {
    assert.deepEqual(wrappers[releaseId], legacy.value[releaseId], `${releaseId} preserves old semantics`);
  }

  const batched = measurePreparedStatements(
    () => loadReleaseSourceWindowsForReleases(ACCOUNT_ID, RELEASE_IDS)
  );
  assert.equal(batched.statements.length, 1, 'after: one parameterized ordered SELECT');
  assert.match(batched.statements[0], /release_id IN \(\?,\s*\?,\s*\?\)/);
  assert.match(batched.statements[0], /ORDER BY release_id ASC, captured_at DESC/);

  for (const releaseId of RELEASE_IDS) {
    assert.deepEqual(
      batched.value[releaseId],
      wrappers[releaseId],
      `${releaseId} batched VM deep-equals the single-release wrapper`
    );
  }
  assert.deepEqual(batched.value[RELEASE_IDS[2]], { available: false, windows: [] });
  assert.deepEqual(batched.value[RELEASE_IDS[0]].windows.map((window) => window.capturedAt), [
    '2026-08-30', '2026-08-15', '2026-08-01',
  ]);
  closeDatabase();
});
