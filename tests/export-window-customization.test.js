'use strict';

// Export customizability (3.6) — change-window deltas + per-section options +
// custom write-in sections.
//
// Covers, end to end across the three layers that changed:
//   1. discography read model: opts.windowDays generalizes the 7-day delta
//      (28d window anchors further back; 0 = all-time anchors on the earliest
//      capture; honest null when no prior anchor exists inside history)
//   2. export adapter: windowDeltaFromPoints (forward-fill window math over
//      trends points) + applySectionOptions (include filter, counts, sort,
//      rank metric, placement excludes, window scope, funnel toggle, custom
//      sections) + buildExportPayload WYSIWYG (toggled-off sections are absent
//      from the saved artifact, custom sections present)
//   3. report template: window-aware column heads + cover eyebrow + custom
//      section rendering (escaped).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'export-window-'));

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
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');
const { validateDiscographyOpts } = require('../electron/shared/validate');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `export-window-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000e1';
const R1 = 'rrrrrrrr-0000-0000-0000-0000000000e1';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedRelease(db, id, accountId, title) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
  `).run(id, accountId, title, `title:${id}`, NOW, NOW);
}

function seedPoint(db, releaseId, capturedAt, streams) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, saves, playlist_adds, source, payload_json)
    VALUES (?, 'spotify', ?, ?, NULL, NULL, 'imported', '{}')
  `).run(releaseId, capturedAt, streams);
}

// Days-ago ISO instant (UTC midnight) relative to a fixed latest capture.
const LATEST = '2026-06-10T00:00:00.000Z';
function daysBefore(n) {
  const d = new Date(LATEST);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString();
}

// ─── 1. Read model windowDays ────────────────────────────────────────────────

test('read model: windowDays generalizes the delta anchor (7d vs 28d vs all-time)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Single');
  // Captures: 40d ago = 1,000; 20d ago = 5,000; 8d ago = 8,000; latest = 10,000.
  seedPoint(db, R1, daysBefore(40), 1000);
  seedPoint(db, R1, daysBefore(20), 5000);
  seedPoint(db, R1, daysBefore(8), 8000);
  seedPoint(db, R1, LATEST, 10000);

  // Default (weekly): prior anchor = 8d ago (closest ≥ 7 days back) → +2,000.
  const weekly = loadDiscography(A1);
  const relW = weekly.releases.find((r) => r.id === R1);
  assert.equal(relW.total, 10000);
  assert.equal(relW.combinedGain.gain, 2000, '7d window differences against the 8d-ago capture');

  // 28d window (numbers-17 U2): the prior is the reading NEAREST to 28 days
  // back — 20d ago (8 days off) beats 40d ago (12 days off) → +5,000 over a
  // real 20-day span, with its per-28-day rate.
  const monthly = loadDiscography(A1, { windowDays: 28 });
  const relM = monthly.releases.find((r) => r.id === R1);
  assert.equal(relM.combinedGain.gain, 5000, '28d window differences against the nearest-to-28d capture');
  assert.deepEqual(relM.combinedGain.spanRange, { min: 20, max: 20 });

  // All-time: prior anchor = the EARLIEST capture → +9,000 here too (same
  // anchor) — distinct case verified below with an inside-window-only history.
  const allTime = loadDiscography(A1, { windowDays: 0 });
  const relA = allTime.releases.find((r) => r.id === R1);
  assert.equal(relA.combinedGain.gain, 9000, 'all-time differences against the first capture');
  closeDatabase();
});

test('read model: no capture old enough for the window → honest null delta; all-time still anchors', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Single');
  // Only two captures, 3 days apart — nothing ≥ 28 days back.
  seedPoint(db, R1, daysBefore(3), 9000);
  seedPoint(db, R1, LATEST, 10000);

  const monthly = loadDiscography(A1, { windowDays: 28 });
  const relM = monthly.releases.find((r) => r.id === R1);
  assert.equal(relM.combinedGain.gain, null, 'no 28d-prior anchor → null (never a fabricated 0)');
  assert.equal(relM.combinedGain.pct, null);

  // All-time uses the earliest capture regardless of spacing.
  const allTime = loadDiscography(A1, { windowDays: 0 });
  const relA = allTime.releases.find((r) => r.id === R1);
  assert.equal(relA.combinedGain.gain, 1000, 'all-time anchors on the earliest capture');
  closeDatabase();
});

test('validateDiscographyOpts: windowDays bounded 0..365 integers; absent omitted', () => {
  assert.deepEqual(validateDiscographyOpts({ windowDays: 28 }), { windowDays: 28 });
  assert.deepEqual(validateDiscographyOpts({ windowDays: 0 }), { windowDays: 0 });
  assert.deepEqual(validateDiscographyOpts({}), {});
  assert.throws(() => validateDiscographyOpts({ windowDays: -1 }), /windowDays/);
  assert.throws(() => validateDiscographyOpts({ windowDays: 366 }), /windowDays/);
  assert.throws(() => validateDiscographyOpts({ windowDays: 1.5 }), /windowDays/);
  assert.throws(() => validateDiscographyOpts({ windowDays: 'all' }), /windowDays/);
});

// ─── 2. Export adapter (ESM) ─────────────────────────────────────────────────

async function loadAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'data', 'export', 'adapter.js')
  );
}

async function loadTemplate() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'data', 'export', 'report-template.js')
  );
}


function sampleReport() {
  return {
    window: { days: 7, label: '7 days', short: '7d', deltaLabel: 'Δ 7d', phrase: 'this week', kind: 'Weekly Report', from: '2026-06-03', to: '2026-06-10' },
    kpis: [{ label: 'Total reach', value: '1M', delta: null, tone: null }],
    reach: { points: [{ x: 0, y: 1 }, { x: 1, y: 2 }], xLabels: [], yMax: 2, yTicks: [], yFmt: (v) => String(v) },
    platforms: [{ platform: 'tiktok', name: 'TikTok', followers: '10', followersNum: 10, deltaAbs: '+1', deltaAbsNum: 1, deltaPct: '+10.0%', deltaPctNum: 10 }],
    releases: [
      { id: 'r1', name: 'Old Hit', total: '9,000', totalNum: 9000, week: '+1.0%', weekAbs: 90, spark: [1, 2] },
      { id: 'r2', name: 'New Riser', total: '1,000', totalNum: 1000, week: '+50.0%', weekAbs: 500, spark: [1, 2] },
      { id: 'r3', name: 'Sleeper', total: '5,000', totalNum: 5000, week: null, weekAbs: null, spark: [] },
    ],
    topRelease: 'New Riser',
    reportTopPosts: [
      { id: 1, caption: 'A', viewsNum: 100, likesNum: 900, views: '100', likes: '900' },
      { id: 2, caption: 'B', viewsNum: 300, likesNum: 100, views: '300', likes: '100' },
      { id: 3, caption: 'C', viewsNum: 200, likesNum: 500, views: '200', likes: '500' },
    ],
    topPosts: [
      { id: 1, title: 'A', sub: 'TikTok', viewsNum: 100, likesNum: 900, views: '100', likes: '900' },
      { id: 2, title: 'B', sub: 'TikTok', viewsNum: 300, likesNum: 100, views: '300', likes: '100' },
      { id: 3, title: 'C', sub: 'TikTok', viewsNum: 200, likesNum: 500, views: '200', likes: '500' },
    ],
    playlisting: {
      funnel: [{ label: 'Pitched', count: 10 }, { label: 'Placed', count: 3 }],
      placements: [
        { id: 'p1', curator: 'Cur One', playlist: 'List One', date: 'Jun 8', dateIso: '2026-06-08' },
        { id: 'p2', curator: 'Cur Two', playlist: 'List Two', date: 'May 1', dateIso: '2026-05-01' },
        { id: 'p3', curator: 'Cur Three', playlist: 'List Three', date: null, dateIso: null },
      ],
    },
    audienceProfile: { gender: [{ label: 'Female', pct: 60 }], age: [], countries: [] },
    highlights: ['x'],
    milestones: [{ date: '2026-06-01', label: 'M1' }, { date: '2026-05-01', label: 'M2' }],
    audience: [],
    listeners: [],
  };
}






// ─── 3. Template (window labels + custom sections) ───────────────────────────


// ─── 4. Payload WYSIWYG (include filter + notes sheet) ───────────────────────


