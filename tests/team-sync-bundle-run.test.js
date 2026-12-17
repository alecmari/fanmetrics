'use strict';

// PLAN-TEAM-SYNC §5.3b: the owner's bundle RUNNER (electron/team/bundle-run.js +
// v2/sync/bundle-publish.js) end to end, against the REAL migrations on PGlite
// (tests/helpers/pglite-relay.js) with three Macs: the owner (evidence writer),
// Lilly (manager) and the boss (manager). Real SQLite, real lease managers
// (no-op timers), real service publishers / receivers, real base receivers.
//
// After EVERY step the read models (totals) and every partition hash are
// identical on every member still in the team, and no teammate cycle ever
// shows a dip or a double count.
//
// Pins: F1 merge through runBundle; a lost commit reply replayed; unknown ->
// restart -> bundle_commit_status committed / missing (CAS holds: sent again);
// the owner dies after upload before commit -> leases expire, nothing changed,
// a teammate captures, the restart discards the working copy; the owner device
// revoked mid-run; a corrupt journal is refused; a full mixed day.
// SERVER FIRST (2026-10-19): the tool runs on a private working copy; the
// owner's live database changes only once the server accepted the bundle, so
// "Not shared — nothing changed" is checked byte for byte, and no working copy
// is ever left on disk (tests/team-sync-server-first.test.js runs the REAL
// merge / move / pitch / Undo tools).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-bundle-run');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

process.env.SA_SERVICE_EDITIONS = '1';
process.env.SA_TEAM_CAPTURE = '1';

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const reg = require('../electron/v2/sync/edition-tables');
const { signEdition } = require('../electron/v2/sync/edition-signature');
const { createServiceReceiver } = require('../electron/v2/sync/service-receiver');
const { createServicePublisher } = require('../electron/v2/sync/service-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { createBundlePublisher } = require('../electron/v2/sync/bundle-publish');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const { createBundleJournal } = require('../electron/team/bundle-journal');
const { createPublishGate } = require('../electron/team/publish-gate');
const bundleRun = require('../electron/team/bundle-run');
const realTc = require('../electron/capture/team-capture');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createPgliteServer, SEED_OWNER } = require('./helpers/pglite-relay');

const NOW = '2026-10-19T12:00:00.000Z';
const BOSS = '44444444-4444-4444-8444-444444444444';
const LILLY = '66666666-6666-4666-8666-666666666666';
const USER = { boss: BOSS, lilly: LILLY };
const INSTALL = {
  owner: '27f58af6-a944-4e15-9894-2ab29c68ee43',
  boss: 'dddd0001-2ad3-45f9-b50b-a15edd100001',
  lilly: 'ffff0001-2ad3-45f9-b50b-a15eff100001',
};
const ONE = 'acc-one';
const TWO = 'acc-two';
const KIT = 'acc-delia';
const NAMES = { [ONE]: 'Elias', [TWO]: 'Elias (alias)', [KIT]: 'Delia' };
const SVCS = ['apple', 'spotify', 'pitches'];
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let seqNo = 0;
const tmp = (label) => path.join(BASE, `${label}-${++seqNo}`);
const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };

function seed(db) {
  for (const [id, name] of Object.entries(NAMES)) {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
  }
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
                          VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)`);
  rel.run('rel-one', ONE, 'One Song', 'title:one song', NOW, NOW);
  rel.run('rel-two', TWO, 'Alias Song', 'title:alias song', NOW, NOW);
  const pt = db.prepare("INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, 'imported', '{}')");
  pt.run('rel-one', 'spotify', '2026-10-01T00:00:00.000Z', 100);
  pt.run('rel-one', 'spotify', '2026-10-02T00:00:00.000Z', 110);
  pt.run('rel-two', 'spotify', '2026-10-01T00:00:00.000Z', 7);
  pt.run('rel-two', 'apple', '2026-10-01T00:00:00.000Z', 3);
  const snap = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                           VALUES (?, ?, ?, ?, ?, ?, '{}')`);
  for (const [acc, f, d] of [[ONE, 500, '01'], [TWO, 50, '02'], [KIT, 70, '01']]) snap.run(acc, 'instagram', 'instagram', `2026-10-${d}`, `2026-10-${d}T10:00:00.000Z`, f);
  addPitch(db, TWO, 'Curator A', 'Alias Song');
}

function addPitch(db, acc, curator, track) {
  db.prepare("INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status, payload_json) VALUES (?, 'groover', ?, 'L', ?, '2026-10-01', 'pending', '{}')")
    .run(acc, curator, track);
}
function addPoint(db, relId, platform, day, streams) {
  db.prepare("INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, 'imported', '{}')")
    .run(relId, platform, `2026-10-${day}T00:00:00.000Z`, streams);
}

// The owner tool's ONE local transaction.
function mergeInto(db, target, source) {
  db.exec('BEGIN');
  db.prepare('UPDATE releases SET account_id = ? WHERE account_id = ?').run(target, source);
  db.prepare('UPDATE daily_snapshots SET account_id = ? WHERE account_id = ?').run(target, source);
  db.prepare('UPDATE pitch_submissions SET account_id = ? WHERE account_id = ?').run(target, source);
  db.exec('COMMIT');
}

function totals(db, accs = [ONE, TWO]) {
  const marks = accs.map(() => '?').join(', ');
  const per = (pk) => db.prepare(`SELECT COALESCE(SUM(p.streams), 0) AS n, COUNT(*) AS c FROM release_metric_points p JOIN releases r ON r.id = p.release_id WHERE r.account_id IN (${marks}) AND p.platform_key = ?`).get(...accs, pk);
  const sp = per('spotify');
  const ap = per('apple');
  const rels = db.prepare(`SELECT COUNT(*) AS n FROM releases WHERE account_id IN (${marks})`).get(...accs).n;
  const snaps = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(followers), 0) AS f FROM daily_snapshots WHERE account_id IN (${marks})`).get(...accs);
  const pitches = db.prepare(`SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id IN (${marks})`).get(...accs).n;
  const orphans = db.prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE release_id NOT IN (SELECT id FROM releases)').get().n;
  return `spotify=${sp.n}/${sp.c} apple=${ap.n}/${ap.c} releases=${rels} snaps=${snaps.n}/${snaps.f} pitches=${pitches} orphans=${orphans}`;
}

function fingerprint(db) {
  const out = { totals: totals(db, [ONE, TWO, KIT]) };
  for (const acc of [ONE, TWO, KIT]) {
    for (const s of SVCS) out[`${acc}:${s}`] = svcBuild.servicePartitionHash(db, acc, s).content_hash;
    out[`${acc}:base`] = JSON.stringify({
      rel: db.prepare('SELECT id, canonical_key FROM releases WHERE account_id = ? ORDER BY id').all(acc).map((r) => ({ ...r })),
      snaps: db.prepare('SELECT platform_key, followers FROM daily_snapshots WHERE account_id = ? ORDER BY platform_key, followers').all(acc).map((r) => ({ ...r })),
    });
  }
  return out;
}

async function world() {
  const server = await createPgliteServer({ users: [{ id: BOSS, email: 'boss@example.invalid' }, { id: LILLY, email: 'lilly@example.invalid' }] });
  const org = await server.bootstrapOrg(SEED_OWNER, 'Org');
  const keys = { owner: generateDeviceKeys('owner'), boss: generateDeviceKeys('boss'), lilly: generateDeviceKeys('lilly') };
  const dev = {};
  dev.owner = (await server.enroll(SEED_OWNER, INSTALL.owner, keys.owner.signPub)).deviceId;
  dev.boss = (await server.admit(SEED_OWNER, BOSS, 'boss@example.invalid', 'manager', INSTALL.boss, keys.boss.signPub)).deviceId;
  dev.lilly = (await server.admit(SEED_OWNER, LILLY, 'lilly@example.invalid', 'manager', INSTALL.lilly, keys.lilly.signPub)).deviceId;
  await server.profile(SEED_OWNER, 'Alec');
  const ownerRelay = server.relayFor({ userId: SEED_OWNER, installId: INSTALL.owner });
  const aid = {};
  for (const [acc, nm] of Object.entries(NAMES)) {
    aid[acc] = (await ownerRelay.rpc('edition_artist_ensure', { p_org_id: org, p_install_id: INSTALL.owner, p_local_ref: acc, p_display_name: nm })).artist_id;
  }
  // F1: the merge target is the artist whose server id sorts FIRST.
  const [target, source] = aid[ONE] < aid[TWO] ? [ONE, TWO] : [TWO, ONE];
  return { server, org, keys, dev, aid, target, source };
}

function freshDb(name) {
  const file = tmp(`${name}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  fs.chmodSync(file, 0o644);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}

function leaseManager(relay, ctx) {
  return createCaptureLeaseManager({ relay, getContext: async () => ctx, timers: TIMERS });
}

// ---- the owner --------------------------------------------------------------------
function ownerMac(w, { db: given = null, file: givenFile = null, journalFile = null, workRoot = null } = {}) {
  let file = givenFile;
  let db = given;
  if (!db) { ({ file, db } = freshDb('owner')); seed(db); }
  const relay = w.server.relayFor({ userId: SEED_OWNER, installId: INSTALL.owner });
  const ctx = { signedIn: true, orgId: w.org, installId: INSTALL.owner, deviceId: w.dev.owner };
  const journal = createBundleJournal({ file: journalFile || tmp('bundle-journal.json') });
  const byArtist = Object.fromEntries(Object.entries(w.aid).map(([acc, a]) => [a, acc]));
  const svc = createServiceReceiver({
    relay, getContext: async () => ctx, getDb: () => db, statePath: tmp('owner-svc.json'), enabled: () => true,
    resolveAccountId: async (a, hint) => (byArtist[a] ? (byArtist[a] === hint ? hint : 'mismatch') : null),
    resolveArtistId: async (acc) => w.aid[acc] || null,
    isPendingLocal: (p) => journal.covers(p),
  });
  // One local publish gate per Mac (review 6 F3).
  const gate = createPublishGate();
  const publisher = createServicePublisher({
    relay, getContext: async () => ctx, getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: tmp('owner-svc-out'), receiver: svc, publishGate: gate,
  });
  const mgr = leaseManager(relay, ctx);
  const bundle = createBundlePublisher({
    relay, getContext: async () => ctx, getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: tmp('bundle-out'), baseOpts: () => ({ format: 2, now: NOW }),
  });
  const o = { name: 'owner', file, db, relay, ctx, svc, publisher, mgr, bundle, journal, journalFile: journal.file, gate, workRoot: workRoot || tmp('bundle-work') };
  o.deps = (extra = {}) => ({
    teamCapture: { ...realTc, teamLockApplies: () => true },
    lease: o.mgr, bundle: o.bundle, journal: o.journal, getDb: () => db, publishGate: o.gate,
    catchUp: async (partition, lease, opts = {}) => {
      const sp = reg.parseServicePartition(partition);
      const r = await o.svc.catchUp({ service: sp.service, accountId: sp.accountId, artistId: opts.artistId, lease });
      if (!r.ok) { const e = new Error(r.message || r.code); e.code = r.code; throw e; }
    },
    resolveArtistId: async (a) => w.aid[a] || null,
    nameOf: (a) => NAMES[a], selfName: () => 'Alec',
    sleep: async () => {}, commitRetryMs: 0,
    workRoot: o.workRoot,
    // Review 8 F1: every bundle-run caller carries quiesce + onApplied (the app's _bundleDeps).
    quiesce: (ids, fn) => fn(), onApplied: () => {},
    // The tool again after a restart (the server accepted it meanwhile).
    replay: { merge: (args, ctx) => { mergeInto(ctx.db, args.target, args.source); return { ok: true }; } },
    ...extra,
  });
  o.publishBase = async (acc) => {
    const pk = `artist:${w.aid[acc]}`;
    const heads = await relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
    const h = heads.find((x) => x.partition_key === pk);
    const r = build.buildEdition({ sourceDbPath: file, partition: build.artistPartition(acc), outDir: tmp('base-out'), format: 2, now: NOW, force: true, minSeq: (h ? Number(h.seq) : 0) + 1 });
    const bytes = fs.readFileSync(r.filePath);
    const objectPath = `${w.org}/${w.aid[acc]}/${r.seq}.sae`;
    await relay.storage.upload('editions', objectPath, bytes, { upsert: false });
    await relay.rpc('edition_commit', {
      p_org_id: w.org, p_install_id: INSTALL.owner, p_partition_key: pk, p_seq: r.seq, p_object_path: objectPath,
      p_sha256: r.sha256, p_size_bytes: r.sizeBytes, p_signature: signEdition(bytes, w.keys.owner.signPrivPkcs8),
      p_manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} },
    });
    build.recordBuiltEdition(db, r);
  };
  o.merge = (extra = {}) => bundleRun.runBundle({
    accountIds: [w.target, w.source], label: 'Merging Elias (alias) into Elias', tool: 'merge', args: { target: w.target, source: w.source },
    commit: async ({ db: d }) => { mergeInto(d, w.target, w.source); return { ok: true }; },
  }, o.deps(extra));
  /** Working copies left on disk (none once a bundle is over). */
  o.workLeft = () => { try { return fs.readdirSync(o.workRoot); } catch (_) { return []; } };
  /** A restart: same database and journal, fresh lease manager / receivers / publishers. */
  o.restart = () => { bundleRun._resetLive(); return ownerMac(w, { db, file, journalFile: o.journalFile, workRoot: o.workRoot }); };
  /** A crash: the process dies (its connection and TEMP triggers with it); a fresh connection on the same file. */
  o.crash = () => {
    bundleRun._resetLive();
    db.close();
    const fresh = new DatabaseSync(file);
    fresh.exec('PRAGMA foreign_keys = ON');
    return ownerMac(w, { db: fresh, file, journalFile: o.journalFile, workRoot: o.workRoot });
  };
  return o;
}

// ---- a teammate (manager) ---------------------------------------------------------
function teammate(w, name) {
  const { file, db } = freshDb(name);
  const relay = w.server.relayFor({ userId: USER[name], installId: INSTALL[name] });
  const ctx = { signedIn: true, orgId: w.org, installId: INSTALL[name], deviceId: w.dev[name] };
  const baseCtx = { ...ctx, isWriter: false, role: 'reader' };
  let svc = null;
  const base = createEditionReceiver({
    relay, getDb: () => db, statePath: tmp(`${name}-base.json`), getContext: async () => baseCtx,
    bundleClaims: () => (svc ? svc.bundleClaims() : Promise.resolve(null)),
  });
  const resolveArtistId = async (acc) => {
    const want = build.artistPartition(acc);
    const p = Object.values(base.status().partitions || {}).find((x) => x && !x.retired && x.localPartition === want && x.artistId);
    return p ? String(p.artistId) : null;
  };
  svc = createServiceReceiver({
    relay, getContext: async () => ctx, getDb: () => db, statePath: tmp(`${name}-svc.json`), enabled: () => true,
    resolveArtistId,
    resolveAccountId: async (a, hint) => { const m = await resolveArtistId(hint); return m ? (m === a ? hint : `mismatch:${m}`) : null; },
    baseBundle: {
      prepare: async (h) => base.prepareBundleBase(h, baseCtx),
      applied: (h) => base.bundleBaseApplied(h),
      record: (h, r) => base.recordBundleBase(h, r, baseCtx),
    },
  });
  const publisher = createServicePublisher({
    relay, getContext: async () => ctx, getSigningKey: async () => w.keys[name].signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: tmp(`${name}-svc-out`), receiver: svc,
  });
  return { name, file, db, relay, ctx, base, svc, publisher, mgr: leaseManager(relay, ctx) };
}

/** An ordinary capture on mac `m`: lease, catch up, write, publish, release. */
async function capture(w, m, acc, service, write) {
  const a = await m.mgr.acquire({ service, accountId: acc, artistId: w.aid[acc] });
  if (!a.ok) return a;
  try {
    const cu = await m.svc.catchUp({ service, accountId: acc, artistId: w.aid[acc], lease: m.mgr.current() });
    assert.equal(cu.ok, true, `${m.name} catch-up ${acc}:${service}: ${JSON.stringify(cu)}`);
    if (write) write(m.db);
    const r = await m.publisher.publishServiceCapture({ service, accountId: acc, lease: m.mgr });
    assert.ok(r.status === 'committed' || (!write && r.status === 'unchanged'), `${m.name} share ${acc}:${service}: ${JSON.stringify(r)}`);
    return { ok: true, ...r };
  } finally {
    await m.mgr.release('released');
  }
}

// One teammate receiver cycle; no dip or double count, whatever it did.
async function cycle(m, which, allowed, label) {
  const r = which === 'base' ? await m.base.checkNow() : await m.svc.checkNow();
  const bad = JSON.stringify(r).match(/E_SERVICE_REF_CLASH|E_SERVICE_COLLISION|E_EDITION_FK/);
  assert.equal(bad, null, `${m.name} ${label} ${which}: ${JSON.stringify(r)}`);
  const now = totals(m.db, [ONE, TWO, KIT]);
  if (allowed) assert.ok(allowed.includes(now), `${m.name} ${label} after the ${which} cycle: ${now} is neither ${allowed.join(' nor ')}`);
  assert.deepEqual(m.db.prepare('PRAGMA foreign_key_check').all(), [], `${m.name} ${label}: references intact`);
}

/** Every Mac settles; the invariant after every cycle; then everyone is identical. */
async function settleAll(owner, mates, allowed, label) {
  for (let i = 0; i < 3; i += 1) {
    await owner.svc.checkNow();
    for (const m of mates) {
      await cycle(m, 'base', allowed, label);
      await cycle(m, 'svc', allowed, label);
    }
  }
  const want = fingerprint(owner.db);
  for (const m of mates) assert.deepEqual(fingerprint(m.db), want, `${m.name} = the owner after ${label}`);
}

async function shareAll(w, owner, mates) {
  for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
  for (const acc of [ONE, TWO]) for (const s of SVCS) await capture(w, owner, acc, s);
  // The ordinary first share lands in any number of steps (no invariant).
  await settleAll(owner, mates, null, 'first share');
}

const all = (o) => totals(o.db, [ONE, TWO, KIT]);
const heads = async (o) => new Map((await o.relay.rpc('edition_heads_since_v2', { p_org_id: o.ctx.orgId, p_since: null })).map((h) => [h.partition_key, Number(h.seq)]));

test('F1 through runBundle: id-order merge of Spotify + Apple + pitches is shared whole; teammates never dip or double count', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [lilly, boss]);
  const before = all(owner);
  assert.deepEqual(bundleRun.servicesTouched(owner.db, [w.target, w.source]), ['apple', 'spotify', 'pitches']);

  // While the bundle is in flight: the owner's words, and Lilly sees the holder in words.
  const realCommit = owner.bundle.commit;
  let seen = null;
  owner.bundle = { ...owner.bundle, commit: async (a) => {
    seen = { status: bundleRun.bundleStatus(owner.deps()) };
    const r = await lilly.mgr.acquire({ service: 'spotify', accountId: w.target, artistId: w.aid[w.target] });
    seen.lilly = r;
    return realCommit(a);
  } };
  const r = await owner.merge();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.share, 'shared');
  assert.equal(r.words, 'Shared');
  assert.equal(seen.status.state, 'sharing');
  assert.equal(seen.status.words, 'Sharing Alec’s reorganisation of Elias and Elias (alias)…'.replace('Elias and Elias (alias)', `${NAMES[w.target]} and ${NAMES[w.source]}`));
  assert.equal(seen.lilly.ok, false);
  assert.equal(seen.lilly.code, 'E_LEASE_HELD');
  assert.equal(seen.lilly.holder.kind, 'reorganise');
  assert.match(realTc.leaseRefusalMessage('spotify', seen.lilly), /is reorganising/);
  assert.equal(owner.journal.read(), null, 'journal cleared');
  assert.deepEqual(owner.workLeft(), [], 'the working copy is gone');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 0, 'applied to the live database once accepted');
  assert.equal(all(owner), before, 'the merge moves rows, never adds or loses them');
  const st = await owner.relay.rpc('capture_leases_status', { p_org_id: w.org });
  assert.ok(st.every((x) => !x.lease_id || x.state !== 'live'), `every lease released: ${JSON.stringify(st)}`);

  await settleAll(owner, [lilly, boss], [before], 'merge');
  assert.equal(boss.db.prepare('SELECT account_id FROM releases WHERE id = ?').get(w.source === TWO ? 'rel-two' : 'rel-one').account_id, w.target);
  // The owner recorded its own editions as landed: its next ordinary capture goes above them.
  const r2 = await capture(w, owner, w.target, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '05', 5));
  assert.equal(r2.ok, true);
  const after = all(owner);
  await settleAll(owner, [lilly, boss], [before, after], 'capture after merge');
  await w.server.close();
});

test('a lost bundle_commit reply: the retry is answered replayed, everyone converges', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  w.server.failNext('bundle_commit', { after: true });
  const r = await owner.merge();
  assert.equal(r.share, 'shared', JSON.stringify(r));
  await settleAll(owner, [boss], [before], 'lost reply');
  await w.server.close();
});

test('unknown -> restart -> status committed: the built editions are recorded as landed', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  w.server.failNext('bundle_commit', { after: true });
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.share, 'unknown');
  assert.equal(r.words, 'Couldn’t confirm — checking when back online');
  assert.equal(owner.journal.read().phase, 'unknown');
  assert.equal(bundleRun.bundleStatus(owner.deps()).state, 'unknown');
  assert.equal(bundleRun.journalCovers(`artist:${w.target}:spotify`, owner.deps()), true, 'held while unconfirmed');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1, 'the live database is untouched while unconfirmed');
  assert.equal(owner.workLeft().length, 1, 'the working copy is kept while unconfirmed');
  // The owner's own receiver leaves the held partitions alone meanwhile.
  await owner.svc.checkNow();
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.done, true, JSON.stringify(res));
  assert.equal(res.state, 'shared');
  assert.equal(owner.journal.read(), null);
  assert.deepEqual(owner.workLeft(), []);
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 0, 'applied once confirmed');
  assert.equal(all(owner), before);
  await settleAll(owner, [boss], [before], 'committed');
  const r2 = await capture(w, owner, w.target, 'apple', (db) => addPoint(db, 'rel-one', 'apple', '06', 6));
  assert.equal(r2.ok, true);
  await settleAll(owner, [boss], [before, all(owner)], 'capture after landed');
  await w.server.close();
});

test('unknown -> restart -> status missing: the compare-and-swap still holds, so it is sent again', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  w.server.failNext('bundle_commit', { code: 'E_RELAY_OFFLINE' });
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  for (const which of ['base', 'svc']) await cycle(boss, which, [before], 'nothing visible yet');
  assert.equal(all(boss), before, 'teammates saw nothing');
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'shared', JSON.stringify(res));
  await settleAll(owner, [boss], [before], 'sent again');
  await w.server.close();
});

test('release 18 sync-wire: a pre-cutover gate on resume is waiting, never "not shared"; once open the bundle is sent again', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  w.server.failNext('bundle_commit', { code: 'E_RELAY_OFFLINE' });
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  owner = owner.restart();
  let shut = { code: 'E_LEASE_PRE_CUTOVER', self: true, by: null };
  owner.mgr = createCaptureLeaseManager({ relay: owner.relay, getContext: async () => owner.ctx, timers: TIMERS, gate: async () => shut });
  const gated = await bundleRun.resumeBundle(owner.deps());
  assert.equal(gated.done, false, JSON.stringify(gated));
  assert.equal(gated.waiting, true);
  assert.equal(gated.code, 'E_LEASE_PRE_CUTOVER');
  assert.ok(owner.journal.read(), 'still journaled: nothing cancelled');
  assert.equal(owner.workLeft().length, 1, 'the working copy is kept');
  shut = null;
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'shared', JSON.stringify(res));
  await settleAll(owner, [boss], [before], 'sent once the gate opened');
  await w.server.close();
});

test('the owner dies after upload, before commit: leases expire, nothing changed; a teammate captures; the restart discards the copy and says so', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [lilly, boss]);
  const before = all(owner);
  const headsBefore = await heads(owner);
  // The app is killed inside bundle_commit's send: the promise never settles.
  owner.bundle = { ...owner.bundle, commit: () => new Promise(() => {}) };
  owner.merge();
  for (let i = 0; i < 200 && !(owner.journal.read() && owner.journal.read().phase === 'committing'); i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(owner.journal.read().phase, 'committing');
  assert.deepEqual(await heads(owner), headsBefore, 'nothing committed');
  // Its leases block teammates only until they expire.
  const held = await lilly.mgr.acquire({ service: 'spotify', accountId: w.target, artistId: w.aid[w.target] });
  assert.equal(held.code, 'E_LEASE_HELD');
  await w.server.sql("UPDATE public.capture_leases SET last_beat_at = now() - interval '6 minutes' WHERE lease_id IS NOT NULL");
  for (const m of [lilly, boss]) assert.equal(all(m), before, `${m.name}: nothing changed`);
  const lr = await capture(w, lilly, w.target, 'spotify', (db) => addPoint(db, w.target === ONE ? 'rel-one' : 'rel-two', 'spotify', '07', 70));
  assert.equal(lr.ok, true);
  // Restart: missing, and the team's numbers moved first -> undone here, said plainly.
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.done, true, JSON.stringify(res));
  assert.equal(res.state, 'not_shared');
  assert.match(res.words, /Not shared — nothing changed/);
  assert.equal(owner.journal.read(), null);
  assert.deepEqual(owner.workLeft(), [], 'the working copy is gone');
  const after = all(lilly);
  await settleAll(owner, [lilly, boss], [before, after], 'after the cancel');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1, 'the merge never reached the owner’s live data');
  await w.server.close();
});

test('the owner device is revoked mid-run: refused, nothing changed anywhere', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  const fpBefore = fingerprint(owner.db);
  const realCommit = owner.bundle.commit;
  owner.bundle = { ...owner.bundle, commit: async (a) => {
    await owner.relay.rpc('device_revoke', { p_org_id: w.org, p_device_id: w.dev.owner });
    return realCommit(a);
  } };
  const r = await owner.merge();
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.share, 'not_shared');
  assert.equal(r.nothingChanged, true);
  assert.match(r.error, /Not shared — nothing changed/);
  assert.deepEqual(fingerprint(owner.db), fpBefore, 'the owner is exactly as before');
  assert.equal(owner.journal.read(), null);
  assert.deepEqual(owner.workLeft(), []);
  for (const which of ['base', 'svc', 'base', 'svc']) await cycle(boss, which, [before], 'revoked');
  assert.deepEqual(fingerprint(boss.db), fpBefore);
  await w.server.close();
});

test('a corrupt journal is refused, never read as empty', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  fs.mkdirSync(path.dirname(owner.journalFile), { recursive: true });
  fs.writeFileSync(owner.journalFile, '{"phase": "committing", trunc');
  const fp = fingerprint(owner.db);
  let ran = false;
  const r = await bundleRun.runBundle({ accountIds: [ONE, TWO], label: 'Merging', commit: async () => { ran = true; return { ok: true }; } }, owner.deps());
  assert.equal(r.ok, false);
  assert.match(r.code, /E_BUNDLE_JOURNAL/);
  assert.equal(ran, false);
  assert.deepEqual(fingerprint(owner.db), fp);
  assert.equal(bundleRun.journalCovers(`artist:${ONE}:spotify`, owner.deps()), true, 'fail closed');
  assert.equal(bundleRun.bundleStatus(owner.deps()).corrupt, true);
  await w.server.close();
});

test('a full mixed day: identical read models and partition hashes after every step', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  let mates = [lilly, boss];
  await shareAll(w, owner, mates);
  const step = async (label, fn) => {
    const before = all(owner);
    await fn();
    const after = all(owner);
    // Teammate-originated steps change the writer's Mac only on its receive.
    const pre = mates.map((m) => all(m));
    await settleAll(owner, mates, [...new Set([before, after, ...pre, all(owner)])], label);
  };
  // 1. Lilly captures Spotify.
  await step('lilly spotify', () => capture(w, lilly, ONE, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '03', 120)));
  // 2. The owner's Spotify API sweep is skipped while Lilly holds the lock.
  await step('owner sweep skipped', async () => {
    const l = await lilly.mgr.acquire({ service: 'spotify', accountId: TWO, artistId: w.aid[TWO] });
    assert.equal(l.ok, true);
    const o = await owner.mgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] });
    assert.equal(o.ok, false);
    assert.equal(o.code, 'E_LEASE_HELD');
    await lilly.mgr.release('released');
  });
  // 3. The boss imports an Apple CSV.
  await step('boss apple import', () => capture(w, boss, TWO, 'apple', (db) => addPoint(db, 'rel-two', 'apple', '04', 30)));
  // 4. The owner merges (Spotify + Apple + pitches), with a lost reply.
  const pre = all(owner);
  await owner.svc.checkNow();
  w.server.failNext('bundle_commit', { after: true });
  const r = await owner.merge();
  assert.equal(r.share, 'shared', JSON.stringify(r));
  await settleAll(owner, mates, [pre, all(owner)], 'merge');
  assert.equal(all(owner), pre);
  // 5. Lilly adds a pitch to the merged artist.
  await step('lilly pitch', () => capture(w, lilly, w.target, 'pitches', (db) => addPitch(db, w.target, 'Curator B', 'One Song')));
  // 6. Lilly is revoked: she can no longer take a lock.
  await w.server.sqlAs(SEED_OWNER, 'SELECT public.member_revoke($1, $2) AS r', [w.org, LILLY]);
  const refused = await lilly.mgr.acquire({ service: 'spotify', accountId: w.target, artistId: w.aid[w.target] });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  mates = [boss];
  // 7. The boss captures Spotify.
  await step('boss spotify', () => capture(w, boss, w.target, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '08', 130)));
  await w.server.close();
});

// ---- fifth adversarial review -------------------------------------------------------
function fingerprintOf(db, accs) {
  const fp = fingerprint(db);
  const out = { totals: totals(db, accs) };
  for (const acc of accs) {
    for (const s of SVCS) out[`${acc}:${s}`] = fp[`${acc}:${s}`];
    out[`${acc}:base`] = fp[`${acc}:base`];
  }
  return out;
}

async function settleSome(owner, mates, allowedOf, label, accsOf) {
  for (let i = 0; i < 3; i += 1) {
    await owner.svc.checkNow();
    for (const m of mates) {
      await cycle(m, 'base', allowedOf(m), label);
      await cycle(m, 'svc', allowedOf(m), label);
    }
  }
  for (const m of mates) assert.deepEqual(fingerprintOf(m.db, accsOf(m)), fingerprintOf(owner.db, accsOf(m)), `${m.name} = the owner (what it may see) after ${label}`);
}

test('F2 (review 5): a teammate restricted from the merge TARGET applies the visible part and stops seeing the moved rows; restricted from the source is fine too', async () => {
  bundleRun._resetLive();
  const w = await world();
  await w.server.restrict(LILLY, w.aid[w.target]);
  await w.server.restrict(BOSS, w.aid[w.source]);
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, []);
  const sees = (m) => (m === lilly ? [w.source, KIT] : [w.target, KIT]);
  await settleSome(owner, [lilly, boss], () => null, 'first share', sees);
  const before = { lilly: totals(lilly.db, [ONE, TWO, KIT]), boss: totals(boss.db, [ONE, TWO, KIT]) };
  assert.equal(lilly.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1);
  const r = await owner.merge();
  assert.equal(r.share, 'shared', JSON.stringify(r));
  const afterOwner = (m) => totals(owner.db, sees(m));
  const allowedOf = (m) => [before[m.name], afterOwner(m)];
  await settleSome(owner, [lilly, boss], allowedOf, 'merge', sees);
  assert.equal(totals(lilly.db, [ONE, TWO, KIT]), afterOwner(lilly), 'lilly simply stops seeing the moved rows');
  assert.equal(lilly.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 0);
  assert.equal(lilly.db.prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n, 0, 'no orphan points of the hidden artist');
  assert.equal(totals(boss.db, [ONE, TWO, KIT]), afterOwner(boss), 'boss (source hidden) holds the merged target');
  const ls = JSON.stringify(lilly.svc.status());
  assert.doesNotMatch(ls, /E_SERVICE_BUNDLE_INCOMPLETE|E_EDITION_FK/, 'nothing held');
  await w.server.close();
});

const expireLeases = (w) => w.server.sql("UPDATE public.capture_leases SET last_beat_at = now() - interval '6 minutes' WHERE lease_id IS NOT NULL");
const statusOf = async (o, changeId) => (await o.relay.rpc('bundle_commit_status', { p_org_id: o.ctx.orgId, p_install_id: o.ctx.installId, p_change_id: changeId })).state;

test('F1 (review 5): a held-back bundle_commit lands after status said missing; the lease refusal on resume does NOT undo it — bundle_cancel says committed, the owner records it landed', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  // The first bundle_commit is still on the wire when the app gives up; the
  // lease release cannot reach the server either, so the reorganise leases stay live.
  const held = w.server.holdBack('bundle_commit');
  w.server.failNext('capture_lease_release', { times: Infinity });
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  const changeId = r.changeId;
  w.server.stopFailing('capture_lease_release');
  for (const which of ['base', 'svc']) await cycle(boss, which, [before], 'nothing visible yet');
  // Restart: status says missing ... and THEN the held-back request lands.
  owner = owner.restart();
  let sawMissing = null;
  let late = null;
  const realStatus = owner.bundle.status;
  owner.bundle = { ...owner.bundle, status: async (id) => { const st = await realStatus(id); sawMissing = st.state; late = await held.land(); return st; } };
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(sawMissing, 'missing');
  assert.equal(late.ok, true, `the late request landed: ${late.error && late.error.message}`);
  assert.equal(res.done, true, JSON.stringify(res));
  assert.equal(res.state, 'shared', 'never undone on a lease refusal');
  assert.equal(owner.journal.read(), null);
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 0, 'the merge stays on the owner');
  assert.equal(await statusOf(owner, changeId), 'committed');
  assert.equal(all(owner), before);
  await settleAll(owner, [boss], [before], 'late commit');
  // The owner's own receiver never clashes with what it built; its next capture goes above.
  const own = await owner.svc.checkNow();
  assert.doesNotMatch(JSON.stringify(own), /E_SERVICE_REF_CLASH|E_SERVICE_COLLISION/);
  await expireLeases(w);
  const r2 = await capture(w, owner, w.target, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '09', 9));
  assert.equal(r2.ok, true);
  await settleAll(owner, [boss], [before, all(owner)], 'capture after the late commit');
  await w.server.close();
});

test('F1 (review 5): the cancel wins — heads moved on resume, bundle_cancel says cancelled, the owner undoes it; the late request is refused E_BUNDLE_CANCELLED', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  const fpBefore = fingerprint(owner.db);
  const held = w.server.holdBack('bundle_commit');
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  // A teammate captures the target meanwhile: the compare-and-swap no longer holds.
  const br = await capture(w, boss, w.target, 'spotify', (db) => addPoint(db, w.target === ONE ? 'rel-one' : 'rel-two', 'spotify', '10', 10));
  assert.equal(br.ok, true);
  const bossNow = all(boss);
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'not_shared', JSON.stringify(res));
  assert.equal(await statusOf(owner, r.changeId), 'cancelled');
  assert.deepEqual(owner.workLeft(), []);
  const headsNow = await heads(owner);
  const late = await held.land();
  assert.equal(late.ok, false);
  assert.match(String(late.error && late.error.message), /E_BUNDLE_CANCELLED/);
  assert.deepEqual(await heads(owner), headsNow, 'the late request moved nothing');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1, 'never applied on the owner');
  await settleAll(owner, [boss], [before, bossNow], 'cancelled');
  assert.notDeepEqual(fingerprint(owner.db), fpBefore, 'the owner received the boss capture');
  await w.server.close();
});

test('F1 (review 5): resume with more heads than bundle_commit takes — unsent, undone only after bundle_cancel (no answer: keeps checking)', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  const fpBefore = fingerprint(owner.db);
  const held = w.server.holdBack('bundle_commit');
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  owner = owner.restart();
  const realBuild = owner.bundle.build;
  let sent = 0;
  const realCommit = owner.bundle.commit;
  owner.bundle = {
    ...owner.bundle,
    build: async (a) => { const b = await realBuild(a); return { ...b, heads: [...b.heads, ...Array.from({ length: 65 - b.heads.length }, (_, i) => ({ ...b.heads[0], partition_key: `${b.heads[0].partition_key}#${i}` }))] }; },
    commit: async (a) => { sent += 1; return realCommit(a); },
  };
  // bundle_cancel cannot be reached: nothing is undone, it keeps checking.
  w.server.failNext('bundle_cancel');
  const first = await bundleRun.resumeBundle(owner.deps());
  assert.equal(first.done, false, JSON.stringify(first));
  assert.equal(first.waiting, true);
  assert.equal(first.words, 'Couldn’t confirm — checking when back online');
  assert.ok(owner.journal.read(), 'still journaled');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1, 'the live database was never changed');
  assert.equal(owner.workLeft().length, 1, 'the copy is kept without an answer');
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'not_shared', JSON.stringify(res));
  assert.deepEqual(owner.workLeft(), []);
  assert.equal(sent, 0, 'more than 64 heads are never sent');
  assert.equal(await statusOf(owner, r.changeId), 'cancelled');
  assert.deepEqual(fingerprint(owner.db), fpBefore, 'the owner is exactly as before');
  const late = await held.land();
  assert.match(String(late.error && late.error.message), /E_BUNDLE_CANCELLED/);
  await settleAll(owner, [boss], [before], 'too large');
  await w.server.close();
});

test('F3 (review 5): the owner Mac is revoked after its bundle committed — teammates still apply it and capture the merged artist; the revoked Mac commits nothing new', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [lilly, boss]);
  const before = all(owner);
  // Lilly applies the bundle at once; the boss's Mac is off.
  const r = await owner.merge();
  assert.equal(r.share, 'shared', JSON.stringify(r));
  for (const which of ['base', 'svc', 'base', 'svc']) await cycle(lilly, which, [before], 'lilly before revoke');
  await owner.relay.rpc('device_revoke', { p_org_id: w.org, p_device_id: w.dev.owner });
  const feed = await boss.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
  for (const h of feed.filter((x) => x.change_id)) assert.equal(h.writer_active, true, `${h.partition_key}: judged at commit`);
  // The boss comes back: the whole bundle applies, never E_EDITION_WRITER_INACTIVE.
  for (let i = 0; i < 3; i += 1) for (const which of ['base', 'svc']) await cycle(boss, which, [before], 'boss after revoke');
  assert.doesNotMatch(JSON.stringify(boss.svc.status()), /E_EDITION_WRITER_INACTIVE/);
  assert.doesNotMatch(JSON.stringify(boss.base.status()), /E_EDITION_WRITER_INACTIVE/);
  assert.deepEqual(fingerprint(boss.db), fingerprint(owner.db), 'the boss holds the merge');
  const bc = await capture(w, boss, w.target, 'spotify', (db) => addPoint(db, w.target === ONE ? 'rel-one' : 'rel-two', 'spotify', '11', 11));
  assert.equal(bc.ok, true, 'the boss captures the merged artist');
  const after = all(boss);
  for (let i = 0; i < 2; i += 1) for (const which of ['base', 'svc']) await cycle(lilly, which, [before, after], 'lilly after boss capture');
  assert.equal(all(lilly), after);
  // The revoked Mac can commit nothing new.
  await assert.rejects(owner.publishBase(KIT), /E_EDITION_NOT_WRITER|E_EDITION_NOT_ENTITLED|E_DEVICE|row-level security/);
  await w.server.close();
});

test('F4 (review 5): merging an alias with only social data is ONE base-only bundle; teammates never see 103 -> 70 -> 103', async () => {
  bundleRun._resetLive();
  const w = await world();
  const DUP = 'acc-delia-dup';
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  owner.db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(DUP, 'Delia (alias)', NOW, NOW);
  owner.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, 'instagram', 'instagram', '2026-10-03', '2026-10-03T10:00:00.000Z', 33, '{}')").run(DUP);
  w.aid[DUP] = (await owner.relay.rpc('edition_artist_ensure', { p_org_id: w.org, p_install_id: INSTALL.owner, p_local_ref: DUP, p_display_name: 'Delia (alias)' })).artist_id;
  await shareAll(w, owner, [boss]);
  await owner.publishBase(DUP);
  const four = (db) => totals(db, [ONE, TWO, KIT, DUP]);
  for (let i = 0; i < 2; i += 1) for (const which of ['base', 'svc']) await cycle(boss, which, null, 'alias arrives');
  const before = four(owner.db);
  assert.equal(four(boss.db), before);
  assert.match(before, /snaps=4\/653/);
  assert.deepEqual(bundleRun.servicesTouched(owner.db, [KIT, DUP]), [], 'social data only');
  const r = await bundleRun.runBundle({
    accountIds: [KIT, DUP], label: 'Merging Delia (alias) into Delia', tool: 'merge',
    commit: async ({ db: d }) => { mergeInto(d, KIT, DUP); return { ok: true }; },
  }, owner.deps());
  assert.equal(r.team, true, JSON.stringify(r));
  assert.equal(r.share, 'shared');
  const hs = (await owner.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null })).filter((h) => h.partition_key === `artist:${w.aid[KIT]}` || h.partition_key === `artist:${w.aid[DUP]}`);
  assert.equal(hs.length, 2);
  assert.ok(hs[0].change_id && hs[0].change_id === hs[1].change_id, 'both base heads moved in one bundle');
  for (let i = 0; i < 3; i += 1) {
    for (const which of ['base', 'svc']) {
      await cycle(boss, which, null, 'alias merge');
      assert.equal(four(boss.db), before, `boss ${which} cycle ${i}: no dip`);
    }
  }
  assert.equal(boss.db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get(KIT).n, 2, 'the alias rows arrived on Delia');
  await w.server.close();
});

// ---- sixth adversarial review -------------------------------------------------------
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');

const tiktok = (db, acc, followers, day = '12') => db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
  VALUES (?, 'tiktok', 'tiktok', ?, ?, ?, '{}')`).run(acc, `2026-10-${day}`, `2026-10-${day}T10:00:00.000Z`, followers);
const tiktokRow = (db, followers) => db.prepare("SELECT account_id FROM daily_snapshots WHERE platform_key = 'tiktok' AND followers = ?").get(followers);

/** The owner's REAL base publisher (edition-publisher), holding what the journal holds. */
function basePublisher(w, owner, partitions, relay = owner.relay) {
  return createEditionPublisher({
    relay,
    getContext: async () => ({ ...owner.ctx, isWriter: true }),
    getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: owner.file,
    recordBuilt: (r) => build.recordBuiltEdition(owner.db, r),
    workDir: tmp('owner-base-pub'),
    listPartitions: () => partitions,
    isHeld: (p) => owner.journal.covers(p),
    publishGate: owner.gate,
    clock: { now: () => Date.now(), setTimeout: noop, clearTimeout() {} },
    quietMs: 0, minIntervalMs: 0,
  });
}

test('F1 (review 6): a merge cancelled hours later keeps a social row written meanwhile; the held base publisher sends it once the bundle resolves', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  const held = w.server.holdBack('bundle_commit');
  const r = await owner.merge({ commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  // Meanwhile: a TikTok capture for the merged target (social: never checks the journal).
  tiktok(owner.db, w.target, 4242);
  const pub = basePublisher(w, owner, [build.artistPartition(w.target)]);
  const p1 = await pub.publishNow();
  assert.deepEqual(p1.held, [build.artistPartition(w.target)], 'held while the bundle is unconfirmed');
  assert.ok(pub.status().nextRetryAt, 'a held partition arms a retry: it is never left unpublished');
  // The boss captures Spotify for the target: the compare-and-swap no longer holds.
  await expireLeases(w);
  const br = await capture(w, boss, w.target, 'spotify', (db) => addPoint(db, w.target === ONE ? 'rel-one' : 'rel-two', 'spotify', '12', 12));
  assert.equal(br.ok, true);
  const bossNow = all(boss);
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'not_shared', JSON.stringify(res));
  assert.deepEqual(owner.workLeft(), []);
  assert.equal((await held.land()).ok, false);
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1, 'the merge never reached the live data');
  assert.deepEqual(tiktokRow(owner.db, 4242) && { ...tiktokRow(owner.db, 4242) }, { account_id: w.target }, 'the capture written meanwhile is kept');
  assert.equal(owner.db.prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'").get(w.source).n, 1, 'the alias rows stayed on the alias');
  // Resolved: the base publisher now sends the target with the 4242 row.
  const pub2 = basePublisher(w, owner, [build.artistPartition(w.target)]);
  const p2 = await pub2.publishNow();
  assert.deepEqual(p2.committed, [build.artistPartition(w.target)], JSON.stringify(p2));
  await owner.svc.checkNow(); // the owner takes the boss's Spotify capture
  const ownerNow = all(owner);
  await settleAll(owner, [boss], [bossNow, ownerNow], 'after the late cancel');
  assert.equal(tiktokRow(boss.db, 4242).account_id, w.target, 'the 4242 row reached the teammate');
  await w.server.close();
});

test('F1 (review 6): a social-only merge refused mid-commit keeps a capture written during the commit', async () => {
  bundleRun._resetLive();
  const w = await world();
  const DUP = 'acc-delia-dup';
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  owner.db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(DUP, 'Delia (alias)', NOW, NOW);
  owner.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, 'instagram', 'instagram', '2026-10-03', '2026-10-03T10:00:00.000Z', 33, '{}')").run(DUP);
  w.aid[DUP] = (await owner.relay.rpc('edition_artist_ensure', { p_org_id: w.org, p_install_id: INSTALL.owner, p_local_ref: DUP, p_display_name: 'Delia (alias)' })).artist_id;
  await shareAll(w, owner, [boss]);
  await owner.publishBase(DUP);
  const realCommit = owner.bundle.commit;
  owner.bundle = { ...owner.bundle, commit: async (a) => {
    tiktok(owner.db, KIT, 4242);
    owner.db.prepare("INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at) VALUES ('other_tool', 'daily_snapshots', 'x', 'followers', '1', '2', ?)").run(NOW);
    await owner.relay.rpc('device_revoke', { p_org_id: w.org, p_device_id: w.dev.owner });
    return realCommit(a);
  } };
  const r = await bundleRun.runBundle({
    accountIds: [KIT, DUP], label: 'Merging Delia (alias) into Delia', tool: 'merge',
    commit: async ({ db: d }) => {
      mergeInto(d, KIT, DUP);
      d.prepare("INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at) VALUES ('tool_merge:t', 'daily_snapshots', 'y', 'account_id', ?, ?, ?)").run(DUP, KIT, NOW);
      return { ok: true };
    },
  }, owner.deps());
  assert.equal(r.share, 'not_shared', JSON.stringify(r));
  assert.equal(r.nothingChanged, true);
  assert.deepEqual(owner.workLeft(), []);
  assert.equal(tiktokRow(owner.db, 4242).account_id, KIT, 'the capture written mid-commit survives');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get(DUP).n, 1, 'the alias row never moved');
  assert.equal(owner.db.prepare("SELECT COUNT(*) AS n FROM data_change_log WHERE change = 'other_tool'").get().n, 1, "another tool's change-log row survives");
  assert.equal(owner.db.prepare("SELECT COUNT(*) AS n FROM data_change_log WHERE change = 'tool_merge:t'").get().n, 0, "the tool's own change-log row was only ever in the copy");
  await w.server.close();
});

test('F2 (review 6): lifting a restriction brings the artist back (bundle + later heads); restricting again stops updates; granting again catches up', async () => {
  bundleRun._resetLive();
  const w = await world();
  await w.server.restrict(LILLY, w.aid[w.target]);
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  await shareAll(w, owner, []);
  const sees = () => [w.source, KIT];
  await settleSome(owner, [lilly], () => null, 'first share', sees);
  const r = await owner.merge();
  assert.equal(r.share, 'shared', JSON.stringify(r));
  await settleSome(owner, [lilly], () => null, 'merge', sees);
  const hiddenView = totals(lilly.db, [ONE, TWO, KIT]);
  for (let i = 0; i < 2; i += 1) for (const which of ['base', 'svc']) await cycle(lilly, which, [hiddenView], 'still hidden');
  // Grant: the access row goes.
  const unrestrict = () => w.server.sql('DELETE FROM public.artist_access WHERE subject_user_id = $1 AND artist_id = $2', [LILLY, w.aid[w.target]]);
  await unrestrict();
  const full = all(owner);
  for (let i = 0; i < 4; i += 1) for (const which of ['base', 'svc']) await cycle(lilly, which, [hiddenView, full], `granted ${i}`);
  assert.equal(all(lilly), full, 'lilly holds the target again');
  assert.deepEqual(fingerprint(lilly.db), fingerprint(owner.db));
  // Revoke: newer numbers of the target no longer reach her; nothing is refused.
  // Review 11: the server's visibility is authoritative -- the artist she can no
  // longer see leaves her Mac (its stale copy must never block a reorganisation
  // into an artist she can see), exactly as before it was granted.
  await w.server.restrict(LILLY, w.aid[w.target]);
  const oc2 = await capture(w, owner, w.target, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '14', 14));
  assert.equal(oc2.ok, true);
  for (let i = 0; i < 2; i += 1) for (const which of ['base', 'svc']) await cycle(lilly, which, [full, hiddenView], `revoked ${i}`);
  assert.equal(all(lilly), hiddenView, 'the hidden artist left this Mac');
  assert.doesNotMatch(JSON.stringify(lilly.svc.status().lastError || ''), /E_/);
  // Granted again: she catches up with what she missed.
  await unrestrict();
  const now = all(owner);
  for (let i = 0; i < 3; i += 1) for (const which of ['base', 'svc']) await cycle(lilly, which, [hiddenView, full, now], `granted again ${i}`);
  assert.deepEqual(fingerprint(lilly.db), fingerprint(owner.db));
  await w.server.close();
});

test('F3 (review 6): a base cycle in flight finishes before a social-only merge runs, and none starts until the bundle resolves; the boss never sees 5/686', async () => {
  bundleRun._resetLive();
  const w = await world();
  const DUP = 'acc-delia-dup';
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  owner.db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(DUP, 'Delia (alias)', NOW, NOW);
  owner.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, 'instagram', 'instagram', '2026-10-03', '2026-10-03T10:00:00.000Z', 33, '{}')").run(DUP);
  w.aid[DUP] = (await owner.relay.rpc('edition_artist_ensure', { p_org_id: w.org, p_install_id: INSTALL.owner, p_local_ref: DUP, p_display_name: 'Delia (alias)' })).artist_id;
  await shareAll(w, owner, [boss]);
  await owner.publishBase(DUP);
  const four = (db) => totals(db, [ONE, TWO, KIT, DUP]);
  for (let i = 0; i < 2; i += 1) for (const which of ['base', 'svc']) await cycle(boss, which, null, 'alias arrives');
  const before = four(owner.db);
  assert.match(before, /snaps=4\/653/);
  // A Delia capture is waiting to go out, so the base cycle has work.
  owner.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, 'instagram', 'instagram', '2026-10-04', '2026-10-04T10:00:00.000Z', 1, '{}')").run(KIT);
  const withCapture = four(owner.db);
  // The base cycle stops inside its first upload.
  let release;
  let uploading = null;
  const gateOpen = new Promise((r) => { release = r; });
  const st = owner.relay.storage;
  const slowRelay = { ...owner.relay, rpc: (...a) => owner.relay.rpc(...a), storage: {
    ...st,
    upload: async (...a) => { if (!uploading) { uploading = true; await gateOpen; } return st.upload(...a); },
    download: (...a) => st.download(...a), remove: (...a) => st.remove(...a),
  } };
  const pub = basePublisher(w, owner, [build.artistPartition(KIT), build.artistPartition(DUP)], slowRelay);
  const cycle1 = pub.publishNow();
  for (let i = 0; i < 200 && !uploading; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(uploading, true, 'the base cycle is mid-upload');
  let merged = false;
  let secondCycle = null;
  const run = bundleRun.runBundle({
    accountIds: [KIT, DUP], label: 'Merging Delia (alias) into Delia', tool: 'merge',
    commit: async ({ db: d, working }) => {
      merged = true;
      // A publish asked for while the bundle runs waits for its outcome (and never deadlocks the build).
      if (working) secondCycle = pub.publishNow();
      return (mergeInto(d, KIT, DUP), { ok: true });
    },
  }, owner.deps());
  for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(merged, false, 'the merge waits for the base cycle in flight');
  release();
  const r = await run;
  assert.equal(r.share, 'shared', JSON.stringify(r));
  assert.equal(merged, true);
  // The in-flight cycle committed Delia first; the bundle went above it.
  const kit = (await owner.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null })).find((h) => h.partition_key === `artist:${w.aid[KIT]}`);
  assert.equal(Number(kit.seq), 3, 'cycle (seq 2), then the bundle (seq 3)');
  assert.ok(kit.change_id);
  // The publish asked for during the bundle joined the cycle and ran after it: nothing of its own to send.
  const p2 = await secondCycle;
  assert.equal(await cycle1, p2);
  assert.ok(!(p2.committed || []).length, `nothing left to publish on its own: ${JSON.stringify(p2)}`);
  for (let i = 0; i < 3; i += 1) {
    for (const which of ['base', 'svc']) {
      await cycle(boss, which, null, 'gate');
      assert.ok([before, withCapture].includes(four(boss.db)), `boss ${which} ${i}: ${four(boss.db)} (never 5/686)`);
    }
  }
  assert.equal(four(boss.db), withCapture);
  await w.server.close();
});

test("server first: a crash right after the tool ran on the working copy — the live data was never touched; the restart deletes the copy; a later social row survives", async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = all(owner);
  const fp = fingerprint(owner.db);
  let ranOnCopy = false;
  // The tool's transaction commits on the copy, then the app dies before anything else runs.
  void bundleRun.runBundle({
    accountIds: [w.target, w.source], label: 'Merging Elias (alias) into Elias', tool: 'merge',
    commit: async ({ db: d }) => { mergeInto(d, w.target, w.source); ranOnCopy = true; return new Promise(() => {}); },
  }, owner.deps());
  for (let i = 0; i < 200 && !ranOnCopy; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(ranOnCopy, true, 'the tool ran');
  assert.deepEqual(fingerprint(owner.db), fp, 'on the copy only: the live data is byte for byte as before');
  assert.equal(owner.journal.read().phase, 'prepared');
  assert.equal(owner.workLeft().length, 1);
  owner = owner.crash();
  // After the restart, before the settle: a TikTok capture of the target.
  tiktok(owner.db, w.target, 4242);
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'not_shared', JSON.stringify(res));
  assert.match(res.words, /Not shared — nothing changed/);
  assert.deepEqual(owner.workLeft(), [], 'the copy is deleted on the restart');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(w.source).n, 1);
  assert.equal(tiktokRow(owner.db, 4242).account_id, w.target, 'the capture written after the crash survives');
  owner.db.prepare("DELETE FROM daily_snapshots WHERE platform_key = 'tiktok'").run();
  assert.equal(all(owner), before);
  await w.server.close();
});

test('server first: a working folder no journal names (a crash between the two) is swept on the next settle', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  fs.mkdirSync(path.join(owner.workRoot, 'orphan-change'), { recursive: true });
  fs.writeFileSync(path.join(owner.workRoot, 'orphan-change', 'working.sqlite'), 'x');
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.done, true, JSON.stringify(res));
  assert.deepEqual(owner.workLeft(), []);
  await w.server.close();
});
