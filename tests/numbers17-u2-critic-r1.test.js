'use strict';

// numbers-17 U2 revision 1 — every critic repro as a permanent test:
//   (1) YouTube lineage (rule 6): a release read only under `youtubemusic` is
//       "YouTube Music" (Delia Marsh was mislabelled "YouTube"); a `youtube`
//       history that YouTube Music continues (Elias Thorne: imported to May 25,
//       API from Jun 1, same per-track counts) is ONE `youtubemusic` counter;
//       a release read only under `youtube` stays "YouTube".
//   (2) "Fastest" card: stable key 'fastest'; the label never says "this week"
//       unless every span is 7 days.
//   (3) apple_2 + applemusic_2 are one counter: one table row, the week column
//       adds up to total.week.
//   (4) ONE percent definition: every streams card's deltaPct = combinedGain.pct.
//   (5) Group detail members[].total = combinedLifetime.value (+ tracksCoverage).
//   (6) Untested paths: stale platform (excluded + weekStatus 'notCaptured'),
//       'priorTooOld', the all-time window, an all-null release in the catalog.
//   (7) Real-fixture invariants (fixture-20261012, a throwaway copy): catalog
//       combined = Σ top-level rows = Σ songs per platform; every release's
//       table week sum = total.week; group members' totals = combined lifetime.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u2-r1-'));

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
  loadDiscography, loadReleaseDetail, _aliasMetricPlatformKeys,
} = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `r1-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-10-12T00:00:00.000Z';
const ACC = 'u2r1-artist';

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(ACC, 'Test Artist', NOW, NOW);
}
function seedRelease(db, id, title, releaseDate = '2024-01-01') {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, ACC, title, releaseDate, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, day, streams, source = 'api') {
  db.prepare(`
    INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, ?, '{}')
  `).run(releaseId, platformKey, `${day}T12:00:00.000Z`, streams, source);
}
const byPlatform = (rows) => Object.fromEntries((rows || []).map((p) => [p.platform, p]));
const catalogCard = (d) => d.summary.find((s) => s.key === 'catalog');
const fastestCard = (d) => d.summary.find((s) => s.key === 'fastest');

// ── (1) YouTube lineage ──────────────────────────────────────────────────────

test('critic r1 (1): youtubemusic-only release is "YouTube Music", never relabelled "YouTube"', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'kh', 'Delia-shaped song');
  seedPoint(db, 'kh', 'youtubemusic', '2026-09-28', 16000);
  seedPoint(db, 'kh', 'youtubemusic', '2026-10-05', 16304);
  const d = loadDiscography(ACC);
  const cat = byPlatform(catalogCard(d).lifetimeByPlatform);
  assert.equal(cat.youtube, undefined, 'no "YouTube" row for YouTube Music data');
  assert.equal(cat.youtubemusic.label, 'YouTube Music');
  assert.equal(cat.youtubemusic.lifetime, 16304);
  // Rounded counts (D14): no weekly change; the row is the excluded row and the lifetime stays.
  assert.equal(cat.youtubemusic.gain, null);
  assert.equal(cat.youtubemusic.included, false);
  assert.equal(cat.youtubemusic.excludedReason, 'rounded-counts');
  closeDatabase();
});

test('critic r1 (1): Elias lineage — imported youtube to May 25 continued by youtubemusic from Jun 1 is ONE counter', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'cooler', 'Paper Lanterns');
  seedPoint(db, 'cooler', 'youtube', '2026-05-18', 3700, 'imported');
  seedPoint(db, 'cooler', 'youtube', '2026-05-25', 3800, 'imported');
  seedPoint(db, 'cooler', 'youtubemusic', '2026-06-01', 3900);
  seedPoint(db, 'cooler', 'youtubemusic', '2026-06-08', 4000);
  const d = loadDiscography(ACC);
  const rel = d.releases.find((r) => r.id === 'cooler');
  assert.deepEqual(rel.lifetimeByPlatform.map((p) => p.platform), ['youtubemusic'], 'one service, keyed YouTube Music');
  assert.equal(rel.combinedLifetime.value, 4000, 'never 3,800 + 4,000');
  assert.deepEqual(rel.sources, ['youtubemusic']);
  const detail = loadReleaseDetail(ACC, 'cooler');
  assert.deepEqual(detail.table.map((r) => r.platformKey), ['youtubemusic']);
  assert.deepEqual(detail.chart.series.map((s) => s.platformKey), ['youtubemusic']);
  closeDatabase();
});

test('critic r1 (1): youtube-only and youtubemusic-only releases are two separate services (rule 6)', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'video', 'Video only');
  seedRelease(db, 'music', 'Music only');
  seedPoint(db, 'video', 'youtube', '2026-09-28', 500);
  seedPoint(db, 'video', 'youtube', '2026-10-05', 550);
  seedPoint(db, 'music', 'youtubemusic', '2026-09-28', 1000);
  seedPoint(db, 'music', 'youtubemusic', '2026-10-05', 1100);
  const cat = catalogCard(loadDiscography(ACC));
  const by = byPlatform(cat.lifetimeByPlatform);
  assert.equal(by.youtube.label, 'YouTube');
  assert.equal(by.youtube.lifetime, 550);
  assert.equal(by.youtubemusic.lifetime, 1100);
  assert.equal(cat.combinedGain.gain, 50, 'YouTube 50; YouTube Music is left out of the gain (rounded counts)');
  assert.deepEqual(cat.combinedGain.coverage, { n: 1, of: 2 });
  closeDatabase();
});

test('critic r1 (1): _aliasMetricPlatformKeys folds by release and account suffix only', () => {
  const rows = _aliasMetricPlatformKeys([
    { release_id: 'a', platform_key: 'youtube', captured_at: '2026-05-25', streams: 10 },
    { release_id: 'a', platform_key: 'youtubemusic', captured_at: '2026-06-01', streams: 11 },
    { release_id: 'b', platform_key: 'youtube', captured_at: '2026-05-25', streams: 5 },
    { release_id: 'c', platform_key: 'youtube_2', captured_at: '2026-05-25', streams: 7 },
    { release_id: 'c', platform_key: 'youtubemusic', captured_at: '2026-06-01', streams: 8 },
    { release_id: 'd', platform_key: 'apple_2', captured_at: '2026-06-01', streams: 1 },
  ]);
  assert.deepEqual(rows.map((r) => r.platform_key),
    ['youtubemusic', 'youtubemusic', 'youtube', 'youtube_2', 'youtubemusic', 'applemusic_2']);
});

// ── (2) Fastest card wording ─────────────────────────────────────────────────

test('critic r1 (2): Fastest card — key "fastest"; a 9-day span is never "this week"', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Nine days');
  seedPoint(db, 'r', 'spotify', '2026-09-24', 1000);
  seedPoint(db, 'r', 'spotify', '2026-10-03', 2324);
  const f = fastestCard(loadDiscography(ACC));
  assert.equal(f.releaseId, 'r');
  assert.equal(f.value, 1324);
  assert.equal(f.combinedGain.everySpanIsWindow, false);
  assert.equal(f.label, 'Fastest gainer · over 9 days');
  assert.doesNotMatch(f.label, /this week/);
  closeDatabase();
});

test('critic r1 (2): Fastest card says "this week" only when every span is 7 days; a range is stated', () => {
  let db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Seven days');
  seedPoint(db, 'r', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'r', 'spotify', '2026-10-03', 1100);
  assert.equal(fastestCard(loadDiscography(ACC)).label, 'Fastest this week');

  db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Mixed spans');
  seedPoint(db, 'r', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'r', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'r', 'applemusic', '2026-09-23', 500);
  seedPoint(db, 'r', 'applemusic', '2026-10-02', 560);
  assert.equal(fastestCard(loadDiscography(ACC)).label, 'Fastest gainer · over 7–9 days');

  db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'One reading');
  seedPoint(db, 'r', 'spotify', '2026-10-03', 1100);
  const f = fastestCard(loadDiscography(ACC));
  assert.equal(f.value, null);
  assert.equal(f.label, 'Fastest gainer', 'no measured gain → no time claim');
  closeDatabase();
});

// ── (3) Suffixed Apple keys ──────────────────────────────────────────────────

test('critic r1 (3): apple_2 + applemusic_2 are one Apple counter (one row; week sums to total.week)', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Two-account Apple');
  seedPoint(db, 'r', 'apple_2', '2026-09-20', 100);
  seedPoint(db, 'r', 'applemusic_2', '2026-09-27', 150);
  const detail = loadReleaseDetail(ACC, 'r');
  assert.deepEqual(detail.table.map((r) => r.platformKey), ['applemusic_2']);
  const weekSum = detail.table.reduce((a, r) => a + (r.week || 0), 0);
  assert.equal(detail.total.week, 50);
  assert.equal(weekSum, detail.total.week, 'rows add up to the header');
  const rel = loadDiscography(ACC).releases.find((r) => r.id === 'r');
  assert.deepEqual(rel.sources, ['applemusic_2']);
  assert.equal(rel.combinedLifetime.value, 150, 'never 100 + 150');
  closeDatabase();
});

// ── (4) One percent definition ───────────────────────────────────────────────

test('critic r1 (4): catalog, release and album cards share deltaPct = combinedGain.pct', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'a', 'Measured');
  seedRelease(db, 'b', 'Unmeasured');
  seedPoint(db, 'a', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'a', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'a', 'amazon', '2026-10-03', 400); // no prior: in lifetime, not in the gain
  seedPoint(db, 'b', 'spotify', '2026-10-03', 9000);
  const cat = catalogCard(loadDiscography(ACC));
  assert.equal(cat.deltaPct, cat.combinedGain.pct);
  assert.equal(cat.deltaPct, 10, '100 / 1,000 like-for-like');
  const relCard = loadReleaseDetail(ACC, 'a').summary.find((s) => s.label === 'Total streams');
  assert.equal(relCard.deltaPct, relCard.combinedGain.pct);
  // Two captures only: the release's percent is young-guarded (named, never
  // a different formula); the catalog has no release-age guard.
  assert.equal(relCard.deltaPct, null);
  assert.equal(relCard.deltaPctReason, 'young');
  assert.equal(relCard.combinedGain.pctReason, 'young');
  closeDatabase();
});

// ── (5) Group members use the one lifetime definition ───────────────────────

test('critic r1 (5): group detail members[].total = combinedLifetime.value, with tracksCoverage', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'm1', 'Track one');
  seedRelease(db, 'm2', 'Track two');
  seedPoint(db, 'm1', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'm1', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'm1', 'applemusic', '2026-09-20', 300); // older lane: still in lifetime
  const g = createReleaseGroup({ accountId: ACC, title: 'EP', releaseType: 'ep', memberReleaseIds: ['m1', 'm2'] });
  const detail = loadReleaseDetail(ACC, g.id);
  const m1 = detail.members.find((m) => m.id === 'm1');
  const m2 = detail.members.find((m) => m.id === 'm2');
  assert.equal(m1.total, m1.combinedLifetime.value);
  assert.equal(m1.total, 1400);
  assert.deepEqual(m1.tracksCoverage, { n: 1, of: 1 });
  assert.equal(m2.total, null, 'no reading → null lifetime (critic r2), no gain');
  assert.deepEqual(m2.tracksCoverage, { n: 0, of: 1 });
  assert.equal(m2.combinedGain.gain, null);
  closeDatabase();
});

// ── (6) Paths the first test file did not assert ────────────────────────────

test('critic r1 (6): a stale platform is in lifetime, excluded from the gain and named; detail says notCaptured', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Stale SoundCloud');
  seedPoint(db, 'r', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'r', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'r', 'soundcloud', '2026-05-18', 40);
  seedPoint(db, 'r', 'soundcloud', '2026-05-25', 50);
  const rel = loadDiscography(ACC).releases.find((r) => r.id === 'r');
  assert.equal(rel.combinedLifetime.value, 1150, 'rule 1: the May 25 reading still counts in lifetime');
  assert.equal(rel.combinedGain.gain, 100);
  assert.deepEqual(rel.combinedGain.coverage, { n: 1, of: 2 });
  const sc = byPlatform(rel.lifetimeByPlatform).soundcloud;
  assert.equal(sc.included, false);
  assert.equal(sc.gain, null, 'excluded → no gain, never 0');
  assert.equal(sc.excludedReason, 'not-read-recently');
  assert.ok(rel.combinedGain.excludedPlatforms.some((x) => x.platform === 'soundcloud'));
  const row = loadReleaseDetail(ACC, 'r').table.find((t) => t.platformKey === 'soundcloud');
  assert.equal(row.week, null);
  assert.equal(row.weekStatus.kind, 'notCaptured');
  closeDatabase();
});

test('critic r1 (6): a prior older than 3 windows is "priorTooOld", never a gain', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Old prior');
  seedPoint(db, 'r', 'spotify', '2026-08-01', 1000);
  seedPoint(db, 'r', 'spotify', '2026-10-03', 1900);
  const detail = loadReleaseDetail(ACC, 'r');
  const row = detail.table.find((t) => t.platformKey === 'spotify');
  assert.equal(row.week, null);
  assert.equal(row.weekStatus.kind, 'priorTooOld');
  assert.equal(row.weekStatus.priorDate, '2026-08-01');
  const rel = loadDiscography(ACC).releases.find((r) => r.id === 'r');
  assert.equal(rel.combinedGain.gain, null, 'no prior in the window → no gain, never 0');
  closeDatabase();
});

test('critic r1 (6): all-time window measures each lane from its first same-basis reading', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'All time');
  seedPoint(db, 'r', 'spotify', '2026-06-01', 100);
  seedPoint(db, 'r', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'r', 'applemusic', '2026-09-01', 50);
  seedPoint(db, 'r', 'applemusic', '2026-10-01', 80);
  const d = loadDiscography(ACC, { windowDays: 0 });
  const cat = catalogCard(d);
  assert.equal(cat.weekly.allTime, true);
  assert.equal(cat.combinedGain.gain, 1000 + 30);
  assert.equal(cat.combinedGain.everySpanIsWindow, false);
  assert.deepEqual(cat.combinedGain.spanRange, { min: 30, max: 124 });
  assert.equal(fastestCard(d).label, 'Fastest gainer · all time');
  closeDatabase();
});

test('critic r1 (6): an all-null release is "N of M tracks" in the catalog, with no 0 gain', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'a', 'Read');
  seedRelease(db, 'z', 'Never read');
  seedPoint(db, 'a', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'a', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'z', 'spotify', '2026-10-03', null);
  const d = loadDiscography(ACC);
  const cat = catalogCard(d);
  assert.equal(cat.value, 1100);
  assert.deepEqual(cat.tracksCoverage, { n: 1, of: 2 });
  const z = d.releases.find((r) => r.id === 'z');
  assert.equal(z.combinedLifetime == null || z.combinedLifetime.value == null || z.combinedLifetime.value === 0, true);
  assert.equal(z.combinedGain.gain, null, 'never a fabricated 0');
  assert.deepEqual(z.tracksCoverage, { n: 0, of: 1 });
  closeDatabase();
});

// ── (7) Real-fixture invariants ─────────────────────────────────────────────

const FIXTURE = path.join(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const ACCOUNTS = [
  ['Delia Marsh', '5e92973e-6893-41d2-92bf-581659f7343e'],
  ['Elias Thorne', 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7'],
];

test('critic r1 (7): fixture-20261012 — catalog = Σ rows = Σ songs per platform; table weeks = total.week', { skip: !fs.existsSync(FIXTURE) && 'fixture not present' }, () => {
  closeDatabase();
  const copy = path.join(TEST_BASE, 'fixture-copy.sqlite');
  fs.copyFileSync(FIXTURE, copy); // a throwaway copy inside this run's private temp dir
  try {
    bootstrap(copy);
    for (const [name, id] of ACCOUNTS) {
      const d = loadDiscography(id);
      const cat = catalogCard(d);
      assert.ok(cat.combinedGain.gain > 0, `${name}: a measured catalog gain`);
      // Rule 6 on the real data: no 'youtube' row (the lineage is YouTube Music).
      assert.equal(byPlatform(cat.lifetimeByPlatform).youtube, undefined, `${name}: no "YouTube" row`);
      assert.equal(byPlatform(cat.lifetimeByPlatform).youtubemusic.label, 'YouTube Music');
      // The catalog headline = Σ its breakdown = Σ top-level rows.
      const breakdownSum = cat.lifetimeByPlatform.reduce((a, p) => a + (p.gain || 0), 0);
      assert.equal(breakdownSum, cat.combinedGain.gain, `${name}: breakdown adds up`);
      const topSum = d.releases.reduce((a, r) => a + ((r.combinedGain && r.combinedGain.gain) || 0), 0);
      assert.equal(topSum, cat.combinedGain.gain, `${name}: top-level rows add up`);
      // Per platform: the catalog gain = Σ each song's gain (members included).
      const leaves = [];
      for (const r of d.releases) {
        if (Array.isArray(r.members) && r.members.length) leaves.push(...r.members);
        else leaves.push(r);
      }
      const per = {};
      for (const l of leaves) {
        for (const p of (l.lifetimeByPlatform || [])) if (p.gain != null) per[p.platform] = (per[p.platform] || 0) + p.gain;
      }
      for (const p of cat.lifetimeByPlatform) {
        assert.equal(per[p.platform] || 0, p.gain || 0, `${name}: ${p.platform} = Σ songs`);
      }
      assert.equal(cat.deltaPct, cat.combinedGain.pct, `${name}: one percent definition`);
      if (!fastestCard(d).combinedGain.everySpanIsWindow) assert.doesNotMatch(fastestCard(d).label, /this week/);
      // Every song's service table adds up to its header.
      for (const l of leaves) {
        const det = loadReleaseDetail(id, l.id);
        if (!det || !Array.isArray(det.table)) continue;
        const weekSum = det.table.reduce((a, r) => a + (r.week || 0), 0);
        assert.equal(weekSum, det.total.week || 0, `${name} · ${l.title}: table weeks = total.week`);
      }
      // Group details: each member's total is its combined lifetime.
      for (const g of d.releases.filter((r) => Array.isArray(r.members) && r.members.length)) {
        const det = loadReleaseDetail(id, g.id);
        for (const m of det.members) {
          assert.equal(m.total, m.combinedLifetime ? m.combinedLifetime.value : 0, `${name} · ${g.title} · ${m.title}`);
        }
      }
    }
  } finally {
    closeDatabase();
    for (const f of [copy, `${copy}-wal`, `${copy}-shm`]) { try { fs.rmSync(f, { force: true }); } catch (_) {} }
  }
});
