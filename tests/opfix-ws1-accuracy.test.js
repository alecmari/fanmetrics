'use strict';

// WS1 — data accuracy gate: ACC-1 (dashboard top releases), through-line A
// (one canonical catalog-streams number across Dashboard / Discography / Trends;
// no youtube+youtubemusic double-count) and orphan-husk hiding.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-ws1-'));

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
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `ws1-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const _today = new Date();
const _todayUtcMs = Date.UTC(_today.getUTCFullYear(), _today.getUTCMonth(), _today.getUTCDate());
const _isoDaysAgo = (days) => new Date(_todayUtcMs - days * 86400000).toISOString().slice(0, 10);
const NOW = `${_isoDaysAgo(0)}T00:00:00Z`;
const A1 = 'aaaaaaaa-0000-0000-0000-00000000ws01';

function seedAccount(id) {
  getDb().prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, 'WS1 Artist', null, NOW, NOW);
}
function seedRelease(id, title, canonicalKey) {
  getDb().prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
  `).run(id, A1, title, canonicalKey || `title:${id}`, NOW, NOW);
}
function seedPoint(releaseId, platformKey, capturedAt, streams) {
  getDb().prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

// Build a small but realistic catalog: two releases on spotify with weekly
// captures, one of them ALSO on youtube + youtubemusic (the alias pair).
function seedCatalog() {
  seedAccount(A1);
  seedRelease('rel-a', 'Alpha');
  seedRelease('rel-b', 'Beta');
  // Keep both cumulative snapshots stale relative to a 7-day view while still
  // inside 28/90-day views. Absolute June 2026 dates would eventually age out
  // of the 90-day test and turn a carry-forward assertion into a calendar bomb.
  const older = _isoDaysAgo(16);
  const newer = _isoDaysAgo(9);
  const aliasOlder = _isoDaysAgo(15);
  const aliasNewer = _isoDaysAgo(8);
  // Alpha: spotify cumulative 100 -> 200; youtube 50 -> 80; youtubemusic 40 -> 70
  seedPoint('rel-a', 'spotify', older, 100);
  seedPoint('rel-a', 'spotify', newer, 200);
  seedPoint('rel-a', 'youtube', older, 50);
  seedPoint('rel-a', 'youtube', newer, 80);
  seedPoint('rel-a', 'youtubemusic', aliasOlder, 40);
  seedPoint('rel-a', 'youtubemusic', aliasNewer, 70);
  // Beta: spotify cumulative 300 -> 500
  seedPoint('rel-b', 'spotify', older, 300);
  seedPoint('rel-b', 'spotify', newer, 500);
}

function catalogOf(disc) {
  return disc.summary.find((c) => c.label === 'Catalog streams').value;
}

test('ACC-1: summaryOnly returns a non-empty topReleases ranked by total', () => {
  freshDb();
  seedCatalog();
  const disc = loadDiscography(A1, { summaryOnly: true });
  assert.ok(Array.isArray(disc.topReleases), 'topReleases is an array');
  assert.ok(disc.topReleases.length >= 2, 'topReleases is populated under summaryOnly');
  assert.equal(disc.topReleases[0].title, 'Beta', 'highest-total release leads');
  // The legacy field the dashboard used to (wrongly) read stays empty by design.
  assert.equal(disc.releases.length, 0, 'summaryOnly still returns releases:[]');
});

test('through-line A: concurrent youtube + youtubemusic counters are two services, each counted once', () => {
  freshDb();
  seedCatalog();
  const disc = loadDiscography(A1, {});
  // numbers-17 U2 r2 (rule 6): Alpha's youtube (50 -> 80) and youtubemusic
  // (40 -> 70) are read over the SAME weeks, so they are two counters — the
  // lineage fold only applies to a handoff (youtube ends before youtubemusic
  // starts). Each appears once at its own latest level; neither is folded
  // into the other's running max.
  const yt = disc.sourceMix.filter((m) => m.platformKey === 'youtube');
  const ytm = disc.sourceMix.filter((m) => m.platformKey === 'youtubemusic');
  assert.equal(yt.length, 1, 'YouTube appears once');
  assert.equal(ytm.length, 1, 'YouTube Music appears once');
  assert.equal(yt[0].total, 80);
  assert.equal(ytm[0].total, 70);
});

test('through-line A: catalog streams EQUAL across dashboard / discography / trends', () => {
  freshDb();
  seedCatalog();
  const dashCatalog = catalogOf(loadDiscography(A1, { summaryOnly: true }));   // dashboard path
  const discCatalog = catalogOf(loadDiscography(A1, {}));                       // discography path
  const hub = loadTrendsHub(A1, { rangeDays: 0 });
  const trendsCatalog = hub.metrics.streamsTotal.levelCurrent;                  // trends path
  assert.equal(discCatalog, dashCatalog, 'dashboard == discography');
  assert.equal(trendsCatalog, dashCatalog, 'trends == dashboard (delta 0)');
});

test('CSU-1: catalog streams EQUAL discography in NARROW windows (7 & 28 days) with a stale platform', () => {
  freshDb();
  seedCatalog();
  // The seeded catalog's latest stream capture is 8 days ago — just before a
  // 7-day window anchored on today (rangeStart ≈ today−7). Every platform's last
  // capture predates rangeStart, so the OLD _streamDeltas derived levelCurrent
  // from the (empty) in-window bucket and the platform contributed 0 → Σ
  // levelCurrent understated the catalog. CSU-1: levelCurrent must be the
  // carry-forward catalog level at rangeEnd, so Σ levelCurrent == the canonical
  // Dashboard/Discography catalog total for EVERY window.
  const canonical = catalogOf(loadDiscography(A1, { summaryOnly: true }));
  assert.ok(canonical > 0, 'sanity: catalog is non-zero');

  for (const rangeDays of [7, 28, 90]) {
    const hub = loadTrendsHub(A1, { rangeDays });
    const st = hub.metrics.streamsTotal;
    assert.ok(!st.empty, `streamsTotal is not empty for rangeDays=${rangeDays}`);
    assert.equal(
      st.levelCurrent, canonical,
      `Σ levelCurrent == canonical catalog for rangeDays=${rangeDays} (got ${st.levelCurrent}, want ${canonical})`,
    );
  }

  // And the All range still agrees (regression guard for the existing path).
  const hubAll = loadTrendsHub(A1, { rangeDays: 0 });
  assert.equal(hubAll.metrics.streamsTotal.levelCurrent, canonical, 'All range == canonical catalog');
});

test('husk hide: a 0-stream case-variant duplicate is hidden; KPI + rows exclude it', () => {
  freshDb();
  seedCatalog();
  // A husk: same title as a populated release ("Alpha"), no stream points, a
  // pandora-track canonical key (the real-world orphan shape).
  seedRelease('rel-a-husk', 'alpha', 'pandora-track:TR:999');
  const disc = loadDiscography(A1, {});
  const titles = disc.releases.map((r) => r.title.toLowerCase());
  assert.ok(!disc.releases.some((r) => r.id === 'rel-a-husk'), 'husk not a top-level row');
  // Two distinct real releases (Alpha, Beta) — husk hidden, count stays 2.
  assert.equal(disc.summary.find((c) => c.label === 'Releases').value, 2, 'Releases KPI excludes the husk');
});

test('husk hide: a genuinely empty release with a UNIQUE title still shows (honest empty)', () => {
  freshDb();
  seedCatalog();
  seedRelease('rel-c-empty', 'Gamma'); // unique title, no points, no namesake
  const disc = loadDiscography(A1, {});
  assert.ok(disc.releases.some((r) => r.id === 'rel-c-empty'), 'unique empty release is NOT hidden');
});
