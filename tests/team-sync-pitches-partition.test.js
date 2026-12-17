'use strict';

// Owner ruling 2026-10-19: pitches are TEAM work. Every curator-pitch table
// travels in ONE per-artist service partition 'artist:<id>:pitches' (guarded
// by the one 'pitches' lease), not in the owner's base edition. Pins:
//   - a teammate's pitches edition replaces only that artist's pitch rows;
//     streaming, Amazon album pitches, social rows and the other artist stay
//     byte-identical;
//   - the reader's own seen / acknowledged_at on a status event survive the
//     swap (READER_LOCAL_COLUMNS), a brand-new event keeps the sender's value;
//   - the owner's format-2 base edition carries no pitch row and its apply
//     never deletes a teammate's pitch rows (ids included);
//   - a manual pitch (any platform key) is a pitches row.
// Synthetic Macs, temp DBs only. No network, no Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-pitches');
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
const J = '{}';

function seedArtist(db, id, name) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
}
function pitch(db, { account = MAX, platform = 'groover', title, curator = 'Cur', list = 'List', date = '2026-10-01', status = 'pending' }) {
  db.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(account, platform, curator, list, title, date, status, J);
}
function event(db, { id, account = MAX, title, at, seen = 0 }) {
  db.prepare(`INSERT INTO pitch_status_events (id, account_id, platform_key, track_title, playlist_name, curator_name, old_status, new_status, occurred_at, seen, payload_json)
              VALUES (?, ?, 'groover', ?, 'List', 'Cur', 'pending', 'accepted', ?, ?, ?)`).run(id, account, title, at, seen, J);
}
function bandStats(db, { account = MAX, at }) {
  db.prepare(`INSERT INTO pitch_band_stats (account_id, platform_key, captured_at, feedbacks, payload_json) VALUES (?, 'groover', ?, 3, ?)`).run(account, at, J);
}
function playlistSize(db, { account = MAX, url = 'https://open.spotify.com/playlist/abc', at, followers }) {
  db.prepare(`INSERT INTO playlist_follower_snapshots (account_id, platform_key, playlist_url, followers, source, captured_at) VALUES (?, 'spotify', ?, ?, 'capture', ?)`).run(account, url, followers, at);
}
function snap(db, { account, platform, date, followers }) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform, date, `${date}T10:00:00.000Z`, followers, J);
}
function post(db, { account, ext }) {
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES (?, 'instagram', 'instagram', ?, ?, ?, ?)`).run(account, ext, `${account}:${ext}`, NOW, J);
}
function amazonPitch(db, { account = MAX, key, date }) {
  db.prepare(`INSERT INTO amazon_album_pitches (account_id, album_key, pitch_date, captured_at, source, payload_json)
              VALUES (?, ?, ?, ?, 'extension', ?)`).run(account, key, date, NOW, J);
}

function seedTeam(db) {
  seedArtist(db, MAX, 'Elias');
  seedArtist(db, DELIA, 'Delia');
  post(db, { account: MAX, ext: 'p1' });
  snap(db, { account: MAX, platform: 'instagram', date: '2026-10-01', followers: 500 });
  snap(db, { account: MAX, platform: 'spotify', date: '2026-10-01', followers: 50 });
  amazonPitch(db, { key: 'album-1', date: '2026-09-01' });
  pitch(db, { title: 'Song A' });
  pitch(db, { account: DELIA, title: 'Kel Song' });
  event(db, { id: 'ev-1', title: 'Song A', at: '2026-10-02T00:00:00.000Z' });
  bandStats(db, { at: '2026-10-01' });
  playlistSize(db, { at: '2026-10-01', followers: 1000 });
}

function holdHead(mac, partition, seq) {
  if (seq < 1) return;
  mac.db.prepare(`INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, content_hash) VALUES (?, ?, ?, 'x', 'x')
                  ON CONFLICT(partition) DO UPDATE SET applied_seq = excluded.applied_seq`).run(partition, seq, NOW);
}
function pitchesEdition(mac, { accountId = MAX, seq = 1 } = {}) {
  holdHead(mac, `artist:${accountId}:pitches`, seq - 1);
  return svcBuild.buildServiceEdition({ sourceDbPath: mac.file, accountId, service: 'pitches', seq, baseSeq: seq - 1, lease: { leaseId: 'lease-p', fence: 1 }, senderDeviceId: 'dev-zoe', outDir: outDir('svc'), now: NOW });
}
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
function pitchRowsExact(db) {
  const out = {};
  for (const t of reg.serviceTablesFor('pitches').filter((x) => reg.SERVICE_FIXED_TABLES[x] === 'pitches')) {
    out[t] = JSON.stringify(db.prepare(`SELECT * FROM main.${t} ORDER BY rowid`).all());
  }
  return out;
}

test('registry: every curator-pitch table is the pitches service; a manual pitch of any platform key is a pitches row', () => {
  assert.ok(reg.SERVICES.includes('pitches'));
  for (const t of ['pitch_submissions', 'pitch_status_events', 'pitch_song_stats', 'pitch_artist_stats', 'pitch_band_stats', 'playlist_follower_snapshots']) {
    assert.equal(reg.SERVICE_FIXED_TABLES[t], 'pitches', t);
    assert.ok(reg.serviceTablesFor('pitches').includes(t), t);
    assert.ok(!reg.serviceTablesFor('spotify').includes(t), `${t} is not a Spotify table`);
  }
  for (const k of ['groover', 'submithub', 'dailyplaylists', 'spotify', 'my-own-portal']) {
    assert.equal(reg.serviceOf('pitch_submissions', { platform_key: k }), 'pitches', k);
  }
  assert.equal(reg.serviceOf('amazon_album_pitches', {}), 'amazon');
  assert.equal(reg.servicePartition(MAX, 'pitches'), `artist:${MAX}:pitches`);
});

test('pin: a teammate\'s pitches edition replaces only Elias\'s pitch rows; streaming, Amazon pitches, social and Delia are byte-identical; seen survives', async () => {
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  pitch(zoe.db, { title: 'Song B', platform: 'submithub' });
  pitch(zoe.db, { title: 'Song C', platform: 'my-own-portal' }); // a manual pitch
  zoe.db.prepare("UPDATE pitch_submissions SET status = 'accepted' WHERE track_title = 'Song A'").run();
  event(zoe.db, { id: 'ev-2', title: 'Song B', at: '2026-10-03T00:00:00.000Z', seen: 0 });
  playlistSize(zoe.db, { at: '2026-10-02', followers: 1010 });
  const boss = newMac('boss');
  seedTeam(boss.db);
  // The boss dismissed ev-1 on this Mac.
  boss.db.prepare("UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE id = 'ev-1'").run(NOW);
  const outsideBefore = outsideRows(boss.db, MAX, 'pitches');
  const ed = pitchesEdition(zoe);
  assert.equal(ed.manifest.partition, `artist:${MAX}:pitches`);
  const r = await applyServiceEdition(boss.db, ed.filePath, { expectedSha256: ed.sha256, now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.status, 'applied');
  assert.deepEqual(outsideRows(boss.db, MAX, 'pitches'), outsideBefore, 'nothing outside Elias x pitches changed');
  const titles = boss.db.prepare('SELECT track_title t, status s FROM pitch_submissions WHERE account_id = ? ORDER BY t').all(MAX).map((x) => ({ ...x }));
  assert.deepEqual(titles, [{ t: 'Song A', s: 'accepted' }, { t: 'Song B', s: 'pending' }, { t: 'Song C', s: 'pending' }]);
  const ev = boss.db.prepare('SELECT id, seen, acknowledged_at a FROM pitch_status_events ORDER BY id').all().map((x) => ({ ...x }));
  assert.deepEqual(ev, [{ id: 'ev-1', seen: 1, a: NOW }, { id: 'ev-2', seen: 0, a: null }], 'reader-local dismissal kept; new event as sent');
  assert.equal(boss.db.prepare('SELECT COUNT(*) n FROM playlist_follower_snapshots').get().n, 2);
  assert.deepEqual(boss.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('pin: the owner\'s format-2 base edition carries no pitch row and never deletes a teammate\'s pitch rows', async () => {
  const owner = newMac('owner');
  seedTeam(owner.db);
  post(owner.db, { account: MAX, ext: 'p2' });
  // The owner's own Mac never saw the teammate's newest pitch.
  const zoe = newMac('zoe');
  seedTeam(zoe.db);
  pitch(zoe.db, { title: 'Teammate pitch', platform: 'groover' });
  const boss = newMac('boss');
  seedTeam(boss.db);
  assert.equal((await applyServiceEdition(boss.db, pitchesEdition(zoe).filePath, { now: NOW })).ok, true);
  const before = pitchRowsExact(boss.db);
  const base = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: outDir('base'), now: NOW, format: 2 });
  for (const t of ['pitch_submissions', 'pitch_status_events', 'pitch_band_stats', 'playlist_follower_snapshots']) {
    assert.equal(base.manifest.tables[t] ? base.manifest.tables[t].rows : 0, 0, `${t} is not in the base edition`);
  }
  const r = await applyEdition(boss.db, base.filePath, { now: NOW, acceptFormat2: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(pitchRowsExact(boss.db), before, 'pitch rows byte-identical (ids included)');
  assert.equal(boss.db.prepare("SELECT COUNT(*) n FROM pitch_submissions WHERE track_title = 'Teammate pitch'").get().n, 1);
  assert.equal(boss.db.prepare('SELECT COUNT(*) n FROM posts WHERE account_id = ?').get(MAX).n, 2, 'base rows did come from the owner');
});
