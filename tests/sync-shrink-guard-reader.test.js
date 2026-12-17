'use strict';

// Release 18 sync safety net U4: the reader's shrink check (edition-sync-service
// createShrinkGuard, wired as edition-apply / service-edition-apply opts.guard).
//   warn (default)  the smaller copy applies; a warning is recorded
//                   (shrink-warnings.json) and journalled (E_EDITION_SHRINK)
//   enforce         that partition is refused and keeps its data; the other
//                   partitions still apply; the same head is not fetched again
//                   until a newer one, acceptShrink or keepCurrent
//   never checked   bundles, a reset, the user's released hold hashes, an
//                   accepted copy, a partition with no local rows
//   format scope    a format-1 -> 2 cutover (service rows leave the base) is
//                   counted in the new format and is never a shrink
// No network, no Electron, no live profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('shrink-guard-reader');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { createShrinkGuard, createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { partitionCounts } = require('../electron/v2/sync/sync-fingerprint');
const { evaluateShrink } = require('../electron/v2/sync/shrink-policy');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');

const NOW = '2026-10-20T12:00:00.000Z';
const LATER = '2026-10-21T12:00:00.000Z';
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
const PMAX = build.artistPartition(MAX);
const J = '{}';
const APPLY = { applyRoster: false, applySettings: false, now: NOW };
const ROSTER = { accounts: [{ id: MAX, name: 'Elias', platforms: {} }, { id: DELIA, name: 'Delia', platforms: {} }] };
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let n = 0;
function newMac(name) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db, name };
}
const outDir = (tag) => path.join(BASE, 'out', `${tag}-${++n}`);
const workDir = (tag) => path.join(BASE, 'work', `${tag}-${++n}`);

function day(i) { return new Date(Date.UTC(2026, 6, 1) + i * 86400000).toISOString().slice(0, 10); }
function seedTeam(db, { days = 30, spotify = 0 } = {}) {
  for (const [id, name] of [[MAX, 'Elias'], [DELIA, 'Delia']]) {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
  }
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
              VALUES ('rel-mel-1', ?, 'Song A', 'title:song a', ?, ?, ?)`).run(MAX, J, NOW, NOW);
  const snap = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                           VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < days; i++) snap.run(MAX, 'instagram', 'instagram', day(i), `${day(i)}T10:00:00.000Z`, 500 + i, J);
  for (let i = 0; i < 3; i++) snap.run(DELIA, 'tiktok', 'tiktok', day(i), `${day(i)}T10:00:00.000Z`, 70 + i, J);
  const pt = db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
                         VALUES ('rel-mel-1', ?, ?, ?, ?, ?)`);
  pt.run('youtube', day(0), 9, J, MAX);
  for (let i = 0; i < spotify; i++) pt.run('spotify', day(i), 100 + i, J, MAX);
}
const dropMaxDays = (db, keep) => db.prepare(`DELETE FROM daily_snapshots WHERE account_id = ? AND snapshot_date >= ?`).run(MAX, day(keep));
function edition(mac, { accountId = MAX, format = 1, seq = 1, now = NOW } = {}) {
  return build.buildEdition({ sourceDbPath: mac.file, partition: build.artistPartition(accountId), outDir: outDir('a'), now, format, minSeq: seq });
}
const maxSnaps = (db) => db.prepare('SELECT COUNT(*) n FROM daily_snapshots WHERE account_id = ?').get(MAX).n;

test('warn (default): the smaller copy applies, a warning is recorded and journalled, nothing is held', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, edition(w).filePath, APPLY)).ok, true);
  dropMaxDays(w.db, 5);
  const journal = [];
  const wd = workDir('warn');
  const g = createShrinkGuard({ workDir: wd, journal: (e) => journal.push(e), demotionPath: path.join(wd, 'demotion.json') });
  const res = await applyEdition(r.db, edition(w, { seq: 2, now: LATER }).filePath, { ...APPLY, guard: g.guard });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.status, 'applied');
  assert.equal(maxSnaps(r.db), 5, 'warn mode: the apply went ahead');
  assert.equal(res.shrink.mode, 'warn');
  assert.equal(res.shrink.lost, 25);
  assert.deepEqual(res.shrink.trips, ['series', 'table']);
  const warnings = g.warnings();
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].partition, PMAX);
  assert.equal(warnings[0].before, 32); // guarded tables: 30 snapshots, 1 point, 1 release
  assert.equal(warnings[0].after, 7);
  assert.equal(warnings[0].kind, 'artist');
  assert.deepEqual(g.blocks(), []);
  const j = journal.find((e) => e.code === 'E_EDITION_SHRINK');
  assert.ok(j);
  assert.equal(j.detail.mode, 'warn');
  assert.equal(j.partition, PMAX);
  assert.ok(!fs.existsSync(path.join(wd, 'demotion.json')), 'never puts the reader on hold');
  // keepCurrent on a warning dismisses it.
  assert.equal(g.keep(PMAX).ok, true);
  assert.deepEqual(g.warnings(), []);
});

test('enforce: the shrinking partition keeps its data (E_EDITION_SHRINK); another artist still applies', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, edition(w).filePath, APPLY)).ok, true);
  dropMaxDays(w.db, 5);
  const g = createShrinkGuard({ workDir: workDir('enf'), policy: { mode: 'enforce' } });
  const res = await applyEdition(r.db, edition(w, { seq: 2, now: LATER }).filePath, { ...APPLY, guard: g.guard });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_SHRINK');
  assert.equal(res.shrink.mode, 'enforce');
  assert.equal(maxSnaps(r.db), 30, 'this Mac keeps its data');
  assert.equal(r.db.prepare('SELECT applied_seq FROM edition_reader_state WHERE partition = ?').get(PMAX).applied_seq, 1);
  assert.equal(g.blocks().length, 1);
  const kit = await applyEdition(r.db, edition(w, { accountId: DELIA }).filePath, { ...APPLY, guard: g.guard });
  assert.equal(kit.ok, true, JSON.stringify(kit));
  // keepCurrent marks the block kept (still set aside).
  assert.equal(g.keep(PMAX).ok, true);
  assert.ok(g.blocks()[0].kept);
  assert.equal(g.keep('artist:nobody').error, 'E_NOT_FOUND');
  // A newer copy that no longer shrinks applies and clears the block.
  const snap = w.db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                             VALUES (?, 'instagram', 'instagram', ?, ?, 1, '{}')`);
  for (let i = 5; i < 31; i++) snap.run(MAX, day(i), `${day(i)}T10:00:00.000Z`);
  const next = await applyEdition(r.db, edition(w, { seq: 3, now: LATER }).filePath, { ...APPLY, guard: g.guard });
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(maxSnaps(r.db), 31);
  assert.deepEqual(g.blocks(), []);
});

test('exemptions: bundles, resets, released hold hashes, an accepted copy, and a partition with no local rows are never checked', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, edition(w).filePath, APPLY)).ok, true);
  dropMaxDays(w.db, 5);
  const small = edition(w, { seq: 2, now: LATER });
  const wd = workDir('ex');
  const demotionPath = path.join(wd, 'demotion.json');
  let resetting = false;
  const g = createShrinkGuard({ workDir: wd, demotionPath, policy: { mode: 'enforce' }, resetActive: () => resetting });
  const manifest = small.manifest;
  // bundle / reset (either seam)
  assert.equal(g.guard(r.db, manifest, [], { bundle: true }), null);
  assert.equal(g.guard(r.db, manifest, [], { reset: true }), null);
  resetting = true;
  assert.equal(g.guard(r.db, manifest, [], {}), null);
  resetting = false;
  assert.equal(g.guard(r.db, manifest, [], {}).block, true, 'without an exemption it blocks');
  // released hold hashes: the user already chose the team's data for these rows
  const hold = build.partitionContentHash({ db: r.db, schema: 'main', partition: PMAX, format: 1 }).hold_hash;
  fs.writeFileSync(demotionPath, JSON.stringify({ released: { holdHashes: { [PMAX]: hold } } }));
  assert.equal(g.guard(r.db, manifest, [], {}), null);
  assert.deepEqual(g.blocks(), [], 'an exempt copy clears its block');
  fs.writeFileSync(demotionPath, JSON.stringify({ released: { holdHashes: { [PMAX]: 'other' } } }));
  assert.equal(g.guard(r.db, manifest, [], { head: { partition_key: 'artist:srv', seq: 2, sha256: small.sha256 } }).block, true);
  // accepted: exactly that copy
  const acc = g.accept(PMAX);
  assert.equal(acc.ok, true);
  assert.equal(g.guard(r.db, manifest, [], {}), null);
  const res = await applyEdition(r.db, small.filePath, { ...APPLY, guard: g.guard });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(maxSnaps(r.db), 5);
  // no local rows: a first receive is never a shrink
  const fresh = newMac('fresh');
  assert.equal(g.guard(fresh.db, manifest, [], {}), null);
});

test('format scope: a format-1 -> 2 cutover (service rows leave the base) is not a shrink', async () => {
  const w = newMac('w');
  seedTeam(w.db, { spotify: 60 });
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, edition(w).filePath, APPLY)).ok, true);
  const v2 = edition(w, { format: 2, seq: 2, now: LATER });
  assert.equal(v2.manifest.tables.release_metric_points.rows, 1, 'only the youtube point stays in the base');
  // Counted in the OLD format the cutover would look like a big loss...
  const f1 = partitionCounts(r.db, 'main', PMAX, 1);
  const naive = {};
  for (const t of Object.keys(f1)) naive[t] = v2.manifest.tables[t] ? v2.manifest.tables[t].rows : 0;
  assert.equal(evaluateShrink({ before: f1, after: naive }).verdict, 'shrink');
  // ...the guard counts in the manifest's format and lets it through, even in enforce mode.
  const g = createShrinkGuard({ workDir: workDir('fmt'), policy: { mode: 'enforce' } });
  assert.equal(g.guard(r.db, v2.manifest, [], {}), null);
  const res = await applyEdition(r.db, v2.filePath, { ...APPLY, acceptFormat2: true, guard: g.guard });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(r.db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE platform_key = 'spotify'").get().n, 60, 'service rows stay');
});

test('org: an org copy that drops most applied artists trips the artists rule', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  w.db.prepare("INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES ('org-1', 'Team', 'team', ?, ?)").run(NOW, NOW);
  const r = newMac('r');
  const org1 = build.buildEdition({ sourceDbPath: w.file, partition: 'org', outDir: outDir('o'), now: NOW, format: 1, accounts: ROSTER, settings: {} });
  assert.equal((await applyEdition(r.db, org1.filePath, APPLY)).ok, true);
  assert.equal((await applyEdition(r.db, edition(w).filePath, APPLY)).ok, true);
  assert.equal((await applyEdition(r.db, edition(w, { accountId: DELIA }).filePath, APPLY)).ok, true);
  w.db.prepare('UPDATE accounts SET archived_at = ?').run(NOW);
  const org2 = build.buildEdition({ sourceDbPath: w.file, partition: 'org', outDir: outDir('o'), now: LATER, format: 1, minSeq: 2, accounts: { accounts: [] }, settings: {} });
  assert.deepEqual(org2.manifest.artists, []);
  const g = createShrinkGuard({ workDir: workDir('org'), policy: { mode: 'enforce' } });
  const res = await applyEdition(r.db, org2.filePath, { ...APPLY, guard: g.guard });
  assert.equal(res.code, 'E_EDITION_SHRINK');
  assert.deepEqual(res.shrink.trips, ['artists']);
  assert.equal(res.shrink.kind, 'org');
  assert.equal(maxSnaps(r.db), 30, 'the artists stay');
});

test('receiver + enforce: the blocked head is not fetched again; acceptShrink lets exactly it apply', async () => {
  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: {
    'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true },
    'install-r': { id: 'dev-r', publicKey: 'x', writer: false },
  } });
  const w = newMac('w');
  seedTeam(w.db);
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: w.file,
    recordBuilt: (res) => build.recordBuiltEdition(w.db, res),
    workDir: path.join(BASE, 'work-pub'),
    getAccounts: () => ROSTER,
    getSettings: () => ({ workspaceName: 't' }),
  });
  await pub.publishNow();
  const r = newMac('r');
  let recv = null;
  const g = createShrinkGuard({ workDir: workDir('recv'), policy: { mode: 'enforce' }, clearSkip: (k) => recv.clearSkip(k) });
  recv = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => r.db,
    statePath: path.join(BASE, 'r-shrink-state.json'),
    applyOptions: { applyRoster: false, applySettings: false, guard: g.guard },
  });
  assert.equal((await recv.checkNow()).status, 'ok');
  dropMaxDays(w.db, 5);
  await pub.publishNow();
  const downloads = () => relay.calls.filter((c) => c === 'download:editions').length;
  const res = await recv.checkNow();
  assert.equal(res.status, 'partial');
  assert.equal(maxSnaps(r.db), 30);
  const blocked = g.blocks();
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].partition, PMAX);
  assert.ok(blocked[0].serverKey && blocked[0].sha256, 'the entry names the server head');
  const st = recv.status().partitions[blocked[0].serverKey];
  assert.equal(st.skipHead.code, 'E_EDITION_SHRINK');
  const d1 = downloads();
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(downloads(), d1, 'the same head is not fetched again');
  assert.equal(g.accept(PMAX).ok, true);
  assert.equal(recv.status().partitions[blocked[0].serverKey].skipHead, null, 'accept forgets the set-aside head');
  const after = await recv.checkNow();
  assert.equal(after.status, 'ok', JSON.stringify(after));
  assert.equal(maxSnaps(r.db), 5, 'the accepted copy applied');
  assert.deepEqual(g.blocks(), []);
});

test('service API: shrink records and verify failures in status(); accept / keep; the pause gate stops publishing', async () => {
  const db = newMac('svc').db;
  let paused = null;
  const service = createEditionSyncService({
    relay: createFakeEditionRelay(),
    getIdentity: async () => null,
    getDb: () => db,
    workDir: workDir('svc'),
    env: { SA_SERVICE_EDITIONS: '0', SA_TEAM_CAPTURE: '0' },
    pauseGate: () => paused,
  });
  assert.equal(typeof service.acceptShrink, 'function');
  assert.equal(typeof service.keepCurrent, 'function');
  const st = service.status();
  assert.deepEqual(st.shrinkBlocks, []);
  assert.deepEqual(st.shrinkWarnings, []);
  assert.deepEqual(st.verifyFailures, []);
  assert.equal(service.acceptShrink(PMAX).error, 'E_NOT_FOUND');
  assert.equal(service.keepCurrent(PMAX).error, 'E_NOT_FOUND');
  paused = { code: 'E_SYNC_PAUSED', reason: 'test' };
  const p = await service.publishNow();
  assert.equal(p.status, 'skipped');
  assert.equal(p.reason, 'paused');
  assert.equal(service.notifyDataChanged(), undefined);
  await service.stop();
});
