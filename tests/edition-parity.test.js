'use strict';

// PLAN-SYNC-1.7 U3 + U7 parity gate.
//
// A COPY of the frozen clone fixture is migrated to head and acts as the
// writer. Editions for every artist plus the org are built from it and applied
// into a fresh, migrated, empty reader DB. The read models the screens use then
// run on BOTH databases with the clock pinned, and must be deepStrictEqual.
// The original fixture is never opened for writing (copied first).
//
// Also covered: unchanged data -> no new edition; applying twice -> no change;
// reader-local rows (journal_notes, saved_investigations) survive; a crash
// inside the apply transaction leaves the previous state; the §11 compat matrix;
// an org edition that drops an artist removes only that artist's rows; the
// roster sidecar reaches accounts.json without the purge path; only the display
// settings subset travels (no secrets, no scheduler keys).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

// This is the FORMAT-1 gate: pin the team-sync flags off whatever the
// environment says (with SA_SERVICE_EDITIONS + SA_TEAM_CAPTURE on, builds
// default to format 2; tests/team-sync-u4-parity.test.js is that gate).
delete process.env.SA_SERVICE_EDITIONS;
delete process.env.SA_TEAM_CAPTURE;

if (!HAVE_CLONE_FIXTURE) {
  test('edition parity gate (clone fixture)', { skip: CLONE_FIXTURE_SKIP }, () => {});
  return;
}

const BASE = makeTempBase('edition-parity');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');
const reg = require('../electron/v2/sync/edition-tables');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');

const NOW = '2026-09-28T18:00:00.000Z';
const WRITER = path.join(BASE, 'writer.sqlite');
const READER = path.join(BASE, 'reader.sqlite');
const OUT = path.join(BASE, 'out');

// ---- writer: copy the fixture (with its WAL sidecars) and migrate the COPY ----
for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(CLONE_FIXTURE + suffix)) fs.copyFileSync(CLONE_FIXTURE + suffix, WRITER + suffix);
}
bootstrap(WRITER);
closeDatabase();

function writerRoster() {
  const db = new DatabaseSync(WRITER, { readOnly: true });
  try {
    const accounts = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY id').all().map((a) => {
      const platforms = {};
      for (const p of db.prepare('SELECT platform_key, enabled, config_json FROM account_platforms WHERE account_id = ?').all(a.id)) {
        let cfg = {};
        try { cfg = JSON.parse(p.config_json || '{}') || {}; } catch (_) { cfg = {}; }
        platforms[p.platform_key] = { ...cfg, enabled: !!p.enabled, cachedApiId: 'must-not-travel' };
      }
      return { id: a.id, name: a.name, platforms, localOnlyField: 'x' };
    });
    return { accounts, revision: 1 };
  } finally { db.close(); }
}

const ACCOUNTS = writerRoster();
const ARTIST_IDS = ACCOUNTS.accounts.map((a) => a.id);
const SETTINGS = {
  workspaceName: 'Parity Workspace',
  facebookManualFollowers: { x: 1 },
  scrapingPreferExact: true,
  apifyToken: 'SECRET-never-travels',
  autoScrapeEnabled: true,
  uiTheme: 'dusk',
};

// ---- build + apply ------------------------------------------------------------
const first = build.buildAllEditions({ sourceDbPath: WRITER, outDir: OUT, accounts: ACCOUNTS, settings: SETTINGS, now: NOW });

bootstrap(READER);
const readerDb = getDb();
const applied = [];
const orgEdition = first.built.find((e) => e.partition === build.ORG_PARTITION);
const artistEditions = first.built.filter((e) => e.partition !== build.ORG_PARTITION);

function snapshot(db) {
  const out = {};
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG, 'journal_notes', 'saved_investigations', 'edition_reader_state']) {
    if (build._internal.tableExists(db, 'main', t)) out[t] = build._internal.hashTable(db, 'main', t);
  }
  return out;
}

test('builds one edition per active artist plus the org, each well under 45 MB', () => {
  assert.equal(first.unchanged.length, 0);
  assert.deepEqual(first.built.map((e) => e.partition).sort(), [...ARTIST_IDS.map(build.artistPartition), 'org'].sort());
  for (const e of first.built) {
    assert.equal(e.seq, 1);
    assert.ok(e.sizeBytes > 0 && e.sizeBytes < build.MAX_EDITION_BYTES, `${e.partition} ${e.sizeBytes}`);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
    assert.ok(fs.existsSync(e.filePath));
    assert.equal(e.manifest.format, 1);
    // The writer's head is the newest migration this tree ships (065 in 1.6, 070 with the 1.7 foundation).
    assert.equal(e.manifest.writer_head, fs.readdirSync(path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema')).filter((f) => f.endsWith('.sql')).sort().pop());
    // ...and the head is not just the newest file name: every 1.7 file (066-070) really ran on the writer.
    const ledger = new DatabaseSync(WRITER, { readOnly: true });
    try {
      for (const f of fs.readdirSync(path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema')).filter((x) => /^(06[6-9]|070)_.*\.sql$/.test(x))) {
        assert.ok(ledger.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(f), `${f} has no schema_migrations row`);
      }
    } finally { ledger.close(); }
    for (const t of Object.keys(e.manifest.tables)) assert.notEqual(reg.classify(t), 'LOCAL_ONLY', t);
    // eslint-disable-next-line no-console
    console.log(`# edition ${e.partition}: ${(e.sizeBytes / 1048576).toFixed(2)} MB gz, ${Object.values(e.manifest.tables).reduce((s, t) => s + t.rows, 0)} rows`);
  }
  const art = artistEditions[0].manifest;
  assert.ok(Object.keys(art.as_of).length > 0, 'as_of per source is filled from capture timestamps');
});

test('an edition over the size ceiling is refused, and no file is left behind', () => {
  const dir = path.join(BASE, 'too-big');
  assert.throws(
    () => build.buildEdition({ sourceDbPath: WRITER, partition: artistEditions[0].partition, outDir: dir, maxBytes: 1024, force: true }),
    (e) => e.code === 'E_EDITION_TOO_LARGE' && e.sizeBytes > 1024,
  );
  assert.equal(fs.existsSync(dir), false);
});

test('the org sidecars carry the sanitised roster and only the display settings subset', () => {
  const sc = orgEdition.manifest.sidecars;
  assert.deepEqual(sc.roster.accounts.map((a) => a.id), [...ARTIST_IDS].sort());
  for (const a of sc.roster.accounts) {
    assert.equal(a.localOnlyField, undefined);
    for (const p of Object.values(a.platforms)) assert.equal(p.cachedApiId, undefined);
  }
  assert.deepEqual(sc.settings, { workspaceName: 'Parity Workspace', facebookManualFollowers: { x: 1 }, scrapingPreferExact: true });
  for (const k of build.EDITION_SETTINGS_KEYS) assert.ok(require('../electron/workspace-transfer').TRANSFERABLE_SETTINGS_KEYS.includes(k));
});

test('editions apply into a fresh reader: org first, then every artist', async () => {
  for (const e of [orgEdition, ...artistEditions]) {
    const r = await applyEdition(readerDb, e.filePath, { expectedSha256: e.sha256, now: NOW });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.status, 'applied');
    applied.push(r);
  }
  const accountsJson = JSON.parse(fs.readFileSync(path.join(BASE, 'accounts.json'), 'utf8'));
  assert.deepEqual(accountsJson.accounts.map((a) => a.id).sort(), [...ARTIST_IDS].sort());
  const settingsJson = JSON.parse(fs.readFileSync(path.join(BASE, 'settings.json'), 'utf8'));
  assert.equal(settingsJson.workspaceName, 'Parity Workspace');
  assert.equal(settingsJson.apifyToken, undefined);
  assert.equal(settingsJson.autoScrapeEnabled, undefined);
  const st = readerDb.prepare('SELECT partition, applied_seq FROM edition_reader_state ORDER BY partition').all();
  assert.equal(st.length, first.built.length);
});

// ---- read-model parity -----------------------------------------------------------
function runReadModels(db, accountId) {
  const dash = require('../electron/v2/read-models/dashboard-read-model');
  const ph = require('../electron/v2/read-models/post-history-read-model');
  const aud = require('../electron/v2/read-models/audience-read-model');
  const disc = require('../electron/v2/read-models/discography-read-model');
  const pl = require('../electron/v2/read-models/playlisting-read-model');
  const roi = require('../electron/v2/read-models/pitch-roi-read-model');
  const pf = require('../electron/v2/read-models/playlist-followers-read-model');
  const rw = require('../electron/v2/read-models/release-windows-read-model');
  const cx = require('../electron/v2/read-models/capture-extras-read-model');
  const wb = require('../electron/v2/read-models/weekly-brief-read-model');
  const releases = db.prepare('SELECT id FROM releases WHERE account_id = ? ORDER BY id LIMIT 12').all(accountId).map((r) => r.id);
  const brief = wb.loadWeeklyBrief(db, { accountId, now: NOW, role: 'reader' });
  delete brief.notesGoals; // journal / goals / tasks are LOCAL_ONLY by owner decision
  return {
    dashboard: dash.loadDashboard(accountId),
    postHistory: ph.loadPostHistory(accountId, { limit: 500 }),
    postHistoryTop: ph.loadPostHistory(accountId, { limit: 100, sort: 'views' }),
    audienceDemographics: aud.loadAudienceDemographics(accountId, {}),
    audienceGeo: aud.loadAudienceGeo(accountId, {}),
    releaseGeoAll: aud.loadReleaseGeoAll(accountId, {}),
    audiencePooled: aud.loadPooled(accountId, {}),
    audienceReadings: aud.loadAudienceReadings(accountId, {}),
    discography: disc.loadDiscography(accountId, {}),
    streamsByService: disc.loadStreamsByService(accountId, {}),
    releaseDetail: releases.map((id) => disc.loadReleaseDetail(accountId, id)),
    releaseDiscovery: releases.map((id) => cx.loadReleaseDiscovery(accountId, id)),
    platformMilestones: cx.loadPlatformMilestones(accountId),
    placements: cx.loadArtistPlacements(accountId),
    playlisting: pl.loadPlaylisting(accountId, {}),
    pitchRoi: roi.loadPitchRoi(accountId, {}),
    playlistFollowers: pf.loadPlaylistFollowerTrends(accountId),
    releaseWindows: rw.listReleaseWindows(accountId, {}),
    weeklyBrief: brief,
  };
}

function readModelsOn(dbPath, t) {
  closeDatabase();
  const db = bootstrap(dbPath);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
  try {
    return Object.fromEntries(ARTIST_IDS.map((id) => [id, runReadModels(db, id)]));
  } finally {
    t.mock.timers.reset();
  }
}

// The weekly brief is compared WHOLE, collection status included (coverage,
// steady, ledger, grade/lastRun/device): each artist edition carries the
// writer's collection facts (065 edition_collection_facts), so the reader's
// status reads exactly as the writer's. Only notesGoals is dropped (above):
// journal / goals / tasks are LOCAL_ONLY by owner decision.
test('read models are deepStrictEqual on the writer and the reader', (t) => {
  const probes = [];
  t.after(() => {
    // The brief really carries collection status (so the comparison is not vacuous).
    const all = probes.join('\n');
    assert.match(all, /"lastRun":\{"at":"20/, 'some brief card shows a last run');
    assert.match(all, /"device":"this Mac"/, 'some brief card names the collecting Mac');
  });
  const onWriter = readModelsOn(WRITER, t);
  const onReader = readModelsOn(READER, t);
  for (const id of ARTIST_IDS) {
    assert.ok(onWriter[id].postHistory.total > 0 || onWriter[id].discography, 'fixture has data');
    probes.push(JSON.stringify(onWriter[id].weeklyBrief));
    for (const key of Object.keys(onWriter[id])) {
      assert.deepStrictEqual(onReader[id][key], onWriter[id][key], `${key} differs for ${id}`);
    }
  }
});

// ---- idempotency, local rows, crash ------------------------------------------------
test('unchanged data builds no new edition once the build is recorded', () => {
  closeDatabase();
  const w = new DatabaseSync(WRITER);
  try { for (const e of first.built) build.recordBuiltEdition(w, e); } finally { w.close(); }
  const again = build.buildAllEditions({ sourceDbPath: WRITER, outDir: path.join(BASE, 'out2'), accounts: ACCOUNTS, settings: SETTINGS, now: NOW });
  assert.deepEqual(again.built, []);
  assert.equal(again.unchanged.length, first.built.length);
});

test('applying twice changes nothing; a forced re-apply is byte-identical; reader-local rows survive', async () => {
  closeDatabase();
  const db = bootstrap(READER);
  const artist = ARTIST_IDS[0];
  db.prepare("INSERT INTO journal_notes (id, account_id, scope_type, body, created_at, updated_at) VALUES ('boss-note', ?, 'artist', 'boss only', ?, ?)").run(artist, NOW, NOW);
  db.prepare("INSERT INTO saved_investigations (id, account_id, name, family, created_at, updated_at) VALUES ('boss-q', ?, 'Why?', 'growth', ?, ?)").run(artist, NOW, NOW);
  const before = snapshot(db);
  const e = artistEditions.find((x) => x.partition === build.artistPartition(artist));
  const r1 = await applyEdition(db, e.filePath, { now: NOW });
  assert.equal(r1.status, 'unchanged');
  assert.deepStrictEqual(snapshot(db), before);
  const r2 = await applyEdition(db, e.filePath, { now: NOW, force: true });
  assert.equal(r2.status, 'applied', JSON.stringify(r2));
  assert.deepStrictEqual(snapshot(db), before);
  assert.equal(db.prepare("SELECT body FROM journal_notes WHERE id = 'boss-note'").get().body, 'boss only');
  assert.ok(db.prepare("SELECT 1 FROM saved_investigations WHERE id = 'boss-q'").get());
});

test('a crash inside the apply transaction leaves the previous state', async () => {
  const db = getDb();
  const before = snapshot(db);
  const e = artistEditions[0];
  const r = await applyEdition(db, e.filePath, { now: '2030-01-01T00:00:00.000Z', force: true, onBeforeCommit: () => { throw new Error('simulated crash'); } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_EDITION_APPLY');
  assert.deepStrictEqual(snapshot(db), before);
  assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1, 'foreign keys restored');
});

test('a tampered edition file is refused before anything changes', async () => {
  const db = getDb();
  const before = snapshot(db);
  const r = await applyEdition(db, orgEdition.filePath, { expectedSha256: '0'.repeat(64), force: true });
  assert.equal(r.code, 'E_EDITION_HASH');
  assert.deepStrictEqual(snapshot(db), before);
});

test('pitch_status_events.acknowledged_at is reader-local: the reader\'s value survives a re-apply', async () => {
  const db = getDb();
  const withEvents = artistEditions.find((e) => (e.manifest.tables.pitch_status_events || {}).rows > 0);
  assert.ok(withEvents, 'fixture has pitch status events');
  const accountId = build.partitionAccountId(withEvents.partition);
  const rows = db.prepare('SELECT id, acknowledged_at FROM pitch_status_events WHERE account_id = ? ORDER BY id LIMIT 2').all(accountId);
  assert.equal(rows.length, 2);
  db.prepare('UPDATE pitch_status_events SET acknowledged_at = ? WHERE id = ?').run('2031-01-01T00:00:00.000Z', rows[0].id);
  db.prepare('UPDATE pitch_status_events SET acknowledged_at = NULL WHERE id = ?').run(rows[1].id);
  const r = await applyEdition(db, withEvents.filePath, { now: NOW, force: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(rows[0].id).acknowledged_at, '2031-01-01T00:00:00.000Z');
  assert.equal(db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(rows[1].id).acknowledged_at, null);
  // A row the reader did not have arrives with the writer's value.
  db.prepare('DELETE FROM pitch_status_events WHERE id = ?').run(rows[1].id);
  const r2 = await applyEdition(db, withEvents.filePath, { now: NOW, force: true });
  assert.equal(r2.ok, true);
  assert.equal(db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(rows[1].id).acknowledged_at, rows[1].acknowledged_at);
  assert.deepEqual(require('../electron/v2/sync/edition-tables').readerLocalColumns('pitch_status_events'), ['acknowledged_at', 'seen']);
});

// ---- §11 compat matrix ---------------------------------------------------------------
test('compat matrix: same head, reader older additive, reader older breaking, reader newer breaking', async () => {
  const db = getDb();
  const outC = path.join(BASE, 'compat');
  const head = build.buildEdition({ sourceDbPath: WRITER, partition: 'org', outDir: outC, accounts: ACCOUNTS, settings: SETTINGS, force: true, now: NOW });
  const same = await applyEdition(db, head.filePath, { force: true, applyRoster: false, applySettings: false });
  assert.equal(same.ok, true, JSON.stringify(same));
  // 091 (pitch uid) is breaking and is the newest file, so the additive gap is
  // pinned below it: a 090 writer read by a 063 reader (064-090 all additive).
  const head90 = build.buildEdition({ sourceDbPath: WRITER, partition: 'org', outDir: path.join(outC, '090'), accounts: ACCOUNTS, settings: SETTINGS, force: true, writerHead: '090_file_types_flyer_logo_bio.sql', now: NOW });
  const olderAdditive = await applyEdition(db, head90.filePath, { force: true, readerHead: '063_corrections_ledger.sql', applyRoster: false, applySettings: false });
  assert.equal(olderAdditive.ok, true, JSON.stringify(olderAdditive));
  const before = snapshot(db);
  const olderBreaking = await applyEdition(db, head.filePath, { force: true, readerHead: '059_release_windows.sql' });
  assert.equal(olderBreaking.ok, false);
  assert.equal(olderBreaking.code, 'E_EDITION_COMPAT');
  assert.equal(olderBreaking.reason, 'reader_behind_breaking');
  assert.equal(olderBreaking.firstBreaking, '060_pitch_twin_merge.sql');
  const oldWriter = build.buildEdition({ sourceDbPath: WRITER, partition: 'org', outDir: path.join(outC, 'old'), accounts: ACCOUNTS, settings: SETTINGS, force: true, writerHead: '059_release_windows.sql', now: NOW });
  const newerBreaking = await applyEdition(db, oldWriter.filePath, { force: true });
  assert.equal(newerBreaking.ok, false);
  assert.equal(newerBreaking.reason, 'writer_behind_breaking');
  assert.deepStrictEqual(snapshot(db), before);
});

// ---- dropped artist ---------------------------------------------------------------------
test('an org edition that drops an artist removes only that artist\'s rows', async () => {
  assert.ok(ARTIST_IDS.length >= 2, 'fixture has two artists');
  const [keep, drop] = ARTIST_IDS;
  closeDatabase();
  const w = new DatabaseSync(WRITER);
  try { w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, drop); } finally { w.close(); }
  const org2 = build.buildEdition({ sourceDbPath: WRITER, partition: 'org', outDir: path.join(BASE, 'drop'), accounts: ACCOUNTS, settings: SETTINGS, now: NOW });
  assert.ok(org2 && org2.seq === 2, 'a changed org builds seq 2');
  assert.deepEqual(org2.manifest.artists, [build.artistPartition(keep)]);

  const db = bootstrap(READER);
  db.prepare("INSERT INTO journal_notes (id, account_id, scope_type, body, created_at, updated_at) VALUES ('drop-note', ?, 'artist', 'stays', ?, ?)").run(drop, NOW, NOW);
  const count = (id) => Object.fromEntries(['posts', 'daily_snapshots', 'releases', 'pitch_submissions'].map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE account_id = ?`).get(id).n]));
  const keepBefore = count(keep);
  assert.ok(Object.values(count(drop)).some((n) => n > 0), 'dropped artist had rows');
  const r = await applyEdition(db, org2.filePath, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.dropped, [build.artistPartition(drop)]);
  for (const t of reg.TRAVEL_ARTIST) {
    const rule = build._internal.qualifyRule(reg.partitionRule(t).sql, 'main');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM (${rule}) WHERE account_id = ?`).get(drop).n, 0, `${t} still has dropped rows`);
  }
  assert.deepEqual(count(keep), keepBefore);
  assert.equal(db.prepare("SELECT body FROM journal_notes WHERE id = 'drop-note'").get().body, 'stays');
  const accountsJson = JSON.parse(fs.readFileSync(path.join(BASE, 'accounts.json'), 'utf8'));
  assert.deepEqual(accountsJson.accounts.map((a) => a.id), [keep]);
  assert.equal(fs.existsSync(path.join(BASE, 'tombstones.json')), false, 'no tombstone: the purge path never ran');
  closeDatabase();
});
