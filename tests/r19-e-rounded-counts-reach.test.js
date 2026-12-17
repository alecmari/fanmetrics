'use strict';

// 1.9 Plan E · Task 3 (D14 carry-in) — a service that rounds its counts
// (YouTube Music) has no weekly change. Explore's per-service streams metric
// leaves it out and names it (`leftOut`), the Catalog streams level says it is
// approximate when it holds a rounded lifetime, and the impact maths refuses to
// narrow to a rounded service (its own "no metric data" refusal).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-rounded-reach-'));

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
} catch (_) {
  // electron-log is optional in the test environment.
}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');
const { computeImpactWindow } = require('../electron/v2/read-models/correlation-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best-effort cleanup */ }
});

const NOW = '2026-05-25T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-0000000019e3';

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `r19-e-${_counter}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A1, 'Rounded Artist', NOW, NOW);
  // Anchor the snapshot-based window on 2026-05-25 so the captures land inside.
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
              VALUES (?, 'instagram', 'instagram', 1, NULL, ?, ?)`).run(A1, NOW, NOW);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, 'instagram', 'instagram', '2026-05-25', '2026-05-25T08:00:00.000Z', 10, '{}')`).run(A1);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
              VALUES ('bbbbbbbb-0000-0000-0000-0000000019e3', ?, 'Rounded Song', 'single', '2026-03-01', 'ck-rounded-song', '{}', ?, ?)`)
    .run(A1, NOW, NOW);
  return db;
}

function seedPoint(db, platformKey, date, streams) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json)
              VALUES ('bbbbbbbb-0000-0000-0000-0000000019e3', ?, ?, ?, '{}')`)
    .run(platformKey, `${date}T00:00:00.000Z`, streams);
}

// Spotify lifetime 5000 over 3 weekly readings; YouTube Music lifetime 1200 over 3.
const WEEKLY = {
  spotify: [['2026-05-04', 4000], ['2026-05-11', 4500], ['2026-05-18', 5000]],
  youtubemusic: [['2026-05-04', 1000], ['2026-05-11', 1100], ['2026-05-18', 1200]],
};

function hub(opts = {}) {
  const db = freshDb();
  const readings = opts.readings || WEEKLY;
  for (const [key, rows] of Object.entries(readings)) {
    if (opts.without === key) continue;
    if (opts.only && opts.only !== key) continue;
    for (const [d, v] of rows) seedPoint(db, key, d, v);
  }
  const h = loadTrendsHub(A1, { rangeDays: opts.rangeDays || 90, group: 'daily' });
  closeDatabase();
  return h;
}

// The impact maths needs at least three pre-window points (MIN_PRE_POINTS), so
// the impact fixture reads both services daily (a straight line each, so the
// Spotify answer is a real computed lift, not a refusal).
function impact({ platform }) {
  const db = freshDb();
  for (let i = 0; i <= 20; i++) {
    const d = `2026-05-${String(i + 1).padStart(2, '0')}`;
    seedPoint(db, 'spotify', d, 4000 + 50 * i + (i >= 10 ? 30 * (i - 9) : 0));
    seedPoint(db, 'youtubemusic', d, 1000 + 10 * i);
  }
  const r = computeImpactWindow(A1, {
    event: { type: 'manual', date: '2026-05-11' },
    metricKey: 'streamsTotal',
    platform,
    windowDays: 7,
  });
  closeDatabase();
  return r;
}

// Recorded from the code before this task (branch base 38c70e4b + tasks 1-2):
// narrowing to Spotify must stay byte-for-byte the same.
const week = (from, value) => Array.from({ length: 7 }, (_, i) => ({ date: `2026-05-${String(from + i).padStart(2, '0')}`, value }));
const IMPACT_SPOTIFY_BEFORE = {
  anchorDate: '2026-05-11',
  preWindow: week(4, 50),
  postWindow: week(11, 80),
  baseline: { method: 'pre-mean', projected: week(11, 50) },
  lift: 210,
  liftPct: 60,
  liftPctReason: null,
  assumption: null,
  significance: {
    method: 'MAD-vs-equivalent-windows',
    score: null,
    significant: false,
    unavailable: 'insufficient-comparable-baseline-windows',
    baselineWindows: 1,
    baselineWindowsRequired: 4,
    windowDays: 7,
  },
  timeBasis: {
    basis: 'central-day',
    uncertaintyDays: 0,
    note: 'Days are Central time. A timestamped event is placed on its Central calendar day, the same day basis as the readings it is compared with.',
  },
  notComputable: null,
};

// 1.9 Plan E task 7 (B9): a left-out entry also carries the facts of its
// newest reading; the rest of the entry is pinned exactly as before.
const ytmFacts = (day) => ({ source: null, capturedAt: null, capturedBy: null, dataThrough: day, dataThroughBasis: 'read-day', precision: 'rounded', basis: null });

test('Streams by service: YouTube Music has no flow line and is named', () => {
  const m = hub().metrics.streamsPerPlatform;
  assert.equal(m.perPlatform.some((e) => e.platformKey === 'youtubemusic'), false);
  assert.deepEqual(m.leftOut, [{ platformKey: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts', levelCurrent: 1200, sourceFacts: ytmFacts('2026-05-18') }]);
});

test('Catalog streams says it is approximate when a rounded service is in it', () => {
  const s = hub().metrics.streamsTotal;
  assert.equal(s.levelCurrent, 6200);
  assert.equal(s.levelApprox, true);
  assert.deepEqual(s.levelRoundedServices, ['youtubemusic']);
});

test('with no rounded service the level is exact and nothing is left out', () => {
  const h = hub({ without: 'youtubemusic' });
  assert.equal(h.metrics.streamsTotal.levelApprox, false);
  assert.deepEqual(h.metrics.streamsTotal.levelRoundedServices, []);
  assert.deepEqual(h.metrics.streamsPerPlatform.leftOut, []);
  assert.deepEqual(h.metrics.streamsPerPlatform.perPlatform.map((e) => e.platformKey), ['spotify']);
});

test('only YouTube Music: the per-service metric is empty with the reason attached', () => {
  const m = hub({ only: 'youtubemusic' }).metrics.streamsPerPlatform;
  assert.equal(m.empty, true);
  assert.equal(m.leftOut.length, 1);
  assert.equal(m.leftOut[0].reason, 'rounded-counts');
  assert.equal(m.reason, 'YouTube Music rounds its counts, so it has no weekly change to draw');
});

test('only one YouTube Music reading: no flow points, still named with the reason', () => {
  const m = hub({ readings: { youtubemusic: [['2026-05-18', 1200]] } }).metrics.streamsPerPlatform;
  assert.equal(m.empty, true);
  assert.deepEqual(m.leftOut, [{ platformKey: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts', levelCurrent: 1200, sourceFacts: ytmFacts('2026-05-18') }]);
  assert.equal(m.reason, 'YouTube Music rounds its counts, so it has no weekly change to draw');
});

test('a 7-day window with no YouTube Music reading in it still names it', () => {
  const readings = {
    spotify: [...WEEKLY.spotify, ['2026-05-24', 5400], ['2026-05-25', 5500]],
    youtubemusic: [['2026-05-04', 1000], ['2026-05-11', 1100]],
  };
  const m = hub({ readings, rangeDays: 7 }).metrics.streamsPerPlatform;
  assert.deepEqual(m.perPlatform.map((e) => e.platformKey), ['spotify']);
  assert.deepEqual(m.leftOut, [{ platformKey: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts', levelCurrent: 1100, sourceFacts: ytmFacts('2026-05-11') }]);
});

test('nothing at all: the empty sentence is unchanged and nothing is left out', () => {
  const m = hub({ readings: {} }).metrics.streamsPerPlatform;
  assert.equal(m.reason, 'No streaming data yet — run a capture or import a CSV');
  assert.deepEqual(m.leftOut, []);
});

test('impact narrowed to YouTube Music refuses; narrowed to Spotify is unchanged', () => {
  const ytm = impact({ platform: 'youtubemusic' });
  assert.equal(ytm.lift, null); // _notComputable('no-metric-data')
  assert.deepEqual(ytm.notComputable, { reason: 'no-metric-data' });
  const sp = impact({ platform: 'spotify' });
  assert.equal(sp.notComputable, null, 'the Spotify fixture computes a real answer');
  assert.deepEqual(sp, IMPACT_SPOTIFY_BEFORE);
});
