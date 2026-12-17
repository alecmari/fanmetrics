'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron before any DB imports (standard DB-backed read-model harness).
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-read-model-'));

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

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `workspace-${_counter}.sqlite`);
  bootstrap(dbPath);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Seed helpers (mirror tests/v2-read-models-seeded.test.js exactly).
// ---------------------------------------------------------------------------

const NOW = new Date().toISOString();

function seedOrganization(db, id, name, slug) {
  db.prepare(
    'INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, slug || null, NOW, NOW);
}

function seedAccount(db, id, name, opts = {}) {
  db.prepare(
    'INSERT INTO accounts (id, organization_id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, opts.organizationId || null, name, opts.archivedAt || null, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform, enabled = 1) {
  db.prepare(`
    INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, basePlatform, enabled, NOW, NOW);
}

function seedSnapshot(db, accountId, platformKey, basePlatform, snapshotDate, followers, scrapedAt) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, snapshotDate, scrapedAt || NOW, followers);
}

function seedPost(db, accountId, platformKey, basePlatform, externalId, publishedAt, opts = {}) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    opts.caption || 'Test post', opts.url || null, publishedAt, NOW, opts.deletedAt || null);
}

const SETTINGS = { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false };

// ===========================================================================
// (1) Empty state — no orgs / no accounts must return a valid empty workspace.
// ===========================================================================

test('workspace: empty DB (no orgs, no accounts) returns a valid empty workspace', () => {
  freshDb();
  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.deepEqual(result.artists, []);
  assert.strictEqual(result.activeArtistId, null);
  assert.ok(typeof result.generatedAt === 'string');
  assert.ok(typeof result.orgMode === 'boolean');
  assert.ok(typeof result.aiEnabled === 'boolean');
  assert.ok(result.user && typeof result.user.name === 'string');
});

test('workspace: organizations seeded but zero accounts still yields empty workspace (no throw)', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-0000-0000-0000-000000000001', 'Empty Org', 'empty-org');
  seedOrganization(db, 'org-0000-0000-0000-000000000002', 'Second Empty Org', 'second-empty-org');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.deepEqual(result.artists, []);
  assert.strictEqual(result.activeArtistId, null);
});

test('workspace: account with no platforms/snapshots/posts surfaces with zeroed fields', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Bare Artist');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists.length, 1);
  const artist = result.artists[0];
  assert.strictEqual(artist.id, A1);
  assert.deepEqual(artist.enabledPlatforms, []);
  assert.strictEqual(artist.platformCount, 0);
  // 2026-09-25 optimize-16 w0-3: owner decision 10 dropped the summed "reach"; each account's latest reading is listed in `audience` (named measure, dated) and nothing is totalled.
  assert.strictEqual(artist.totalReach, undefined);
  assert.deepEqual(artist.audience, []);
  assert.strictEqual(artist.hasAudienceData, false);
  assert.strictEqual(artist.postCount, 0);
  assert.strictEqual(artist.lastScrapedAt, null);
  assert.strictEqual(result.activeArtistId, A1);
});

// ===========================================================================
// (2) Populated — seed organizations + accounts and assert grouping / active.
// ===========================================================================

// 2026-09-25 optimize-16 w0-3: no summed reach to sort by (decision 10). Artists with
// data come first, then by captured post count, then by name.
test('workspace: organization-linked accounts appear (data first, then posts, then name) with active selection', () => {
  freshDb();
  const db = getDb();
  const ORG = 'org-0000-0000-0000-000000000010';
  seedOrganization(db, ORG, 'Acme Records', 'acme-records');
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  seedAccount(db, A1, 'Low Reach Artist', { organizationId: ORG });
  seedAccount(db, A2, 'High Reach Artist', { organizationId: ORG });
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A2, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', 500, '2026-04-10T10:00:00.000Z');
  seedSnapshot(db, A2, 'instagram', 'instagram', '2026-04-10', 5000, '2026-04-10T10:00:00.000Z');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists.length, 2);
  // Both have data and no posts, so the name decides ('High…' < 'Low…').
  assert.strictEqual(result.artists[0].id, A2);
  assert.deepEqual(result.artists[0].audience.map(a => [a.platformKey, a.measure, a.value, a.date]),
    [['instagram', 'followers', 5000, '2026-04-10']]);
  assert.strictEqual(result.artists[1].id, A1);
  assert.deepEqual(result.artists[1].audience.map(a => a.value), [500]);
  assert.strictEqual(result.activeArtistId, A2);
});

// 2026-09-25 optimize-16 w0-3: no summed reach (decision 10) — the flat list orders by name here.
test('workspace: accounts across multiple organizations all surface (flat list)', () => {
  freshDb();
  const db = getDb();
  const ORG_A = 'org-0000-0000-0000-0000000000aa';
  const ORG_B = 'org-0000-0000-0000-0000000000bb';
  seedOrganization(db, ORG_A, 'Org A', 'org-a');
  seedOrganization(db, ORG_B, 'Org B', 'org-b');
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  const A3 = 'aaaaaaaa-0000-0000-0000-000000000003';
  seedAccount(db, A1, 'Org A Artist', { organizationId: ORG_A });
  seedAccount(db, A2, 'Org B Artist', { organizationId: ORG_B });
  seedAccount(db, A3, 'Unassigned Artist'); // no organization_id
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A2, 'instagram', 'instagram');
  seedPlatform(db, A3, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', 100, NOW);
  seedSnapshot(db, A2, 'instagram', 'instagram', '2026-04-10', 9000, NOW);
  seedSnapshot(db, A3, 'instagram', 'instagram', '2026-04-10', 4000, NOW);

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists.length, 3);
  assert.deepEqual(result.artists.map(a => a.id), [A1, A2, A3]);
  assert.strictEqual(result.activeArtistId, A1);
});

test('workspace: archived account excluded even when linked to an organization', () => {
  freshDb();
  const db = getDb();
  const ORG = 'org-0000-0000-0000-000000000020';
  seedOrganization(db, ORG, 'Org With Archived', 'org-archived');
  const LIVE = 'aaaaaaaa-0000-0000-0000-000000000001';
  const ARCHIVED = 'aaaaaaaa-0000-0000-0000-000000000002';
  seedAccount(db, LIVE, 'Live Artist', { organizationId: ORG });
  seedAccount(db, ARCHIVED, 'Archived Artist', { organizationId: ORG, archivedAt: NOW });

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists.length, 1);
  assert.strictEqual(result.artists[0].id, LIVE);
  assert.strictEqual(result.activeArtistId, LIVE);
});

test('workspace: equal-reach accounts tie-break alphabetically by name', () => {
  freshDb();
  const db = getDb();
  const ORG = 'org-0000-0000-0000-000000000030';
  seedOrganization(db, ORG, 'Tie Org', 'tie-org');
  const ZED = 'aaaaaaaa-0000-0000-0000-00000000000z'.replace(/z/g, '9');
  const ABE = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, ZED, 'Zed Artist', { organizationId: ORG });
  seedAccount(db, ABE, 'Abe Artist', { organizationId: ORG });
  seedPlatform(db, ZED, 'instagram', 'instagram');
  seedPlatform(db, ABE, 'instagram', 'instagram');
  seedSnapshot(db, ZED, 'instagram', 'instagram', '2026-04-10', 1000, NOW);
  seedSnapshot(db, ABE, 'instagram', 'instagram', '2026-04-10', 1000, NOW);

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists[0].name, 'Abe Artist');
  assert.strictEqual(result.artists[1].name, 'Zed Artist');
  assert.strictEqual(result.activeArtistId, ABE);
});

// 2026-09-25 optimize-16 w0-3: nothing is aggregated any more (decision 10); the large
// readings pass through per account, exactly.
test('workspace: oversized follower counts pass through per account, never summed', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Mega Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  // Two very large but exactly-representable follower counts.
  const big = 2_000_000_000;
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', big, NOW);
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-04-10', big, NOW);

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists[0].totalReach, undefined);
  assert.deepEqual(result.artists[0].audience.map(a => a.value), [big, big]);
});

test('workspace: lastScrapedAt is max scraped_at; postCount excludes deleted posts', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Mixed Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-09', 100, '2026-04-09T10:00:00.000Z');
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-04-10', 200, '2026-04-10T12:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-02T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p3', '2026-04-03T00:00:00.000Z', { deletedAt: NOW });

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  const artist = result.artists[0];
  assert.strictEqual(artist.lastScrapedAt, '2026-04-10T12:00:00.000Z');
  assert.strictEqual(artist.postCount, 2);
  assert.deepEqual(artist.enabledPlatforms.slice().sort(), ['instagram', 'tiktok']);
  assert.strictEqual(artist.platformCount, 2);
});

// ===========================================================================
// (3) Settings injection path — fake settings object + fallback (no settings).
// ===========================================================================

test('workspace: injected settings object passes straight through to output', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, 'aaaaaaaa-0000-0000-0000-000000000001', 'Artist');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const fakeSettings = { user: { name: 'Jane Doe', role: 'Org Admin' }, orgMode: true, aiEnabled: true };
  const result = loadWorkspace({ settings: fakeSettings });
  assert.strictEqual(result.user.name, 'Jane Doe');
  assert.strictEqual(result.user.role, 'Org Admin');
  assert.strictEqual(result.orgMode, true);
  assert.strictEqual(result.aiEnabled, true);
});

test('workspace: injected settings flow through the empty-DB branch too', () => {
  freshDb();
  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const fakeSettings = { user: { name: 'Empty State User', role: 'Viewer' }, orgMode: true, aiEnabled: false };
  const result = loadWorkspace({ settings: fakeSettings });
  assert.deepEqual(result.artists, []);
  assert.strictEqual(result.activeArtistId, null);
  assert.strictEqual(result.user.name, 'Empty State User');
  assert.strictEqual(result.user.role, 'Viewer');
  assert.strictEqual(result.orgMode, true);
  assert.strictEqual(result.aiEnabled, false);
});

test('workspace: no settings arg falls back to a safe ctx without throwing', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, 'aaaaaaaa-0000-0000-0000-000000000001', 'Artist');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  // No settings injected — exercises the _settingsCtx fallback path that reads
  // (or defaults) the settings store. Must produce a valid shape, never throw.
  const result = loadWorkspace();
  assert.ok(result.user && typeof result.user.name === 'string');
  assert.ok(typeof result.user.role === 'string');
  assert.strictEqual(typeof result.orgMode, 'boolean');
  assert.strictEqual(typeof result.aiEnabled, 'boolean');
  assert.strictEqual(result.artists.length, 1);
  assert.strictEqual(result.activeArtistId, 'aaaaaaaa-0000-0000-0000-000000000001');
});

test('workspace: called with no argument object at all does not throw', () => {
  freshDb();
  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  // Default destructuring guard: loadWorkspace() with undefined arg.
  const result = loadWorkspace(undefined);
  assert.deepEqual(result.artists, []);
  assert.strictEqual(result.activeArtistId, null);
  assert.ok(typeof result.generatedAt === 'string');
});

// ===========================================================================
// Simulated scraper-failure shapes — malformed/partial snapshot rows.
// ===========================================================================

// 2026-09-25 optimize-16 w0-3: a row with no metric is a missing reading — it is left
// out of `audience`, never counted as 0.
test('workspace: snapshot rows with null follower metrics are missing readings (partial scrape)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Partial Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Snapshot exists but every reach metric is NULL (e.g. scraper returned a row
  // with no follower/listener figures). totalReach must coerce to 0, not NaN.
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, payload_json)
    VALUES (?, 'instagram', 'instagram', '2026-04-10', '2026-04-10T09:00:00.000Z', '{}')
  `).run(A1);

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  const artist = result.artists[0];
  assert.deepEqual(artist.audience, []);
  assert.strictEqual(artist.hasAudienceData, false);
  // A scraped_at is still recorded even though the reach metrics were empty.
  assert.strictEqual(artist.lastScrapedAt, '2026-04-10T09:00:00.000Z');
});

test('workspace: disabled platform rows are not counted in enabledPlatforms', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Toggle Artist');
  seedPlatform(db, A1, 'instagram', 'instagram', 1);
  seedPlatform(db, A1, 'tiktok', 'tiktok', 0); // disabled

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: SETTINGS });
  const artist = result.artists[0];
  assert.deepEqual(artist.enabledPlatforms, ['instagram']);
  assert.strictEqual(artist.platformCount, 1);
});
