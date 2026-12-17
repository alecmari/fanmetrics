'use strict';

// PLAN-TEAM-SYNC U4: the format-2 parity gate, equivalent to edition-parity.test.js.
//
// A COPY of the frozen clone fixture is migrated and acts as the owner's Mac.
// It publishes format 2: the org, one base edition per artist (no service rows)
// and one service edition per (artist x service) that has rows. A fresh reader
// applies org, then the SERVICE editions, then the bases (so every base apply
// runs the §1.4 re-ensure over refs it already holds). The read models the
// screens use must then be deepStrictEqual on writer and reader, every service
// partition must hash the same on both, and a forced org + base re-apply must
// change nothing (service partitions survive both).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

if (!HAVE_CLONE_FIXTURE) {
  test('format-2 parity gate (clone fixture)', { skip: CLONE_FIXTURE_SKIP }, () => {});
  return;
}

const BASE = makeTempBase('ts-u4-parity');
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
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { applyServiceEdition } = require('../electron/v2/sync/service-edition-apply');
const sfh = require('../electron/v2/sync/service-hash');

const NOW = '2026-09-28T18:00:00.000Z';
const WRITER = path.join(BASE, 'writer.sqlite');
const READER = path.join(BASE, 'reader.sqlite');
const OUT = path.join(BASE, 'out');

for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(CLONE_FIXTURE + suffix)) fs.copyFileSync(CLONE_FIXTURE + suffix, WRITER + suffix);
}
bootstrap(WRITER);
closeDatabase();

const ACCOUNTS = (() => {
  const db = new DatabaseSync(WRITER, { readOnly: true });
  try {
    return { accounts: db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY id').all().map((a) => ({ id: a.id, name: a.name, platforms: {} })), revision: 1 };
  } finally { db.close(); }
})();
const ARTIST_IDS = ACCOUNTS.accounts.map((a) => a.id);
const SETTINGS = { workspaceName: 'Parity Workspace' };

function servicePartitionsWithRows() {
  const db = new DatabaseSync(WRITER, { readOnly: true });
  try {
    const out = [];
    for (const id of ARTIST_IDS) {
      for (const svc of reg.SERVICES) {
        const h = svcBuild.servicePartitionHash(db, id, svc);
        if (Object.values(h.tables).some((t) => t.rows > 0)) out.push({ id, svc });
      }
    }
    return out;
  } finally { db.close(); }
}

const orgEd = build.buildEdition({ sourceDbPath: WRITER, partition: 'org', outDir: OUT, accounts: ACCOUNTS, settings: SETTINGS, now: NOW, format: 2 });
const baseEds = ARTIST_IDS.map((id) => build.buildEdition({ sourceDbPath: WRITER, partition: build.artistPartition(id), outDir: OUT, now: NOW, format: 2 }));
const SVC = servicePartitionsWithRows();
const svcEds = SVC.map(({ id, svc }) => svcBuild.buildServiceEdition({ sourceDbPath: WRITER, accountId: id, service: svc, seq: 1, baseSeq: 0, lease: { leaseId: 'seed', fence: 1 }, senderDeviceId: 'dev-owner', outDir: OUT, now: NOW }));

bootstrap(READER);

test('format 2 splits every artist row exactly once between base and service editions', () => {
  assert.ok(SVC.length > 0, 'fixture has streaming rows');
  const db = new DatabaseSync(WRITER, { readOnly: true });
  try {
    for (const [i, id] of ARTIST_IDS.entries()) {
      for (const t of reg.TRAVEL_ARTIST) {
        if (!build._internal.tableExists(db, 'main', t)) continue;
        const all = db.prepare(`SELECT COUNT(*) n FROM (${reg.partitionRule(t).sql}) WHERE account_id = ?`).get(id).n;
        const inBase = (baseEds[i].manifest.tables[t] || { rows: 0 }).rows;
        const inSvc = svcEds.filter((e, k) => SVC[k].id === id).reduce((s, e) => s + ((e.manifest.tables[t] || { rows: 0 }).rows), 0);
        assert.equal(inBase + inSvc, all, `${t} for ${id}`);
      }
    }
  } finally { db.close(); }
  for (const e of svcEds) assert.ok(e.sizeBytes < build.MAX_EDITION_BYTES);
  // eslint-disable-next-line no-console
  console.log(`# ${svcEds.length} service editions: ${svcEds.map((e) => `${e.partition.split(':')[2]} ${(e.sizeBytes / 1024).toFixed(0)} KB`).join(', ')}`);
});

test('apply into a fresh reader: a service edition waits for its artist; org, bases, services, then bases again', async () => {
  const db = getDb();
  const early = await applyServiceEdition(db, svcEds[0].filePath, { now: NOW });
  assert.equal(early.code, 'E_SERVICE_NO_ARTIST', JSON.stringify(early));
  const o = await applyEdition(db, orgEd.filePath, { expectedSha256: orgEd.sha256, now: NOW, acceptFormat2: true });
  assert.equal(o.ok, true, JSON.stringify(o));
  for (const e of baseEds) {
    const r = await applyEdition(db, e.filePath, { expectedSha256: e.sha256, now: NOW, acceptFormat2: true });
    assert.equal(r.ok, true, `${e.partition} ${JSON.stringify(r)}`);
  }
  for (const e of svcEds) {
    const r = await applyServiceEdition(db, e.filePath, { expectedSha256: e.sha256, now: NOW });
    assert.equal(r.ok, true, `${e.partition} ${JSON.stringify(r)}`);
  }
  // A base apply over held service partitions (the §1.4 re-ensure runs on every ref).
  for (const e of baseEds) {
    const r = await applyEdition(db, e.filePath, { now: NOW, acceptFormat2: true, force: true });
    assert.equal(r.ok, true, `${e.partition} ${JSON.stringify(r)}`);
    assert.ok(r.refsEnsured && r.refsEnsured.kept > 0, `${e.partition} kept its refs`);
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('every service partition hashes the same on writer and reader', () => {
  const w = new DatabaseSync(WRITER, { readOnly: true });
  try {
    for (const { id, svc } of SVC) {
      assert.equal(svcBuild.servicePartitionHash(getDb(), id, svc).content_hash, svcBuild.servicePartitionHash(w, id, svc).content_hash, `${id}:${svc}`);
    }
  } finally { w.close(); }
});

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
  delete brief.notesGoals;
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

function pitchIdsToUids(models, uidOf) {
  const pl = models.playlisting;
  if (pl && Array.isArray(pl.submissions)) {
    models.playlisting = { ...pl, submissions: pl.submissions.map((s) => ({ ...s, id: uidOf.get(s.id), twinIds: (s.twinIds || []).map((i) => uidOf.get(i)) })) };
  }
  return models;
}

function readModelsOn(dbPath, t) {
  closeDatabase();
  const db = bootstrap(dbPath);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
  try {
    // Pitch ids are local to each Mac (migration 091): compare pitches by uid.
    const uidOf = new Map(db.prepare('SELECT id, pitch_uid FROM pitch_submissions').all().map((r) => [r.id, r.pitch_uid]));
    return Object.fromEntries(ARTIST_IDS.map((id) => [id, pitchIdsToUids(runReadModels(db, id), uidOf)]));
  } finally {
    t.mock.timers.reset();
  }
}

test('read models are deepStrictEqual on the writer and the format-2 reader', (t) => {
  const onWriter = readModelsOn(WRITER, t);
  const onReader = readModelsOn(READER, t);
  for (const id of ARTIST_IDS) {
    for (const key of Object.keys(onWriter[id])) assert.deepStrictEqual(onReader[id][key], onWriter[id][key], `${key} differs for ${id}`);
  }
});

// Pitch identity (migration 091): integer pitch ids are local, pitch_uid names
// a pitch on every Mac, so the pitches and the twin-merge log (base) name the
// same pitches by uid on writer and reader.
test('pitch uids and the twin-merge log name the same pitches on writer and reader', () => {
  const ROWS = 'SELECT pitch_uid, account_id, platform_key, curator_name, playlist_name, track_title, date_pitched FROM pitch_submissions ORDER BY account_id, pitch_uid';
  const LOG = `SELECT l.repair, l.role, l.group_base_uid, l.original_uid, p.curator_name, p.track_title, p.date_pitched
                 FROM pitch_twin_merge_log l LEFT JOIN pitch_submissions p ON p.account_id = l.account_id AND p.pitch_uid = l.group_base_uid
                ORDER BY l.repair, l.original_uid`;
  const w = new DatabaseSync(WRITER, { readOnly: true });
  const r = new DatabaseSync(READER, { readOnly: true });
  try {
    assert.equal(w.prepare('SELECT COUNT(*) n FROM pitch_submissions WHERE pitch_uid IS NULL').get().n, 0, 'writer backfilled every uid');
    assert.deepStrictEqual(r.prepare(ROWS).all(), w.prepare(ROWS).all());
    if (build._internal.tableExists(w, 'main', 'pitch_twin_merge_log')) assert.deepStrictEqual(r.prepare(LOG).all(), w.prepare(LOG).all());
  } finally { w.close(); r.close(); }
});

function contentOf(db) {
  const out = {};
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG]) {
    if (!build._internal.tableExists(db, 'main', t)) continue;
    out[t] = reg.isServiceTable(t) ? sfh.hashServiceRows(db, 'main', t).sha256_canonical : build._internal.hashTable(db, 'main', t).sha256_canonical;
  }
  return out;
}

test('forced org and base re-applies change nothing and keep every service partition', async () => {
  closeDatabase();
  const db = bootstrap(READER);
  const before = contentOf(db);
  const svcStates = () => db.prepare("SELECT partition, applied_seq, content_hash FROM edition_reader_state WHERE partition LIKE 'artist:%:%' ORDER BY partition").all().map((r) => ({ ...r }));
  const statesBefore = svcStates();
  assert.equal(statesBefore.length, SVC.length);
  const o = await applyEdition(db, orgEd.filePath, { now: NOW, acceptFormat2: true, force: true, applyRoster: false, applySettings: false });
  assert.equal(o.ok, true, JSON.stringify(o));
  for (const e of baseEds) assert.equal((await applyEdition(db, e.filePath, { now: NOW, acceptFormat2: true, force: true })).ok, true);
  for (const e of svcEds) assert.equal((await applyServiceEdition(db, e.filePath, { now: NOW })).status, 'unchanged');
  assert.deepEqual(contentOf(db), before);
  assert.deepEqual(svcStates(), statesBefore);
  closeDatabase();
});
