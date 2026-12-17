'use strict';

// PLAN-TEAM-SYNC U4: service edition build + apply, and the format-2 base apply.
// Synthetic Macs: one migrated template DB, copied per Mac (small files).
// Pins (plan §6): 10-15 plus the brief's data-loss pins:
//   - a teammate's Elias x Spotify replaces only Elias x Spotify rows on a receiver;
//     Delia, other services and every social row stay byte-identical;
//   - an owner base format-2 edition leaves every streaming row untouched, and a
//     base edition carrying a service row is refused (E_EDITION_ROWS);
//   - two senders' partitions in either order give the same database;
//   - re-apply is idempotent; local integer ids never collide;
//   - release refs: remap + union, new, tombstoned, id clash, base re-ensure;
//   - the writer Mac receiving its own partition is a no-op;
//   - flag off: format 1 everywhere, a format-1 reader refuses format 2.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-u4');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const reg = require('../electron/v2/sync/edition-tables');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { applyServiceEdition } = require('../electron/v2/sync/service-edition-apply');
const sfh = require('../electron/v2/sync/service-hash');

const NOW = '2026-10-19T12:00:00.000Z';
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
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

// ---- seeding --------------------------------------------------------------------
const J = '{}';
function seedArtist(db, id, name) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
}
function seedRelease(db, { id, account, title, payload = {} }) {
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, account, title, `title:${title.toLowerCase()}`, JSON.stringify(payload), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
}
function point(db, { release, account, platform, at, streams }) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
              VALUES (?, ?, ?, ?, ?, ?)`).run(release, platform, at, streams, J, account);
}
function snap(db, { account, platform, date, followers }) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform.replace(/_\d+$/, ''), date, `${date}T10:00:00.000Z`, followers, J);
}
function geo(db, { account, platform, at, name, listeners }) {
  db.prepare(`INSERT INTO audience_geo (account_id, platform_key, captured_at, scope, code, name, listeners, source, payload_json)
              VALUES (?, ?, ?, 'country', '', ?, ?, 'extension', ?)`).run(account, platform, at, name, listeners, J);
}
function streamImport(db, { id, account, service, hash }) {
  db.prepare(`INSERT INTO stream_imports (id, account_id, service, file_hash, row_count, error_count, payload_json, created_at)
              VALUES (?, ?, ?, ?, 1, 0, ?, ?)`).run(id, account, service, hash, J, NOW);
}
function post(db, { account, platform, ext }) {
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform, ext, `${account}:${platform}:${ext}`, NOW, J);
}
function amazonPitch(db, { account, key, date }) {
  db.prepare(`INSERT INTO amazon_album_pitches (account_id, album_key, pitch_date, captured_at, source, payload_json)
              VALUES (?, ?, ?, ?, 'extension', ?)`).run(account, key, date, NOW, J);
}

// The team's shared starting point: both artists, their catalog, social rows,
// and some streaming history of every kind.
function seedTeam(db, { spotifyStreams = 100 } = {}) {
  seedArtist(db, MAX, 'Elias');
  seedArtist(db, DELIA, 'Delia');
  seedRelease(db, { id: 'rel-mel-1', account: MAX, title: 'Song A', payload: { titleAliases: ['song a'] } });
  seedRelease(db, { id: 'rel-mel-2', account: MAX, title: 'Song B' });
  seedRelease(db, { id: 'rel-kit-1', account: DELIA, title: 'Kel Song' });
  post(db, { account: MAX, platform: 'instagram', ext: 'p1' });
  post(db, { account: DELIA, platform: 'tiktok', ext: 'k1' });
  snap(db, { account: MAX, platform: 'instagram', date: '2026-10-01', followers: 500 });
  snap(db, { account: MAX, platform: 'spotify', date: '2026-10-01', followers: 50 });
  snap(db, { account: DELIA, platform: 'spotify', date: '2026-10-01', followers: 70 });
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: '2026-10-01', streams: spotifyStreams });
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'applemusic', at: '2026-10-01', streams: 40 });
  point(db, { release: 'rel-mel-2', account: MAX, platform: 'youtube', at: '2026-10-01', streams: 9 });
  point(db, { release: 'rel-kit-1', account: DELIA, platform: 'spotify', at: '2026-10-01', streams: 300 });
  geo(db, { account: MAX, platform: 'spotify', at: '2026-10-01', name: 'Germany', listeners: 10 });
  geo(db, { account: MAX, platform: 'instagram', at: '2026-10-01', name: 'Germany', listeners: 4 });
  geo(db, { account: DELIA, platform: 'apple', at: '2026-10-01', name: 'France', listeners: 6 });
  streamImport(db, { id: 'imp-max-sp-1', account: MAX, service: 'spotify', hash: 'h1' });
  amazonPitch(db, { account: MAX, key: 'album-1', date: '2026-09-01' });
}

// A teammate's new Elias x Spotify capture on top of the shared start.
function captureMaxSpotify(db, { day = '2026-10-02', streams = 120, newRelease = false } = {}) {
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: day, streams });
  snap(db, { account: MAX, platform: 'spotify', date: day, followers: 55 });
  geo(db, { account: MAX, platform: 'spotify', at: day, name: 'Spain', listeners: 3 });
  if (newRelease) {
    seedRelease(db, { id: 'rel-mel-new', account: MAX, title: 'Song New', payload: { adamIds: ['9001'], artworkUrl: 'https://example.invalid/a.jpg' } });
    point(db, { release: 'rel-mel-new', account: MAX, platform: 'spotify', at: day, streams: 7 });
  }
}

// ---- comparison helpers ---------------------------------------------------------
// Every travelling row OUTSIDE (account, service), byte for byte (ids included).
function outsideRows(db, accountId, service) {
  const out = {};
  for (const t of reg.TRAVEL_ARTIST) {
    let where = '';
    let params = [];
    if (reg.isServiceTable(t)) {
      where = `WHERE rowid NOT IN (SELECT row_id FROM (${build._internal.qualifyRule(reg.partitionRule(t).svcSql, 'main')}) WHERE account_id = ? AND svc = ?)`;
      params = [accountId, service];
    }
    out[t] = JSON.stringify(db.prepare(`SELECT * FROM main.${t} ${where} ORDER BY rowid`).all(...params));
  }
  return out;
}
// Every service-owned row of every partition, byte for byte (ids included).
function serviceRowsExact(db) {
  const out = {};
  for (const t of Object.keys({ ...reg.SERVICE_TABLES, ...reg.SERVICE_FIXED_TABLES })) {
    const rule = build._internal.qualifyRule(reg.partitionRule(t).svcSql, 'main');
    out[t] = JSON.stringify(db.prepare(`SELECT * FROM main.${t} WHERE rowid IN (SELECT row_id FROM (${rule}) WHERE svc IS NOT NULL) ORDER BY rowid`).all());
  }
  return out;
}
// The whole travelling content, surrogate-free for service tables (so two Macs
// with different local rowids compare equal).
function contentOf(db) {
  const out = {};
  for (const t of reg.TRAVEL_ARTIST) {
    out[t] = reg.isServiceTable(t) ? sfh.hashServiceRows(db, 'main', t).sha256_canonical : build._internal.hashTable(db, 'main', t).sha256_canonical;
  }
  return out;
}
// The sender holds head seq - 1 (review F2: a build must sit on the local head).
function holdHead(mac, partition, seq) {
  if (seq < 1) return;
  mac.db.prepare(`INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, content_hash) VALUES (?, ?, ?, 'x', 'x')
                  ON CONFLICT(partition) DO UPDATE SET applied_seq = excluded.applied_seq`).run(partition, seq, NOW);
}
function svcEdition(mac, { accountId = MAX, service = 'spotify', seq = 1, device = 'dev-zoe', lease = 'lease-1', fence = 1 } = {}) {
  holdHead(mac, `artist:${accountId}:${service}`, seq - 1);
  return svcBuild.buildServiceEdition({ sourceDbPath: mac.file, accountId, service, seq, baseSeq: seq - 1, lease: { leaseId: lease, fence }, senderDeviceId: device, outDir: outDir('svc'), now: NOW });
}

// ---- tests ---------------------------------------------------------------------------
test('flag off: builds stay format 1 with no kind; a format-1 reader refuses a format-2 edition and keeps its data', async () => {
  assert.equal(build.EDITION_FORMAT, 1);
  // Release 18 fix round 3: RECEIVE is on with no environment; the explicit
  // environment pair still turns it off. What a Mac BUILDS stays format 1
  // until the team cutover (team-flags.baseEditionFormat), never the switch.
  assert.equal(build.serviceEditionsEnabled({}), true);
  assert.equal(build.serviceEditionsEnabled({ SA_SERVICE_EDITIONS: '0', SA_TEAM_CAPTURE: '0' }), false);
  assert.equal(build.buildFormat({}), process.env.SA_SERVICE_EDITIONS === '1' && process.env.SA_TEAM_CAPTURE === '1' ? 2 : 1);
  const owner = newMac('owner');
  seedTeam(owner.db);
  const v1 = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: outDir('v1'), now: NOW, format: 1 });
  assert.equal(v1.manifest.format, 1);
  assert.equal(v1.manifest.kind, undefined);
  assert.ok(v1.manifest.tables.release_metric_points.rows === 3, 'format 1 carries the service rows');
  const v2 = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: outDir('v2'), now: NOW, format: 2 });
  assert.equal(v2.manifest.format, 2);
  assert.equal(v2.manifest.kind, 'base');
  assert.equal(v2.manifest.tables.release_metric_points.rows, 1, 'only the youtube point stays in base');
  assert.equal(v2.manifest.tables.amazon_album_pitches.rows, 0, 'Amazon album pitches are Amazon-owned');
  const reader = newMac('reader');
  const before = contentOf(reader.db);
  const r = await applyEdition(reader.db, v2.filePath, { now: NOW, acceptFormat2: false });
  assert.equal(r.code, 'E_EDITION_FORMAT');
  assert.deepEqual(contentOf(reader.db), before);
  // A service edition never applies through the base applier.
  const s = svcEdition(owner);
  const r2 = await applyEdition(reader.db, s.filePath, { now: NOW, acceptFormat2: true });
  assert.equal(r2.code, 'E_EDITION_FORMAT');
});

test('registry: amazon_album_pitches travels with the Amazon partition (U4 default decision)', () => {
  // Owner ruling 2026-10-19: the curator-pitch tables are the 'pitches' service's.
  assert.equal(reg.SERVICE_FIXED_TABLES.amazon_album_pitches, 'amazon');
  assert.ok(!reg.serviceTablesFor('pitches').includes('amazon_album_pitches'));
  assert.equal(reg.serviceOf('amazon_album_pitches', { album_key: 'x' }), 'amazon');
  assert.equal(reg.isServiceTable('amazon_album_pitches'), true);
  assert.ok(reg.serviceTablesFor('amazon').includes('amazon_album_pitches'));
  assert.ok(!reg.serviceTablesFor('spotify').includes('amazon_album_pitches'));
  assert.match(reg.partitionRule('amazon_album_pitches').svcSql, /, 'amazon' AS svc FROM /);
  assert.deepEqual(reg.parseServicePartition('artist:abc:spotify'), { accountId: 'abc', service: 'spotify' });
  assert.equal(reg.parseServicePartition('artist:abc'), null);
  assert.equal(reg.parseServicePartition('artist:abc:groover'), null);
});

test('pin: a teammate\'s Elias x Spotify replaces only Elias x Spotify rows; Delia, other services and social rows are byte-identical', async () => {
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  captureMaxSpotify(zoe.db);
  const boss = newMac('boss');
  seedTeam(boss.db);
  const outsideBefore = outsideRows(boss.db, MAX, 'spotify');
  const ed = svcEdition(zoe);
  assert.equal(ed.manifest.kind, 'service');
  assert.equal(ed.manifest.partition, `artist:${MAX}:spotify`);
  assert.equal(ed.manifest.base_seq, 0);
  assert.deepEqual(Object.keys(ed.manifest.tables).sort(), reg.serviceTablesFor('spotify'));
  const r = await applyServiceEdition(boss.db, ed.filePath, { expectedSha256: ed.sha256, now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.status, 'applied');
  assert.deepEqual(outsideRows(boss.db, MAX, 'spotify'), outsideBefore, 'nothing outside the partition changed');
  const onBoss = svcBuild.servicePartitionHash(boss.db, MAX, 'spotify');
  assert.equal(onBoss.content_hash, ed.manifest.content_hash);
  assert.equal(onBoss.content_hash, svcBuild.servicePartitionHash(zoe.db, MAX, 'spotify').content_hash);
  assert.equal(boss.db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE platform_key = 'spotify' AND account_id = ?").get(MAX).n, 2);
  assert.equal(Number(boss.db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
  // Re-apply: unchanged; forced: same rows.
  const again = await applyServiceEdition(boss.db, ed.filePath, { now: NOW });
  assert.equal(again.status, 'unchanged');
  const c1 = contentOf(boss.db);
  const forced = await applyServiceEdition(boss.db, ed.filePath, { now: NOW, force: true });
  assert.equal(forced.status, 'applied');
  assert.deepEqual(contentOf(boss.db), c1);
  assert.deepEqual(outsideRows(boss.db, MAX, 'spotify'), outsideBefore);
});

test('pin: local integer ids never collide with received rows; the receiver assigns its own', async () => {
  const zoe = newMac('zoe');
  seedArtist(zoe.db, MAX, 'Elias');
  seedRelease(zoe.db, { id: 'rel-mel-1', account: MAX, title: 'Song A' });
  for (let i = 1; i <= 5; i++) point(zoe.db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: `2026-10-0${i}`, streams: i });
  const boss = newMac('boss');
  seedArtist(boss.db, MAX, 'Elias');
  seedArtist(boss.db, DELIA, 'Delia');
  seedRelease(boss.db, { id: 'rel-mel-1', account: MAX, title: 'Song A' });
  seedRelease(boss.db, { id: 'rel-kit-1', account: DELIA, title: 'Kel Song' });
  for (let i = 1; i <= 5; i++) point(boss.db, { release: 'rel-kit-1', account: DELIA, platform: 'spotify', at: `2026-10-0${i}`, streams: 100 + i });
  const zoeIds = zoe.db.prepare('SELECT id FROM release_metric_points ORDER BY id').all().map((r) => r.id);
  const kitBefore = JSON.stringify(boss.db.prepare('SELECT * FROM release_metric_points ORDER BY id').all());
  assert.deepEqual(zoeIds, boss.db.prepare('SELECT id FROM release_metric_points ORDER BY id').all().map((r) => r.id), 'the two Macs use the same ids');
  const ed = svcEdition(zoe);
  const r = await applyServiceEdition(boss.db, ed.filePath, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(boss.db.prepare('SELECT * FROM release_metric_points WHERE account_id = ? ORDER BY id').all(DELIA)), kitBefore);
  assert.equal(boss.db.prepare('SELECT COUNT(*) n FROM release_metric_points WHERE account_id = ?').get(MAX).n, 5);
  assert.equal(svcBuild.servicePartitionHash(boss.db, MAX, 'spotify').content_hash, ed.manifest.content_hash);
});

test('pin: two senders\' partitions applied in either order give the same database; a stale seq is refused', async () => {
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  captureMaxSpotify(zoe.db);
  const alec = newMac('alec');
  seedTeam(alec.db);
  point(alec.db, { release: 'rel-mel-1', account: MAX, platform: 'applemusic', at: '2026-10-03', streams: 44 });
  geo(alec.db, { account: MAX, platform: 'apple', at: '2026-10-03', name: 'Italy', listeners: 2 });
  const sp = svcEdition(zoe, { service: 'spotify', seq: 3, device: 'dev-zoe' });
  const ap = svcEdition(alec, { service: 'apple', seq: 7, device: 'dev-alec' });
  const a = newMac('bossA');
  seedTeam(a.db);
  const b = newMac('bossB');
  seedTeam(b.db);
  for (const e of [sp, ap]) assert.equal((await applyServiceEdition(a.db, e.filePath, { now: NOW })).ok, true);
  for (const e of [ap, sp]) assert.equal((await applyServiceEdition(b.db, e.filePath, { now: NOW })).ok, true);
  assert.deepEqual(contentOf(a.db), contentOf(b.db));
  assert.equal(svcBuild.servicePartitionHash(a.db, MAX, 'spotify').content_hash, svcBuild.servicePartitionHash(zoe.db, MAX, 'spotify').content_hash);
  assert.equal(svcBuild.servicePartitionHash(a.db, MAX, 'apple').content_hash, svcBuild.servicePartitionHash(alec.db, MAX, 'apple').content_hash);
  // Same partition, two seqs, either order: the newer wins, the older is refused.
  captureMaxSpotify(zoe.db, { day: '2026-10-05', streams: 150 });
  const sp4 = svcEdition(zoe, { service: 'spotify', seq: 4, device: 'dev-zoe', lease: 'lease-2', fence: 2 });
  const c = newMac('bossC');
  seedTeam(c.db);
  assert.equal((await applyServiceEdition(c.db, sp4.filePath, { now: NOW })).ok, true);
  const stale = await applyServiceEdition(c.db, sp.filePath, { now: NOW });
  assert.equal(stale.code, 'E_EDITION_STALE');
  assert.equal((await applyServiceEdition(a.db, sp4.filePath, { now: NOW })).ok, true);
  assert.equal(svcBuild.servicePartitionHash(a.db, MAX, 'spotify').content_hash, svcBuild.servicePartitionHash(c.db, MAX, 'spotify').content_hash);
});

test('pin: the owner\'s base format-2 edition leaves every streaming row untouched; a base edition with a service row is refused', async () => {
  const owner = newMac('owner');
  seedTeam(owner.db);
  post(owner.db, { account: MAX, platform: 'instagram', ext: 'p2' });
  snap(owner.db, { account: MAX, platform: 'instagram', date: '2026-10-02', followers: 510 });
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  captureMaxSpotify(zoe.db, { newRelease: true });
  const boss = newMac('boss');
  seedTeam(boss.db);
  assert.equal((await applyServiceEdition(boss.db, svcEdition(zoe).filePath, { now: NOW })).ok, true);
  const svcBefore = serviceRowsExact(boss.db);
  const base = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: outDir('base'), now: NOW, format: 2 });
  const r = await applyEdition(boss.db, base.filePath, { now: NOW, acceptFormat2: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.format, 2);
  assert.deepEqual(serviceRowsExact(boss.db), svcBefore, 'service rows byte-identical (ids included)');
  assert.equal(boss.db.prepare("SELECT COUNT(*) n FROM posts WHERE account_id = ?").get(MAX).n, 2, 'social rows replaced from base');
  assert.equal(boss.db.prepare("SELECT COUNT(*) n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'").get(MAX).n, 2);
  // pin 13 (base re-ensure): Song New exists only through Zoe's ref; the base
  // edition does not carry it, yet the release is back and the FK check passed.
  assert.ok(boss.db.prepare("SELECT 1 FROM releases WHERE id = 'rel-mel-new'").get(), 'ref-only release re-ensured');
  assert.equal(r.refsEnsured.inserted, 1);
  assert.deepEqual(boss.db.prepare('PRAGMA foreign_key_check').all(), []);
  // Base re-apply is idempotent; the service reader state survives.
  const c1 = contentOf(boss.db);
  const again = await applyEdition(boss.db, base.filePath, { now: NOW, acceptFormat2: true, force: true });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(contentOf(boss.db), c1);
  assert.ok(boss.db.prepare('SELECT 1 FROM edition_reader_state WHERE partition = ?').get(`artist:${MAX}:spotify`));
  // The stray check: a format-2 base edition that smuggles a spotify row.
  const bad = tamperBaseWithServiceRow(base);
  const before = contentOf(boss.db);
  const refused = await applyEdition(boss.db, bad, { now: NOW, acceptFormat2: true, force: true });
  assert.equal(refused.code, 'E_EDITION_ROWS', JSON.stringify(refused));
  assert.deepEqual(contentOf(boss.db), before);
});

// Re-signs nothing: the hashes are recomputed so only the stray check can refuse it.
function tamperBaseWithServiceRow(base) {
  const dir = outDir('tamper');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'ed.sqlite');
  fs.writeFileSync(file, zlib.gunzipSync(fs.readFileSync(base.filePath)));
  const db = new DatabaseSync(file);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, 'spotify', 'spotify', '2026-12-01', '2026-12-01T00:00:00.000Z', 1, '{}')`).run(MAX);
  const m = JSON.parse(db.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json);
  m.tables.daily_snapshots = sfh.hashServiceRows(db, 'main', 'daily_snapshots');
  m.content_hash = build._internal.contentHash(m.partition, m.tables, build._internal.artistExtras(m.collection && m.collection.sha256), 2);
  db.prepare(`UPDATE ${build.MANIFEST_TABLE} SET json = ?`).run(JSON.stringify(m));
  db.close();
  const out = path.join(dir, 'ed.sqlite.gz');
  fs.writeFileSync(out, zlib.gzipSync(fs.readFileSync(file)));
  return out;
}

test('pin: release refs: same name key under another id remaps and unions; new is inserted once; tombstoned is dropped; an id clash is refused', async () => {
  // Zoe's Song A has another id than the boss's, and carries a new alias.
  const zoe = newMac('zoe');
  seedArtist(zoe.db, MAX, 'Elias');
  seedRelease(zoe.db, { id: 'rel-zoe-a', account: MAX, title: 'Song A', payload: { titleAliases: ['song a', 'song a radio'], artworkUrl: 'https://example.invalid/z.jpg' } });
  point(zoe.db, { release: 'rel-zoe-a', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 5 });
  seedRelease(zoe.db, { id: 'rel-zoe-new', account: MAX, title: 'Brand New' });
  point(zoe.db, { release: 'rel-zoe-new', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 6 });
  seedRelease(zoe.db, { id: 'rel-zoe-gone', account: MAX, title: 'Deleted Song' });
  point(zoe.db, { release: 'rel-zoe-gone', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 7 });
  const boss = newMac('boss');
  seedArtist(boss.db, MAX, 'Elias');
  seedRelease(boss.db, { id: 'rel-mel-1', account: MAX, title: 'Song A', payload: { titleAliases: ['song a'] } });
  boss.db.prepare(`INSERT INTO deleted_releases (id, account_id, normalized_title, platform_key, original_title, deleted_at, payload_json)
                   VALUES ('tomb-1', ?, 'deleted song', 'spotify', 'Deleted Song', ?, '{}')`).run(MAX, NOW);
  const ed = svcEdition(zoe);
  assert.equal(ed.manifest.refs.rows, 3);
  const r = await applyServiceEdition(boss.db, ed.filePath, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.counts.refs, { merged: 1, remapped: 1, dropped: 1, inserted: 1 });
  assert.equal(r.counts.droppedRows, 1);
  const rels = boss.db.prepare('SELECT id, payload_json FROM releases ORDER BY id').all();
  assert.deepEqual(rels.map((x) => x.id), ['rel-mel-1', 'rel-zoe-new'], 'no duplicate Song A; tombstoned never resurrected');
  assert.deepEqual(JSON.parse(rels[0].payload_json), { titleAliases: ['song a', 'song a radio'], artworkUrl: 'https://example.invalid/z.jpg' });
  assert.deepEqual(boss.db.prepare('SELECT release_id, streams FROM release_metric_points ORDER BY release_id').all().map((x) => ({ ...x })),
    [{ release_id: 'rel-mel-1', streams: 5 }, { release_id: 'rel-zoe-new', streams: 6 }]);
  const stored = boss.db.prepare('SELECT partition, release_id FROM edition_service_refs ORDER BY release_id').all().map((x) => ({ ...x }));
  assert.deepEqual(stored, [{ partition: `artist:${MAX}:spotify`, release_id: 'rel-mel-1' }, { partition: `artist:${MAX}:spotify`, release_id: 'rel-zoe-new' }]);
  // Re-apply: nothing duplicates, the payload stays byte-identical.
  const relsBefore = JSON.stringify(boss.db.prepare('SELECT * FROM releases ORDER BY id').all());
  const again = await applyServiceEdition(boss.db, ed.filePath, { now: NOW, force: true });
  assert.equal(again.ok, true);
  assert.equal(JSON.stringify(boss.db.prepare('SELECT * FROM releases ORDER BY id').all()), relsBefore);
  // An id that is a different release on the receiver is refused, nothing changes.
  const other = newMac('other');
  seedArtist(other.db, MAX, 'Elias');
  seedRelease(other.db, { id: 'rel-zoe-new', account: MAX, title: 'Something Else' });
  const before = contentOf(other.db);
  const clash = await applyServiceEdition(other.db, ed.filePath, { now: NOW });
  assert.equal(clash.code, 'E_SERVICE_REF_CLASH', JSON.stringify(clash));
  assert.deepEqual(contentOf(other.db), before);
});

test('pin: base apply re-keys service rows when the owner\'s catalog holds the same release under another id', async () => {
  const zoe = newMac('zoe');
  seedArtist(zoe.db, MAX, 'Elias');
  seedRelease(zoe.db, { id: 'rel-zoe-x', account: MAX, title: 'Song X' });
  point(zoe.db, { release: 'rel-zoe-x', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 5 });
  const boss = newMac('boss');
  seedArtist(boss.db, MAX, 'Elias');
  assert.equal((await applyServiceEdition(boss.db, svcEdition(zoe).filePath, { now: NOW })).ok, true);
  assert.ok(boss.db.prepare("SELECT 1 FROM releases WHERE id = 'rel-zoe-x'").get());
  const owner = newMac('owner');
  seedArtist(owner.db, MAX, 'Elias');
  seedRelease(owner.db, { id: 'rel-owner-x', account: MAX, title: 'Song X' });
  const base = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: outDir('base'), now: NOW, format: 2 });
  const r = await applyEdition(boss.db, base.filePath, { now: NOW, acceptFormat2: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.refsEnsured.remapped, 1);
  assert.deepEqual(boss.db.prepare('SELECT id FROM releases').all().map((x) => x.id), ['rel-owner-x']);
  assert.equal(boss.db.prepare('SELECT release_id FROM release_metric_points').get().release_id, 'rel-owner-x');
  assert.equal(boss.db.prepare('SELECT release_id FROM edition_service_refs').get().release_id, 'rel-owner-x');
  // The owner tombstones it: the next base apply drops the ref and its service rows.
  owner.db.prepare('DELETE FROM releases').run();
  owner.db.prepare(`INSERT INTO deleted_releases (id, account_id, normalized_title, platform_key, original_title, deleted_at, payload_json)
                    VALUES ('tomb-x', ?, 'song x', '*', 'Song X', ?, '{}')`).run(MAX, NOW);
  const base2 = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: outDir('base'), now: NOW, format: 2, minSeq: 2 });
  const r2 = await applyEdition(boss.db, base2.filePath, { now: NOW, acceptFormat2: true });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.refsEnsured.dropped, 1);
  assert.equal(boss.db.prepare('SELECT COUNT(*) n FROM release_metric_points').get().n, 0);
  assert.deepEqual(boss.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('pin: the writer Mac receiving its own partition is a no-op', async () => {
  const alec = newMac('alec');
  seedTeam(alec.db);
  captureMaxSpotify(alec.db);
  const ed = svcEdition(alec, { device: 'dev-alec' });
  const before = contentOf(alec.db);
  const exact = serviceRowsExact(alec.db);
  const r = await applyServiceEdition(alec.db, ed.filePath, { now: NOW, selfDeviceId: 'dev-alec' });
  assert.equal(r.status, 'self', JSON.stringify(r));
  assert.deepEqual(contentOf(alec.db), before);
  assert.deepEqual(serviceRowsExact(alec.db), exact);
  assert.equal(alec.db.prepare('SELECT applied_seq FROM edition_reader_state WHERE partition = ?').get(`artist:${MAX}:spotify`).applied_seq, 1);
});

test('verify: tampered service files are refused; head mismatch is refused; rows outside the partition are refused', async () => {
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  const ed = svcEdition(zoe);
  const boss = newMac('boss');
  seedTeam(boss.db);
  const before = contentOf(boss.db);
  assert.equal((await applyServiceEdition(boss.db, ed.filePath, { expectedSha256: '0'.repeat(64) })).code, 'E_EDITION_HASH');
  assert.equal((await applyServiceEdition(boss.db, ed.filePath, { expectedHead: { seq: 1, lease_id: 'other', fence: 1 } })).code, 'E_EDITION_HEAD_MISMATCH');
  // A Delia row inside the Max partition (hashes recomputed).
  const dir = outDir('tamper');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'ed.sqlite');
  fs.writeFileSync(file, zlib.gunzipSync(fs.readFileSync(ed.filePath)));
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, 'spotify', 'spotify', '2026-12-01', 'x', 1, '{}')`).run(DELIA);
  const m = JSON.parse(db.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json);
  m.tables.daily_snapshots = sfh.hashServiceRows(db, 'main', 'daily_snapshots');
  m.content_hash = svcBuild._internal.serviceContentHash(m.partition, m.tables, m.refs);
  db.prepare(`UPDATE ${build.MANIFEST_TABLE} SET json = ?`).run(JSON.stringify(m));
  db.close();
  const bad = path.join(dir, 'ed.sqlite.gz');
  fs.writeFileSync(bad, zlib.gzipSync(fs.readFileSync(file)));
  assert.equal((await applyServiceEdition(boss.db, bad, {})).code, 'E_EDITION_ROWS');
  assert.deepEqual(contentOf(boss.db), before);
});

test('org format-2 apply keeps service partitions of kept artists and removes those of dropped artists', async () => {
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  const boss = newMac('boss');
  seedTeam(boss.db);
  assert.equal((await applyServiceEdition(boss.db, svcEdition(zoe, { accountId: MAX }).filePath, { now: NOW })).ok, true);
  assert.equal((await applyServiceEdition(boss.db, svcEdition(zoe, { accountId: DELIA }).filePath, { now: NOW })).ok, true);
  const owner = newMac('owner');
  seedTeam(owner.db);
  owner.db.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, DELIA);
  const org = build.buildEdition({ sourceDbPath: owner.file, partition: 'org', outDir: outDir('org'), now: NOW, format: 2, accounts: { accounts: [{ id: MAX, name: 'Elias', platforms: {} }] }, settings: {} });
  assert.equal(org.manifest.kind, 'org');
  const r = await applyEdition(boss.db, org.filePath, { now: NOW, acceptFormat2: true, applyRoster: false, applySettings: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  const states = boss.db.prepare("SELECT partition FROM edition_reader_state WHERE partition LIKE 'artist:%' ORDER BY partition").all().map((x) => x.partition);
  assert.deepEqual(states, [`artist:${MAX}:spotify`]);
  assert.equal(boss.db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE platform_key = 'spotify' AND account_id = ?").get(DELIA).n, 0);
  assert.ok(boss.db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE platform_key = 'spotify' AND account_id = ?").get(MAX).n > 0);
});

// ---- fresh-context review fixes ------------------------------------------------------
function baseOf(mac, tag) {
  return build.buildEdition({ sourceDbPath: mac.file, partition: build.artistPartition(MAX), outDir: outDir(tag), now: NOW, format: 2, force: true });
}
function zoeWithSongX() {
  const zoe = newMac('zoe');
  seedArtist(zoe.db, MAX, 'Elias');
  seedRelease(zoe.db, { id: 'rel-zoe-x', account: MAX, title: 'Song X' });
  point(zoe.db, { release: 'rel-zoe-x', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 5 });
  point(zoe.db, { release: 'rel-zoe-x', account: MAX, platform: 'spotify', at: '2026-10-03', streams: 6 });
  return zoe;
}

for (const selfApplied of [true, false]) {
  test(`F1: the sender's own service rows never FK-block the owner's base apply (owner holds the release under another id; self-apply ${selfApplied})`, async () => {
    const zoe = zoeWithSongX();
    const ed = svcEdition(zoe, { device: 'dev-zoe' });
    if (selfApplied) {
      assert.equal((await applyServiceEdition(zoe.db, ed.filePath, { now: NOW, selfDeviceId: 'dev-zoe' })).status, 'self');
      assert.equal(zoe.db.prepare('SELECT release_id FROM edition_service_refs').get().release_id, 'rel-zoe-x');
    }
    const owner = newMac('owner');
    seedArtist(owner.db, MAX, 'Elias');
    seedRelease(owner.db, { id: 'rel-owner-x', account: MAX, title: 'Song X' });
    const got = await applyServiceEdition(owner.db, ed.filePath, { now: NOW });
    assert.equal(got.counts.refs.remapped, 1);
    const base = baseOf(owner, 'base');
    for (let i = 0; i < 2; i++) {
      const r = await applyEdition(zoe.db, base.filePath, { now: NOW, acceptFormat2: true, force: true });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    assert.deepEqual(zoe.db.prepare('SELECT id FROM releases').all().map((x) => x.id), ['rel-owner-x']);
    assert.deepEqual(zoe.db.prepare('SELECT DISTINCT release_id FROM release_metric_points').all().map((x) => x.release_id), ['rel-owner-x']);
    assert.equal(zoe.db.prepare('SELECT COUNT(*) n FROM release_metric_points').get().n, 2);
    assert.deepEqual(zoe.db.prepare('PRAGMA foreign_key_check').all(), []);
    // Zoe's partition still hashes as the owner's copy of it.
    assert.equal(svcBuild.servicePartitionHash(zoe.db, MAX, 'spotify').content_hash, svcBuild.servicePartitionHash(owner.db, MAX, 'spotify').content_hash);
  });

  test(`F1: the owner does not have the release yet: base apply keeps the sender's release (self-apply ${selfApplied})`, async () => {
    const zoe = zoeWithSongX();
    const ed = svcEdition(zoe, { device: 'dev-zoe' });
    if (selfApplied) assert.equal((await applyServiceEdition(zoe.db, ed.filePath, { now: NOW, selfDeviceId: 'dev-zoe' })).status, 'self');
    const owner = newMac('owner');
    seedArtist(owner.db, MAX, 'Elias');
    const r = await applyEdition(zoe.db, baseOf(owner, 'base').filePath, { now: NOW, acceptFormat2: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(zoe.db.prepare("SELECT 1 FROM releases WHERE id = 'rel-zoe-x'").get());
    assert.equal(zoe.db.prepare('SELECT COUNT(*) n FROM release_metric_points').get().n, 2);
    assert.deepEqual(zoe.db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}

test('F2: a service edition is built only on the head this Mac holds', () => {
  const zoe = zoeWithSongX();
  const build3 = () => svcBuild.buildServiceEdition({ sourceDbPath: zoe.file, accountId: MAX, service: 'spotify', seq: 3, baseSeq: 2, outDir: outDir('f2'), now: NOW });
  assert.throws(build3, (e) => e.code === 'E_SERVICE_NOT_CAUGHT_UP' && e.localHead === 0);
  holdHead(zoe, `artist:${MAX}:spotify`, 1);
  assert.throws(build3, (e) => e.code === 'E_SERVICE_NOT_CAUGHT_UP' && e.localHead === 1);
  assert.throws(() => svcBuild.buildServiceEdition({ sourceDbPath: zoe.file, accountId: MAX, service: 'spotify', seq: 1, baseSeq: 0, outDir: outDir('f2'), now: NOW }), (e) => e.code === 'E_SERVICE_NOT_CAUGHT_UP');
  holdHead(zoe, `artist:${MAX}:spotify`, 2);
  assert.equal(build3().seq, 3);
});

function upcRelease(db, { id, title, upc }) {
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, '{}', ?, ?)`)
    .run(id, MAX, title, upc ? `upc:${upc}` : `title:${title.toLowerCase()}`, NOW, NOW);
}
async function f3(senderUpc, receiverSetup) {
  const zoe = newMac('zoe');
  seedArtist(zoe.db, MAX, 'Elias');
  upcRelease(zoe.db, { id: 'rel-zoe-a', title: 'Song A', upc: senderUpc });
  point(zoe.db, { release: 'rel-zoe-a', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 5 });
  const boss = newMac('boss');
  seedArtist(boss.db, MAX, 'Elias');
  receiverSetup(boss.db);
  const r = await applyServiceEdition(boss.db, svcEdition(zoe).filePath, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { boss, r, rels: boss.db.prepare('SELECT id FROM releases ORDER BY id').all().map((x) => x.id), pointRel: boss.db.prepare('SELECT release_id FROM release_metric_points').get().release_id };
}

test('F3 ruling: an id-keyed and a title-keyed "Intro" stay two releases, both directions', async () => {
  const a = await f3('111', (db) => upcRelease(db, { id: 'rel-boss-a', title: 'Song A' }));
  assert.deepEqual(a.rels, ['rel-boss-a', 'rel-zoe-a']);
  assert.equal(a.pointRel, 'rel-zoe-a');
  const b = await f3(null, (db) => upcRelease(db, { id: 'rel-boss-a', title: 'Song A', upc: '111' }));
  assert.deepEqual(b.rels, ['rel-boss-a', 'rel-zoe-a']);
  assert.equal(b.pointRel, 'rel-zoe-a');
  // The brief's exact pair.
  for (const [zoeUpc, bossUpc] of [['111', null], [null, '111']]) {
    const zoe = newMac('zoe');
    seedArtist(zoe.db, MAX, 'Elias');
    upcRelease(zoe.db, { id: 'rel-zoe-intro', title: 'Intro', upc: zoeUpc });
    point(zoe.db, { release: 'rel-zoe-intro', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 1 });
    const boss = newMac('boss');
    seedArtist(boss.db, MAX, 'Elias');
    upcRelease(boss.db, { id: 'rel-boss-intro', title: 'Intro', upc: bossUpc });
    const r = await applyServiceEdition(boss.db, svcEdition(zoe).filePath, { now: NOW });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(boss.db.prepare('SELECT id FROM releases ORDER BY id').all().map((x) => x.id), ['rel-boss-intro', 'rel-zoe-intro'], `${zoeUpc}/${bossUpc}`);
  }
});

test('F3: ambiguous or conflicting identifiers never merge', async () => {
  const amb = await f3('123', (db) => { upcRelease(db, { id: 'rel-boss-a1', title: 'Song A', upc: '777' }); upcRelease(db, { id: 'rel-boss-a2', title: 'Song A' }); });
  assert.deepEqual(amb.rels, ['rel-boss-a1', 'rel-boss-a2', 'rel-zoe-a']);
  const conflict = await f3('123', (db) => upcRelease(db, { id: 'rel-boss-a', title: 'Song A', upc: '456' }));
  assert.deepEqual(conflict.rels, ['rel-boss-a', 'rel-zoe-a']);
});

// Owner merged "Song B Radio Edit" (rel-b) into "Song B" (rel-a), alias kept, no tombstone.
function ownerMerged() {
  const owner = newMac('owner');
  seedArtist(owner.db, MAX, 'Elias');
  seedRelease(owner.db, { id: 'rel-a', account: MAX, title: 'Song B', payload: { titleAliases: ['song b radio edit'] } });
  return owner;
}
function zoeWithRadioEdit() {
  const zoe = newMac('zoe');
  seedArtist(zoe.db, MAX, 'Elias');
  seedRelease(zoe.db, { id: 'rel-b', account: MAX, title: 'Song B Radio Edit' });
  point(zoe.db, { release: 'rel-b', account: MAX, platform: 'spotify', at: '2026-10-02', streams: 8 });
  return zoe;
}

test('aliases: the owner receiving a teammate\'s ref to a merged-away title re-points it to the surviving release', async () => {
  const owner = ownerMerged();
  const r = await applyServiceEdition(owner.db, svcEdition(zoeWithRadioEdit()).filePath, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.counts.refs.remapped, 1);
  assert.deepEqual(owner.db.prepare('SELECT id FROM releases').all().map((x) => x.id), ['rel-a']);
  assert.equal(owner.db.prepare('SELECT release_id FROM release_metric_points').get().release_id, 'rel-a');
});

for (const selfApplied of [true, false]) {
  test(`aliases: the sender receiving the owner's merged catalog re-points its own rows (self-apply ${selfApplied})`, async () => {
    const zoe = zoeWithRadioEdit();
    const ed = svcEdition(zoe, { device: 'dev-zoe' });
    if (selfApplied) assert.equal((await applyServiceEdition(zoe.db, ed.filePath, { now: NOW, selfDeviceId: 'dev-zoe' })).status, 'self');
    const r = await applyEdition(zoe.db, baseOf(ownerMerged(), 'base').filePath, { now: NOW, acceptFormat2: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(zoe.db.prepare('SELECT id FROM releases').all().map((x) => x.id), ['rel-a'], 'no resurrected rel-b');
    assert.equal(zoe.db.prepare('SELECT release_id FROM release_metric_points').get().release_id, 'rel-a');
    assert.deepEqual(zoe.db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}
