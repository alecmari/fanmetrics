'use strict';

// opfix-misc.test.js
//
// Targeted regression tests for the GROUP=MISC operational fixes. Each test
// asserts the value the VIEW-consuming layer (read-model VM / renderer adapter
// VM / migrated DB) actually receives — NOT just a private helper — so a
// downstream no-op that drops the corrected value would FAIL here.
//
//   FIX 1  DISC-1       migration 027 re-points husk-keyed Pandora child rows to
//                       the canonical title-sibling so the release detail's
//                       Source Breakdown becomes reachable (read-model VM).
//   FIX 2  HS-1         stored E_UNKNOWN re-classified at read time so a now-
//                       classifiable net::ERR_ message gets its honest taxonomy
//                       in the Health attention/timeline VM.
//   FIX 3  DASH-FRESH-1 Monthly listeners freshness chip sourced from the Spotify
//                       card's snapshot scrapedAt, not the catalog-stream sync
//                       lastSyncedAt (dashboard page VM).
//   FIX 4  CALPOST-3    Posts "Total views" card shows "—" (not "0") when the
//                       filtered population has no view-reporting posts (posts
//                       page VM summary).

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-misc-'));

// ── Bootstrap mocks (electron app path + electron-log) ─────────────────────────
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
const { buildHealthVM } = require('../electron/v2/read-models/health-read-model');
const {
  loadReleaseSources,
} = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `opfix-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function uid()  { return `t_${crypto.randomUUID()}`; }
function now()  { return new Date().toISOString(); }

function seedAccount(db, id = uid(), name = 'Test Artist') {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(id, name, ts, ts);
  return id;
}

// ─────────────────────────────────────────────────────────────────────────────
// FIX 1 — DISC-1 — migration 027 re-points husk-keyed child rows
// ─────────────────────────────────────────────────────────────────────────────

function seedRelease(db, accountId, id, title, canonicalKey) {
  const ts = now();
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, release_date, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?)`)
    .run(id, accountId, title, canonicalKey, '2026-01-01', ts, ts);
  return id;
}

function seedMetricPoint(db, releaseId, capturedAt = now()) {
  db.prepare(`INSERT INTO release_metric_points
                (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?,?,?,?,?,?)`)
    .run(releaseId, 'pandora', capturedAt, 1234, 'imported', '{}');
}

// The 027 migration is a one-time data fix that the runner applies at bootstrap,
// BEFORE these test fixtures exist. To exercise it against seeded data we apply
// its SQL body directly — exactly the statements the runner executes inside its
// own BEGIN/COMMIT (migrate.js).
const MIGRATION_027_SQL = fs.readFileSync(
  path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema', '027_repoint_husk_child_rows.sql'),
  'utf8',
);
function applyMigration027(db) { db.exec(MIGRATION_027_SQL); }

function seedSourceRow(db, accountId, releaseId, overrides = {}) {
  db.prepare(`INSERT INTO release_sources
                (account_id, release_id, platform_key, captured_at, period, kind, ref,
                 name, category, source_type, pct, streams, source, payload_json)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(
      accountId, releaseId, 'pandora',
      overrides.captured_at || '2026-06-15',
      overrides.period || 'lifetime',
      overrides.kind || 'category',
      overrides.ref || 'cat:ORGANIC',
      overrides.name || 'ORGANIC',
      overrides.category || 'ORGANIC',
      overrides.source_type || null,
      overrides.pct != null ? overrides.pct : 100,
      overrides.streams != null ? overrides.streams : 500,
      'extension',
      '{}',
    );
}

test('FIX1 (DISC-1): husk-keyed Pandora source rows become reachable on the canonical release', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // Canonical, title-keyed sibling WITH metric points (the one the user opens).
  const canon = seedRelease(db, acc, uid(), 'Pantomime', 'title:pantomime');
  seedMetricPoint(db, canon);
  // Hidden husk — pandora-track canonical_key, ZERO metric points.
  const husk = seedRelease(db, acc, uid(), 'Pantomime', 'pandora-track:TR:600951391');
  // The captured Source Breakdown rows were keyed to the husk (the bug).
  seedSourceRow(db, acc, husk, { period: 'lifetime', kind: 'category', ref: 'cat:ORGANIC' });
  seedSourceRow(db, acc, husk, {
    period: 'lifetime', kind: 'source', ref: 'src:AL:1|Album Play|ORGANIC',
    name: 'Some Album', category: 'ORGANIC', source_type: 'Album Play', pct: null, streams: 400,
  });

  // Pre-migration: the canonical release shows nothing; the data is stranded on
  // the hidden husk (the user-visible DISC-1 bug).
  assert.equal(loadReleaseSources(acc, canon).available, false,
    'pre-migration the canonical release Source Breakdown is empty (the bug)');

  applyMigration027(db);

  // The canonical release detail (what the VIEW consumes) must now surface it.
  const vm = loadReleaseSources(acc, canon);
  assert.equal(vm.available, true, 'canonical release Source Breakdown must be available after re-point');
  assert.ok(vm.categories.length >= 1, 'categories surfaced on the canonical release');
  assert.ok(vm.topSources.length >= 1, 'named sources surfaced on the canonical release');

  // And the husk no longer holds the rows (they moved, not copied).
  const huskVm = loadReleaseSources(acc, husk);
  assert.equal(huskVm.available, false, 'husk no longer carries the source rows');

  // No release_sources row anywhere still points at a pandora-track husk.
  const stillOnHusk = db.prepare(`
    SELECT COUNT(*) n FROM release_sources rs
    JOIN releases r ON r.id = rs.release_id
    WHERE r.canonical_key LIKE 'pandora-track:%'
  `).get().n;
  assert.equal(stillOnHusk, 0, 'no source rows remain keyed to a pandora-track husk');
});

test('FIX1 (DISC-1): migration leaves rows alone when the title is ambiguous (two populated siblings)', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // TWO populated, non-husk siblings sharing the same title → ambiguous → no-op.
  const sibA = seedRelease(db, acc, uid(), 'Twin', 'title:twin');           seedMetricPoint(db, sibA);
  const sibB = seedRelease(db, acc, uid(), 'Twin', 'upc:twin-123');          seedMetricPoint(db, sibB);
  const husk = seedRelease(db, acc, uid(), 'Twin', 'pandora-track:TR:999');
  seedSourceRow(db, acc, husk, { period: 'lifetime', kind: 'category', ref: 'cat:ORGANIC' });

  applyMigration027(db);

  // Ambiguous title → migration matches nothing for this husk: rows stay put.
  const huskVm = loadReleaseSources(acc, husk);
  assert.equal(huskVm.available, true, 'ambiguous-title husk rows are NOT moved (honest no-op)');
  // Neither sibling picked them up.
  assert.equal(loadReleaseSources(acc, sibA).available, false);
  assert.equal(loadReleaseSources(acc, sibB).available, false);
});

test('FIX1 (DISC-1): migration is idempotent — re-applying the SQL changes nothing', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const canon = seedRelease(db, acc, uid(), 'Marlow', 'title:marlow'); seedMetricPoint(db, canon);
  const husk = seedRelease(db, acc, uid(), 'Marlow', 'pandora-track:TR:559304542');
  seedSourceRow(db, acc, husk, { period: 'lifetime', kind: 'category', ref: 'cat:ORGANIC' });

  // First apply moves the row to canon.
  applyMigration027(db);
  const before = db.prepare('SELECT release_id FROM release_sources').all().map((r) => r.release_id);
  assert.ok(before.every((id) => id === canon), 'row moved to canonical on first apply');

  // Re-apply must be a no-op (no husk-keyed rows left to match).
  applyMigration027(db);
  const after = db.prepare('SELECT release_id FROM release_sources').all().map((r) => r.release_id);
  assert.deepEqual(after, before, 're-applying the migration is a no-op');
});

// ─────────────────────────────────────────────────────────────────────────────
// FIX 2 — HS-1 — stored E_UNKNOWN re-classified at read time
// ─────────────────────────────────────────────────────────────────────────────

function seedRun(db, overrides = {}) {
  const id = overrides.id || uid();
  const ts = overrides.started_at || now();
  db.prepare(`INSERT INTO scrape_runs
                (id, account_id, platform_key, base_platform, run_type, status,
                 started_at, finished_at, error_message, error_code, error_detail, acknowledged_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(
      id,
      overrides.account_id || null,
      overrides.platform_key || 'youtube',
      overrides.base_platform || 'youtube',
      overrides.run_type || 'dashboard',
      overrides.status || 'failed',
      ts,
      overrides.finished_at || ts,
      overrides.error_message || null,
      'error_code' in overrides ? overrides.error_code : null,
      overrides.error_detail || null,
      overrides.acknowledged_at || null,
    );
  return id;
}

test('FIX2 (HS-1): stored E_UNKNOWN + net::ERR_ message re-classifies to E_CONNECTOR_NETWORK in the attention VM', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // A legacy row: classifier didn't know net::ERR_ when written, so error_code
  // was frozen as E_UNKNOWN even though the message now classifies cleanly.
  seedRun(db, {
    account_id: acc,
    platform_key: 'youtube',
    status: 'failed',
    error_code: 'E_UNKNOWN',
    error_message: 'net::ERR_NAME_NOT_RESOLVED at https://youtube.com',
  });

  const vm = buildHealthVM({ accountId: acc });
  assert.equal(vm.attention.length, 1, 'one attention group');
  const g = vm.attention[0];
  assert.equal(g.code, 'E_CONNECTOR_NETWORK', 'E_UNKNOWN re-classified to E_CONNECTOR_NETWORK at read time');
  assert.ok(!/Something went wrong/i.test(g.plainCause),
    'no longer shows the generic "Something went wrong" copy');
});

test('FIX2 (HS-1): a genuinely-unrecognized E_UNKNOWN message stays E_UNKNOWN (no false promotion)', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, {
    account_id: acc,
    platform_key: 'youtube',
    status: 'failed',
    error_code: 'E_UNKNOWN',
    error_message: 'a totally novel failure with no known signature',
  });

  const vm = buildHealthVM({ accountId: acc });
  assert.equal(vm.attention.length, 1);
  assert.equal(vm.attention[0].code, 'E_UNKNOWN', 'unrecognized message correctly stays E_UNKNOWN');
});

test('FIX2 (HS-1): a NON-E_UNKNOWN stored code is authoritative and is NOT re-classified', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // Stored code says rate-limited; message mentions net::ERR_. The stored,
  // authoritative code must win — we only re-derive when it's NULL/E_UNKNOWN.
  seedRun(db, {
    account_id: acc,
    platform_key: 'youtube',
    status: 'failed',
    error_code: 'E_RATE_LIMITED',
    error_message: 'net::ERR_CONNECTION_RESET',
  });

  const vm = buildHealthVM({ accountId: acc });
  assert.equal(vm.attention[0].code, 'E_RATE_LIMITED', 'stored authoritative code preserved');
});

test('FIX2 (HS-1): E_UNKNOWN re-classification also flows into the timeline sentence', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, {
    account_id: acc,
    platform_key: 'youtube',
    status: 'failed',
    error_code: 'E_UNKNOWN',
    error_message: 'net::ERR_INTERNET_DISCONNECTED',
  });

  const vm = buildHealthVM({ accountId: acc, filter: 'failures' });
  const entry = vm.timeline.find((e) => e.kind === 'scrape' && e.status === 'failed');
  assert.ok(entry, 'failed entry present in timeline');
  assert.equal(entry.tech.code, 'E_CONNECTOR_NETWORK', 'timeline tech code re-classified too');
  assert.ok(!/Something went wrong/i.test(entry.sentence),
    'timeline sentence no longer the generic E_UNKNOWN copy');
});

// ─────────────────────────────────────────────────────────────────────────────
// FIX 3 — DASH-FRESH-1 — Monthly listeners freshness ← Spotify card scrapedAt
// ─────────────────────────────────────────────────────────────────────────────
//
// The 3 tests that exercised the renderer ESM adapter (screens/dashboard/
// adapter.js's loadDashboardPageVM, asserting on vm.kpis' Monthly-listeners
// freshness chip) RETIRED S4-U2 (THE HOME SWAP): screens/dashboard/** is
// deleted. Today (its replacement) has no KPI grid and no per-KPI freshness
// chip at all (an editorial movers/signals/pins layout instead) — genuinely
// no equivalent to repoint to. freshnessFromTimestamp() itself (the shared
// adapters/streaming-freshness.js helper the retired chip logic called) is
// untouched and still covered by the one remaining test below.

const ADAPTER_FRESHNESS = 'file://' + path.resolve(
  __dirname, '..', 'renderer', 'social', 'adapters', 'streaming-freshness.js',
);
const ADAPTER_POSTS = 'file://' + path.resolve(
  __dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js',
);

function isoAgo(ms) { return new Date(Date.now() - ms).toISOString(); }
const HOUR = 60 * 60 * 1000;

test('FIX3 (DASH-FRESH-1): freshnessFromTimestamp helper shapes a chip from an arbitrary scrapedAt', async () => {
  const mod = await import(ADAPTER_FRESHNESS);
  const r = mod.freshnessFromTimestamp(isoAgo(3 * HOUR));
  assert.equal(r.ageLabel, '3 hours ago'); // release-18: the one Intl ladder
  assert.equal(r.isStale, false);
  assert.equal(r.sourceLabel, 'capture');
  const none = mod.freshnessFromTimestamp(null);
  assert.deepEqual(none, { ageLabel: null, isStale: false, sourceLabel: null });
});

// ─────────────────────────────────────────────────────────────────────────────
// FIX 4 — CALPOST-3 — Posts "Total views" shows "—" for an all-no-views filter
// ─────────────────────────────────────────────────────────────────────────────
//
// Exercises the renderer ESM posts adapter (loadPostsPageVM) against a stubbed
// postHistory IPC. The no-op we must catch: rendering formatCompactNumber(0) →
// "0" when the filtered population has NO view-reporting posts (e.g. Facebook-
// only — the read model nulls every post's views), which falsely implies a
// measured zero.

function installPostsStub({ posts, aggregates }) {
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (accountId) => ({ accountId, total: posts.length, posts, aggregates }),
        },
      },
    },
  };
}

test('FIX4 (CALPOST-3): all-no-views population → Total views card renders "—", not "0"', async () => {
  const mod = await import(ADAPTER_POSTS);
  // Facebook-only: the read model nulls views for no-views platforms, so every
  // post has views=null and the aggregate sums to 0 with avgEngagement null.
  installPostsStub({
    posts: [
      { id: 1, platform: 'facebook', basePlatform: 'facebook', caption: 'a', publishedAt: '2026-05-01T00:00:00Z', likes: 88, comments: 4, views: null, engagementRate: null },
      { id: 2, platform: 'facebook', basePlatform: 'facebook', caption: 'b', publishedAt: '2026-05-02T00:00:00Z', likes: 12, comments: 1, views: null, engagementRate: null },
    ],
    aggregates: { count: 2, totalViews: 0, totalLikes: 100, totalComments: 5, avgEngagement: null },
  });
  const vm = await mod.loadPostsPageVM('artist-1', { platform: ['facebook'], sort: 'recent', range: 0 });
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label.replace(/\s*·.*$/, '').trim(), c]));
  assert.equal(byLabel['Total views'].value, '—',
    'no view-reporting posts → "—" (honest not-applicable), never "0"');
  // Avg engagement honesty is unchanged ("—" when no views to rate against).
  assert.equal(byLabel['Avg engagement'].value, '—');
});

test('FIX4 (CALPOST-3): a population that genuinely measured 0 views keeps the honest "0"', async () => {
  const mod = await import(ADAPTER_POSTS);
  // Instagram posts that DO report views, all at a real zero (brand-new posts).
  installPostsStub({
    posts: [
      { id: 1, platform: 'instagram', basePlatform: 'instagram', caption: 'a', publishedAt: '2026-05-01T00:00:00Z', likes: 0, comments: 0, views: 0, engagementRate: 0 },
      { id: 2, platform: 'instagram', basePlatform: 'instagram', caption: 'b', publishedAt: '2026-05-02T00:00:00Z', likes: 0, comments: 0, views: 0, engagementRate: 0 },
    ],
    aggregates: { count: 2, totalViews: 0, totalLikes: 0, totalComments: 0, avgEngagement: null },
  });
  const vm = await mod.loadPostsPageVM('artist-1', { platform: ['instagram'], sort: 'recent', range: 0 });
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label.replace(/\s*·.*$/, '').trim(), c]));
  assert.equal(byLabel['Total views'].value, '0',
    'view-reporting posts that measured 0 keep the honest "0" (real zero)');
});

test('FIX4 (CALPOST-3): mixed population with real views is unaffected', async () => {
  const mod = await import(ADAPTER_POSTS);
  installPostsStub({
    posts: [
      { id: 1, platform: 'tiktok', basePlatform: 'tiktok', caption: 'a', publishedAt: '2026-05-01T00:00:00Z', likes: 10, comments: 1, views: 25900, engagementRate: 14.2 },
      { id: 2, platform: 'facebook', basePlatform: 'facebook', caption: 'b', publishedAt: '2026-05-02T00:00:00Z', likes: 5, comments: 0, views: null, engagementRate: null },
    ],
    aggregates: { count: 2, totalViews: 25900, totalLikes: 15, totalComments: 1, avgEngagement: 14.2 },
  });
  const vm = await mod.loadPostsPageVM('artist-1', { sort: 'recent', range: 0 });
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label.replace(/\s*·.*$/, '').trim(), c]));
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K.
  assert.equal(byLabel['Total views'].value, '25.9K', 'real total views render normally');
});
