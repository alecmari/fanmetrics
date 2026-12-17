'use strict';

// optimize-16 w0-11 — honest artist removal (backend).
//
// Finding gap3-remove-artist-lies: "Remove artist" hard-deleted posts, daily
// readings, releases and personas but LEFT goals, journal notes, saved
// questions, pitch rows, audience captures (and more) behind. The accounts row
// is only soft-archived, so ON DELETE CASCADE never fires — those rows stayed
// forever with no screen that can reach them. Reproduced on a copy of the real
// clone (Elias Thorne): after the old purge, goals 1 -> 1, pitch_submissions
// 462 -> 462, pitch_status_events 271 -> 271, audience_geo 6,659 -> 6,659.
//
// Pinned here:
//   1. ACCOUNT_PURGE_PLAN covers EVERY table whose account_id FK is ON DELETE
//      CASCADE in the migrated schema (no future table can fall outside), and
//      never the tables designed to outlive an account (findings*, sync_*).
//   2. The purge removes goals / notes / saved questions / pitch rows /
//      post_release_links / post_group_overrides even with foreign_keys OFF,
//      and leaves another artist byte-for-byte untouched.
//   3. previewAccountRemoval is read-only and counts exactly what the purge
//      deletes (absent table -> null, never 0).
//   4. accounts-store.removeAccount (quiesced) erases it all end-to-end, and
//      previewRemoveAccount reports the counts before / zero after.
//   5. REAL DATA (skipped when the scratchpad clone is absent): on a COPY of
//      the clone, Elias's preview reads 1,282 posts, 2,307 daily readings, 18
//      releases, 0 notes, 1 goal, 462 pitch rows; after removal every CASCADE
//      table holds 0 Elias rows and Delia Marsh's rows are unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  installElectronStub,
  makeTempBase,
  freshDb,
  cleanup,
} = require('./helpers/concurrency');

const BASE = makeTempBase('opt-w0-11-removal');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

const { getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  purgeAccountData,
  previewAccountRemoval,
  ACCOUNT_PURGE_PLAN,
} = require('../electron/v2/write-models/accounts');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  cleanup(BASE);
});

const NOW = '2026-06-01T00:00:00.000Z';
let _db = 0;
function newDb() { _db += 1; return freshDb(BASE, `w0-11-${_db}.sqlite`); }

function cascadeTables(db) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  return names.filter((t) => db.prepare(`SELECT * FROM pragma_foreign_key_list('${t}')`).all()
    .some((fk) => fk.table === 'accounts' && fk.from === 'account_id' && fk.on_delete === 'CASCADE')).sort();
}

function seedArtist(db, id) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, `Artist ${id}`, NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
              VALUES (?,?,?,1,?,?)`).run(id, 'instagram', 'instagram', NOW, NOW);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', '2026-05-30', NOW, 1000);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', '2026-05-31', NOW, 1001);
  const postId = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', `${id}-p1`, `instagram\x00${id}-p1`, NOW).lastInsertRowid;
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(`${id}-rel1`, id, 'Debut', `${id}-canon`, NOW, NOW);
  db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, created_at)
              VALUES (?,?,?,?,?,?,?)`).run(id, 'content_cadence', 'Post 3x a week', 3, 'week', '2026-05-25', NOW);
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, created_at, updated_at)
              VALUES (?,?,?,?,?,?)`).run(`${id}-n1`, id, 'artist', 'Tour starts in June', NOW, NOW);
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, created_at, updated_at, deleted_at)
              VALUES (?,?,?,?,?,?,?)`).run(`${id}-n2`, id, 'artist', 'deleted note', NOW, NOW, NOW);
  db.prepare(`INSERT INTO saved_investigations (id, account_id, name, family, created_at, updated_at)
              VALUES (?,?,?,?,?,?)`).run(`${id}-q1`, id, 'Why did June dip?', 'growth', NOW, NOW);
  db.prepare(`INSERT INTO pitch_submissions (account_id, release_id, platform_key, status, playlist_name, track_title, date_pitched)
              VALUES (?,?,?,?,?,?,?)`).run(id, `${id}-rel1`, 'submithub', 'accepted', 'Chill', 'Debut', '2026-05-01');
  db.prepare(`INSERT INTO pitch_status_events (id, account_id, platform_key, new_status, occurred_at)
              VALUES (?,?,?,?,?)`).run(`${id}-e1`, id, 'submithub', 'accepted', NOW);
  db.prepare(`INSERT INTO post_release_links (account_id, post_id, release_id, match_type, linked_at)
              VALUES (?,?,?,?,?)`).run(id, postId, `${id}-rel1`, 'manual', NOW);
  db.prepare(`INSERT INTO post_group_overrides (account_id, post_id, group_id, created_at, updated_at)
              VALUES (?,?,?,?,?)`).run(id, postId, `solo:${postId}`, NOW, NOW);
  db.prepare(`INSERT INTO audience_geo (account_id, platform_key, captured_at, scope, name, listeners)
              VALUES (?,?,?,?,?,?)`).run(id, 'spotify', NOW, 'city', 'Berlin', 120);
  return { postId };
}

const OWNER_TABLES = ['goals', 'journal_notes', 'saved_investigations', 'pitch_submissions',
  'pitch_status_events', 'post_release_links', 'post_group_overrides', 'audience_geo',
  'posts', 'daily_snapshots', 'releases', 'account_platforms'];

function countFor(db, id) {
  return Object.fromEntries(OWNER_TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE account_id = ?`).get(id).n]));
}

test('ACCOUNT_PURGE_PLAN covers every account_id ON DELETE CASCADE table, and none of the outlive-by-design tables', () => {
  const db = newDb();
  const planned = new Set(ACCOUNT_PURGE_PLAN.map((s) => s.table));
  const missing = cascadeTables(db).filter((t) => !planned.has(t));
  assert.deepEqual(missing, [], `account-scoped CASCADE tables the removal purge would orphan: ${missing.join(', ')}`);
  for (const t of ['findings', 'finding_notifications', 'findings_publications', 'export_history',
    'health_events', 'subject_tombstones', 'sync_tombstones', 'sync_outbox', 'observations']) {
    assert.equal(planned.has(t), false, `${t} is designed to outlive an account and must not be purged`);
  }
  // Every planned table exists in the migrated schema (a typo would be skipped silently).
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  // Only a plan entry marked madeOnFirstWrite (a table with no schema file,
  // made by its first write) may be absent from a migrated database.
  const madeOnFirstWrite = new Set(ACCOUNT_PURGE_PLAN.filter((s) => s.madeOnFirstWrite === true).map((s) => s.table));
  assert.deepEqual([...madeOnFirstWrite], ['place_name_answers']);
  for (const t of planned) assert.ok(have.has(t) || madeOnFirstWrite.has(t), `planned table ${t} exists`);
  for (const t of madeOnFirstWrite) assert.equal(have.has(t), false, `${t} is made on first write, not by a migration`);
});

// Plan D task 0 (re-review I2, m6): a removed artist's "is this a place?"
// answers go with the artist; another artist's stay.
test('purge removes the artist\'s place-name answers and leaves another artist\'s', () => {
  const db = newDb();
  seedArtist(db, 'A');
  seedArtist(db, 'B');
  const { answerPlaceName } = require('../electron/v2/write-models/place-answers');
  const { listPlaces } = require('../electron/v2/read-models/places-read-model');
  for (const id of ['A', 'B']) {
    const berlin = listPlaces(db, { accountId: id }).find((q) => q.name === 'Berlin');
    answerPlaceName({ accountId: id, name: 'Berlin', answer: 'place', placeKey: berlin.placeKey }, { db, now: NOW });
    answerPlaceName({ accountId: id, name: 'Reading', answer: 'not-place' }, { db, now: NOW });
  }
  const n = (id) => db.prepare('SELECT COUNT(*) AS n FROM place_name_answers WHERE account_id = ?').get(id).n;
  assert.deepEqual([n('A'), n('B')], [2, 2]);
  assert.equal(previewAccountRemoval({ accountId: 'A' }).tables.placeNameAnswers, 2);
  const res = purgeAccountData({ accountId: 'A' });
  assert.equal(res.placeNameAnswers, 2);
  assert.equal(res.tables.placeNameAnswers, 2);
  assert.deepEqual([n('A'), n('B')], [0, 2]);
});

// A table made on first write and absent means nothing was ever written: a
// real 0, never "couldn't count". A missing migrated table still reads null.
test('no place-name answers table: the preview counts 0 and the sheet says so; a missing migrated table is still null', async () => {
  const db = newDb();
  seedArtist(db, 'A');
  db.exec('DROP TABLE saved_investigations');
  const has = () => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='place_name_answers'").get();
  assert.equal(has(), false);
  const p = previewAccountRemoval({ accountId: 'A' });
  assert.equal(p.tables.placeNameAnswers, 0);
  assert.equal(p.tables.savedQuestions, null);

  const { pathToFileURL } = require('node:url');
  const { removalCountRows } = await import(pathToFileURL(path.join(__dirname, '..', 'renderer/social/adapters/accounts-adapter.js')).href);
  const rows = removalCountRows(p);
  const row = rows.all.find((r) => r.key === 'placeNameAnswers');
  assert.deepEqual({ n: row.n, count: row.count, label: row.label }, { n: 0, count: '0', label: 'Place names you confirmed' });
  assert.ok(!/couldn.t count/.test(row.label));
  const sq = rows.all.find((r) => r.key === 'savedQuestions');
  assert.equal(sq.n, null);
  assert.match(sq.label, /couldn’t count/);

  const res = purgeAccountData({ accountId: 'A' });
  assert.equal(res.ok, true);
  assert.equal(res.placeNameAnswers, 0);
  assert.equal(res.tables.placeNameAnswers, 0);
  assert.equal(res.tables.savedQuestions, null);
  assert.equal(has(), false, 'the purge does not make the table');
});

test('purge removes goals, notes, saved questions, pitch rows and post links — even with foreign_keys OFF — and leaves the other artist untouched', () => {
  const db = newDb();
  seedArtist(db, 'A');
  seedArtist(db, 'B');
  const bBefore = countFor(db, 'B');
  for (const [t, n] of Object.entries(countFor(db, 'A'))) assert.ok(n >= 1, `A.${t} seeded`);

  db.exec('PRAGMA foreign_keys = OFF'); // explicit deletes must not depend on CASCADE
  const res = purgeAccountData({ accountId: 'A' });
  db.exec('PRAGMA foreign_keys = ON');

  assert.equal(res.ok, true);
  assert.equal(res.goals, 1);
  assert.equal(res.notes, 2, 'soft-deleted notes are erased too');
  assert.equal(res.savedQuestions, 1);
  assert.equal(res.pitchSubmissions, 1);
  assert.equal(res.pitchStatusEvents, 1);
  assert.equal(res.postReleaseLinks, 1);
  assert.equal(res.postGroupOverrides, 1);
  assert.equal(res.snapshots, 2);
  for (const [t, n] of Object.entries(countFor(db, 'A'))) assert.equal(n, 0, `A.${t} purged`);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accounts WHERE id = ?').get('A').n, 1, 'accounts row kept (soft-archive)');
  assert.deepEqual(countFor(db, 'B'), bBefore, 'B untouched');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [], 'no dangling references left');

  const again = purgeAccountData({ accountId: 'A' });
  assert.equal(again.goals, 0);
  assert.equal(again.posts, 0);
});

test('previewAccountRemoval is read-only and matches what the purge deletes', () => {
  const db = newDb();
  seedArtist(db, 'A');
  seedArtist(db, 'B');
  const before = countFor(db, 'A');
  const p = previewAccountRemoval({ accountId: 'A' });
  assert.equal(p.ok, true);
  assert.deepEqual(countFor(db, 'A'), before, 'preview wrote nothing');
  assert.deepEqual(p.summary, {
    posts: 1, dailyReadings: 2, releases: 1, notes: 1, goals: 1,
    comments: 0, savedQuestions: 1, pitchRows: 1, platforms: 1,
  });
  assert.deepEqual(p.span, { firstCapture: '2026-05-30', lastCapture: '2026-05-31' });
  const res = purgeAccountData({ accountId: 'A' });
  for (const [k, n] of Object.entries(p.tables)) assert.equal(res.tables[k], n, `preview.${k} === purged.${k}`);

  const empty = previewAccountRemoval({ accountId: 'A' });
  assert.equal(empty.summary.posts, 0);
  assert.equal(empty.span, null, 'no readings → no span, not a fabricated date');
  assert.deepEqual(previewAccountRemoval({}), { ok: false, reason: 'missing-args' });
});

test('a table missing from an older database counts as null (not 0) and the purge skips it', () => {
  const db = newDb();
  seedArtist(db, 'A');
  db.exec('DROP TABLE saved_investigations');
  const p = previewAccountRemoval({ accountId: 'A' });
  assert.equal(p.summary.savedQuestions, null);
  const res = purgeAccountData({ accountId: 'A' });
  assert.equal(res.ok, true);
  assert.equal(res.tables.savedQuestions, null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM goals WHERE account_id = ?').get('A').n, 0);
});

test('accounts-store: removeAccount erases everything (quiesced), previewRemoveAccount counts before and zero after', async () => {
  newDb();
  const { _reset } = require('../electron/scrape-gate');
  _reset();
  const store = require('../electron/store/accounts-store');
  const id = 'e2eArtist';
  await store.addAccount({ id, name: 'E2E', platforms: { instagram: { enabled: true, username: 'e2e' } } });
  const db = getDb();
  // Seed history for the mirrored account (accounts row + platform already exist).
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', '2026-05-30', NOW, 10);
  db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, created_at)
              VALUES (?,?,?,?,?,?,?)`).run(id, 'content_cadence', 'g', 1, 'week', '2026-05-25', NOW);
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, created_at, updated_at)
              VALUES (?,?,?,?,?,?)`).run('e2e-n1', id, 'artist', 'note', NOW, NOW);
  fs.mkdirSync(path.join(BASE, 'analytics-data', id), { recursive: true });

  const before = store.previewRemoveAccount(id);
  assert.equal(before.ok, true);
  assert.equal(before.counted, true);
  assert.equal(before.permanent, true);
  assert.equal(before.name, 'E2E');
  assert.equal(before.summary.dailyReadings, 1);
  assert.equal(before.summary.goals, 1);
  assert.equal(before.summary.notes, 1);
  assert.equal(before.summary.platforms, 1);
  assert.equal(typeof before.dataFolder, 'boolean');

  await store.removeAccount(id);
  assert.equal(store.isTombstoned(id), true);
  const after = store.previewRemoveAccount(id);
  assert.equal(after.summary.dailyReadings, 0);
  assert.equal(after.summary.goals, 0);
  assert.equal(after.summary.notes, 0);
  assert.equal(after.summary.platforms, 0);
  assert.equal(store.previewRemoveAccount('').ok, false);
});

// ── REAL DATA: a COPY of the read-only clone (never the clone itself) ──────
const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

test('REAL clone copy: Elias preview shows the real counts; removal leaves nothing orphaned; Delia untouched', { skip: !fs.existsSync(CLONE) && 'scratchpad clone not present' }, () => {
  closeDatabase();
  const copy = path.join(BASE, 'clone-copy.sqlite');
  // Consistent single-file copy via VACUUM INTO (the clone may be in WAL mode).
  const { DatabaseSync } = require('node:sqlite');
  const src = new DatabaseSync(CLONE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { src.close(); }
  const db = freshDb(BASE, 'clone-copy.sqlite');

  const deliaBefore = Object.fromEntries(cascadeTables(db).map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE account_id = ?`).get(DELIA).n]));
  const p = previewAccountRemoval({ accountId: MAX });
  assert.equal(p.name, 'Elias Thorne');
  assert.equal(p.summary.posts, 1282);
  assert.equal(p.summary.dailyReadings, 2307);
  assert.equal(p.summary.releases, 18);
  assert.equal(p.summary.notes, 0);
  assert.equal(p.summary.goals, 1);
  // 2026-09-27 optimize-16 held-writes: bootstrapping the copy now runs
  // migration 060's owner-approved D5 merge (DP twins + SubmitHub duplicates),
  // so Elias holds 246 stored pitch rows (DP 392 -> 215, SubmitHub 70 -> 31).
  // 2026-09-27 held writes batch 2: the 063_groover_move_to_max repair (D11
  // option B) moves Delia's 3 Groover pitch rows (+3 events) to Elias: 246 -> 249.
  assert.equal(p.summary.pitchRows, 249);
  assert.equal(p.summary.comments, 14714);

  const res = purgeAccountData({ accountId: MAX });
  assert.equal(res.ok, true);
  assert.equal(res.goals, 1, 'the goal the old purge orphaned');
  assert.equal(res.pitchSubmissions, 249, 'the pitch rows the old purge orphaned'); // 2026-09-27 optimize-16 held-writes (was 462 before the 060 merge; 246 before the 063 Groover move)
  assert.equal(res.pitchStatusEvents, 274); // 2026-09-27 batch 2: 271 + the 3 moved Groover events
  assert.equal(res.audienceGeo, 6659);
  for (const t of cascadeTables(db)) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE account_id = ?`).get(MAX).n, 0, `Max rows left in ${t}`);
  }
  const deliaAfter = Object.fromEntries(cascadeTables(db).map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE account_id = ?`).get(DELIA).n]));
  assert.deepEqual(deliaAfter, deliaBefore, 'Delia Marsh untouched');
  closeDatabase();
});
