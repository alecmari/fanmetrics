'use strict';

// tests/opt-w2-u212-sheets-fixround.test.js — optimize-16 w2pre, unit 2.12
// fix round (decision 17, 2026-09-25). Pins the three verifier findings:
//   1. runSheetsSync returns ONE entry per artist (Settings "Sync now" counts
//      ok entries as artists); the shared-tab outcome rides on each entry and
//      a failed shared write (or a failed retired-tab label) fails every entry.
//   2. The old writer's tabs (Followers, Listeners, Streams, Posts,
//      "<Artist> · Streams") still carry Totals and written 0s, so each sync
//      renames them "… (retired, not updated)" — renamed, never deleted.
//   3. The mirror formatting sizes each grid BEFORE any range request, so a
//      tab past the default 1,000 rows (the clone's Audience tab has ~1,580)
//      does not fail the whole format batch with "exceeds grid limits"; and a
//      grid only ever grows.
// The fake Sheets client below ENFORCES grid limits the way the API does.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// ── Fixtures ────────────────────────────────────────────────────────────────

function twoArtistDb() {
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
    INSERT INTO accounts VALUES ('a', 'Artist A', NULL);
    INSERT INTO accounts VALUES ('b', 'Artist B', NULL);
    INSERT INTO daily_snapshots VALUES ('a', 'instagram', 'instagram', '2026-09-21', 100, NULL, NULL, 'exact');
    INSERT INTO daily_snapshots VALUES ('b', 'tiktok', 'tiktok', '2026-09-20', 200, NULL, NULL, 'exact');
  `);
  return db;
}

// Swap the writer seen by sheets-sync for a stub for the duration of `fn`.
async function withWriterStub(writerStub, fn) {
  const syncPath = require.resolve('../electron/sheets-sync');
  delete require.cache[syncPath];
  const writerPath = require.resolve('../electron/sheets-writer');
  const prior = require.cache[writerPath];
  require.cache[writerPath] = { id: writerPath, filename: writerPath, loaded: true, exports: writerStub };
  try {
    return await fn(require('../electron/sheets-sync'));
  } finally {
    if (prior) require.cache[writerPath] = prior; else delete require.cache[writerPath];
    delete require.cache[syncPath];
  }
}

const okMirror = {
  async syncMirror({ tabs }) { return { ok: true, tabs: tabs.map((t) => ({ name: t.name, rows: t.rows.length })), retiredLabelled: [] }; },
  async syncArtistSnapshot({ snapshot }) { return { ok: true, artistName: snapshot.artistName, postTables: 0, posts: 0 }; },
};

// The Settings "Sync now" toast arithmetic (renderer/social/screens/settings/handlers.js
// 'sheets-sync-now'), reproduced so the count it prints is pinned here.
function settingsToast(results) {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.length - ok;
  return failed > 0 ? `Synced ${ok} of ${results.length}, ${failed} failed.` : `Synced ${ok} artist${ok === 1 ? '' : 's'} to Sheets.`;
}

// ── 1. One result entry per artist ──────────────────────────────────────────

test('a one-artist sync returns ONE entry, so Settings says "Synced 1 artist"', async () => {
  const results = await withWriterStub(okMirror, ({ runSheetsSync }) =>
    runSheetsSync({ accountId: 'a', serviceAccountJsonPath: '/x', spreadsheetId: 'FR_1', db: twoArtistDb(), today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => [r.accountId, r.artist, r.ok]), [['a', 'Artist A', true]]);
  assert.equal(settingsToast(results), 'Synced 1 artist to Sheets.');
  // The shared outcome rides on the artist's entry.
  assert.equal(results[0].shared.ok, true);
  assert.deepEqual(results[0].shared.tabs.map((t) => t.name), ['Audience by week', 'Streams by week', 'Read me']);
  assert.ok(!results.some((r) => /^\(/.test(r.artist)), 'no pseudo-artist entry for a tab');
});

test('an all-artists sync returns one entry per artist and nothing else', async () => {
  const results = await withWriterStub(okMirror, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'FR_2', db: twoArtistDb(), today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => r.artist), ['Artist A', 'Artist B']);
  assert.equal(settingsToast(results), 'Synced 2 artists to Sheets.');
});

test('a failed shared write fails EVERY artist entry with the reason (never counted as synced)', async () => {
  const stub = { ...okMirror, async syncMirror() { throw new Error('quota exceeded'); } };
  const results = await withWriterStub(stub, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'FR_3', db: twoArtistDb(), today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => [r.artist, r.ok]), [['Artist A', false], ['Artist B', false]]);
  for (const r of results) assert.equal(r.error, 'Shared tabs: not written (quota exceeded)');
  assert.equal(settingsToast(results), 'Synced 0 of 2, 2 failed.');
});

test('a failed posts view fails only that artist; both reasons are kept when both fail', async () => {
  const stub = {
    ...okMirror,
    async syncArtistSnapshot({ snapshot }) {
      if (snapshot.artistId === 'b') throw new Error('rate limited');
      return { ok: true, artistName: snapshot.artistName, postTables: 0, posts: 0 };
    },
  };
  const results = await withWriterStub(stub, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'FR_4', db: twoArtistDb(), today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => [r.artist, r.ok]), [['Artist A', true], ['Artist B', false]]);
  assert.equal(results[1].error, 'Posts tab not written (rate limited)');

  const both = { ...stub, async syncMirror() { throw new Error('offline'); } };
  const r2 = await withWriterStub(both, ({ runSheetsSync }) =>
    runSheetsSync({ accountId: 'b', serviceAccountJsonPath: '/x', spreadsheetId: 'FR_5', db: twoArtistDb(), today: '2026-09-25' }));
  assert.equal(r2.length, 1);
  assert.equal(r2[0].error, 'Shared tabs: not written (offline); Posts tab not written (rate limited)');
});

test('old tabs left unlabelled are a failed sync, not a quiet success', async () => {
  const stub = {
    ...okMirror,
    async syncMirror({ tabs }) {
      return { ok: true, tabs: tabs.map((t) => ({ name: t.name, rows: t.rows.length })), retiredLabelled: [], retiredError: 'permission denied' };
    },
  };
  const results = await withWriterStub(stub, ({ runSheetsSync }) =>
    runSheetsSync({ accountId: 'a', serviceAccountJsonPath: '/x', spreadsheetId: 'FR_6', db: twoArtistDb(), today: '2026-09-25' }));
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /old tabs could not be labelled as retired \(permission denied\)/);
});

test('with no artist at all, a failed shared write is still reported (never swallowed)', async () => {
  const db = twoArtistDb();
  db.exec("UPDATE accounts SET archived_at = '2026-01-01'");
  const stub = { ...okMirror, async syncMirror() { throw new Error('offline'); } };
  const results = await withWriterStub(stub, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'FR_7', db, today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => [r.artist, r.ok]), [['(shared tabs)', false]]);
  const clean = await withWriterStub(okMirror, ({ runSheetsSync }) =>
    runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'FR_8', db, today: '2026-09-25' }));
  assert.deepEqual(clean, []);
});

test('sheets-sync-state counts artists from the new shape', () => {
  const { _summarize } = require('../electron/sheets-sync-state');
  const shared = { ok: false, tabs: [], error: 'not written (x)' };
  const rec = _summarize({ results: [
    { accountId: 'a', artist: 'Artist A', ok: false, error: 'Shared tabs: not written (x)', shared },
    { accountId: 'b', artist: 'Artist B', ok: false, error: 'Shared tabs: not written (x)', shared },
  ], at: '2026-09-25T00:00:00Z' });
  assert.equal(rec.ok, false);
  assert.equal(rec.failedCount, 2);
  assert.equal(rec.syncedCount, 0);
  assert.deepEqual(rec.failures.map((f) => f.artist), ['Artist A', 'Artist B']);
});

// ── A grid-enforcing fake Sheets client ─────────────────────────────────────

function makeFakeSheets({ tabs = [], valuesGrowOnlyToFit = true } = {}) {
  let nextId = 100;
  const sheets = tabs.map((t, i) => ({ sheetId: i, title: t.title, rowCount: t.rowCount || 1000, columnCount: t.columnCount || 26, deleted: false }));
  const values = new Map(tabs.map((t) => [t.title, (t.values || []).map((r) => r.slice())]));
  const log = [];
  const byId = (id) => sheets.find((s) => s.sheetId === id);
  const byTitle = (title) => sheets.find((s) => s.title === title);
  function checkRange(range, what) {
    const s = byId(range.sheetId);
    if (!s) throw new Error(`${what}: no sheet ${range.sheetId}`);
    if (range.endRowIndex != null && range.endRowIndex > s.rowCount) {
      throw new Error(`Invalid requests: ${what} range exceeds grid limits. Max rows: ${s.rowCount}`);
    }
    if (range.endColumnIndex != null && range.endColumnIndex > s.columnCount) {
      throw new Error(`Invalid requests: ${what} range exceeds grid limits. Elias columns: ${s.columnCount}`);
    }
  }
  const api = {
    spreadsheets: {
      async get() {
        log.push({ op: 'get' });
        return { data: { properties: { title: 'Fake' }, sheets: sheets.filter((s) => !s.deleted).map((s) => ({
          properties: { sheetId: s.sheetId, title: s.title, gridProperties: { rowCount: s.rowCount, columnCount: s.columnCount } },
          bandedRanges: [], merges: [],
        })) } };
      },
      async batchUpdate({ requestBody }) {
        // All-or-nothing, like the API: validate every request on a copy first.
        const snapshot = sheets.map((s) => ({ ...s }));
        try {
          for (const r of requestBody.requests) {
            const [kind] = Object.keys(r);
            const body = r[kind];
            if (kind === 'deleteSheet') throw new Error('the fake refuses deleteSheet: nothing may be deleted');
            if (kind === 'addSheet') { sheets.push({ sheetId: nextId++, title: body.properties.title, rowCount: 1000, columnCount: 26 }); values.set(body.properties.title, []); continue; }
            if (kind === 'updateSheetProperties') {
              const s = byId(body.properties.sheetId);
              if (!s) throw new Error('updateSheetProperties: no sheet');
              if (body.properties.title) {
                if (byTitle(body.properties.title)) throw new Error(`A sheet with the name "${body.properties.title}" already exists`);
                values.set(body.properties.title, values.get(s.title) || []);
                values.delete(s.title);
                s.title = body.properties.title;
              }
              const g = body.properties.gridProperties || {};
              if (g.rowCount != null) s.rowCount = g.rowCount;
              if (g.columnCount != null) s.columnCount = g.columnCount;
              if (g.frozenColumnCount != null && g.frozenColumnCount >= s.columnCount) throw new Error('cannot freeze all columns');
              continue;
            }
            if (body && body.range && body.range.sheetId != null) checkRange(body.range, kind);
            if (body && body.bandedRange) checkRange(body.bandedRange.range, kind);
          }
        } catch (err) {
          sheets.splice(0, sheets.length, ...snapshot);
          log.push({ op: 'batchUpdate', ok: false, requests: requestBody.requests, error: err.message });
          throw err;
        }
        log.push({ op: 'batchUpdate', ok: true, requests: requestBody.requests });
        return { data: {} };
      },
      values: {
        async get({ range }) {
          const title = range.split('!')[0];
          return { data: { values: values.get(title) || [] } };
        },
        async update({ range, requestBody, valueInputOption }) {
          const title = range.split('!')[0];
          const s = byTitle(title);
          const rows = requestBody.values.length;
          // Worst case the verifier described: the grid only grows to fit the
          // written rows, never to the +10 / 60-row margin the format pass uses.
          if (s && valuesGrowOnlyToFit && rows > s.rowCount) s.rowCount = rows;
          values.set(title, requestBody.values.map((r) => r.slice()));
          log.push({ op: 'values.update', title, rows, valueInputOption });
          return { data: {} };
        },
        async append({ range, requestBody }) {
          const title = range.split('!')[0];
          values.set(title, (values.get(title) || []).concat(requestBody.values));
          log.push({ op: 'values.append', title });
          return { data: {} };
        },
        async clear() { throw new Error('the fake refuses values.clear'); },
      },
    },
  };
  return { api, sheets, values, log };
}

// Load the real writer against a fake client.
async function withFakeClient(fake, fn) {
  const writerPath = require.resolve('../electron/sheets-writer');
  delete require.cache[writerPath];
  const googlePath = require.resolve('@googleapis/sheets');
  const origGoogle = require.cache[googlePath];
  require.cache[googlePath] = {
    id: googlePath, filename: googlePath, loaded: true,
    exports: { auth: { GoogleAuth: class { async getClient() { return {}; } } }, sheets: () => fake.api },
  };
  const tmp = path.join(require('node:os').tmpdir(), `u212-sa-${process.pid}.json`);
  fs.writeFileSync(tmp, '{"client_email":"fake@example.invalid"}');
  try {
    return await fn(require('../electron/sheets-writer'), tmp);
  } finally {
    if (origGoogle) require.cache[googlePath] = origGoogle; else delete require.cache[googlePath];
    delete require.cache[writerPath];
    try { fs.unlinkSync(tmp); } catch (_) { /* gone */ }
  }
}

function mirrorTabs(db = twoArtistDb()) {
  const S = require('../electron/sheets-sync');
  return S.buildSheetsMirror(db, { today: '2026-09-25', generatedAt: '2026-09-25T12:00:00Z' }).tabs;
}

// A large Audience tab (> 1,000 rows) built by padding the real rows.
function bigTabs(n = 1580) {
  const tabs = mirrorTabs();
  const aud = tabs.find((t) => t.key === 'audience');
  const row = aud.rows[0];
  aud.rows = Array.from({ length: n }, () => row.slice());
  return tabs;
}

// ── 2. Retired tabs are renamed, never deleted ──────────────────────────────

test('retiredRenamePlan: every old-writer tab, numbered when the name is taken; current tabs untouched', () => {
  const { retiredRenamePlan, isRetiredTabName } = require('../electron/sheets-writer');
  const plan = retiredRenamePlan([
    'Followers', 'Listeners', 'Streams', 'Posts', 'Elias Thorne · Streams', 'Delia Marsh · Streams',
    'Elias Thorne · Posts', 'Audience by week', 'Streams by week', 'Read me', 'Run Log',
    'Listeners (retired, not updated)', 'Posts (retired, not updated)', 'Posts (retired 2, not updated)',
  ]);
  assert.deepEqual(plan, [
    { from: 'Followers', to: 'Followers (retired, not updated)' },
    { from: 'Listeners', to: 'Listeners (retired 2, not updated)' },
    { from: 'Streams', to: 'Streams (retired, not updated)' },
    { from: 'Posts', to: 'Posts (retired 3, not updated)' },
    { from: 'Elias Thorne · Streams', to: 'Elias Thorne · Streams (retired, not updated)' },
    { from: 'Delia Marsh · Streams', to: 'Delia Marsh · Streams (retired, not updated)' },
  ]);
  for (const t of ['Audience by week', 'Streams by week', 'Read me', 'Run Log', 'Elias Thorne · Posts', 'Followers (retired, not updated)']) {
    assert.equal(isRetiredTabName(t), false, t);
  }
  assert.deepEqual(retiredRenamePlan(['Followers (retired, not updated)', 'Audience by week']), [], 'a second sync renames nothing');
});

test('syncMirror renames the old tabs (content kept, greyed) BEFORE writing, and deletes nothing', async () => {
  const OLD = [['Date', 'Artist', 'TikTok', 'Instagram', 'Total'], ['2026-06-01', 'Elias Thorne', 0, 382821, 382821]];
  const fake = makeFakeSheets({ tabs: [
    { title: 'Followers', values: OLD }, { title: 'Listeners', values: [['Total']] }, { title: 'Streams', values: [['Total']] },
    { title: 'Posts', values: [['Views']] }, { title: 'Elias Thorne · Streams', values: [['Total']] },
    { title: 'Elias Thorne · Posts', values: [['keep']] }, { title: 'Run Log', values: [] },
  ] });
  const res = await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: mirrorTabs() }));
  assert.deepEqual(res.retiredLabelled.map((p) => p.from), ['Followers', 'Listeners', 'Streams', 'Posts', 'Elias Thorne · Streams']);
  assert.equal(res.retiredError, undefined);
  const titles = fake.sheets.map((s) => s.title);
  for (const t of ['Followers', 'Listeners', 'Streams', 'Posts', 'Elias Thorne · Streams']) {
    assert.ok(!titles.includes(t), `${t} no longer sits under its old name`);
    assert.ok(titles.includes(`${t} (retired, not updated)`), `${t} renamed`);
  }
  assert.ok(titles.includes('Elias Thorne · Posts'), 'the current posts view is not renamed');
  assert.deepEqual(fake.values.get('Followers (retired, not updated)'), OLD, 'the retired content is kept as it was');
  assert.equal(fake.sheets.length, 7 + 3, 'three new tabs added, none removed');
  // The rename is the first write of the sync.
  const firstWrite = fake.log.find((e) => e.op !== 'get');
  assert.equal(firstWrite.op, 'batchUpdate');
  assert.ok(firstWrite.requests.every((r) => r.updateSheetProperties && /\(retired, not updated\)$/.test(r.updateSheetProperties.properties.title)));
  assert.ok(firstWrite.requests.every((r) => r.updateSheetProperties.properties.tabColor), 'greyed');
  // The Run Log names the renames.
  const logRow = fake.values.get('Run Log').at(-1);
  assert.match(logRow[4], /renamed as retired: Followers, Listeners, Streams, Posts, Elias Thorne · Streams/);
  assert.equal(logRow[3], true);
});

test('a second sync after an older app re-created "Followers" labels it too, without a name clash', async () => {
  const fake = makeFakeSheets({ tabs: [{ title: 'Followers (retired, not updated)' }, { title: 'Followers', values: [['Total']] }] });
  const res = await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: mirrorTabs() }));
  assert.deepEqual(res.retiredLabelled, [{ from: 'Followers', to: 'Followers (retired 2, not updated)' }]);
});

test('a failed rename is returned (the new honest tabs are still written) and the Run Log says so', async () => {
  const fake = makeFakeSheets({ tabs: [{ title: 'Followers', values: [['Total']] }] });
  const realBatch = fake.api.spreadsheets.batchUpdate;
  fake.api.spreadsheets.batchUpdate = async (a) => {
    if (a.requestBody.requests.some((r) => r.updateSheetProperties && r.updateSheetProperties.properties.title)) throw new Error('permission denied');
    return realBatch(a);
  };
  const res = await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: mirrorTabs() }));
  assert.equal(res.retiredError, 'permission denied');
  assert.ok(fake.values.get('Audience by week').length > 1, 'the new tab was still written');
  const logRow = fake.values.get('Run Log').at(-1);
  assert.equal(logRow[3], false);
  assert.match(logRow[4], /old tabs NOT labelled as retired: permission denied/);
});

test('syncMirror refuses to write a tab under a retired name', async () => {
  const w = require('../electron/sheets-writer');
  await assert.rejects(
    w.syncMirror({ serviceAccountJsonPath: '/does/not/exist.json', spreadsheetId: 'S', tabs: [{ name: 'Followers', header: ['Week'], rows: [] }] }),
    /retired name/,
  );
});

// ── 3. Grid sizing before formatting ────────────────────────────────────────

test('mirrorGridSize: covers the format pass and only ever grows', () => {
  const { mirrorGridSize } = require('../electron/sheets-writer');
  const tab = { header: new Array(17).fill('h'), rows: new Array(1580).fill([]) };
  assert.deepEqual(mirrorGridSize(tab, { rowCount: 1000, columnCount: 26 }), { rowCount: 1591, columnCount: 26 });
  assert.deepEqual(mirrorGridSize(tab, { rowCount: 5000, columnCount: 40 }), { rowCount: 5000, columnCount: 40 }, 'never shrinks');
  assert.deepEqual(mirrorGridSize({ header: ['a'], rows: [] }, {}), { rowCount: 60, columnCount: 26 });
  assert.deepEqual(mirrorGridSize({ header: null, rows: new Array(22).fill(['x']) }, { rowCount: 1000, columnCount: 26 }), { rowCount: 1000, columnCount: 26 });
});

test('a 1,580-row Audience tab is formatted: the grid is sized first, no batch exceeds the grid', async () => {
  const fake = makeFakeSheets({ tabs: [{ title: 'Run Log' }] });
  const res = await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: bigTabs(1580) }));
  assert.deepEqual(res.formatErrors, [], 'no formatting error');
  const failed = fake.log.filter((e) => e.op === 'batchUpdate' && !e.ok);
  assert.deepEqual(failed.map((e) => e.error), [], 'no batch was rejected');
  const aud = fake.sheets.find((s) => s.title === 'Audience by week');
  assert.ok(aud.rowCount >= 1581 + 10, `grid grew to cover the format pass (${aud.rowCount})`);
  // The format pass ran on the big tab: header frozen and the ID columns hidden.
  const fmt = fake.log.filter((e) => e.op === 'batchUpdate' && e.ok)
    .flatMap((e) => e.requests)
    .filter((r) => (r.updateSheetProperties && r.updateSheetProperties.properties.sheetId === aud.sheetId && r.updateSheetProperties.properties.gridProperties && r.updateSheetProperties.properties.gridProperties.frozenRowCount === 1)
      || (r.updateDimensionProperties && r.updateDimensionProperties.range.sheetId === aud.sheetId && r.updateDimensionProperties.properties.hiddenByUser === true));
  assert.ok(fmt.some((r) => r.updateSheetProperties), 'header row frozen');
  assert.equal(fmt.filter((r) => r.updateDimensionProperties).length, 2, 'Artist ID and Platform key hidden');
});

test('the grid-sizing pass never shrinks an existing grid', async () => {
  const fake = makeFakeSheets({ tabs: [{ title: 'Audience by week', rowCount: 4000, columnCount: 30 }, { title: 'Run Log' }] });
  await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: bigTabs(1580) }));
  const aud = fake.sheets.find((s) => s.title === 'Audience by week');
  assert.equal(aud.rowCount, 4000);
  assert.equal(aud.columnCount, 30);
  const reqs = fake.log.filter((e) => e.op === 'batchUpdate' && e.ok).flatMap((e) => e.requests);
  const sizes = reqs.filter((r) => r.updateSheetProperties && r.updateSheetProperties.properties.gridProperties
    && r.updateSheetProperties.properties.gridProperties.rowCount != null);
  for (const r of sizes) {
    const s = fake.sheets.find((x) => x.sheetId === r.updateSheetProperties.properties.sheetId);
    assert.ok(r.updateSheetProperties.properties.gridProperties.rowCount <= s.rowCount);
  }
});

test('one tab failing to format does not cost the others their formatting, and the error is returned', async () => {
  const fake = makeFakeSheets({ tabs: [{ title: 'Run Log' }] });
  const realBatch = fake.api.spreadsheets.batchUpdate;
  let streamsId = null;
  fake.api.spreadsheets.batchUpdate = async (a) => {
    if (streamsId == null) { const s = fake.sheets.find((x) => x.title === 'Streams by week'); if (s) streamsId = s.sheetId; }
    if (a.requestBody.requests.some((r) => r.repeatCell && r.repeatCell.range.sheetId === streamsId)) throw new Error('backend error');
    return realBatch(a);
  };
  const res = await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: mirrorTabs() }));
  assert.deepEqual(res.formatErrors, ['Streams by week: formatting: backend error']);
  const aud = fake.sheets.find((s) => s.title === 'Audience by week');
  const audFormatted = fake.log.some((e) => e.op === 'batchUpdate' && e.ok && e.requests.some((r) => r.addBanding && r.addBanding.bandedRange.range.sheetId === aud.sheetId));
  assert.ok(audFormatted, 'Audience still formatted');
  assert.match(fake.values.get('Run Log').at(-1)[4], /formatting skipped: Streams by week: formatting: backend error/);
});

test('the posts view pre-pass never shrinks an existing grid', async () => {
  const fake = makeFakeSheets({ tabs: [{ title: 'Artist A · Posts', rowCount: 3000, columnCount: 60 }, { title: 'Run Log' }] });
  await withFakeClient(fake, (w, sa) => w.syncArtistSnapshot({ serviceAccountJsonPath: sa, spreadsheetId: 'S', snapshot: {
    artistId: 'a', artistName: 'Artist A',
    postTables: [{ platformKey: 'tiktok', basePlatform: 'tiktok', persona: '', label: 'TikTok', posts: [
      { posted_at: '2026-09-20', updated_at: '2026-09-21', type: 'video', views: 10, likes: 1, comments: 0, shares: null, saves: null, caption: 'x', url: 'u' },
    ] }],
  } }));
  const s = fake.sheets.find((x) => x.title === 'Artist A · Posts');
  assert.equal(s.rowCount, 3000);
  assert.equal(s.columnCount, 60);
  assert.equal(fake.log.filter((e) => e.op === 'batchUpdate' && !e.ok).length, 0);
});

// ── The clone: the one-artist Settings sync reads as one artist ─────────────

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const cloneSkip = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

test('clone: Sync now for Elias returns one entry, "Synced 1 artist to Sheets.", and every mirror tab formats', { skip: cloneSkip }, async () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  let tabsSeen = null;
  const stub = {
    async syncMirror({ tabs }) { tabsSeen = tabs; return { ok: true, tabs: tabs.map((t) => ({ name: t.name, rows: t.rows.length })), retiredLabelled: [] }; },
    async syncArtistSnapshot({ snapshot }) { return { ok: true, artistName: snapshot.artistName, postTables: snapshot.postTables.length, posts: 0 }; },
  };
  const results = await withWriterStub(stub, ({ runSheetsSync }) =>
    runSheetsSync({ accountId: MAX, serviceAccountJsonPath: '/x', spreadsheetId: 'CLONE_1', db, today: '2026-09-25' }));
  assert.deepEqual(results.map((r) => r.artist), ['Elias Thorne']);
  assert.equal(settingsToast(results), 'Synced 1 artist to Sheets.');
  const audRows = tabsSeen.find((t) => t.key === 'audience').rows.length;
  assert.ok(audRows > 1000, `the clone's Audience tab is past the default grid (${audRows})`);

  // The real writer, against the grid-enforcing fake, formats all three tabs.
  const fake = makeFakeSheets({ tabs: [{ title: 'Followers', values: [['Total']] }, { title: 'Run Log' }] });
  const res = await withFakeClient(fake, (w, sa) => w.syncMirror({ serviceAccountJsonPath: sa, spreadsheetId: 'S', tabs: tabsSeen }));
  assert.deepEqual(res.formatErrors, []);
  assert.deepEqual(res.retiredLabelled.map((p) => p.to), ['Followers (retired, not updated)']);
  assert.equal(fake.log.filter((e) => e.op === 'batchUpdate' && !e.ok).length, 0);
  db.close();
});
