// Unit tests for electron/sheets-sync.js (Bug 6.6).
//
// 2026-09-25 optimize-16 w2pre (unit 2.12, decision 17): the mirror is rebuilt
// from the database as dated rows with no totals. The tests that pinned the
// retired builders were removed with them: buildSnapshotForArtist (the legacy
// JSON store, persona accounts summed into one Followers cell, missing posts
// metrics as 0), buildStreamsForArtist / buildStreamGroupsForArtist (per-release
// cumulative pivots ending in a cross-platform "total") and
// buildListenersForArtist (the Listeners tab's "Total"). The rules that
// replace them are pinned in tests/opt-w2-u212-sheets-mirror.test.js
// (hermetic) and tests/opt-w2-u212-sheets-clone.test.js (the owner's clone,
// against the app's read models). Kept here: the per-spreadsheet
// serialization of runSheetsSync and the posts-view builder.

const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');

// A tiny DB: one artist, one Instagram reading, no releases, no posts.
function tinyDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, archived_at TEXT);
    CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
      label TEXT, username TEXT, persona_id TEXT);
    CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT,
      followers INTEGER, monthly_listeners INTEGER, listeners INTEGER, followers_source TEXT);
    CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, canonical_key TEXT,
      release_type TEXT, release_date TEXT, payload_json TEXT DEFAULT '{}');
    CREATE TABLE release_metric_points (release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
      source TEXT, payload_json TEXT DEFAULT '{}');
    CREATE TABLE posts (account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT, caption TEXT,
      title TEXT, url TEXT, published_at TEXT, indexed_at TEXT, payload_json TEXT DEFAULT '{}', deleted_at TEXT);
    INSERT INTO accounts VALUES ('a', 'A', NULL);
    INSERT INTO daily_snapshots VALUES ('a', 'instagram', 'instagram', '2026-09-21', 100, NULL, NULL, 'exact');
  `);
  return db;
}

// Swap the writer for a stub for the duration of `fn`.
async function withWriterStub(writerStub, fn) {
  delete require.cache[require.resolve('../electron/sheets-sync')];
  const originalResolve = Module._resolveFilename;
  const writerPath = require.resolve('../electron/sheets-writer');
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === './sheets-writer' || request === '../electron/sheets-writer') return writerPath;
    return originalResolve.call(this, request, parent, ...rest);
  };
  const prior = require.cache[writerPath];
  require.cache[writerPath] = { id: writerPath, filename: writerPath, loaded: true, exports: writerStub };
  try {
    return await fn(require('../electron/sheets-sync'));
  } finally {
    Module._resolveFilename = originalResolve;
    if (prior) require.cache[writerPath] = prior; else delete require.cache[writerPath];
    delete require.cache[require.resolve('../electron/sheets-sync')];
  }
}

// Iteration 8 (deep audit, concurrency): two concurrent runSheetsSync calls
// for the SAME spreadsheet must serialize (Sync now + a post-scrape auto-sync
// must never interleave their writes). Different spreadsheets stay parallel.
test('runSheetsSync: concurrent calls on same spreadsheet serialize', async () => {
  let inFlight = 0;
  let overlapped = false;
  const busy = async () => {
    inFlight += 1;
    if (inFlight > 1) overlapped = true;
    await new Promise((r) => setTimeout(r, 20));
    inFlight -= 1;
  };
  const writerStub = {
    async syncMirror({ tabs }) { await busy(); return { ok: true, tabs: tabs.map((t) => ({ name: t.name, rows: t.rows.length })) }; },
    async syncArtistSnapshot() { await busy(); return { ok: true }; },
  };
  await withWriterStub(writerStub, async ({ runSheetsSync }) => {
    const db = tinyDb();
    const a = runSheetsSync({ accountId: 'a', serviceAccountJsonPath: '/x', spreadsheetId: 'SHEET_1', db, today: '2026-09-25' });
    const b = runSheetsSync({ accountId: 'a', serviceAccountJsonPath: '/x', spreadsheetId: 'SHEET_1', db, today: '2026-09-25' });
    await Promise.all([a, b]);
  });
  assert.equal(overlapped, false, 'syncs on the same spreadsheetId must not overlap');
});

test('runSheetsSync: different spreadsheets remain parallel', async () => {
  let inFlight = 0;
  let observedOverlap = false;
  const writerStub = {
    async syncMirror({ tabs }) {
      inFlight += 1;
      if (inFlight > 1) observedOverlap = true;
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      return { ok: true, tabs: tabs.map((t) => ({ name: t.name, rows: t.rows.length })) };
    },
    async syncArtistSnapshot() { return { ok: true }; },
  };
  await withWriterStub(writerStub, async ({ runSheetsSync }) => {
    const db = tinyDb();
    const a = runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'SHEET_A', db, today: '2026-09-25' });
    const b = runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'SHEET_B', db, today: '2026-09-25' });
    await Promise.all([a, b]);
  });
  assert.equal(observedOverlap, true, 'syncs on different spreadsheetIds should run in parallel');
});

// 2026-09-25 optimize-16 w2pre (unit 2.12 fix round): intentional change. The
// results array is ONE entry per artist again (Settings counts ok entries as
// artists); a failed shared-tab write rides on each artist's entry and makes
// it a failure, instead of a separate '(shared tabs)' entry.
test('runSheetsSync: one result per artist; a failed shared write fails each artist entry', async () => {
  const writerStub = {
    async syncMirror() { throw new Error('quota exceeded'); },
    async syncArtistSnapshot({ snapshot }) { return { ok: true, postTables: snapshot.postTables.length }; },
  };
  const results = await withWriterStub(writerStub, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'SHEET_F', db: tinyDb(), today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => [r.artist, r.ok]), [['A', false]]);
  assert.match(results[0].error, /^Shared tabs: not written \(quota exceeded\)$/);
  assert.equal(results[0].shared.ok, false);
});

test('runSheetsSync: the shared tabs it hands the writer carry no Total and dated rows', async () => {
  let seen = null;
  const writerStub = {
    async syncMirror({ tabs }) { seen = tabs; return { ok: true, tabs: tabs.map((t) => ({ name: t.name, rows: t.rows.length })) }; },
    async syncArtistSnapshot() { return { ok: true }; },
  };
  const results = await withWriterStub(writerStub, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'SHEET_T', db: tinyDb(), today: '2026-09-25' }));
  assert.deepEqual(seen.map((t) => t.name), ['Audience by week', 'Streams by week', 'Read me']);
  assert.ok(seen.every((t) => !t.header || !t.header.some((h) => /total/i.test(h))));
  const aud = seen[0];
  assert.deepEqual(aud.rows.map((r) => [r[aud.header.indexOf('Week ends')], r[aud.header.indexOf('Value')], r[aud.header.indexOf('As of')]]),
    [['2026-09-21', 100, '2026-09-21']]);
  assert.ok(results.every((r) => r.ok));
});

// --- buildPostTablesForArtist (per-account social-post tables, the · Posts mirror) ---
const { buildPostTablesForArtist } = require('../electron/sheets-sync');
const ELIAS_ID = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

test('buildPostTablesForArtist: one table per platform_key, social-only, persona-labeled, metrics from payload', () => {
  const tables = buildPostTablesForArtist(ELIAS_ID, {
    personaMap: {
      personas: ['Elias Thorne', 'MrSynthman'],
      byPlatform: { tiktok: 'Elias Thorne', instagram_2: 'MrSynthman', spotify: 'Elias Thorne' },
    },
    postRows: [
      { platform_key: 'tiktok', base_platform: 'tiktok', post_type: 'short', caption: 'a', url: 'u1', published_at: '2026-05-29', indexed_at: '2026-06-01', payload_json: JSON.stringify({ views: 1654, likes: 129, comments: 4, shares: 4, saves: 6, lastEnrichedAt: '2026-05-30T12:00:00Z' }) },
      // No lastEnrichedAt → 'Updated' is BLANK (indexed_at is NOT used; it bumps for posts merely in storage).
      { platform_key: 'instagram_2', base_platform: 'instagram', post_type: 'reel', caption: 'b', url: 'u2', published_at: '2026-06-02', indexed_at: '2026-06-02', payload_json: JSON.stringify({ views: 4569, likes: 324, comments: 18 }) },
      // Streaming "post" — must be EXCLUDED (belongs to discography).
      { platform_key: 'spotify', base_platform: 'spotify', post_type: 'track', caption: 'song', url: 'u3', published_at: '2026-01-01', indexed_at: '2026-01-01', payload_json: '{}' },
    ],
  });
  // spotify excluded → 2 tables.
  assert.equal(tables.length, 2);
  const tt = tables.find((t) => t.platformKey === 'tiktok');
  const ig = tables.find((t) => t.platformKey === 'instagram_2');
  assert.equal(tt.label, 'Elias Thorne · TikTok');
  assert.equal(ig.label, 'MrSynthman · Instagram (2)'); // compound suffix
  assert.equal(tt.posts[0].views, 1654);
  assert.equal(tt.posts[0].saves, 6); // exceeds workbook (saves captured)
  assert.equal(tt.posts[0].updated_at, '2026-05-30'); // from lastEnrichedAt (real scrape), NOT indexed_at
  assert.equal(ig.posts[0].updated_at, ''); // no lastEnrichedAt → blank (not the indexed_at 6/2)
  assert.equal(ig.posts[0].shares, null); // absent metric stays null, not fabricated 0
  // Persona order: Elias Thorne (index 0) before MrSynthman (index 1).
  assert.ok(tables.indexOf(tt) < tables.indexOf(ig));
});

test('buildPostTablesForArtist: posts sorted newest-first within a table', () => {
  const [t] = buildPostTablesForArtist('a', {
    personaMap: { personas: [], byPlatform: {} },
    postRows: [
      { platform_key: 'tiktok', base_platform: 'tiktok', published_at: '2026-05-01', payload_json: '{"views":10}' },
      { platform_key: 'tiktok', base_platform: 'tiktok', published_at: '2026-05-20', payload_json: '{"views":30}' },
      { platform_key: 'tiktok', base_platform: 'tiktok', published_at: '2026-05-10', payload_json: '{"views":20}' },
    ],
  });
  assert.deepEqual(t.posts.map((p) => p.posted_at), ['2026-05-20', '2026-05-10', '2026-05-01']);
});

test('buildPostTablesForArtist: no rows → [] (Posts tab left untouched)', () => {
  assert.deepEqual(buildPostTablesForArtist('a', { db: null }), []);
});

