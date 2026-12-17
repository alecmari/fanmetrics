'use strict';

// Release 18 sync safety net U3: the post-apply verify inside the apply
// transaction (edition-apply verifyApplied, service-edition-apply
// verifyServiceApplied), and the receiver's skip of a head that failed it.
//   (a) containment: every edition row is in this Mac's data after the swap
//   (c) row counts: the partition holds at least the manifest's rows
//   (b) hold hash vs the signed manifest.fingerprint (warn only by default)
// A tamper (the test-only opts._afterInsert seam) rolls the apply back and the
// current data stays. Legitimate differences (reader-written columns, reader
// extras, claimed moved rows, format-2 service rows, org editions) pass.
// No network, no Electron, no live profile: temp DBs and a fake relay.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('verify-post-apply');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const reg = require('../electron/v2/sync/edition-tables');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { applyServiceEdition } = require('../electron/v2/sync/service-edition-apply');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');

const NOW = '2026-10-20T12:00:00.000Z';
const LATER = '2026-10-21T12:00:00.000Z';
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
const J = '{}';
const APPLY = { applyRoster: false, applySettings: false, now: NOW };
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

function seedArtist(db, id, name) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
}
function seedRelease(db, { id, account, title }) {
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, account, title, `title:${title.toLowerCase()}`, J, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
}
function point(db, { release, account, platform, at, streams }) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
              VALUES (?, ?, ?, ?, ?, ?)`).run(release, platform, at, streams, J, account);
}
function snap(db, { account, platform, date, followers }) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform, date, `${date}T10:00:00.000Z`, followers, J);
}
function post(db, { account, platform, ext }) {
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform, ext, `${account}:${platform}:${ext}`, NOW, J);
}
function pitchEvent(db, { id, account }) {
  db.prepare(`INSERT INTO pitch_status_events (id, account_id, platform_key, new_status, occurred_at)
              VALUES (?, ?, 'groover', 'accepted', ?)`).run(id, account, NOW);
}
function seedTeam(db) {
  seedArtist(db, MAX, 'Elias');
  seedArtist(db, DELIA, 'Delia');
  seedRelease(db, { id: 'rel-mel-1', account: MAX, title: 'Song A' });
  seedRelease(db, { id: 'rel-kit-1', account: DELIA, title: 'Kel Song' });
  post(db, { account: MAX, platform: 'instagram', ext: 'p1' });
  post(db, { account: MAX, platform: 'instagram', ext: 'p2' });
  post(db, { account: DELIA, platform: 'tiktok', ext: 'k1' });
  for (let d = 1; d <= 5; d++) snap(db, { account: MAX, platform: 'instagram', date: `2026-10-0${d}`, followers: 500 + d });
  snap(db, { account: DELIA, platform: 'tiktok', date: '2026-10-01', followers: 70 });
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: '2026-10-01', streams: 100 });
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'youtube', at: '2026-10-01', streams: 9 });
  point(db, { release: 'rel-kit-1', account: DELIA, platform: 'spotify', at: '2026-10-01', streams: 300 });
  pitchEvent(db, { id: 'pe-mel-1', account: MAX });
}

function artistEdition(mac, { accountId = MAX, format = 1, seq = 1, now = NOW } = {}) {
  return build.buildEdition({ sourceDbPath: mac.file, partition: build.artistPartition(accountId), outDir: outDir('a'), now, format, minSeq: seq });
}
const ROSTER = { accounts: [{ id: MAX, name: 'Elias', platforms: {} }, { id: DELIA, name: 'Delia', platforms: {} }] };
function orgEdition(mac, { seq = 1 } = {}) {
  return build.buildEdition({ sourceDbPath: mac.file, partition: build.ORG_PARTITION, outDir: outDir('o'), now: NOW, format: 1, minSeq: seq, accounts: ROSTER, settings: { workspaceName: 'T' } });
}

// Everything an apply could touch, byte for byte.
function rowsOf(db) {
  const out = {};
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG, 'edition_reader_state', 'journal_notes']) {
    if (build._internal.tableExists(db, 'main', t)) out[t] = JSON.stringify(db.prepare(`SELECT * FROM main.${t} ORDER BY rowid`).all());
  }
  return out;
}

// A copy of an edition file whose manifest is patched (fingerprint is signed
// with the file, never part of the content hash).
function withManifest(filePath, patch) {
  const raw = zlib.gunzipSync(fs.readFileSync(filePath));
  const tmp = path.join(BASE, `patch-${++n}.sqlite`);
  fs.writeFileSync(tmp, raw);
  const db = new DatabaseSync(tmp);
  const m = JSON.parse(db.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json);
  db.prepare(`UPDATE ${build.MANIFEST_TABLE} SET json = ?`).run(JSON.stringify({ ...m, ...patch }));
  db.close();
  const out = path.join(BASE, `patched-${++n}.sqlite.gz`);
  fs.writeFileSync(out, zlib.gzipSync(fs.readFileSync(tmp)));
  return out;
}

const dropNewestSnapshot = (db) => db.prepare('DELETE FROM main.daily_snapshots WHERE rowid = (SELECT MAX(rowid) FROM main.daily_snapshots WHERE account_id = ?)').run(MAX);
const editOneSnapshot = (db) => db.prepare('UPDATE main.daily_snapshots SET followers = followers + 1 WHERE rowid = (SELECT MIN(rowid) FROM main.daily_snapshots WHERE account_id = ?)').run(MAX);

test('tamper: a row dropped after the insert rolls the apply back (E_EDITION_VERIFY); this Mac keeps its data', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  const first = await applyEdition(r.db, artistEdition(w).filePath, APPLY);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.verify.checked, true);
  assert.deepEqual(first.verify.warnings, []);
  snap(w.db, { account: MAX, platform: 'instagram', date: '2026-10-06', followers: 600 });
  const before = rowsOf(r.db);
  const res = await applyEdition(r.db, artistEdition(w, { seq: 2, now: LATER }).filePath, { ...APPLY, _afterInsert: dropNewestSnapshot });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_VERIFY');
  assert.equal(res.verify.check, 'containment');
  assert.equal(res.verify.table, 'daily_snapshots');
  assert.equal(res.verify.mode, 'enforce');
  assert.deepEqual(rowsOf(r.db), before, 'the transaction rolled back');
  assert.equal(Number(r.db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
});

test('tamper: a value edited after the insert rolls the apply back', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  const before = rowsOf(r.db);
  const res = await applyEdition(r.db, artistEdition(w).filePath, { ...APPLY, _afterInsert: editOneSnapshot });
  assert.equal(res.code, 'E_EDITION_VERIFY');
  assert.equal(res.verify.check, 'containment');
  assert.deepEqual(rowsOf(r.db), before);
});

test('warn mode: the same tamper applies and is reported, never thrown', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  const res = await applyEdition(r.db, artistEdition(w).filePath, { ...APPLY, verify: { containment: 'warn' }, _afterInsert: dropNewestSnapshot });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.status, 'applied');
  const checks = res.verify.warnings.map((x) => x.check).sort();
  // Integrated with Lane P: the edition now carries the signed fingerprint, so
  // the hold check (b) sees the dropped row as well.
  assert.deepEqual(checks, ['containment', 'hold', 'rows']);
  assert.ok(res.verify.warnings.every((x) => x.mode === 'warn' && (x.check === 'hold' || x.table === 'daily_snapshots')));
});

test('passes: the reader-written columns (a dismissed pitch callout) are this Mac\'s own', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, artistEdition(w).filePath, APPLY)).ok, true);
  r.db.prepare("UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE id = 'pe-mel-1'").run(NOW);
  snap(w.db, { account: MAX, platform: 'instagram', date: '2026-10-06', followers: 600 });
  const res = await applyEdition(r.db, artistEdition(w, { seq: 2, now: LATER }).filePath, APPLY);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(res.verify.warnings, []);
  const ev = r.db.prepare("SELECT seen, acknowledged_at FROM pitch_status_events WHERE id = 'pe-mel-1'").get();
  assert.equal(ev.seen, 1);
  assert.equal(ev.acknowledged_at, NOW);
  // The same columns rewritten after the insert are never compared.
  const res2 = await applyEdition(r.db, artistEdition(w, { seq: 3, now: LATER }).filePath, {
    ...APPLY, force: true, _afterInsert: (db) => db.prepare("UPDATE main.pitch_status_events SET seen = 1, acknowledged_at = 'x'").run(),
  });
  assert.equal(res2.ok, true, JSON.stringify(res2));
});

test('passes: this Mac\'s extras (another artist, journal notes, local rows) never fail containment', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  seedArtist(r.db, DELIA, 'Delia');
  seedRelease(r.db, { id: 'rel-kit-1', account: DELIA, title: 'Kel Song' });
  r.db.prepare(`INSERT INTO release_metric_points (id, release_id, platform_key, captured_at, streams, payload_json, account_id)
                VALUES (9001, 'rel-kit-1', 'spotify', '2026-10-02', 5, '{}', ?)`).run(DELIA);
  const res = await applyEdition(r.db, artistEdition(w).filePath, APPLY);
  assert.equal(res.ok, true, JSON.stringify(res));
  const postId = r.db.prepare("SELECT id FROM posts WHERE external_post_id = 'p1'").get().id;
  r.db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at)
                VALUES ('jn1', ?, 'post', ?, 'note', ?, ?)`).run(MAX, String(postId), NOW, NOW);
  snap(w.db, { account: MAX, platform: 'instagram', date: '2026-10-06', followers: 600 });
  const again = await applyEdition(r.db, artistEdition(w, { seq: 2, now: LATER }).filePath, APPLY);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(again.verify.warnings, []);
  assert.equal(r.db.prepare('SELECT COUNT(*) n FROM release_metric_points WHERE account_id = ?').get(DELIA).n, 1);
});

test('passes: rows claimed from another artist\'s older copy (a move) verify', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, artistEdition(w, { accountId: MAX }).filePath, APPLY)).ok, true);
  assert.equal((await applyEdition(r.db, artistEdition(w, { accountId: DELIA }).filePath, APPLY)).ok, true);
  // The writer moves Delia's post to Elias, keeping its id.
  w.db.prepare("UPDATE posts SET account_id = ? WHERE external_post_id = 'k1'").run(MAX);
  const res = await applyEdition(r.db, artistEdition(w, { accountId: MAX, seq: 2, now: LATER }).filePath, { ...APPLY, claimMovedRows: true });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.movedRows && res.movedRows[build.artistPartition(DELIA)], 'a row was claimed');
  assert.deepEqual(res.verify.warnings, []);
});

test('passes: a format-2 base edition keeps this Mac\'s service rows and verifies its base rows', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const r = newMac('r');
  seedTeam(r.db);
  point(r.db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 140 });
  const svcBefore = r.db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE account_id = ? AND platform_key = 'spotify'").get(MAX).n;
  const res = await applyEdition(r.db, artistEdition(w, { format: 2 }).filePath, { ...APPLY, acceptFormat2: true });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.format, 2);
  assert.deepEqual(res.verify.warnings, []);
  assert.equal(r.db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE account_id = ? AND platform_key = 'spotify'").get(MAX).n, svcBefore);
  // A tampered base row still fails under format 2.
  const r2 = newMac('r2');
  const bad = await applyEdition(r2.db, artistEdition(w, { format: 2 }).filePath, { ...APPLY, acceptFormat2: true, _afterInsert: (db) => db.prepare("DELETE FROM main.release_metric_points WHERE platform_key = 'youtube'").run() });
  assert.equal(bad.code, 'E_EDITION_VERIFY');
});

test('passes: an org edition (org rows sanitized after the insert are not compared)', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  // A name with a control character: sanitizeOrgRows rewrites it after the insert.
  w.db.prepare("INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES ('org-1', ?, 'team', ?, ?)").run('Team\u0007 Name', NOW, NOW);
  const r = newMac('r');
  const res = await applyEdition(r.db, orgEdition(w).filePath, APPLY);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.verify.checked, true);
  assert.deepEqual(res.verify.warnings, []);
  assert.equal(r.db.prepare("SELECT name FROM organizations WHERE id = 'org-1'").get().name, 'Team Name');
  const r2 = newMac('r2');
  const bad = await applyEdition(r2.db, orgEdition(w).filePath, { ...APPLY, _afterInsert: (db) => db.prepare("UPDATE main.organizations SET slug = 'other'").run() });
  assert.equal(bad.code, 'E_EDITION_VERIFY');
});

test('hold check: a matching signed fingerprint is silent, a wrong one only warns, an old manifest without one runs (a)+(c) only', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const ed = artistEdition(w);
  const hold = build.partitionContentHash({ sourceDbPath: w.file, partition: build.artistPartition(MAX), format: 1 }).hold_hash;
  const good = withManifest(ed.filePath, { fingerprint: { v: 1, hold_hash: hold, tables: {}, app_version: 't' } });
  const wrong = withManifest(ed.filePath, { fingerprint: { v: 1, hold_hash: 'f'.repeat(64), tables: {}, app_version: 't' } });

  const a = newMac('a');
  const ra = await applyEdition(a.db, good, APPLY);
  assert.equal(ra.ok, true, JSON.stringify(ra));
  assert.deepEqual(ra.verify.warnings, [], 'the reader holds exactly the writer\'s rows');

  const b = newMac('b');
  const rb = await applyEdition(b.db, wrong, APPLY);
  assert.equal(rb.ok, true, 'a hold mismatch never stops an apply by default');
  assert.deepEqual(rb.verify.warnings.map((x) => [x.check, x.mode]), [['hold', 'warn']]);

  const c = newMac('c');
  const rc = await applyEdition(c.db, wrong, { ...APPLY, verify: { hold: 'enforce' } });
  assert.equal(rc.code, 'E_EDITION_VERIFY');
  assert.equal(rc.verify.check, 'hold');

  const d = newMac('d');
  const rd = await applyEdition(d.db, ed.filePath, { ...APPLY, verify: { hold: 'enforce' } });
  assert.equal(rd.ok, true, 'no fingerprint: the hold check does not run');
  const d2 = newMac('d2');
  const rd2 = await applyEdition(d2.db, ed.filePath, { ...APPLY, _afterInsert: dropNewestSnapshot });
  assert.equal(rd2.code, 'E_EDITION_VERIFY', 'containment still runs on an old manifest');
});

test('service edition: a tamper rolls back; the untouched apply verifies', async () => {
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  point(zoe.db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 120 });
  const ed = svcBuild.buildServiceEdition({ sourceDbPath: zoe.file, accountId: MAX, service: 'spotify', seq: 1, baseSeq: 0, lease: { leaseId: 'l1', fence: 1 }, senderDeviceId: 'dev-zoe', outDir: outDir('svc'), now: NOW });
  const boss = newMac('boss');
  seedTeam(boss.db);
  const before = rowsOf(boss.db);
  const bad = await applyServiceEdition(boss.db, ed.filePath, { now: NOW, _afterInsert: (db) => db.prepare("DELETE FROM main.release_metric_points WHERE platform_key = 'spotify' AND captured_at = '2026-10-02'").run() });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_EDITION_VERIFY');
  assert.deepEqual(rowsOf(boss.db), before);
  const ok = await applyServiceEdition(boss.db, ed.filePath, { now: NOW });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(ok.verify.warnings, []);
});

test('receiver: a head that failed verify is not downloaded again; a newer seq (or clearSkip) is', async () => {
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
    workDir: path.join(BASE, 'work-w'),
    getAccounts: () => ROSTER,
    getSettings: () => ({ workspaceName: 't' }),
  });
  await pub.publishNow();
  const r = newMac('r');
  let tamper = true;
  const journal = [];
  const before = [];
  const recv = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => r.db,
    statePath: path.join(BASE, 'r-verify-state.json'),
    applyOptions: { applyRoster: false, applySettings: false, _afterInsert: (db, m) => { if (tamper && m.partition === build.artistPartition(MAX)) dropNewestSnapshot(db); } },
    journal: (e) => journal.push(e),
    beforeApply: async ({ heads }) => { before.push(heads.map((h) => h.partition_key).sort()); },
  });
  const downloads = () => relay.calls.filter((c) => c === 'download:editions').length;
  const first = await recv.checkNow();
  assert.equal(first.status, 'partial');
  const maxKey = Object.keys(recv.status().partitions).find((k) => recv.status().partitions[k].lastError);
  assert.ok(maxKey);
  const st = recv.status().partitions[maxKey];
  assert.equal(st.lastError.code, 'E_EDITION_VERIFY');
  assert.equal(st.skipHead.code, 'E_EDITION_VERIFY');
  assert.equal(st.skipHead.partition, build.artistPartition(MAX));
  assert.ok(journal.some((e) => e.code === 'E_EDITION_VERIFY' && e.kind === 'verify'));
  assert.equal(before.length, 1, 'one pre-apply call for the new heads');
  const d1 = downloads();

  // The same head: never fetched again, still reported.
  for (let i = 0; i < 3; i++) {
    const again = await recv.checkNow();
    assert.equal(again.status, 'partial');
  }
  assert.equal(downloads(), d1, 'no re-download loop');
  assert.equal(recv.status().partitions[maxKey].lastError.code, 'E_EDITION_VERIFY');
  assert.equal(before.length, 1, 'a set-aside head is not new');

  // clearSkip re-offers the same head (the tamper is gone): it applies.
  tamper = false;
  assert.equal(recv.clearSkip(build.artistPartition(MAX)), 1);
  const cleared = await recv.checkNow();
  assert.equal(cleared.status, 'ok', JSON.stringify(cleared));
  assert.equal(recv.status().partitions[maxKey].skipHead, null);

  // A newer seq that fails is set aside; the one after it applies.
  tamper = true;
  snap(w.db, { account: MAX, platform: 'instagram', date: '2026-10-06', followers: 600 });
  await pub.publishNow();
  assert.equal((await recv.checkNow()).status, 'partial');
  const d2 = downloads();
  await recv.checkNow();
  assert.equal(downloads(), d2);
  tamper = false;
  snap(w.db, { account: MAX, platform: 'instagram', date: '2026-10-07', followers: 610 });
  await pub.publishNow();
  const last = await recv.checkNow();
  assert.equal(last.status, 'ok', JSON.stringify(last));
  assert.equal(downloads(), d2 + 1);
  assert.equal(r.db.prepare("SELECT COUNT(*) n FROM daily_snapshots WHERE account_id = ? AND snapshot_date = '2026-10-07'").get(MAX).n, 1);
});

test('receiver: a declined head is skipped without a download (E_EDITION_DECLINED)', async () => {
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
    workDir: path.join(BASE, 'work-w2'),
    getAccounts: () => ROSTER,
    getSettings: () => ({ workspaceName: 't' }),
  });
  await pub.publishNow();
  const r = newMac('r');
  const journal = [];
  const declinedKeys = new Set();
  const recv = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => r.db,
    statePath: path.join(BASE, 'r-declined-state.json'),
    applyOptions: { applyRoster: false, applySettings: false },
    journal: (e) => journal.push(e),
    isDeclined: (k) => declinedKeys.has(k),
  });
  const artistKeys = [...relay.heads.keys()].filter((k) => k !== 'org');
  for (const k of artistKeys) declinedKeys.add(k);
  const res = await recv.checkNow();
  assert.equal(res.status, 'partial');
  assert.equal(relay.calls.filter((c) => c === 'download:editions').length, 1, 'only the org head was fetched');
  for (const k of artistKeys) assert.equal(recv.status().partitions[k].lastError.code, 'E_EDITION_DECLINED');
  assert.ok(journal.some((e) => e.code === 'E_EDITION_DECLINED'));
  assert.equal(r.db.prepare('SELECT COUNT(*) n FROM posts').get().n, 0);
});
