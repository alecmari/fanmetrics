'use strict';

// 2026-09-27 optimize-16 held writes, batch 2 (owner-approved): D18 corrections
// ledger (063 + write-models/corrections.js + hooks), D11 option B (the
// 063_groover_move_to_max repair), D20 archived leftovers (063 SQL + settings
// key), D16/D17 settings (store/held-settings-writes.js). Pinned:
//   1. 063 tables exist; the newest file re-applies cleanly (ghost-audit rule).
//   2. Value corrections: validation, one active row per cell (replace reverts
//      the prior), revert, list; a 'reassign' is not revertible there.
//   3. reassignPitchRows and assignPlatformToPersona write a ledger row in the
//      same transaction; a no-op persona assign writes none.
//   4. Groover move: all 4 record families move, data_change_log + 1 correction
//      row written, the repair runs once, reverse restores; refuses on another
//      song, on a collision, and when the artists are absent.
//   5. D20 SQL disables only an enabled platform on an archived, data-less artist.
//   6. Settings: plan flips only explicit false, adds only an absent Apple scope,
//      prunes only an off, non-active Debug key; apply is marker-gated; reverse
//      restores.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-held-b2');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase } = require('../electron/v2/db/index');
const { runMigrations } = require('../electron/v2/db/migrate');
const { runDataRepairs } = require('../electron/v2/db/repairs');
const gm = require('../electron/v2/db/repairs/groover-move-capture');
const corrections = require('../electron/v2/write-models/corrections');
const { reassignPitchRows } = require('../electron/v2/write-models/data-fixes');
const { upsertPersona, assignPlatformToPersona } = require('../electron/v2/write-models/personas');
const hsw = require('../electron/store/held-settings-writes');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

const NOW = '2026-09-01T00:00:00.000Z';
let n = 0;
function newDb() {
  n += 1;
  return freshDb(BASE, `b2-${n}.sqlite`);
}
function acct(db, id, name, archivedAt = null) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?)').run(id, name, NOW, NOW, archivedAt);
}
const has = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(t));

test('063 creates corrections and re-applies cleanly as the newest file', () => {
  const db = newDb();
  assert.ok(has(db, 'corrections'));
  assert.ok(has(db, 'idx_corrections_active_value'));
  db.prepare("DELETE FROM schema_migrations WHERE name = '063_corrections_ledger.sql'").run();
  assert.doesNotThrow(() => runMigrations(db));
});

test('value corrections: validate, replace, revert, list', () => {
  const db = newDb();
  acct(db, 'a1', 'Artist');
  assert.equal(corrections.recordValueCorrection({ accountId: 'a1', metric: 'Followers', subjectDate: '2026-07-05', correctedValue: 1 }).code, 'invalid');
  assert.equal(corrections.recordValueCorrection({ accountId: 'a1', metric: 'followers', subjectDate: '07/05', correctedValue: 1 }).code, 'invalid');
  assert.equal(corrections.recordValueCorrection({ accountId: 'a1', metric: 'followers', subjectDate: '2026-07-05', correctedValue: 'x' }).code, 'invalid');
  assert.equal(corrections.recordValueCorrection({ accountId: 'nope', metric: 'followers', subjectDate: '2026-07-05', correctedValue: 1 }).code, 'not-found');
  assert.equal(corrections.recordValueCorrection({ accountId: 'a1', metric: 'followers', subjectDate: '2026-07-05', originalValue: 5, correctedValue: 5 }).code, 'unchanged');

  const first = corrections.recordValueCorrection({ accountId: 'a1', platformKey: 'facebook', metric: 'followers',
    subjectDate: '2026-07-05', originalValue: 13000, correctedValue: 13609, reason: 'rounded won the day' });
  assert.equal(first.ok, true);
  assert.equal(first.replacedId, null);
  const second = corrections.recordValueCorrection({ accountId: 'a1', platformKey: 'facebook', metric: 'followers',
    subjectDate: '2026-07-05', originalValue: 13000, correctedValue: 13610 });
  assert.equal(second.replacedId, first.id);
  const active = corrections.getActiveValueCorrections({ accountId: 'a1', platformKey: 'facebook' });
  assert.equal(active.length, 1);
  assert.equal(active[0].correctedValue, 13610);
  // The partial UNIQUE index is the backstop for a second active row.
  assert.throws(() => corrections.insertCorrectionRow(db, { kind: 'value', accountId: 'a1', platformKey: 'facebook',
    metric: 'followers', subjectDate: '2026-07-05', correctedValue: 1 }));

  assert.equal(corrections.revertCorrection({ id: second.id }).ok, true);
  assert.equal(corrections.getActiveValueCorrections({ accountId: 'a1' }).length, 0);
  assert.equal(corrections.revertCorrection({ id: second.id }).alreadyReverted, true);
  const all = corrections.listCorrections({ accountId: 'a1' });
  assert.equal(all.rows.length, 2);
  assert.ok(all.rows.every((r) => !r.active));
  assert.equal(corrections.listCorrections({ accountId: 'a1', includeReverted: false }).rows.length, 0);
});

test('reassignPitchRows and assignPlatformToPersona record ledger rows', async () => {
  const db = newDb();
  acct(db, 'from', 'From');
  acct(db, 'to', 'To');
  const id = Number(db.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, track_title, date_pitched, status, payload_json)
    VALUES ('from', 'groover', 'Song', '2026-06-22', 'accepted', '{}')`).run().lastInsertRowid);
  const res = await reassignPitchRows({ fromAccountId: 'from', toAccountId: 'to', pitchIds: [id] });
  assert.equal(res.ok, true);
  const row = db.prepare("SELECT * FROM corrections WHERE kind = 'reassign'").get();
  assert.equal(row.account_id, 'to');
  assert.equal(row.from_account_id, 'from');
  assert.deepEqual(JSON.parse(row.payload_json).records.pitch_submissions, [id]);

  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at)
    VALUES ('to', 'instagram_2', 'instagram', ?, ?)`).run(NOW, NOW);
  const p = upsertPersona({ accountId: 'to', name: 'Alt' });
  assert.equal(assignPlatformToPersona({ accountId: 'to', platformKey: 'instagram_2', personaId: p.id }).ok, true);
  assert.equal(assignPlatformToPersona({ accountId: 'to', platformKey: 'instagram_2', personaId: p.id }).ok, true); // no-op
  const moves = db.prepare("SELECT * FROM corrections WHERE kind = 'persona_move'").all();
  assert.equal(moves.length, 1);
  assert.deepEqual(JSON.parse(moves[0].payload_json), { fromPersonaId: null, toPersonaId: p.id });
});

function seedGroover(db, { otherSong = false } = {}) {
  acct(db, gm.ELIAS_ID, 'Elias Thorne');
  acct(db, gm.DELIA_ID, 'Delia Marsh');
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
    VALUES ('r1', ?, 'Middle of Nowhere', 'middle of nowhere', ?, ?)`).run(gm.ELIAS_ID, NOW, NOW);
  const ins = db.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, track_title, date_pitched, status, payload_json)
    VALUES (?, 'groover', ?, '2026-06-22', ?, '{}')`);
  ins.run(gm.DELIA_ID, 'Middle of Nowhere', 'accepted');
  ins.run(gm.DELIA_ID, otherSong ? 'Other Song' : 'Middle of Nowhere', 'rejected');
  db.prepare(`INSERT INTO pitch_band_stats (account_id, platform_key, captured_at, feedbacks) VALUES (?, 'groover', '2026-07-13', 38)`).run(gm.DELIA_ID);
  const ev = db.prepare(`INSERT INTO pitch_status_events (id, account_id, platform_key, track_title, old_status, new_status, occurred_at)
    VALUES (?, ?, 'groover', ?, ?, ?, ?)`);
  ev.run('e1', gm.DELIA_ID, 'Middle of Nowhere', 'accepted', 'rejected', '2026-07-13T16:09:00.059Z');
  ev.run('e2', gm.DELIA_ID, null, 'rejected', 'accepted', '2026-06-12T15:40:30.229Z');
  db.prepare(`INSERT INTO stream_imports (id, account_id, service, row_count, created_at) VALUES ('s1', ?, 'groover', 2, ?)`).run(gm.DELIA_ID, NOW);
  // A Delia row on another platform must never move.
  ins.run(gm.DELIA_ID, 'Middle of Nowhere', 'accepted');
  db.prepare("UPDATE pitch_submissions SET platform_key = 'submithub' WHERE id = (SELECT MAX(id) FROM pitch_submissions)").run();
}
const owned = (db, id) => ({
  pitch: db.prepare("SELECT COUNT(*) n FROM pitch_submissions WHERE platform_key='groover' AND account_id=?").get(id).n,
  band: db.prepare('SELECT COUNT(*) n FROM pitch_band_stats WHERE account_id=?').get(id).n,
  events: db.prepare('SELECT COUNT(*) n FROM pitch_status_events WHERE account_id=?').get(id).n,
  imports: db.prepare('SELECT COUNT(*) n FROM stream_imports WHERE account_id=?').get(id).n,
});

test('groover move: moves all records once, logs them, and reverses', () => {
  const db = newDb();
  seedGroover(db);
  assert.equal(gm.planGrooverMove(db).total, 6);
  const out = runDataRepairs(db);
  assert.deepEqual(out.applied.map((a) => a.name), [gm.REPAIR_NAME]);
  assert.deepEqual(owned(db, gm.ELIAS_ID), { pitch: 2, band: 1, events: 2, imports: 1 });
  assert.deepEqual(owned(db, gm.DELIA_ID), { pitch: 0, band: 0, events: 0, imports: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_submissions WHERE platform_key='submithub' AND account_id=?").get(gm.DELIA_ID).n, 1);
  const moved = db.prepare("SELECT payload_json FROM pitch_submissions WHERE platform_key='groover'").all();
  assert.ok(moved.every((r) => JSON.parse(r.payload_json).movedFrom.accountId === gm.DELIA_ID));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM data_change_log WHERE change = ?").get(gm.REPAIR_NAME).n, 6);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM corrections WHERE kind='reassign' AND actor=?").get(gm.REPAIR_NAME).n, 1);
  assert.deepEqual(runDataRepairs(db).applied, []);

  db.exec('BEGIN'); const rev = gm.reverseGrooverMove(db); db.exec('COMMIT');
  assert.equal(rev.restored, 6);
  assert.deepEqual(owned(db, gm.DELIA_ID), { pitch: 2, band: 1, events: 2, imports: 1 });
  assert.ok(db.prepare("SELECT payload_json FROM pitch_submissions WHERE platform_key='groover'").all()
    .every((r) => JSON.parse(r.payload_json).movedFrom === undefined));
  assert.ok(db.prepare('SELECT reverted_at FROM corrections WHERE actor = ?').get(gm.REPAIR_NAME).reverted_at);
});

test('groover move refuses on another song, a collision, or absent artists', () => {
  let db = newDb();
  assert.equal(gm.planGrooverMove(db).reason, 'accounts-absent');
  const out = runDataRepairs(db);
  assert.ok(out.skipped.includes(gm.REPAIR_NAME));

  db = newDb();
  seedGroover(db, { otherSong: true });
  assert.equal(gm.planGrooverMove(db).reason, 'other-song:pitch_submissions');
  runDataRepairs(db);
  assert.equal(owned(db, gm.DELIA_ID).pitch, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM data_repairs WHERE name=?').get(gm.REPAIR_NAME).n, 0);

  db = newDb();
  seedGroover(db);
  db.prepare(`INSERT INTO pitch_band_stats (account_id, platform_key, captured_at, feedbacks) VALUES (?, 'groover', '2026-07-13', 1)`).run(gm.ELIAS_ID);
  assert.equal(gm.planGrooverMove(db).reason, 'collision');
});

test('063 D20 SQL disables only an enabled platform on an archived, data-less artist', () => {
  const db = newDb();
  acct(db, 'arch', 'Old', NOW);
  acct(db, 'archData', 'Old with data', NOW);
  acct(db, 'live', 'Live');
  const ap = db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, 'instagram', 'instagram', ?, ?)`);
  for (const a of ['arch', 'archData', 'live']) ap.run(a, NOW, NOW);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at)
    VALUES ('archData', 'instagram', 'instagram', '2026-01-01', ?)`).run(NOW);
  db.prepare("DELETE FROM schema_migrations WHERE name = '063_corrections_ledger.sql'").run();
  runMigrations(db);
  const en = (a) => db.prepare('SELECT enabled FROM account_platforms WHERE account_id = ?').get(a).enabled;
  assert.deepEqual([en('arch'), en('archData'), en('live')], [0, 1, 1]);
  assert.equal(db.prepare("SELECT old_value FROM data_change_log WHERE change='063_archived_leftovers'").get().old_value, '1');
});

test('held settings writes: plan, marker-gated apply, reverse', async () => {
  const active = new Set([hsw.ELIAS_ID, 'delia']);
  const base = {
    _revision: 7,
    scrapingPreferExact: false,
    captureSessionScopes: { [`${hsw.ELIAS_ID}:spotify`]: 'artist' },
    autoScrapePerArtist: { [hsw.DEBUG_ARTIST_ID]: false, [hsw.ELIAS_ID]: false },
  };
  const { patch, changes } = hsw.planHeldSettingsWrites(base, active);
  assert.deepEqual(changes.map((c) => c.decision), ['D16', 'D17', 'D20']);
  assert.equal(patch.scrapingPreferExact, true);
  assert.equal(patch.captureSessionScopes[`${hsw.ELIAS_ID}:apple`], 'artist');
  assert.equal(patch.captureSessionScopes[`${hsw.ELIAS_ID}:spotify`], 'artist');
  assert.deepEqual(patch.autoScrapePerArtist, { [hsw.ELIAS_ID]: false });
  // Guards: absent exactness key, owner-set Apple scope, a Debug key that is ON.
  assert.equal(hsw.planHeldSettingsWrites({
    captureSessionScopes: { [`${hsw.ELIAS_ID}:apple`]: 'shared' },
    autoScrapePerArtist: { [hsw.DEBUG_ARTIST_ID]: true },
  }, active).changes.length, 0);
  assert.equal(hsw.planHeldSettingsWrites(base, new Set()).changes.some((c) => c.decision === 'D17'), false);

  let disk = JSON.parse(JSON.stringify(base));
  const settingsStore = {
    loadSettings: () => JSON.parse(JSON.stringify(disk)),
    savePartialSettings: async (p, { expectedRevision }) => {
      if (expectedRevision !== disk._revision) { const e = new Error('stale'); e.code = 'STALE_REVISION'; throw e; }
      disk = JSON.parse(JSON.stringify({ ...disk, ...p, _revision: disk._revision + 1 }));
      return { success: true, revision: disk._revision };
    },
  };
  const accountsStore = { loadAccounts: () => ({ accounts: [{ id: hsw.ELIAS_ID }, { id: 'delia' }] }) };
  const file = path.join(BASE, 'settings.json');
  fs.writeFileSync(file, '{}');
  const r1 = await hsw.applyHeldSettingsWrites({ settingsStore, accountsStore, settingsFile: file });
  assert.equal(r1.applied, true);
  assert.equal(disk.scrapingPreferExact, true);
  assert.ok(disk[hsw.MARKER]);
  disk.scrapingPreferExact = false; // owner flips it back later
  const r2 = await hsw.applyHeldSettingsWrites({ settingsStore, accountsStore, settingsFile: file });
  assert.equal(r2.reason, 'already-applied');
  assert.equal(disk.scrapingPreferExact, false);
  disk.scrapingPreferExact = true;
  assert.equal((await hsw.reverseHeldSettingsWrites({ settingsStore })).reversed, true);
  assert.equal(disk.scrapingPreferExact, false);
  assert.equal(Object.prototype.hasOwnProperty.call(disk.captureSessionScopes, `${hsw.ELIAS_ID}:apple`), false);
  assert.equal(disk.autoScrapePerArtist[hsw.DEBUG_ARTIST_ID], false);
  assert.equal(disk[hsw.MARKER], undefined);
  assert.equal((await hsw.applyHeldSettingsWrites({ settingsStore, accountsStore, settingsFile: path.join(BASE, 'none.json') })).reason, 'fresh-install');
});
