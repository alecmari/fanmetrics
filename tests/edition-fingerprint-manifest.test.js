'use strict';

// Release 18 safety net U3: the manifest fingerprint. An optional SIGNED
// manifest field (it rides inside the edition file) that is NOT part of
// content_hash, so an older reader ignores it and content hashes are unchanged.
// Local only: temp DBs, no network, no Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('edition-fingerprint');
installElectronStub(BASE);
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const apply = require('../electron/v2/sync/edition-apply');

const NOW = '2026-10-01T00:00:00Z';
let n = 0;
function freshDb(tag) {
  n += 1;
  const file = path.join(BASE, `${tag}-${n}.db`);
  bootstrap(file);
  closeDatabase();
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}
function seed(db) {
  db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run('acct-x', 'tiktok', 'tiktok', 'p1', 'ck-p1', NOW);
  db.prepare('INSERT INTO releases (id,account_id,title,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('rel-1', 'acct-x', 'Song', 'title:song', '{}', NOW, NOW);
  for (const [p, d] of [['spotify', '2026-09-29'], ['spotify', '2026-09-30'], ['tiktok', '2026-09-30']]) {
    db.prepare('INSERT INTO daily_snapshots (account_id,platform_key,base_platform,snapshot_date,followers,scraped_at) VALUES (?,?,?,?,?,?)')
      .run('acct-x', p, p, d, 10, `${d}T12:00:00Z`);
  }
  db.prepare('INSERT INTO release_metric_points (release_id,account_id,platform_key,captured_at,streams,payload_json) VALUES (?,?,?,?,?,?)')
    .run('rel-1', 'acct-x', 'spotify', '2026-09-30T00:00:00Z', 5, '{}');
}
function manifestOf(filePath) {
  const tmp = path.join(BASE, `m-${(n += 1)}.sqlite`);
  fs.writeFileSync(tmp, zlib.gunzipSync(fs.readFileSync(filePath)));
  const db = new DatabaseSync(tmp, { readOnly: true });
  try { return JSON.parse(db.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json); } finally { db.close(); }
}
const pkgVersion = require('../package.json').version;

for (const format of [1, 2]) {
  test(`format ${format} artist edition: the signed manifest carries the fingerprint, outside content_hash`, () => {
    const { file, db } = freshDb(`a${format}`);
    seed(db);
    db.close();
    const out = path.join(BASE, `out-a${format}`);
    const r = build.buildEdition({ sourceDbPath: file, partition: 'artist:acct-x', outDir: out, format, now: NOW });
    const m = r.manifest;
    assert.deepEqual(manifestOf(r.filePath), m, 'the fingerprint is in the edition file (covered by the signature)');
    const fp = m.fingerprint;
    assert.equal(fp.v, 1);
    // 1.9: a v3 hold hash travels with the v2 tag (build.wireHold); the digest is the same.
    assert.equal(fp.hold_hash, build.wireHold(r.holdHash));
    assert.equal(fp.app_version, pkgVersion);
    assert.deepEqual(Object.keys(fp.tables), Object.keys(m.tables).sort());
    for (const [t, v] of Object.entries(m.tables)) {
      // Hold rows: in format 2 a release only service rows point at is not in
      // the hold (1.8.3 hold v2), so the fingerprint counts it out.
      assert.equal(fp.tables[t].rows, format === 2 && t === 'releases' ? 0 : v.rows, t);
      assert.match(fp.tables[t].sha256_hold, /^[0-9a-f]{64}$/);
    }
    if (format === 2) assert.ok(fp.hold_hash.startsWith(build.HOLD_V2_PREFIX), 'on the wire: the v2 tag');
    if (format === 2) assert.ok(r.holdHash.startsWith(build.HOLD_V3_PREFIX), 'stored on this Mac: the v3 tag');
    // content_hash: identical to the hash-only path (which never builds a manifest) ...
    const h = build.partitionContentHash({ sourceDbPath: file, partition: 'artist:acct-x', format });
    assert.equal(m.content_hash, h.content_hash);
    assert.equal(fp.hold_hash, build.wireHold(h.hold_hash));
    // ... and to the canonical formula over the manifest's tables (no fingerprint input).
    const extras = build._internal.artistExtras(m.collection && m.collection.sha256);
    assert.equal(build._internal.contentHash(m.partition, m.tables, extras, format), m.content_hash);
    // A different fingerprint (another app version) leaves content_hash as it was,
    // so an unchanged partition is still "unchanged" for the next build.
    const r2 = build.buildEdition({ sourceDbPath: file, partition: 'artist:acct-x', outDir: out, format, now: NOW, force: true, appVersion: '0.0.0-other' });
    assert.equal(r2.manifest.fingerprint.app_version, '0.0.0-other');
    assert.equal(r2.manifest.content_hash, m.content_hash);
    const { fingerprint: _a, ...restA } = m;
    const { fingerprint: _b, ...restB } = r2.manifest;
    assert.deepEqual({ ...restB, seq: restA.seq }, restA, 'nothing else in the manifest moves');
  });
}

test('org edition: fingerprint present, content_hash unchanged', () => {
  const { file, db } = freshDb('org');
  seed(db);
  db.close();
  const r = build.buildEdition({ sourceDbPath: file, partition: 'org', outDir: path.join(BASE, 'out-org'), format: 2, now: NOW, accounts: { accounts: [] }, settings: {} });
  assert.equal(r.manifest.fingerprint.hold_hash, r.holdHash);
  assert.ok(!r.holdHash.startsWith(build.HOLD_V2_PREFIX), 'org keeps hold v1');
  assert.ok(!r.holdHash.startsWith(build.HOLD_V3_PREFIX), 'org keeps hold v1 (no v3 tag either)');
  const h = build.partitionContentHash({ sourceDbPath: file, partition: 'org', format: 2, accounts: { accounts: [] }, settings: {} });
  assert.equal(r.manifest.content_hash, h.content_hash);
});

test('a reader applies an edition that carries the fingerprint (older readers ignore unknown keys)', async () => {
  const W = freshDb('w');
  seed(W.db);
  W.db.close();
  const r = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-x', outDir: path.join(BASE, 'out-apply'), format: 1, now: NOW });
  assert.ok(r.manifest.fingerprint);
  const R = freshDb('r');
  try {
    R.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
    const res = await apply.applyEdition(R.db, r.filePath, { applyRoster: false, applySettings: false });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.status, 'applied');
    assert.equal(R.db.prepare('SELECT COUNT(*) n FROM posts').get().n, 1);
  } finally { R.db.close(); }
});

test('service edition: fingerprint covers the service tables and the release refs; content_hash unchanged', () => {
  const { file, db } = freshDb('svc');
  seed(db);
  db.close();
  const r = svcBuild.buildServiceEdition({ sourceDbPath: file, accountId: 'acct-x', service: 'spotify', seq: 1, baseSeq: 0, outDir: path.join(BASE, 'out-svc'), now: NOW, appVersion: '9.9.9' });
  const m = r.manifest;
  assert.deepEqual(manifestOf(r.filePath), m);
  assert.equal(m.fingerprint.v, 1);
  assert.equal(m.fingerprint.app_version, '9.9.9');
  assert.equal(m.fingerprint.hold_hash, m.content_hash);
  assert.deepEqual(m.fingerprint.tables[svcBuild.REFS_TABLE], { rows: m.refs.rows, sha256_hold: m.refs.sha256 });
  assert.equal(m.fingerprint.tables.daily_snapshots.rows, 2);
  const live = new DatabaseSync(file, { readOnly: true });
  try { assert.equal(svcBuild.servicePartitionHash(live, 'acct-x', 'spotify').content_hash, m.content_hash); } finally { live.close(); }
});
