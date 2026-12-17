'use strict';

// H5 Sheets Durability — RED→GREEN regression tests
//
// DEFECT 3: future-dated captured_at shifts ALL Streams week buckets.
//   A future-dated point became the week anchor and shifted every real row's
//   week bucket — producing duplicate/stale Streams rows.
//   FIX: the week grid is anchored on the newest capture that is NOT in the
//   future.
//   2026-09-25 optimize-16 w2pre (unit 2.12, decision 17): the per-release
//   Streams pivot (buildStreamsForArtist) was retired; "Streams by week"
//   (buildStreamsRows) keeps the same guarantee. Intentional change: a
//   future-dated reading is now LEFT OUT and named in the mirror's warnings
//   (it used to appear as its own future week row, which published a
//   wrong-clock figure as a week that has not happened).
//
// DEFECT 4: Streams-tab clear+update is not atomic.
//   The streams view did values.clear then values.update with no restore. If
//   update threw after clear succeeded, the tab was left BLANK. FIX: Stage 3's
//   _atomicReplaceValues pattern (single padded update, no separate clear).
//   2026-09-25 optimize-16 w2pre: the per-artist "· Streams" view was retired;
//   the same guarantee is pinned on the shared mirror tabs written by
//   syncMirror ("Audience by week", "Streams by week", "Read me").

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// ─────────────────────────────────────────────────────────────────────────────
// DEFECT 3 — anchor clamp
// ─────────────────────────────────────────────────────────────────────────────

const TODAY_STR = '2026-06-08';
const FUTURE_STR = '2099-01-01';
const WEEK_MID  = '2026-05-20'; // mid-week, same real week as WEEK_END
const WEEK_END  = '2026-05-25'; // end of same real week
const WEEK_PREV = '2026-05-18'; // prior distinct week

const { buildStreamsRows, buildSheetsMirror, STREAMS_HEADER } = require('../electron/sheets-sync');
const C = Object.fromEntries(STREAMS_HEADER.map((h, i) => [h, i]));

function streamsDb(points) {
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
    INSERT INTO accounts VALUES ('a1', 'Elias Thorne', NULL);
    INSERT INTO releases VALUES ('gl', 'a1', 'Amber Signal', 'title:amber signal', 'single', '2025-09-19', '{}');
  `);
  const ins = db.prepare("INSERT INTO release_metric_points VALUES ('gl', ?, ?, ?, 'scrape', '{}')");
  for (const p of points) ins.run(p.platform, `${p.day}T12:00:00Z`, p.streams);
  return db;
}
const ACCOUNT = { id: 'a1', name: 'Elias Thorne' };
const weekEnds = (rows) => Array.from(new Set(rows.map((r) => r[C['Week ends']])));

test('DEFECT 3 — a future-dated capture never moves the week grid (same-week rows stay one week)', () => {
  const past = [
    { platform: 'spotify', day: WEEK_PREV, streams: 20181 },
    { platform: 'spotify', day: WEEK_MID, streams: 20200 },
    { platform: 'spotify', day: WEEK_END, streams: 20243 },
  ];
  const control = buildStreamsRows(streamsDb(past), ACCOUNT, { today: TODAY_STR });
  const withFuture = buildStreamsRows(streamsDb([...past, { platform: 'spotify', day: FUTURE_STR, streams: 99999 }]), ACCOUNT, { today: TODAY_STR });
  assert.deepEqual(withFuture.rows, control.rows, 'identical rows with or without the future capture');
  assert.equal(withFuture.endDay, WEEK_END, 'the grid ends on the newest REAL capture');
  // WEEK_MID and WEEK_END share one week; WEEK_PREV (7 days before WEEK_END) is the week before.
  assert.deepEqual(weekEnds(withFuture.rows), [WEEK_END, WEEK_PREV]);
  const newest = withFuture.rows.find((r) => r[C['Week ends']] === WEEK_END);
  assert.equal(newest[C['Streams gained']], 20243 - 20181);
});

test('DEFECT 3 — a future-dated capture is left out and NAMED, never published as a week (2026-09-25 optimize-16 w2pre)', () => {
  const db = streamsDb([
    { platform: 'spotify', day: WEEK_END, streams: 20243 },
    { platform: 'spotify', day: FUTURE_STR, streams: 99999 },
  ]);
  const out = buildStreamsRows(db, ACCOUNT, { today: TODAY_STR });
  assert.equal(out.futureIgnored, 1);
  assert.ok(!out.rows.some((r) => r[C['Week ends']] > TODAY_STR));
  assert.ok(!out.rows.some((r) => r[C['Lifetime streams on this service']] === 99999));
  const m = buildSheetsMirror(db, { today: TODAY_STR });
  assert.ok(m.warnings.some((w) => /1 stream reading dated after Jun 8, 2026 left out/.test(w)));
});

test('DEFECT 3 — all-past data: two capture weeks, one row per service per week', () => {
  const out = buildStreamsRows(streamsDb([
    { platform: 'spotify', day: WEEK_PREV, streams: 20181 },
    { platform: 'spotify', day: WEEK_END, streams: 20243 },
    { platform: 'applemusic', day: WEEK_END, streams: 2002 },
  ]), ACCOUNT, { today: TODAY_STR });
  const wk = out.rows.filter((r) => r[C['Week ends']] === WEEK_END);
  assert.deepEqual(wk.map((r) => r[C['Service key']]).sort(), ['applemusic', 'spotify']);
  assert.equal(wk.find((r) => r[C['Service key']] === 'spotify')[C['Lifetime streams on this service']], 20243);
  const apple = wk.find((r) => r[C['Service key']] === 'applemusic');
  assert.equal(apple[C['Lifetime streams on this service']], 2002);
  assert.equal(apple[C['Streams gained']], '', 'a first reading is a baseline, not a gain');
  assert.match(apple[C.Note], /first read this week/);
});

test('DEFECT 3 — only-future captures: no rows at all, and the reading is named (2026-09-25 optimize-16 w2pre)', () => {
  const out = buildStreamsRows(streamsDb([{ platform: 'spotify', day: FUTURE_STR, streams: 5000 }]), ACCOUNT, { today: TODAY_STR });
  assert.deepEqual(out.rows, []);
  assert.equal(out.futureIgnored, 1);
});

// ─────────────────────────────────────────────────────────────────────────────
// DEFECT 4 — shared mirror tabs write atomically (2026-09-25 optimize-16 w2pre)
// ─────────────────────────────────────────────────────────────────────────────

const MIRROR_TABS = ['Audience by week', 'Streams by week', 'Read me'];

function makeMirrorFake({ failTab = null, existing = {} } = {}) {
  const calls = { get: [], update: [], clear: [], batchUpdate: [], append: [] };
  const tabValues = {};
  for (const [k, v] of Object.entries(existing)) tabValues[k] = v.slice();
  const titles = [...MIRROR_TABS, 'Run Log'];
  return {
    calls,
    tabValues,
    spreadsheets: {
      get: async (a) => {
        calls.get.push(a);
        return { data: { properties: { title: 'Test Spreadsheet' }, sheets: titles.map((title, i) => ({ properties: { sheetId: i, title }, bandedRanges: [] })) } };
      },
      values: {
        get: async (a) => {
          calls.get.push(a);
          const tabKey = (a.range || '').split('!')[0];
          return { data: { values: tabValues[tabKey] || [] } };
        },
        update: async (a) => {
          calls.update.push(a);
          const tabKey = (a.range || '').split('!')[0];
          if (failTab && tabKey === failTab) throw new Error('simulated token expiry');
          if (a.requestBody && a.requestBody.values) tabValues[tabKey] = a.requestBody.values;
          return { data: {} };
        },
        append: async (a) => {
          calls.append.push(a);
          const tabKey = (a.range || '').split('!')[0];
          tabValues[tabKey] = (tabValues[tabKey] || []).concat(a.requestBody.values);
          return { data: {} };
        },
        clear: async (a) => {
          calls.clear.push(a);
          tabValues[(a.range || '').split('!')[0]] = [];
          return { data: {} };
        },
      },
      batchUpdate: async (a) => { calls.batchUpdate.push(a); return { data: {} }; },
    },
  };
}

function mirrorTabs() {
  const db = streamsDb([
    { platform: 'spotify', day: WEEK_PREV, streams: 20181 },
    { platform: 'spotify', day: WEEK_END, streams: 20243 },
  ]);
  return buildSheetsMirror(db, { today: TODAY_STR, generatedAt: '2026-06-08T12:00:00Z' }).tabs;
}

test('DEFECT 4 — a failed write leaves the shared tab intact (no clear, no blank window)', async () => {
  const PRE = [['Week', 'Week ends'], ['old', '2026-05-18']];
  const fake = makeMirrorFake({ failTab: 'Streams by week', existing: { 'Streams by week': PRE } });
  await assert.rejects(withFakeWriter(fake, (writer) => writer.syncMirror({
    serviceAccountJsonPath: '/fake/sa.json', spreadsheetId: 'SPREADSHEET_1', tabs: mirrorTabs(),
  })), /simulated token expiry/);
  assert.deepEqual(fake.tabValues['Streams by week'], PRE, 'prior content survives a failed write');
  assert.equal(fake.calls.clear.length, 0, 'no values.clear, ever');
});

test('DEFECT 4 — happy path: one atomic RAW update per shared tab, then one Run Log line', async () => {
  const fake = makeMirrorFake();
  const res = await withFakeWriter(fake, (writer) => writer.syncMirror({
    serviceAccountJsonPath: '/fake/sa.json', spreadsheetId: 'SPREADSHEET_1', tabs: mirrorTabs(),
  }));
  assert.deepEqual(res.tabs.map((t) => t.name), MIRROR_TABS);
  for (const name of MIRROR_TABS) {
    const ups = fake.calls.update.filter((c) => (c.range || '').startsWith(`${name}!`));
    assert.equal(ups.length, 1, `exactly one values.update on ${name}`);
    assert.equal(ups[0].valueInputOption, 'RAW', 'RAW: no cell is ever evaluated');
  }
  const streams = fake.tabValues['Streams by week'];
  assert.equal(streams[0][0], 'Week');
  assert.ok(streams.flat().includes('Spotify'));
  assert.equal(fake.calls.clear.length, 0);
  assert.equal(fake.calls.append.filter((c) => c.range.startsWith('Run Log!')).length, 1);
});

test('DEFECT 4 — a shorter new grid is padded to the prior extent (stale rows overwritten)', async () => {
  const PRE = Array.from({ length: 9 }, (_, i) => [`old ${i}`, 'x', 'y']);
  const fake = makeMirrorFake({ existing: { 'Streams by week': PRE } });
  await withFakeWriter(fake, (writer) => writer.syncMirror({
    serviceAccountJsonPath: '/fake/sa.json', spreadsheetId: 'SPREADSHEET_1', tabs: mirrorTabs(),
  }));
  const sent = fake.calls.update.find((c) => c.range.startsWith('Streams by week!')).requestBody.values;
  assert.ok(sent.length >= PRE.length, 'covers the prior extent');
  assert.ok(!sent.flat().some((c) => /^old /.test(String(c))), 'no stale row survives');
});

// ── Writer loader ─────────────────────────────────────────────────────────────
// Injects a fake sheets client at the @googleapis/sheets + fs require-cache
// level, loads the writer fresh, then restores. Mirrors sheets-sync.test.js.

function withFakeWriter(fakeSheets, fn) {
  const writerPath = require.resolve('../electron/sheets-writer');
  delete require.cache[writerPath];

  const googlePath = require.resolve('@googleapis/sheets');
  const origGoogle = require.cache[googlePath];
  require.cache[googlePath] = {
    id: googlePath, filename: googlePath, loaded: true,
    exports: {
      auth: { GoogleAuth: class { async getClient() { return {}; } } },
      sheets: () => fakeSheets,
    },
  };

  const fsPath = require.resolve('fs');
  const origFs = require.cache[fsPath];
  const fakeFs = Object.assign({}, require('fs'), { existsSync: () => true });
  require.cache[fsPath] = { id: fsPath, filename: fsPath, loaded: true, exports: fakeFs };

  try {
    const freshWriter = require('../electron/sheets-writer');
    return fn(freshWriter);
  } finally {
    if (origGoogle) require.cache[googlePath] = origGoogle; else delete require.cache[googlePath];
    if (origFs)     require.cache[fsPath]     = origFs;     else delete require.cache[fsPath];
    delete require.cache[writerPath];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DEFECT 5 — Posts view write atomicity (mirrors DEFECT 4 for the Posts tab)
// ─────────────────────────────────────────────────────────────────────────────
//
// _ensureArtistPostsView had the identical non-atomic clear+update pair that
// DEFECT 4 fixed for _ensureArtistStreamsView. If values.update threw after
// values.clear succeeded (token expiry, network drop) the Posts tab would be
// left BLANK while the Streams/Followers tabs held fresh data — cross-tab skew.
// FIX: replace with _atomicReplaceValues (Stage 3 pattern), identical to the
// Streams fix applied in this same commit.
//
// Test strategy: inject a fake sheets client (same withFakeWriter harness used
// above) that throws on values.update for the Posts tab. Assert:
//   1. No values.clear was called on the Posts tab (Stage 3 = no separate clear).
//   2. The tab is NOT left blank (prior content survives a failed write).
//   3. Happy path: a successful write produces a non-empty grid with post data,
//      using exactly ONE atomic values.update (no clear).

const POSTS_TAB = 'Elias Thorne · Posts'; // "Elias Thorne · Posts"

function makePostsTabFake({ failPostsUpdate = false, existingPostsValues = [] } = {}) {
  const calls = { get: [], update: [], clear: [], batchUpdate: [], append: [] };
  const tabValues = { [POSTS_TAB]: existingPostsValues.slice() };

  const fake = {
    calls,
    tabValues,
    spreadsheets: {
      get: async (a) => {
        calls.get.push(a);
        return {
          data: {
            properties: { title: 'Test Spreadsheet' },
            sheets: [
              { properties: { sheetId: 0, title: POSTS_TAB,              gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
              { properties: { sheetId: 1, title: 'Followers',            gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
              { properties: { sheetId: 2, title: 'Streams',              gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
              { properties: { sheetId: 3, title: 'Posts',                gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
              { properties: { sheetId: 4, title: 'Listeners',            gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
              { properties: { sheetId: 5, title: 'Run Log',              gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
              { properties: { sheetId: 6, title: 'Elias Thorne · Streams', gridProperties: { rowCount: 100, columnCount: 26 } }, merges: [], bandedRanges: [] },
            ],
            namedRanges: [],
          },
        };
      },
      values: {
        get: async (a) => {
          calls.get.push(a);
          const tabKey = (a.range || '').split('!')[0];
          return { data: { values: tabValues[tabKey] || [] } };
        },
        update: async (a) => {
          calls.update.push(a);
          const tabKey = (a.range || '').split('!')[0];
          if (failPostsUpdate && tabKey === POSTS_TAB) {
            throw new Error('simulated token expiry on posts update');
          }
          if (a.requestBody && a.requestBody.values) {
            tabValues[tabKey] = a.requestBody.values;
          }
          return { data: {} };
        },
        batchUpdate: async (a) => {
          calls.batchUpdate.push(a);
          if (a.requestBody && Array.isArray(a.requestBody.data)) {
            for (const item of a.requestBody.data) {
              const tabKey = (item.range || '').split('!')[0];
              if (item.values) tabValues[tabKey] = (tabValues[tabKey] || []).concat(item.values);
            }
          }
          return { data: {} };
        },
        append: async (a) => {
          calls.append.push(a);
          const tabKey = (a.range || '').split('!')[0];
          if (a.requestBody && Array.isArray(a.requestBody.values)) {
            tabValues[tabKey] = (tabValues[tabKey] || []).concat(a.requestBody.values);
          }
          return { data: {} };
        },
        clear: async (a) => {
          calls.clear.push(a);
          const tabKey = (a.range || '').split('!')[0];
          tabValues[tabKey] = [];
          return { data: {} };
        },
      },
      batchUpdate: async (a) => {
        calls.batchUpdate.push(a);
        return { data: {} };
      },
    },
  };
  return fake;
}

// Snapshot with a non-empty postTables so _ensureArtistPostsView is not skipped.
function makeSnapshotWithPosts() {
  return {
    artistId: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7',
    artistName: 'Elias Thorne',
    date_yyyy_mm_dd: '2026-06-08',
    platformFollowers: { tiktok: 1000 },
    platformSources: {},
    personaBreakdown: [],
    posts: [],
    streams: [],
    listeners: [],
    streamGroups: [], // skip Streams view so only Posts write is exercised
    postTables: [
      {
        platformKey: 'tiktok',
        basePlatform: 'tiktok',
        persona: 'Elias Thorne',
        label: 'Elias Thorne TikTok',
        posts: [
          {
            posted_at: '2026-05-01',
            updated_at: '2026-06-08',
            type: 'video',
            caption: 'Test post caption',
            views: 50000,
            likes: 3200,
            comments: 120,
            shares: 80,
            saves: 45,
            url: 'https://www.tiktok.com/@eliasthorne/video/1234',
          },
          {
            posted_at: '2026-04-15',
            updated_at: '2026-06-08',
            type: 'video',
            caption: 'Another post',
            views: 31000,
            likes: 1800,
            comments: 65,
            shares: 40,
            saves: 22,
            url: 'https://www.tiktok.com/@eliasthorne/video/5678',
          },
        ],
      },
    ],
  };
}

test('DEFECT 5 — Posts tab NOT left blank when update throws (atomic write, Stage 3 pattern)', async () => {
  const PRE_EXISTING = [['Elias Thorne TikTok'], ['Posted', 'Updated', 'Type', 'Caption', '👁 Views', '❤ Likes', '💬 Comments', '🔁 Shares', '🔖 Saves', 'URL'], ['5/1/2026', '6/8/2026', 'video', 'Test post caption', 50000, 3200, 120, 80, 45, 'https://www.tiktok.com/@eliasthorne/video/1234']];
  const fake = makePostsTabFake({ failPostsUpdate: true, existingPostsValues: PRE_EXISTING });

  await withFakeWriter(fake, async (writer) => {
    try {
      await writer.syncArtistSnapshot({
        serviceAccountJsonPath: '/fake/sa.json',
        spreadsheetId: 'SPREADSHEET_1',
        snapshot: makeSnapshotWithPosts(),
      });
    } catch (_) {
      // May or may not rethrow — we only care about the tab state.
    }
  });

  const postsTabAfter = fake.tabValues[POSTS_TAB];
  const clearCalls = fake.calls.clear.filter((c) => (c.range || '').startsWith(POSTS_TAB));

  // CORE INVARIANT: tab must not be blank after a failed write.
  const isBlank = !postsTabAfter || postsTabAfter.length === 0
    || postsTabAfter.every((r) => !Array.isArray(r) || r.every((c) => c === '' || c == null));
  assert.equal(isBlank, false,
    'Posts tab must NOT be blank after a failed update — pre-existing data must survive. '
    + 'Pre-fix: values.clear ran first, leaving the tab empty when values.update threw.');

  // Stage 3 pattern: no separate clear at all.
  assert.equal(clearCalls.length, 0,
    'No values.clear must be called on the Posts tab — Stage 3 uses a single atomic '
    + 'padded-update via _atomicReplaceValues, eliminating the clear/write window.');
});

test('DEFECT 5 — happy path: normal Posts write produces a non-empty grid (no regression)', async () => {
  const fake = makePostsTabFake({ failPostsUpdate: false });

  await withFakeWriter(fake, (writer) => writer.syncArtistSnapshot({
    serviceAccountJsonPath: '/fake/sa.json',
    spreadsheetId: 'SPREADSHEET_1',
    snapshot: makeSnapshotWithPosts(),
  }));

  const postsTabAfter = fake.tabValues[POSTS_TAB];
  assert.ok(postsTabAfter && postsTabAfter.length > 0,
    'Posts tab must be non-empty after a successful write');

  const clearCalls = fake.calls.clear.filter((c) => (c.range || '').startsWith(POSTS_TAB));
  assert.equal(clearCalls.length, 0,
    'Stage 3 pattern: no values.clear on the Posts tab');

  const updateCalls = fake.calls.update.filter((c) => (c.range || '').startsWith(POSTS_TAB));
  assert.equal(updateCalls.length, 1, 'exactly one atomic values.update on the Posts tab');

  const allCells = (postsTabAfter || []).flat();
  assert.ok(allCells.some((c) => String(c).includes('Elias Thorne TikTok')),
    'Posts tab grid must contain the block label "Elias Thorne TikTok"');
  assert.ok(allCells.some((c) => String(c).includes('Test post caption')),
    'Posts tab grid must contain post caption data');
});
