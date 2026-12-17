'use strict';

// fix16 sync-pub: regressions for the 1.6 break-it sweep findings on the writer
// publish path (edition-publisher / edition-build / edition-covers /
// collectionFactsForEdition). Fresh bootstrapped DBs + the in-memory fake relay;
// no network, no fixture clone.
//
//   edition-write-r1-3 / backup-migrate-r2-2  a Restore with no data change after
//                                             it republishes the restored data
//   edition-write-r2-4                        a writer moved to another device
//                                             (same DB) re-signs unchanged partitions
//   edition-write-r1-1                        a failed publish re-arms a retry
//   edition-write-r2-5                        a journal write failure fails one
//                                             partition, not the whole cycle
//   edition-write-r2-2                        covers go up before edition_commit;
//                                             failed covers are retried
//   edition-write-r1-2                        collection facts carry no ANSI codes,
//                                             home or temp paths

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-sync-pub');
installElectronStub(BASE);
{
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
}
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { verifyEdition } = require('../electron/v2/sync/edition-signature');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const coverProtocol = require('../electron/cover-protocol');

let n = 0;
function freshWriter(accountIds) {
  const dir = path.join(BASE, `w${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'writer.sqlite');
  bootstrap(file);
  closeDatabase();
  const db = new DatabaseSync(file);
  for (const id of accountIds) {
    db.prepare("INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, '2026-09-01', '2026-09-01')").run(id, `Artist ${id.slice(0, 4)}`);
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
      VALUES (?, 'instagram', 'instagram', '2026-09-29', '2026-09-29T10:00:00Z', 1000, '{}')`).run(id);
  }
  return { dir, file, db };
}

function makePub(relay, w, installId, keys, extra = {}) {
  return createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId, isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: w.file,
    recordBuilt: (x) => build.recordBuiltEdition(w.db, x),
    workDir: path.join(w.dir, `work-${installId}`),
    getAccounts: () => ({ accounts: [] }),
    getSettings: () => ({}),
    ...extra,
  });
}

function headFollowers(relay, partitionKey) {
  const h = relay.heads.get(partitionKey);
  const tmp = path.join(BASE, `h-${crypto.randomUUID()}.sqlite`);
  fs.writeFileSync(tmp, zlib.gunzipSync(relay.objects.get(`editions/${h.object_path}`)));
  const d = new DatabaseSync(tmp, { readOnly: true });
  try { return d.prepare('SELECT followers FROM daily_snapshots').all().map((r) => r.followers); } finally { d.close(); fs.rmSync(tmp, { force: true }); }
}
const artistHeadKey = (relay) => [...relay.heads.keys()].find((k) => k.startsWith('artist:'));

test('r1-3 / backup-migrate-r2-2: after a Restore with no later data change, the restored data is republished above the head', async () => {
  const AID = crypto.randomUUID();
  const w = freshWriter([AID]);
  const keys = generateDeviceKeys('owner');
  const relay = createFakeEditionRelay({ devices: { iw: { id: 'dw', publicKey: keys.signPub, writer: true } } });
  const pub = makePub(relay, w, 'iw', keys, { listPartitions: () => [build.artistPartition(AID)] });

  await pub.publishNow();
  const backup = path.join(w.dir, 'nightly.sqlite');
  w.db.exec(`VACUUM INTO '${backup}'`);
  w.db.exec('UPDATE daily_snapshots SET followers = 999999');
  await pub.publishNow();
  assert.deepEqual(headFollowers(relay, artistHeadKey(relay)), [999999]);

  // Restore: the live file becomes the backup (edition_writer_state rolls back to seq 1).
  w.db.close();
  for (const s of ['-wal', '-shm']) fs.rmSync(w.file + s, { force: true });
  fs.copyFileSync(backup, w.file);
  w.db = new DatabaseSync(w.file);

  const r = await pub.publishNow();
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.committed, [build.artistPartition(AID)]);
  assert.deepEqual(r.resigned, [build.artistPartition(AID)]);
  const head = relay.heads.get(artistHeadKey(relay));
  assert.equal(head.seq, 3, 'rebuilt above the server head, never reusing seq 2');
  assert.deepEqual(headFollowers(relay, artistHeadKey(relay)), [1000], 'readers get the restored numbers');

  const again = await pub.publishNow();
  assert.deepEqual(again.committed, [], 'once current, nothing is republished');
  assert.deepEqual(again.unchanged, [build.artistPartition(AID)]);
  w.db.close();
});

test('r2-4: a writer moved to another device with the same DB re-signs every unchanged partition', async () => {
  const A = crypto.randomUUID();
  const B = crypto.randomUUID();
  const w1 = freshWriter([A, B]);
  const k1 = generateDeviceKeys('mac1');
  const k2 = generateDeviceKeys('mac2');
  const relay = createFakeEditionRelay({ devices: {
    i1: { id: 'd1', publicKey: k1.signPub, writer: true },
    i2: { id: 'd2', publicKey: k2.signPub, writer: false },
  } });
  const r1 = await makePub(relay, w1, 'i1', k1).publishNow();
  assert.equal(r1.committed.length, 3);

  // Workspace transfer: Mac 2 gets the same DB (edition_writer_state included); designation moves.
  w1.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const w2 = { dir: path.join(BASE, `w${++n}`) };
  fs.mkdirSync(w2.dir, { recursive: true });
  w2.file = path.join(w2.dir, 'writer.sqlite');
  w1.db.exec(`VACUUM INTO '${w2.file}'`);
  w1.db.close();
  w2.db = new DatabaseSync(w2.file);
  relay.devices.get('i1').writer = false;
  relay.devices.get('i2').writer = true;

  const pub2 = makePub(relay, w2, 'i2', k2);
  const r2 = await pub2.publishNow();
  assert.equal(r2.status, 'ok');
  assert.equal(r2.committed.length, 3, 'org + both artists re-signed');
  assert.deepEqual(r2.unchanged, []);
  for (const h of relay.heads.values()) {
    assert.equal(h.writer_device_id, 'd2');
    assert.equal(h.seq, 2);
    assert.ok(verifyEdition(relay.objects.get(`editions/${h.object_path}`), h.signature, k2.signPub));
  }
  const r3 = await pub2.publishNow();
  assert.deepEqual(r3.committed, [], 'heads now signed by this device: nothing more');
  assert.equal(r3.unchanged.length, 3);

  w2.db.close();
});

// fix16 integ (sync-pub r2-4 x sync-role rejoin): the new writer's copy is OLDER
// than a head the previous writer published after the copy was made. Re-signing
// it would revert that edition for every reader, so that partition is refused
// and left as the server has it; the partitions whose head matches are re-signed.
test('r2-4 integ: a newer head signed by the previous writer is never overwritten by an older build', async () => {
  const A = crypto.randomUUID();
  const B = crypto.randomUUID();
  const w1 = freshWriter([A, B]);
  const k1 = generateDeviceKeys('mac1');
  const k2 = generateDeviceKeys('mac2');
  const relay = createFakeEditionRelay({ devices: {
    i1: { id: 'd1', publicKey: k1.signPub, writer: true },
    i2: { id: 'd2', publicKey: k2.signPub, writer: false },
  } });
  assert.equal((await makePub(relay, w1, 'i1', k1).publishNow()).committed.length, 3);
  // Mac 2 gets a copy now; Mac 1 then changes artist A and publishes it.
  w1.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const w2 = { dir: path.join(BASE, `w${++n}`) };
  fs.mkdirSync(w2.dir, { recursive: true });
  w2.file = path.join(w2.dir, 'writer.sqlite');
  w1.db.exec(`VACUUM INTO '${w2.file}'`);
  w1.db.prepare('UPDATE daily_snapshots SET followers = 2222 WHERE account_id = ?').run(A);
  const r1b = await makePub(relay, w1, 'i1', k1).publishNow();
  assert.equal(r1b.status, 'ok');
  assert.equal(r1b.committed.length, 1);
  const keyA = [...relay.heads.keys()].find((k) => k.startsWith('artist:') && relay.heads.get(k).seq === 2);
  assert.ok(keyA);
  w1.db.close();
  w2.db = new DatabaseSync(w2.file);
  relay.devices.get('i1').writer = false;
  relay.devices.get('i2').writer = true;

  const r2 = await makePub(relay, w2, 'i2', k2).publishNow();
  assert.equal(r2.status, 'partial');
  assert.equal(r2.committed.length, 2, 'org + the unchanged artist re-signed');
  assert.deepEqual(r2.refused.map((r) => r.code), ['E_EDITION_HEAD_NEWER']);
  const hA = relay.heads.get(keyA);
  assert.equal(hA.writer_device_id, 'd1', 'the newer head is left as the previous writer signed it');
  assert.equal(hA.seq, 2);
  assert.deepEqual(headFollowers(relay, keyA), [2222]);
  for (const [k, h] of relay.heads) if (k !== keyA) assert.equal(h.writer_device_id, 'd2');
  w2.db.close();
});

function fakeClock(start = Date.parse('2026-10-01T08:00:00Z')) {
  let t = start;
  let id = 0;
  const timers = new Map();
  return {
    timers,
    now: () => t,
    setTimeout: (fn, ms) => { const h = ++id; timers.set(h, { fn, at: t + ms }); return h; },
    clearTimeout: (h) => { timers.delete(h); },
    // Advance to the earliest timer and fire it; resolves the cycle it started.
    async fireNext() {
      const [h, tm] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0] || [];
      if (!h) return false;
      timers.delete(h);
      t = Math.max(t, tm.at);
      tm.fn();
      for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
      return tm.at;
    },
  };
}

test('r1-1: a publish that fails re-arms a retry with capped backoff, and the retry lands it', async () => {
  const AID = crypto.randomUUID();
  const w = freshWriter([AID]);
  const keys = generateDeviceKeys('owner');
  const relay = createFakeEditionRelay({ devices: { iw: { id: 'dw', publicKey: keys.signPub, writer: true } } });
  const clock = fakeClock();
  const settled = [];
  const pub = makePub(relay, w, 'iw', keys, {
    clock, quietMs: 120000, minIntervalMs: 1800000, onPublished: (r) => settled.push(r.status),
    listPartitions: () => [build.artistPartition(AID)],
  });

  relay.offline = true;
  pub.notifyChange();
  await clock.fireNext(); // the debounce: device_touch throws offline
  assert.equal(pub.status().state, 'error');
  assert.equal(clock.timers.size, 1, 'a retry is armed');
  const first = [...clock.timers.values()][0].at - clock.now();
  assert.equal(first, 120000, 'first retry after quietMs');

  await clock.fireNext(); // still offline: backoff doubles
  assert.equal([...clock.timers.values()][0].at - clock.now(), 240000);
  for (let i = 0; i < 6; i += 1) await clock.fireNext();
  assert.equal([...clock.timers.values()][0].at - clock.now(), 1800000, 'capped at minIntervalMs');

  relay.offline = false;
  await clock.fireNext();
  assert.equal(relay.heads.size, 1, 'the retry published');
  assert.equal(pub.status().state, 'idle');
  assert.equal(clock.timers.size, 0, 'nothing left to retry');
  assert.equal(settled[settled.length - 1], 'ok');

  // An upload failure mid-cycle (journal left pending) also re-arms, from the base again.
  w.db.exec('UPDATE daily_snapshots SET followers = 2000');
  relay.failNext('upload:editions', 'E_RELAY_OFFLINE');
  const r = await pub.publishNow();
  assert.equal(r.status, 'partial');
  assert.equal(pub.status().pending.length, 1);
  assert.equal([...clock.timers.values()][0].at - clock.now(), 120000, 'backoff reset after the ok cycle');
  await clock.fireNext();
  assert.equal(pub.status().pending.length, 0);
  assert.deepEqual(headFollowers(relay, artistHeadKey(relay)), [2000]);
  assert.equal(clock.timers.size, 0);

  // stop() clears an armed retry.
  relay.offline = true;
  await pub.publishNow();
  assert.equal(clock.timers.size, 1);
  pub.stop();
  assert.equal(clock.timers.size, 0);
  w.db.close();
});

test('r2-5: a journal write failure fails that partition only; later partitions and the org edition still publish', async () => {
  const ids = [crypto.randomUUID(), crypto.randomUUID()].sort();
  const w = freshWriter(ids);
  const keys = generateDeviceKeys('owner');
  const relay = createFakeEditionRelay({ devices: { iw: { id: 'dw', publicKey: keys.signPub, writer: true } } });
  const pub = makePub(relay, w, 'iw', keys, { clock: fakeClock() });
  const realCopy = fs.copyFileSync;
  const victim = build.artistPartition(ids[0]).replace(/[^A-Za-z0-9_-]/g, '_');
  fs.copyFileSync = (a, b, ...rest) => {
    if (String(b).includes(`${path.sep}pending${path.sep}${victim}.`)) { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; }
    return realCopy(a, b, ...rest);
  };
  let r;
  try { r = await pub.publishNow(); } finally { fs.copyFileSync = realCopy; }
  assert.equal(r.status, 'partial');
  assert.deepEqual(r.failed.map((f) => [f.partition, f.code]), [[build.artistPartition(ids[0]), 'ENOSPC']]);
  assert.deepEqual(r.committed.sort(), [build.artistPartition(ids[1]), build.ORG_PARTITION].sort());
  assert.equal(relay.heads.size, 2);
  const r2 = await pub.publishNow();
  assert.deepEqual(r2.committed, [build.artistPartition(ids[0])], 'the next cycle publishes it');
  w.db.close();
});

test('r2-2: covers are uploaded before edition_commit, and failed covers are retried without a data change', async () => {
  const AID = crypto.randomUUID();
  const w = freshWriter([AID]);
  const url = 'https://example.invalid/art/cover-1.jpg';
  w.db.prepare(`INSERT INTO releases (account_id, title, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, 'Single', 'single', ?, '2026-09-01', '2026-09-01')`).run(AID, JSON.stringify({ artworkUrl: url }));
  const userDataDir = path.join(w.dir, 'ud');
  fs.mkdirSync(path.join(userDataDir, coverProtocol.SMALL_DIR), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, coverProtocol.SMALL_DIR, `${coverProtocol.coverKey(url)}.jpg`), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(512)]));
  const keys = generateDeviceKeys('owner');
  const relay = createFakeEditionRelay({ devices: { iw: { id: 'dw', publicKey: keys.signPub, writer: true } } });
  const pub = makePub(relay, w, 'iw', keys, {
    clock: fakeClock(), userDataDir, getWriterDb: () => w.db, listPartitions: () => [build.artistPartition(AID)],
  });

  const r1 = await pub.publishNow();
  assert.equal(r1.status, 'ok');
  const iCover = relay.calls.indexOf('upload:covers');
  const iCommit = relay.calls.indexOf('rpc:edition_commit');
  assert.ok(iCover >= 0 && iCommit > iCover, `covers before commit: ${relay.calls.join(' | ')}`);
  const coverObjects = () => [...relay.objects.keys()].filter((k) => k.startsWith('covers/'));
  assert.equal(coverObjects().length, 1);

  // Covers fail on a data change: the data still commits; the covers are owed.
  for (const k of coverObjects()) relay.objects.delete(k);
  w.db.exec('UPDATE daily_snapshots SET followers = 5000');
  relay.failNext('upload:covers', 'E_RELAY_OFFLINE');
  const r2 = await pub.publishNow();
  assert.equal(r2.status, 'partial');
  assert.deepEqual(r2.committed, [build.artistPartition(AID)], 'the data is not held back by covers');
  assert.equal(relay.heads.get(artistHeadKey(relay)).seq, 2);
  assert.equal(coverObjects().length, 0);
  assert.ok(pub.status().nextRetryAt, 'a retry is armed for the owed covers');

  const r3 = await pub.publishNow(); // data unchanged
  assert.deepEqual(r3.committed, []);
  assert.equal(r3.status, 'ok');
  assert.equal(coverObjects().length, 1, 'owed covers uploaded with no data change');
  assert.equal(pub.status().nextRetryAt, null);
  w.db.close();
});

test('r1-2: collection facts in an artist edition carry no ANSI codes, home paths, temp paths or call logs', () => {
  const AID = crypto.randomUUID();
  const w = freshWriter([AID]);
  const raw = 'browserType.launchPersistentContext: Target closed\n'
    + '\u001b[2m  - /Users/someone/Library/Caches/ms-playwright/chromium-1208/chrome-mac-arm64/Google Chrome for Testing '
    + '--user-data-dir=/var/folders/xy/abc123/T/playwright_chromiumdev_profile-XYZ --remote-debugging-pipe\u001b[22m\n'
    + '\u001b[2m  - <launched> pid=4242\u001b[22m\n';
  w.db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at, error_code, error_message, meta_json)
    VALUES ('r1', ?, 'instagram', 'dashboard', 'failed', '2026-09-29T10:00:00Z', '2026-09-29T10:01:00Z', 'E_LAUNCH', ?, '{}')`).run(AID, raw);
  w.db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at, error_code, error_message, meta_json)
    VALUES ('r2', ?, 'facebook', 'dashboard', 'failed', '2026-09-29T11:00:00Z', '2026-09-29T11:01:00Z', 'E_NAV', ?, '{}')`)
    .run(AID, `\u001b[31mpage.goto: net::ERR_INTERNET_DISCONNECTED\u001b[39m at /private/var/folders/xy/abc/T/x.html ${'y'.repeat(400)}`);
  w.db.prepare(`INSERT INTO health_events (id, occurred_at, source, error_code, account_id, platform_key, message, detail_json)
    VALUES ('h1', '2026-09-29T10:01:00Z', 'scraper', 'E_LAUNCH', ?, 'instagram', ?, '{}')`).run(AID, `Profile at /Users/someone/Library/Application Support/x failed\nstack line 2`);
  const out = path.join(w.dir, 'out');
  const r = build.buildEdition({ sourceDbPath: w.file, partition: build.artistPartition(AID), outDir: out, force: true });
  const tmp = path.join(w.dir, 'e.sqlite');
  fs.writeFileSync(tmp, zlib.gunzipSync(fs.readFileSync(r.filePath)));
  const d = new DatabaseSync(tmp, { readOnly: true });
  const json = d.prepare(`SELECT json FROM ${build.COLLECTION_TABLE}`).get().json;
  d.close();
  assert.doesNotMatch(json, /\/Users\//);
  assert.doesNotMatch(json, /\/var\/folders/);
  assert.doesNotMatch(json, /\\u001b|\u001b/i);
  assert.doesNotMatch(json, /user-data-dir=\//);
  assert.doesNotMatch(json, /pid=/, 'call log lines are dropped');
  const doc = JSON.parse(json);
  const byId = Object.fromEntries(doc.runs.map((x) => [x.id, x.error_message]));
  assert.equal(byId.r1, 'browserType.launchPersistentContext: Target closed', 'first line kept');
  assert.ok(byId.r2.startsWith('page.goto: net::ERR_INTERNET_DISCONNECTED at <tmp> '), byId.r2);
  assert.ok(byId.r2.length <= 200, 'bounded');
  assert.equal(doc.healthEvents[0].message, 'Profile at ~/Library/Application Support/x failed');
  w.db.close();
});
