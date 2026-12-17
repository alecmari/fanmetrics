'use strict';

// 2026-09-27 optimize-16 held-writes — D5 merge (migration 060 + the
// pitch-twin-merge repair), the SubmitHub no-song rule, D5 prevention in the
// capture write path, Daily Playlists credits honesty, and G-ORG (062).
// Owner-approved 2026-09-27. Pinned:
//   1. 060/062 tables exist after bootstrap; the repair ledger records the
//      merge once and a second bootstrap does not re-run it.
//   2. Read time: a SubmitHub no-song row folds into its ONE matching
//      song-named row (curator slug≡title, day, decision, feedback); ambiguity
//      (two song rows) or different feedback stays separate; a loader that did
//      not select feedback never folds.
//   3. Merge: DP tier-line twins, SubmitHub slug/title twins and the no-song
//      fold become one stored row each; Groover blank-curator rows stay; the
//      base keeps the decided status; reversal is byte-identical.
//   4. Foreign-origin pitch rows make the repair refuse (and stay pending).
//   5. Prevention: upsertPitchSubmission({ foldTwins }) updates the stored twin
//      (API path after table path, feed row after activity row, activity row
//      after feed row) instead of inserting; status never moves down.
//   6. 060 sets DP credits 0 -> NULL only; 062 renames the org only when the
//      stored name is exactly the old spelling.

const test = require('node:test');
const assert = require('node:assert/strict');
const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-held-d5');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase, withTransaction, bootstrap } = require('../electron/v2/db/index');
const { runDataRepairs } = require('../electron/v2/db/repairs');
const merge = require('../electron/v2/db/repairs/pitch-twin-merge');
const { dedupePitchRows } = require('../electron/v2/read-models/_pitch-dedupe');
const { upsertPitchSubmission } = require('../electron/v2/write-models/pitches');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

const ACC = 'acct-d5';
const NOW = '2026-09-01T00:00:00.000Z';
let n = 0;
function newDb() {
  n += 1;
  const db = freshDb(BASE, `d5-${n}.sqlite`);
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ACC, 'Artist', NOW, NOW);
  return db;
}

const INS = `INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title,
  date_pitched, date_resolved, status, feedback, credits, playlist_saves, payload_json)
  VALUES (@a, @p, @c, @pl, @t, @dp, @dr, @s, @fb, @cr, @ps, @pj)`;
function put(db, row) {
  const r = db.prepare(INS).run({
    a: ACC, p: 'submithub', c: '', pl: '', t: '', dp: '', dr: null, s: 'pending', fb: null, cr: 0, ps: null, pj: '{}', ...row,
  });
  return Number(r.lastInsertRowid);
}

test('060/062 schema exists and the repair runs once per database', () => {
  const db = newDb();
  for (const t of ['data_repairs', 'pitch_twin_merge_log', 'data_change_log']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), t);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM data_repairs WHERE name = ?').get(merge.REPAIR_NAME).n, 1);
  // Twins inserted AFTER the one-shot ran are not touched by a re-run.
  put(db, { p: 'dailyplaylists', c: 'Curator\nStandard', pl: 'List', t: 'Song', dp: '2026-06-17', s: 'accepted' });
  put(db, { p: 'dailyplaylists', c: 'Curator', pl: 'List', t: 'Song', dp: '2026-06-17', s: 'accepted' });
  const out = runDataRepairs(db);
  assert.deepEqual(out.applied, []);
  assert.ok(out.skipped.includes(merge.REPAIR_NAME)); // batch 2 (2026-09-27) added the refused-here Groover repair
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pitch_submissions').get().n, 2);
});

test('read time: SubmitHub no-song row folds into its unique song-named row', () => {
  const rows = [
    { id: 1, account_id: ACC, platform_key: 'submithub', curator_name: 'Jon G.', playlist_name: '', track_title: 'Amber Signal', date_pitched: '', date_resolved: 'Sep 22, 2025', status: 'rejected', feedback: 'Thanks  for submitting.', release_id: 'r1', payload_json: '{}' },
    { id: 2, account_id: ACC, platform_key: 'submithub', curator_name: 'jon-g', playlist_name: '', track_title: '', date_pitched: '', date_resolved: '2025-09-22', status: 'rejected', feedback: 'Thanks for submitting.', release_id: null, payload_json: '{}' },
    // different feedback: stays separate
    { id: 3, account_id: ACC, platform_key: 'submithub', curator_name: 'Lost Panda', playlist_name: '', track_title: 'Amber Signal', date_pitched: '', date_resolved: 'Sep 22, 2025', status: 'rejected', feedback: 'A', release_id: 'r1', payload_json: '{}' },
    { id: 4, account_id: ACC, platform_key: 'submithub', curator_name: 'Lost Panda', playlist_name: '', track_title: '', date_pitched: '', date_resolved: 'Sep 22, 2025', status: 'rejected', feedback: 'B', release_id: null, payload_json: '{}' },
    // ambiguous: two song rows with identical everything → no fold
    { id: 5, account_id: ACC, platform_key: 'submithub', curator_name: 'Rogue', playlist_name: '', track_title: 'Song A', date_pitched: '', date_resolved: 'Oct 04, 2025', status: 'rejected', feedback: 'same', release_id: null, payload_json: '{}' },
    { id: 6, account_id: ACC, platform_key: 'submithub', curator_name: 'Rogue', playlist_name: '', track_title: 'Song B', date_pitched: '', date_resolved: 'Oct 04, 2025', status: 'rejected', feedback: 'same', release_id: null, payload_json: '{}' },
    { id: 7, account_id: ACC, platform_key: 'submithub', curator_name: 'Rogue', playlist_name: '', track_title: '', date_pitched: '', date_resolved: 'Oct 04, 2025', status: 'rejected', feedback: 'same', release_id: null, payload_json: '{}' },
  ];
  const out = dedupePitchRows(rows).rows;
  const jon = out.find((r) => r.id === 1);
  assert.deepEqual(jon.twinIds, [1, 2]);
  assert.equal(jon.track_title, 'Amber Signal', 'the merged row names the song');
  assert.equal(out.length, 6);
  // A loader that did not select feedback never folds by inference.
  const noFb = rows.slice(0, 2).map(({ feedback, ...r }) => r);
  assert.equal(dedupePitchRows(noFb).rows.length, 2);
});

test('merge: DP tier twins + SubmitHub slug/title + no-song fold; Groover blanks stay; exact reversal', () => {
  const db = newDb();
  const dpTable = put(db, { p: 'dailyplaylists', c: 'Steve Marks Music\nStandard', pl: 'Indie', t: 'Middle of Nowhere', dp: '2026-06-17', s: 'pending', ps: 861 });
  const dpApi = put(db, { p: 'dailyplaylists', c: 'Steve Marks Music', pl: 'Indie', t: 'Middle of Nowhere', dp: '2026-06-17', dr: '2026-06-20', s: 'rejected', ps: 864 });
  const song = put(db, { c: 'Jon G.', t: 'Amber Signal', dr: 'Sep 22, 2025', s: 'rejected', fb: 'Thanks for submitting.', cr: 3 });
  const slug = put(db, { c: 'jon-g', dr: 'Sep 22, 2025', s: 'rejected', fb: 'Thanks for submitting.', cr: 3 });
  const title = put(db, { c: 'Jon G.', dr: 'Sep 22, 2025', s: 'rejected', fb: 'Thanks for submitting.', cr: 3 });
  // Delia's Groover shape: NULL curator (NULLs are distinct in the UNIQUE
  // key), blank playlist, no release — three curator answers, never folded.
  put(db, { p: 'groover', c: null, t: 'Song', dp: '2026-06-22', s: 'accepted' });
  put(db, { p: 'groover', c: null, t: 'Song', dp: '2026-06-22', s: 'rejected' });
  put(db, { p: 'groover', c: null, t: 'Song', dp: '2026-06-22', s: 'rejected' });
  const before = JSON.stringify(db.prepare('SELECT * FROM pitch_submissions ORDER BY id').all());

  const plan = merge.planPitchTwinMerge(db);
  assert.equal(plan.twinsRemoved, 3);
  withTransaction((d) => merge.applyPitchTwinMerge(d));
  const left = db.prepare('SELECT id, platform_key, status, track_title, playlist_saves, date_resolved FROM pitch_submissions ORDER BY id').all().map((r) => ({ ...r }));
  assert.equal(left.length, 5);
  const dp = left.find((r) => r.platform_key === 'dailyplaylists');
  assert.equal(dp.id, dpApi, 'the decided, later-inserted twin is kept');
  assert.equal(dp.status, 'rejected');
  assert.equal(dp.playlist_saves, 864);
  assert.ok(left.find((r) => r.id === song), 'the song-named SubmitHub row is kept');
  assert.ok(!left.find((r) => r.id === slug || r.id === title || r.id === dpTable));
  assert.equal(left.filter((r) => r.platform_key === 'groover').length, 3);
  const rules = db.prepare('SELECT rule, role, COUNT(*) n FROM pitch_twin_merge_log GROUP BY 1, 2 ORDER BY 1, 2').all().map((r) => ({ ...r }));
  assert.deepEqual(rules, [
    { rule: 'identity', role: 'base', n: 2 },
    { rule: 'identity', role: 'twin', n: 1 },
    { rule: 'submithub_no_song', role: 'twin', n: 2 },
  ]);
  // Idempotent: nothing left to merge.
  assert.equal(merge.planPitchTwinMerge(db).twinsRemoved, 0);
  // Exact reversal.
  withTransaction((d) => merge.reversePitchTwinMerge(d));
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM pitch_submissions ORDER BY id').all()), before);
});

test('repair refuses (and stays pending) when a pitch row came from another peer', () => {
  const db = newDb();
  put(db, { p: 'dailyplaylists', c: 'A\nStandard', pl: 'L', t: 'S', dp: '2026-06-17' });
  put(db, { p: 'dailyplaylists', c: 'A', pl: 'L', t: 'S', dp: '2026-06-17' });
  db.prepare("UPDATE pitch_submissions SET origin_peer_id = 'someone-else'").run();
  db.prepare('DELETE FROM data_repairs').run();
  const out = runDataRepairs(db);
  // 2026-09-27 optimize-16 held-writes (store audit M1): a repair that would
  // refuse is now skipped before its backup instead of failing every boot.
  assert.equal(out.failed.length, 0);
  assert.ok(out.skipped.includes('060_pitch_twin_merge')); // batch 2 (2026-09-27) added the Groover repair
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pitch_submissions').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM data_repairs').get().n, 0, 'still pending');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pitch_twin_merge_log').get().n, 0, 'rolled back');
});

test('prevention: a re-capture folds into its stored twin instead of inserting', () => {
  const db = newDb();
  const base = { accountId: ACC, foldTwins: true };
  // DP table path, then API path (no tier line) → one row, decided status kept.
  upsertPitchSubmission({ ...base, platformKey: 'dailyplaylists', curatorName: 'Steve Marks Music\nStandard', playlistName: 'Indie', trackTitle: 'EoB', datePitched: '2026-06-17', status: 'accepted', playlistSaves: 861 });
  const r = upsertPitchSubmission({ ...base, platformKey: 'dailyplaylists', curatorName: 'Steve Marks Music', playlistName: 'Indie', trackTitle: 'EoB', datePitched: '2026-06-17', status: 'pending', playlistSaves: 864 });
  assert.equal(r.folded, true);
  assert.equal(r.appliedStatus, 'accepted', 'a lagging path never undoes a decision');
  let dp = db.prepare("SELECT * FROM pitch_submissions WHERE platform_key = 'dailyplaylists'").all();
  assert.equal(dp.length, 1);
  assert.equal(dp[0].status, 'accepted');
  assert.equal(dp[0].playlist_saves, 864);
  // Without the flag (CSV / manual paths) behaviour is unchanged: a second row.
  upsertPitchSubmission({ accountId: ACC, platformKey: 'dailyplaylists', curatorName: 'Steve Marks Music', playlistName: 'Indie', trackTitle: 'EoB', datePitched: '2026-06-17', status: 'pending' });
  dp = db.prepare("SELECT * FROM pitch_submissions WHERE platform_key = 'dailyplaylists'").all();
  assert.equal(dp.length, 2);

  // SubmitHub activity row, then the feed row (no song, slug curator) → one row.
  upsertPitchSubmission({ ...base, platformKey: 'submithub', curatorName: 'Lost Panda', trackTitle: 'Amber Signal', dateResolved: 'Sep 22, 2025', status: 'rejected', feedback: 'Hello, thanks' });
  const feed = upsertPitchSubmission({ ...base, platformKey: 'submithub', curatorName: 'lost-panda', dateResolved: 'Sep 22, 2025', status: 'rejected', feedback: 'Hello,  thanks' });
  assert.equal(feed.folded, true);
  // Feed row first, then the activity row naming the song → the song is adopted.
  upsertPitchSubmission({ ...base, platformKey: 'submithub', curatorName: 'Wes', dateResolved: 'Oct 03, 2025', status: 'rejected', feedback: 'I thought' });
  const act = upsertPitchSubmission({ ...base, platformKey: 'submithub', curatorName: 'Wes', trackTitle: 'Amber Signal', dateResolved: 'Oct 03, 2025', status: 'rejected', feedback: 'I thought' });
  assert.equal(act.folded, true);
  const sh = db.prepare("SELECT curator_name, track_title FROM pitch_submissions WHERE platform_key = 'submithub' ORDER BY id").all().map((x) => ({ ...x }));
  assert.deepEqual(sh, [
    { curator_name: 'Lost Panda', track_title: 'Amber Signal' },
    { curator_name: 'Wes', track_title: 'Amber Signal' },
  ]);
});

test('060 credits: DP 0 -> NULL only; 062 org rename is guarded', () => {
  const dbPath = require('node:path').join(BASE, 'legacy-060.sqlite');
  // Build a pre-060 database: bootstrap, then roll the two ledgers back and
  // re-seed the state 060/062 fix.
  closeDatabase();
  let db = bootstrap(dbPath);
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ACC, 'Artist', NOW, NOW);
  put(db, { p: 'dailyplaylists', c: 'A', pl: 'L', t: 'S', dp: '2026-06-17', cr: 0 });
  put(db, { p: 'submithub', c: 'B', t: 'S', cr: 0 });
  db.prepare("INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES ('o1', 'GreenDoorArtists', 'greendoorartists', ?, ?)").run(NOW, NOW);
  db.prepare("INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES ('o2', 'Edited By Owner', 'other', ?, ?)").run(NOW, NOW);
  db.prepare("DELETE FROM schema_migrations WHERE name IN ('060_pitch_twin_merge.sql', '062_org_display_name.sql')").run();
  db.exec('DROP TABLE pitch_twin_merge_log; DROP TABLE data_repairs; DROP TABLE data_change_log;');
  closeDatabase();
  db = bootstrap(dbPath);
  const credits = db.prepare('SELECT platform_key p, credits c FROM pitch_submissions ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepEqual(credits, [{ p: 'dailyplaylists', c: null }, { p: 'submithub', c: 0 }]);
  const orgs = db.prepare('SELECT id, name, slug FROM organizations ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepEqual(orgs, [
    { id: 'o1', name: 'Green Door Artists', slug: 'greendoorartists' },
    { id: 'o2', name: 'Edited By Owner', slug: 'other' },
  ]);
  const log = db.prepare('SELECT row_id, old_value, new_value FROM data_change_log').all().map((r) => ({ ...r }));
  assert.deepEqual(log, [{ row_id: 'o1', old_value: 'GreenDoorArtists', new_value: 'Green Door Artists' }]);
  closeDatabase();
});
