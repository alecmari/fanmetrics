'use strict';

// PLAN-TEAM-SYNC review F1 (HIGH): a leased write whose publish fails must not
// stay on this computer — the next catch-up force-applies the server head and
// deletes it (or brings deleted history back). runUnderServiceLease now
// retries the publish while it holds the lease, checks the server head, and
// otherwise ROLLS BACK the local write exactly, releases, and says
// "Couldn't reach the team server — nothing was saved. Try again."
//
// Real SQLite copies of one migrated template, the real U6 publisher and
// receiver, the fake 0012/0013 relay (tests/helpers/fake-service-relay.js).
// Pins: the review repro (no rows kept, plain message, lease released, the
// teammate never sees them, a retry later lands); a retry that succeeds on the
// 2nd attempt is shared; a delete-platform rollback restores the deleted
// history byte for byte; a commit that landed with its answer lost is NOT
// rolled back (the head is checked first).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-f1');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { createServiceReceiver } = require('../electron/v2/sync/service-receiver');
const { createServicePublisher } = require('../electron/v2/sync/service-publisher');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeServiceRelay } = require('./helpers/fake-service-relay');
const realTc = require('../electron/capture/team-capture');
const leaseRun = require('../electron/team/service-lease-run');
const { platformDataScope } = require('../electron/v2/write-models/accounts');

const NOW = '2026-10-19T12:00:00.000Z';
const MAX = 'acc-mel';
const J = '{}';
const NOT_SAVED = 'Couldn’t reach the team server — nothing was saved. Try again.';
// Review N2: the relay stays offline for the landed check too, so whether the
// commit landed is UNKNOWN from this Mac: the write is still undone, but the
// words never claim nothing was saved.
const MAYBE_SAVED = 'Couldn’t confirm with the team server. Your change may have been saved — this Mac will check again when it reconnects.';
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

function seed(db) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(MAX, 'Elias', NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at) VALUES ('rel-mel-1', ?, 'Song A', 'title:song a', ?, ?, ?)`).run(MAX, J, NOW, NOW);
  snap(db, '2026-10-01', 50);
  point(db, 'rel-mel-1', '2026-10-01', 100);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, 'spotify', 'spotify', ?, ?)`).run(MAX, NOW, NOW);
}
function snap(db, date, followers) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, 'spotify', 'spotify', ?, ?, ?, ?)`).run(MAX, date, `${date}T10:00:00.000Z`, followers, J);
}
function point(db, release, at, streams) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
              VALUES (?, 'spotify', ?, ?, ?, ?)`).run(release, at, streams, J, MAX);
}
// A sweep / import that writes a day, with a brand-new release.
function sweep(db, day, n) {
  snap(db, day, n);
  point(db, 'rel-mel-1', day, n * 2);
  db.prepare(`INSERT OR IGNORE INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(`rel-${day}`, MAX, `New ${day}`, `title:new ${day}`, J, NOW, NOW);
  point(db, `rel-${day}`, day, 7);
}
const dayCount = (m, day) => m.db.prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'spotify' AND snapshot_date = ?").get(MAX, day).n;
function dump(db) {
  const out = {};
  for (const t of ['daily_snapshots', 'release_metric_points', 'releases', 'account_platforms', 'stream_imports']) {
    out[t] = db.prepare(`SELECT rowid AS __rid, * FROM ${t} ORDER BY rowid`).all();
  }
  return JSON.stringify(out);
}

let n = 0;
function team() {
  process.env.SA_SERVICE_EDITIONS = '1'; process.env.SA_TEAM_CAPTURE = '1';
  const keys = { owner: generateDeviceKeys('owner'), zoe: generateDeviceKeys('zoe') };
  const devices = {};
  for (const [name, k] of Object.entries(keys)) devices[`inst-${name}`] = { id: k.deviceId, publicKey: k.signPub, writer: name === 'owner', revoked: false, streaming: true };
  return { relay: createFakeServiceRelay({ devices }), keys };
}
async function serverArtist(t) {
  const r = await t.relay.rpc('edition_artist_ensure', { p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_local_ref: MAX, p_display_name: MAX });
  return r.artist_id;
}
function mac(t, name, aid) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  fs.chmodSync(file, 0o644);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  seed(db);
  const k = t.keys[name];
  const ctx = { signedIn: true, orgId: t.relay.orgId, installId: `inst-${name}`, deviceId: k.deviceId, isWriter: name === 'owner', role: name === 'owner' ? 'writer' : 'reader' };
  const work = path.join(BASE, `work-${name}-${n}`);
  const receiver = createServiceReceiver({
    relay: t.relay, getContext: async () => ctx, getDb: () => db, statePath: path.join(work, 'svc-reader.json'),
    resolveAccountId: async (a, hint) => (a === aid ? (hint === MAX ? MAX : 'mismatch') : null),
  });
  const publisher = createServicePublisher({
    relay: t.relay, getContext: async () => ctx, getSigningKey: async () => k.signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: path.join(work, 'svc-out'), receiver,
  });
  return { name, db, ctx, receiver, publisher };
}

// The lease manager + team-capture seams, wired the way team-capture-wiring does.
function teamCaptureFor(t, m, aid) {
  const log = [];
  let live = null;
  const lease = {
    async acquire({ service }) {
      const a = await t.relay.rpc('capture_lease_acquire', { p_org_id: t.relay.orgId, p_install_id: m.ctx.installId, p_service: service, p_artist_id: aid, p_kind: 'capture' });
      live = { orgId: t.relay.orgId, service, artistId: aid, accountId: MAX, leaseId: a.lease_id, fence: a.fence, hardCapAt: Date.now() + 40 * 60 * 1000 };
      log.push('acquire');
      return { ok: true, lease: live };
    },
    current: () => live,
    async runCommit(fn) {
      try { return { ok: true, value: await fn(live) }; } catch (e) { return { ok: false, code: 'E_LEASE_COMMIT_FAILED', error: e.message }; }
    },
    async release(why) {
      log.push(`release:${why}`);
      if (live) await t.relay.rpc('capture_lease_release', { p_org_id: t.relay.orgId, p_install_id: m.ctx.installId, p_lease_id: live.leaseId, p_reason: why }).catch(() => {});
      live = null;
    },
  };
  const cfg = {
    lease,
    resolveArtistId: async () => aid,
    catchUp: async (partition, l) => {
      const r = await m.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l });
      if (!r.ok) { const e = new Error(r.message || r.code); e.code = r.code; throw e; }
    },
    servicePublisher: {
      publishNow: (partition, ctx) => m.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: ctx, inCommit: true })
        .then((r) => (r && r.ok === false ? { ...r, error: r.message || r.code } : r)),
      landed: () => m.publisher.checkLanded({ service: 'spotify', accountId: MAX }),
    },
    getDb: () => m.db,
  };
  const tc = { ...realTc, teamLockApplies: (s) => realTc.STREAMING_SERVICES.includes(s), teamConfig: () => cfg };
  return { tc, log, cfg };
}

// A fake clock: sleep advances it, so a 2-minute retry window runs instantly.
function fastClock(onSleep = null) {
  let now = 1_000_000;
  const sleeps = [];
  return { sleeps, deps: { now: () => now, sleep: async (ms) => { sleeps.push(ms); now += ms; if (onSleep) await onSleep(sleeps.length); } } };
}

test('review repro: the commit RPC fails -> retried, then undone; message is plain; the lease is released; nobody ever sees the rows', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const owner = mac(t, 'owner', aid);
  const { tc, log } = teamCaptureFor(t, zoe, aid);

  // r1 lands and is shared.
  const r1 = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, label: 'sweep', commit: async () => { sweep(zoe.db, '2026-10-02', 120); return 'r1'; } }, { teamCapture: tc });
  assert.deepEqual([r1.ok, r1.shared, r1.value], [true, true, 'r1'], JSON.stringify(r1));
  assert.equal((await owner.receiver.checkNow()).results[0].status, 'applied');
  assert.equal(dayCount(owner, '2026-10-02'), 1);

  // r2: the server never takes the commit (offline for the whole retry window).
  const before = dump(zoe.db);
  t.relay.offline = false;
  t.relay.failOnce = { service_edition_commit: 'E_RELAY_OFFLINE' };
  const clock = fastClock(() => { t.relay.offline = true; });
  const r2 = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, label: 'sweep', commit: async () => { sweep(zoe.db, '2026-10-03', 140); return 'r2'; } },
    { teamCapture: tc, ...clock.deps });
  t.relay.offline = false;
  assert.equal(r2.ok, false, JSON.stringify(r2));
  assert.equal(r2.error, MAYBE_SAVED);
  assert.equal(r2.landedUnknown, true);
  assert.equal(r2.rolledBack, true);
  assert.equal(r2.committed, false);
  assert.doesNotMatch(JSON.stringify(r2), /not shared yet/);
  assert.ok(clock.sleeps.length >= 2, `retried with backoff: ${clock.sleeps}`);
  assert.ok(clock.sleeps.reduce((a, b) => a + b, 0) <= 2 * 60 * 1000, 'within ~2 minutes');
  assert.equal(dump(zoe.db), before, 'every row exactly as before the write');
  assert.equal(dayCount(zoe, '2026-10-03'), 0, 'zoe 10-03: 0 (nothing kept)');
  assert.equal(log[log.length - 1], 'release:released', 'lease released');

  // The next catch-up changes nothing on zoe; the owner never saw 10-03.
  await zoe.receiver.checkNow();
  assert.equal(dump(zoe.db).length > 0 && dayCount(zoe, '2026-10-03'), 0);
  await owner.receiver.checkNow();
  assert.equal(dayCount(owner, '2026-10-03'), 0);

  // "Try again" works: the same write lands and reaches the owner.
  const r3 = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, label: 'sweep', commit: async () => { sweep(zoe.db, '2026-10-03', 140); return 'r3'; } }, { teamCapture: tc });
  assert.deepEqual([r3.ok, r3.shared], [true, true], JSON.stringify(r3));
  await owner.receiver.checkNow();
  assert.equal(dayCount(owner, '2026-10-03'), 1);
  assert.equal(dayCount(zoe, '2026-10-03'), 1);
  assert.equal(svcBuild.servicePartitionHash(owner.db, MAX, 'spotify').content_hash, svcBuild.servicePartitionHash(zoe.db, MAX, 'spotify').content_hash);
});

test('a publish that fails once and succeeds on the 2nd attempt is shared (nothing undone)', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const { tc } = teamCaptureFor(t, zoe, aid);
  t.relay.failOnce = { service_edition_commit: 'E_RELAY_OFFLINE' };
  const clock = fastClock();
  const r = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, commit: async () => { sweep(zoe.db, '2026-10-02', 120); return 'ok'; } }, { teamCapture: tc, ...clock.deps });
  assert.deepEqual([r.ok, r.shared, r.value], [true, true, 'ok'], JSON.stringify(r));
  assert.deepEqual(clock.sleeps, [2000], 'one backoff, then the 2nd attempt landed');
  assert.equal(dayCount(zoe, '2026-10-02'), 1);
  assert.equal(t.relay.heads.get(`artist:${aid}:spotify`).seq, 1);
});

test('delete-platform: a purge the team never got is undone; the deleted history comes back byte for byte', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const { tc } = teamCaptureFor(t, zoe, aid);
  // Some history shared first.
  await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, commit: async () => sweep(zoe.db, '2026-10-02', 120) }, { teamCapture: tc });
  zoe.db.prepare("INSERT INTO scrape_runs (account_id, platform_key, run_type, status, started_at) VALUES (?, 'spotify', 'scrape', 'ok', ?)").run(MAX, NOW);
  const all = () => JSON.stringify({ d: dump(zoe.db), runs: zoe.db.prepare('SELECT rowid AS __rid, * FROM scrape_runs ORDER BY rowid').all() });
  const before = all();
  t.relay.failOnce = { service_edition_commit: 'E_RELAY_OFFLINE' };
  const clock = fastClock(() => { t.relay.offline = true; });
  const purge = () => {
    zoe.db.exec('BEGIN');
    zoe.db.prepare("DELETE FROM daily_snapshots WHERE account_id = ? AND platform_key = 'spotify'").run(MAX);
    zoe.db.prepare("DELETE FROM release_metric_points WHERE account_id = ? AND platform_key = 'spotify'").run(MAX);
    zoe.db.prepare("DELETE FROM scrape_runs WHERE account_id = ? AND platform_key = 'spotify'").run(MAX);
    zoe.db.prepare("DELETE FROM account_platforms WHERE account_id = ? AND platform_key = 'spotify'").run(MAX);
    zoe.db.exec('COMMIT');
    return { ok: true };
  };
  const r = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, label: 'history delete', commit: purge,
    extraScopes: platformDataScope({ accountId: MAX, platformKey: 'spotify' }) }, { teamCapture: tc, ...clock.deps });
  t.relay.offline = false;
  assert.equal(r.ok, false);
  assert.equal(r.error, MAYBE_SAVED);
  assert.equal(all(), before, 'history, platform row and runs restored exactly');
  assert.ok(dayCount(zoe, '2026-10-01') === 1 && dayCount(zoe, '2026-10-02') === 1);
});

test('a commit that landed with its answer lost is NOT rolled back: the head is checked first', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const { tc } = teamCaptureFor(t, zoe, aid);
  // The commit lands, its answer is lost; every retry fails before the commit
  // (head fetch refused), so only the final head check can see it landed.
  t.relay.dropReplyOnce = 'service_edition_commit';
  const clock = fastClock(() => { t.relay.failOnce = { edition_heads_since_v2: 'E_RELAY_OFFLINE' }; });
  const r = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, commit: async () => { sweep(zoe.db, '2026-10-02', 120); return 'kept'; } },
    { teamCapture: tc, ...clock.deps, publishRetryMs: 3000 });
  assert.deepEqual([r.ok, r.shared, r.value], [true, true, 'kept'], JSON.stringify(r));
  assert.ok(clock.sleeps.length >= 1, 'a retry ran and failed before the head check');
  assert.equal(dayCount(zoe, '2026-10-02'), 1, 'not undone');
  assert.equal(t.relay.heads.get(`artist:${aid}:spotify`).seq, 1);
  assert.equal(zoe.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get().applied_seq, 1, 'recorded as the applied head');
});

test('a non-retryable refusal (stale base) is not retried and is undone', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const { tc, cfg } = teamCaptureFor(t, zoe, aid);
  const realPub = cfg.servicePublisher.publishNow;
  let calls = 0;
  cfg.servicePublisher.publishNow = async () => { calls += 1; return { ok: false, code: 'E_SERVICE_BASE_STALE', error: 'newer numbers' }; };
  const before = dump(zoe.db);
  const clock = fastClock();
  const r = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: MAX, commit: async () => sweep(zoe.db, '2026-10-02', 1) }, { teamCapture: tc, ...clock.deps });
  cfg.servicePublisher.publishNow = realPub;
  assert.equal(r.ok, false);
  assert.equal(calls, 1);
  assert.deepEqual(clock.sleeps, []);
  assert.equal(dump(zoe.db), before);
});

test('wording: the old "Saved on this computer, not shared yet" text is gone from the app', () => {
  const ROOT = path.resolve(__dirname, '..');
  assert.equal(realTc.shareFailureMessage('whatever'), NOT_SAVED);
  assert.equal(leaseRun.NOT_SAVED_MESSAGE, NOT_SAVED);
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|cjs|mjs|html)$/.test(e.name) && /not shared yet/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, 'electron'));
  walk(path.join(ROOT, 'renderer'));
  assert.deepEqual(hits, []);
});
