'use strict';

// compare-persona.test.js — I2 post-ship: persona scope tests for Compare.
//
// I2 (COMPARE-CHANGES-postship.md): _fetchCandidates now resolves
// opts.personaId via resolvePersonaPlatformKeys and appends AND p.platform_key
// IN (...) when a real persona is active. null / absent / unknown personaId →
// artist total (byte-for-byte today). An empty persona (0 platforms) →
// AND 1 = 0 (honest scoped empty, never the artist total).
//
// Covers:
//   - opts.personaId=null (or absent) → loadCompare returns the full artist total
//     (same result as before I2); ledger.totalSocial is unchanged.
//   - personaId with a subset persona (owns platform_keys tiktok_2, instagram_2)
//     → only those rows returned; ledger.totalSocial = scoped count only;
//     the partition invariant still holds over the scoped universe.
//   - unknown personaId → resolvePersonaPlatformKeys returns null → artist total
//     (fall-back per the _persona-scope.js contract).
//   - empty persona (0 platforms) → AND 1 = 0 → honest empty (0 rows, 0 posts,
//     partition trivially holds: 0+0+0+0 === 0).
//   - IPC sanitizer: valid personaId string passes through;
//     non-string (number, null) is dropped.
//
// Uses node:sqlite DatabaseSync (in-memory) with a minimal schema — just the
// tables _fetchCandidates and resolvePersonaPlatformKeys touch:
//   accounts, account_platforms, personas, posts, post_metric_points.
// No migration is needed; the schema is built inline before each test group.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// ── electron stubs ────────────────────────────────────────────────────────────
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}
try {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'),
    filename: require.resolve('electron'),
    loaded: true,
    exports: { app: { getPath: () => require('os').tmpdir() } },
  };
} catch (_) {}

const { loadCompare, _buildLedger, _buildSamePostGroups } = require('../electron/v2/read-models/compare-read-model');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('../electron/v2/read-models/_persona-scope');

// ── Minimal in-memory DB factory ──────────────────────────────────────────────
//
// Creates only the tables _fetchCandidates + resolvePersonaPlatformKeys touch.
// No migration infra — schema built inline per the node:sqlite test idiom.
//
// Artist "artist-1" has three personas:
//   - "primary"  (id='p0') — 0 platforms (the "empty persona" case)
//   - "max"      (id='p1') — tiktok, instagram, youtube, facebook (4 platforms)
//   - "mrpiano"  (id='p2') — tiktok_2, instagram_2                (2 platforms)
//
// Posts (platform_key):
//   tiktok (p1), instagram (p1), youtube (p1), facebook (p1) — 4 posts
//   tiktok_2 (p2), instagram_2 (p2)                          — 2 posts
//   TOTAL = 6 posts for artist-1
//
// A separate artist "artist-2" has 1 post (tiktok) — must never appear in
// artist-1 queries.
function buildDb() {
  const db = new DatabaseSync(':memory:');

  db.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      archived_at TEXT, created_at TEXT NOT NULL DEFAULT '2026-01-01', updated_at TEXT NOT NULL DEFAULT '2026-01-01'
    );

    CREATE TABLE account_platforms (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL,
      base_platform TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      label TEXT, username TEXT, page_id TEXT, external_id TEXT, profile_url TEXT,
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT '2026-01-01', updated_at TEXT NOT NULL DEFAULT '2026-01-01',
      persona_id TEXT,
      UNIQUE (account_id, platform_key)
    );

    CREATE TABLE personas (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0, payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT '2026-01-01', updated_at TEXT NOT NULL DEFAULT '2026-01-01'
    );

    CREATE TABLE posts (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL,
      platform_key TEXT NOT NULL, base_platform TEXT NOT NULL,
      post_type TEXT, caption TEXT, title TEXT, description TEXT,
      published_at TEXT, url TEXT, deleted_at TEXT
    );

    CREATE TABLE post_metric_points (
      id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL,
      account_id TEXT,
      captured_at TEXT NOT NULL,
      likes INTEGER, comments INTEGER, views INTEGER, shares INTEGER, saves INTEGER
    );
  `);

  // Accounts.
  db.prepare("INSERT INTO accounts VALUES ('artist-1','Elias Thorne III',NULL,'2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO accounts VALUES ('artist-2','Other Artist',NULL,'2026-01-01','2026-01-01')").run();

  // Personas for artist-1.
  db.prepare("INSERT INTO personas VALUES ('p0','artist-1','Primary',1,'{}','2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO personas VALUES ('p1','artist-1','Elias Thorne',0,'{}','2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO personas VALUES ('p2','artist-1','MrSynthman',0,'{}','2026-01-01','2026-01-01')").run();

  // account_platforms for artist-1: p1 platforms.
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at) VALUES ('artist-1','tiktok',   'tiktok',    1,'p1','2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at) VALUES ('artist-1','instagram', 'instagram', 1,'p1','2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at) VALUES ('artist-1','youtube',   'youtube',   1,'p1','2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at) VALUES ('artist-1','facebook',  'facebook',  1,'p1','2026-01-01','2026-01-01')").run();
  // p2 platforms.
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at) VALUES ('artist-1','tiktok_2',    'tiktok',    1,'p2','2026-01-01','2026-01-01')").run();
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at) VALUES ('artist-1','instagram_2',  'instagram', 1,'p2','2026-01-01','2026-01-01')").run();

  // Posts for artist-1 (6 posts, one per platform_key). Long captions so they
  // are not shortEmpty. The caption is the same for tiktok+tiktok_2 (core-match
  // group) to test that scoping changes postsInEvents.
  const sharedCap = 'jazzy zelda original live session all platforms together';
  const ins = db.prepare(
    "INSERT INTO posts (account_id, platform_key, base_platform, post_type, caption, published_at) VALUES (?,?,?,?,?,?)"
  );
  ins.run('artist-1', 'tiktok',      'tiktok',    null,   sharedCap, '2026-06-22T10:00:00Z');
  ins.run('artist-1', 'instagram',   'instagram', 'reel', sharedCap, '2026-06-22T11:00:00Z');
  ins.run('artist-1', 'youtube',     'youtube',   null,   'jazzy zelda original live session', '2026-06-22T12:00:00Z');
  ins.run('artist-1', 'facebook',    'facebook',  null,   'jazzy zelda live session unique facebook', '2026-06-22T13:00:00Z');
  ins.run('artist-1', 'tiktok_2',    'tiktok',    null,   sharedCap, '2026-06-22T10:00:00Z');  // same caption → same core as tiktok
  ins.run('artist-1', 'instagram_2', 'instagram', 'reel', 'unique content on instagram2 persona mrsynthman', '2026-06-22T14:00:00Z');

  // Post for artist-2 (must never appear in artist-1 queries).
  ins.run('artist-2', 'tiktok', 'tiktok', null, 'other artist unique tiktok post here', '2026-06-22T10:00:00Z');

  // Metric points for artist-1 posts (rows 1-6 inclusive, from AUTOINCREMENT).
  const mp = db.prepare(
    "INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, shares, saves) VALUES (?1,(SELECT account_id FROM posts WHERE id = ?1),?2,?3,?4,?5,?6,?7)"
  );
  mp.run(1, '2026-06-23T00:00:00Z', 500, 50, 10000, 100, 200);  // tiktok
  mp.run(2, '2026-06-23T00:00:00Z', 300, 30, 2000,  0,   50);   // instagram (reel)
  mp.run(3, '2026-06-23T00:00:00Z', 100, 10, 800,   0,   0);    // youtube
  mp.run(4, '2026-06-23T00:00:00Z', 80,  8,  0,     20,  0);    // facebook
  mp.run(5, '2026-06-23T00:00:00Z', 400, 40, 8000,  90,  180);  // tiktok_2
  mp.run(6, '2026-06-23T00:00:00Z', 200, 20, 1500,  0,   30);   // instagram_2

  return db;
}

// ══════════════════════════════════════════════════════════════════════════════
// §1 — resolvePersonaPlatformKeys + personaPlatformClause unit tests
// ══════════════════════════════════════════════════════════════════════════════

test('resolvePersonaPlatformKeys: null personaId → returns null (artist total)', () => {
  const db = buildDb();
  const result = resolvePersonaPlatformKeys(db, 'artist-1', null);
  assert.equal(result, null,
    'null personaId → null → no WHERE clause added → artist total (I2 spec)');
});

test('resolvePersonaPlatformKeys: unknown personaId → returns null (fall back to artist total)', () => {
  const db = buildDb();
  const result = resolvePersonaPlatformKeys(db, 'artist-1', 'does-not-exist');
  assert.equal(result, null,
    'unknown personaId → null → fall back to artist total (I2 spec: unknown persona = artist total)');
});

test('resolvePersonaPlatformKeys: empty persona (0 platforms) → returns [] (empty array)', () => {
  const db = buildDb();
  // p0 has no account_platforms rows assigned to it.
  const result = resolvePersonaPlatformKeys(db, 'artist-1', 'p0');
  assert.deepEqual(result, [],
    'empty persona (0 platforms) → empty array → AND 1 = 0 clause (honest scoped empty)');
});

test('resolvePersonaPlatformKeys: p1 persona → returns its 4 platform_keys', () => {
  const db = buildDb();
  const result = resolvePersonaPlatformKeys(db, 'artist-1', 'p1');
  assert.ok(Array.isArray(result) && result.length === 4,
    'p1 has 4 platform_keys: tiktok, instagram, youtube, facebook');
  const sorted = [...result].sort();
  assert.deepEqual(sorted, ['facebook', 'instagram', 'tiktok', 'youtube'],
    'p1 platform_keys must be exactly the 4 assigned platforms');
});

test('resolvePersonaPlatformKeys: p2 persona (MrSynthman) → returns tiktok_2, instagram_2', () => {
  const db = buildDb();
  const result = resolvePersonaPlatformKeys(db, 'artist-1', 'p2');
  assert.ok(Array.isArray(result) && result.length === 2,
    'p2 has 2 platform_keys: tiktok_2, instagram_2');
  const sorted = [...result].sort();
  assert.deepEqual(sorted, ['instagram_2', 'tiktok_2'],
    'p2 must return exactly tiktok_2 and instagram_2');
});

test('resolvePersonaPlatformKeys: persona from a DIFFERENT artist → null (cross-account isolation)', () => {
  const db = buildDb();
  // p1 is an artist-1 persona; querying it for artist-2 must return null.
  const result = resolvePersonaPlatformKeys(db, 'artist-2', 'p1');
  assert.equal(result, null,
    'a persona from a different artist → null (no cross-account data leak)');
});

test('personaPlatformClause: null → empty sql + empty params (artist total, byte-for-byte)', () => {
  const clause = personaPlatformClause(null, 'p');
  assert.equal(clause.sql, '', 'null → empty sql');
  assert.deepEqual(clause.params, [], 'null → empty params');
});

test('personaPlatformClause: empty array → AND 1 = 0 (honest empty persona)', () => {
  const clause = personaPlatformClause([], 'p');
  assert.equal(clause.sql.trim(), 'AND 1 = 0', 'empty array → AND 1 = 0');
  assert.deepEqual(clause.params, []);
});

test('personaPlatformClause: [tiktok_2, instagram_2] → correct IN clause', () => {
  const clause = personaPlatformClause(['tiktok_2', 'instagram_2'], 'p');
  assert.ok(clause.sql.includes('p.platform_key IN'), 'IN clause on the alias');
  assert.ok(clause.sql.includes('?'), 'has placeholders');
  assert.deepEqual(clause.params, ['tiktok_2', 'instagram_2'], 'params match the keys');
});

// ══════════════════════════════════════════════════════════════════════════════
// §2 — loadCompare with opts.personaId=null → artist total unchanged (I2)
// ══════════════════════════════════════════════════════════════════════════════

test('loadCompare: personaId=null → all 6 artist-1 posts; artist-2 excluded', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: null });
  assert.ok(vm.ok, 'loadCompare must succeed');
  assert.equal(vm.ledger.totalSocial, 6,
    'personaId=null → artist total: all 6 posts for artist-1 (never artist-2)');
});

test('loadCompare: personaId absent (not set) → same as null (artist total)', () => {
  const db = buildDb();
  const vmNull   = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: null });
  const vmAbsent = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement' });
  assert.equal(vmAbsent.ledger.totalSocial, vmNull.ledger.totalSocial,
    'absent personaId and personaId=null must yield identical totalSocial');
  assert.equal(vmAbsent.ledger.totalSocial, 6, 'artist total = 6');
});

test('loadCompare: partition law holds over the full artist-total universe (I2 non-regression)', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: null });
  const L = vm.ledger;
  const partition = L.postsInEvents + L.noCrossMatch + L.shortEmptyCount + L.catalogExcludedCount;
  assert.equal(partition, L.totalSocial,
    `I2 non-regression: partition law holds on artist total (${partition} == ${L.totalSocial})`);
});

// ══════════════════════════════════════════════════════════════════════════════
// §3 — personaId with a real subset persona (p2 = MrSynthman, tiktok_2 + instagram_2)
// ══════════════════════════════════════════════════════════════════════════════

test('loadCompare: personaId=p2 (MrSynthman) → only 2 rows (tiktok_2 + instagram_2)', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p2' });
  assert.ok(vm.ok, 'loadCompare must succeed');
  assert.equal(vm.ledger.totalSocial, 2,
    'personaId=p2 (MrSynthman) must scope to exactly 2 posts (tiktok_2 + instagram_2)');
});

test('loadCompare: p2 persona → ledger.totalSocial is the SCOPED count (not the artist total of 6)', () => {
  const db = buildDb();
  const vmAll = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: null });
  const vmP2  = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p2' });
  assert.equal(vmAll.ledger.totalSocial, 6, 'artist total = 6');
  assert.equal(vmP2.ledger.totalSocial,  2, 'p2 scoped total = 2');
  assert.ok(vmP2.ledger.totalSocial < vmAll.ledger.totalSocial,
    'persona-scoped totalSocial must be less than the artist total');
});

test('loadCompare: p2 persona → partition law holds over the SCOPED universe', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p2' });
  const L = vm.ledger;
  const partition = L.postsInEvents + L.noCrossMatch + L.shortEmptyCount + L.catalogExcludedCount;
  assert.equal(partition, L.totalSocial,
    `I2: partition law holds over the p2-scoped universe (${partition} == ${L.totalSocial})`);
});

test('loadCompare: p2 persona — tiktok_2 and instagram_2 have different captions so no cross-post event', () => {
  // tiktok_2 has the shared caption; instagram_2 has a unique caption.
  // With only 2 posts, one on each base (tiktok_2 → base tiktok, instagram_2 → base instagram),
  // a cross-post event could form IF the cores match. But:
  //   - tiktok_2 caption: "jazzy zelda original live session all platforms together"
  //   - instagram_2 caption: "unique content on instagram2 persona mrsynthman"
  // Different cores → no group. Both go to noCrossMatch.
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p2' });
  const L = vm.ledger;
  assert.equal(vm.groups.length, 0, 'no cross-post event: different captions on tiktok_2 and instagram_2');
  assert.equal(L.postsInEvents, 0, 'no posts in events');
  assert.equal(L.noCrossMatch, 2, 'both posts go to noCrossMatch (long captions, no cross-platform core match)');
  assert.equal(L.totalSocial, 2, 'scoped total = 2');
  const partition = L.postsInEvents + L.noCrossMatch + L.shortEmptyCount + L.catalogExcludedCount;
  assert.equal(partition, L.totalSocial, 'partition holds');
});

test('loadCompare: p1 persona (Elias Thorne, 4 platforms) → exactly 4 posts', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p1' });
  assert.ok(vm.ok, 'loadCompare must succeed');
  assert.equal(vm.ledger.totalSocial, 4,
    'personaId=p1 (Elias Thorne) → 4 posts (tiktok, instagram, youtube, facebook)');
  const partition = vm.ledger.postsInEvents + vm.ledger.noCrossMatch + vm.ledger.shortEmptyCount + vm.ledger.catalogExcludedCount;
  assert.equal(partition, vm.ledger.totalSocial, 'partition law holds for p1 scope');
});

// ══════════════════════════════════════════════════════════════════════════════
// §4 — Unknown personaId → falls back to artist total
// ══════════════════════════════════════════════════════════════════════════════

test('loadCompare: unknown personaId → falls back to artist total (6 posts)', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'no-such-persona' });
  assert.ok(vm.ok, 'must succeed');
  assert.equal(vm.ledger.totalSocial, 6,
    'unknown personaId → resolvePersonaPlatformKeys returns null → fall back to artist total (6)');
});

// ══════════════════════════════════════════════════════════════════════════════
// §5 — Empty persona (0 platforms) → honest empty (AND 1 = 0)
// ══════════════════════════════════════════════════════════════════════════════

test('loadCompare: empty persona (p0, 0 platforms) → honest empty (totalSocial = 0)', () => {
  const db = buildDb();
  const vm = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p0' });
  assert.ok(vm.ok, 'loadCompare must succeed even for an empty persona');
  assert.equal(vm.ledger.totalSocial, 0,
    'empty persona (0 platforms) → AND 1 = 0 → 0 posts returned (honest empty, never artist total)');
  const partition = vm.ledger.postsInEvents + vm.ledger.noCrossMatch + vm.ledger.shortEmptyCount + vm.ledger.catalogExcludedCount;
  assert.equal(partition, 0, 'partition trivially holds over an empty universe');
});

test('loadCompare: empty persona produces 0 posts (not the artist total — honest scoped empty)', () => {
  const db = buildDb();
  const vmEmpty = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: 'p0' });
  const vmAll   = loadCompare(db, 'artist-1', { split: 'same-post', metric: 'total_engagement', personaId: null });
  assert.equal(vmEmpty.ledger.totalSocial, 0, 'empty persona → 0');
  assert.equal(vmAll.ledger.totalSocial, 6, 'null persona → 6 (artist total)');
  assert.notEqual(vmEmpty.ledger.totalSocial, vmAll.ledger.totalSocial,
    'empty persona MUST differ from artist total (AND 1=0 is not the same as no clause)');
});

// ══════════════════════════════════════════════════════════════════════════════
// §6 — IPC sanitizer behavior (per COMPARE-CHANGES-postship.md I2)
// ══════════════════════════════════════════════════════════════════════════════

// The IPC handler sanitizer logic (tested inline here, matching
// electron/ipc-handlers.js compare:load):
//   if (typeof opts.personaId === 'string' && opts.personaId.trim())
//     clean.personaId = opts.personaId.trim();
//
// This means:
//   - A valid string persona ID passes through (trimmed).
//   - A number, null, boolean, object, or empty-string → not set (dropped).

function sanitizePersonaId(opts) {
  // Mirrors the exact IPC sanitizer logic from ipc-handlers.js compare:load.
  const clean = {};
  if (opts && typeof opts === 'object') {
    if (typeof opts.personaId === 'string' && opts.personaId.trim()) {
      clean.personaId = opts.personaId.trim();
    }
  }
  return clean;
}

test('IPC sanitizer: valid personaId string passes through (trimmed)', () => {
  const clean = sanitizePersonaId({ personaId: '  p1  ' });
  assert.equal(clean.personaId, 'p1', 'valid string personaId is trimmed and kept');
});

test('IPC sanitizer: personaId=null is dropped (not set in clean)', () => {
  const clean = sanitizePersonaId({ personaId: null });
  assert.ok(!('personaId' in clean),
    'null personaId must NOT be set in clean (null is not a string)');
});

test('IPC sanitizer: personaId=number is dropped', () => {
  const clean = sanitizePersonaId({ personaId: 42 });
  assert.ok(!('personaId' in clean),
    'numeric personaId must be dropped by the sanitizer (typeof 42 !== "string")');
});

test('IPC sanitizer: personaId=empty string is dropped (empty trim check)', () => {
  const clean = sanitizePersonaId({ personaId: '   ' });
  assert.ok(!('personaId' in clean),
    'whitespace-only personaId is dropped (trim() is empty → fails the .trim() check)');
});

test('IPC sanitizer: personaId=boolean is dropped', () => {
  const clean = sanitizePersonaId({ personaId: true });
  assert.ok(!('personaId' in clean), 'boolean personaId must be dropped');
});

test('IPC sanitizer: personaId=object is dropped', () => {
  const clean = sanitizePersonaId({ personaId: { id: 'p1' } });
  assert.ok(!('personaId' in clean), 'object personaId must be dropped');
});

test('IPC sanitizer: opts=null → no error, nothing in clean', () => {
  const clean = sanitizePersonaId(null);
  assert.deepEqual(clean, {}, 'null opts → empty clean object (no error)');
});

// ══════════════════════════════════════════════════════════════════════════════
// §7 — _buildSamePostGroups + _buildLedger: persona scope is transparent
//       (the build* helpers work on pre-fetched rows; no persona awareness needed)
// ══════════════════════════════════════════════════════════════════════════════

test('_buildSamePostGroups / _buildLedger: partition holds on a persona-scoped row subset', () => {
  // Simulate what _fetchCandidates returns when persona p2 is active:
  // 2 rows: tiktok_2 + instagram_2. Different captions → no group.
  const rows = [
    {
      id: 5, platform_key: 'tiktok_2', base_platform: 'tiktok', post_type: null,
      caption: 'jazzy zelda original live session all platforms together',
      title: null, description: null, published_at: '2026-06-22T10:00:00Z',
      url: null, handle: null, platform_label: null, profile_url: null,
      likes: 400, comments: 40, views: 8000, shares: 90, saves: 180, has_metric_point: 1,
    },
    {
      id: 6, platform_key: 'instagram_2', base_platform: 'instagram', post_type: 'reel',
      caption: 'unique content on instagram2 persona mrsynthman',
      title: null, description: null, published_at: '2026-06-22T14:00:00Z',
      url: null, handle: null, platform_label: null, profile_url: null,
      likes: 200, comments: 20, views: 1500, shares: 0, saves: 30, has_metric_point: 1,
    },
  ];

  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.totalSocial, 2, 'scoped row count = 2');
  assert.equal(groups.length, 0, 'different cores → no cross-post group');
  assert.equal(ledger.noCrossMatch, 2, 'both posts go to noCrossMatch');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'partition law holds on the scoped subset');
});

test('_buildLedger partition holds on an empty persona-scoped set (0 rows)', () => {
  const ledger = _buildLedger([], []);
  assert.equal(ledger.totalSocial, 0, 'empty universe → totalSocial = 0');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, 0, 'partition trivially holds over 0 rows');
});
