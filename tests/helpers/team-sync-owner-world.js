'use strict';

// Review 9: the server-first owner-tool world (tests/team-sync-server-first.test.js)
// as a shared helper: the owner's live data (the app's own database +
// accounts.json), the REAL owner tools through team/bundle-run, teammates on
// the real 0001-0014 migrations (tests/helpers/pglite-relay.js).
// ownerMac(w, { lockWiring: true }) wires bundle-run exactly as the app does
// since review 9 F1: quiesce = team/owner-tool-lock quiesceHeld (every lock is
// taken up front by runOwnerTool / settleBundle).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./concurrency');

const BASE = makeTempBase('ts-server-first');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

process.env.SA_SERVICE_EDITIONS = '1';
process.env.SA_TEAM_CAPTURE = '1';

const { bootstrap, closeDatabase } = require('../../electron/v2/db/index');
const build = require('../../electron/v2/sync/edition-build');
const svcBuild = require('../../electron/v2/sync/service-edition-build');
const reg = require('../../electron/v2/sync/edition-tables');
const { signEdition } = require('../../electron/v2/sync/edition-signature');
const { createServiceReceiver } = require('../../electron/v2/sync/service-receiver');
const { createServicePublisher } = require('../../electron/v2/sync/service-publisher');
const { createEditionReceiver } = require('../../electron/v2/sync/edition-receiver');
const { createBundlePublisher } = require('../../electron/v2/sync/bundle-publish');
const { createCaptureLeaseManager } = require('../../electron/team/capture-lease');
const { createBundleJournal } = require('../../electron/team/bundle-journal');
const { createPublishGate } = require('../../electron/team/publish-gate');
const bundleRun = require('../../electron/team/bundle-run');
const ownerTools = require('../../electron/team/owner-tools');
const realTc = require('../../electron/capture/team-capture');
const tools = require('../../electron/v2/write-models/artist-merge');
const store = require('../../electron/store/accounts-store');
const { generateDeviceKeys } = require('../../electron/shared/device-crypto');
const { createPgliteServer, SEED_OWNER } = require('./pglite-relay');

const NOW = '2026-10-19T12:00:00.000Z';
const BOSS = '44444444-4444-4444-8444-444444444444';
const LILLY = '66666666-6666-4666-8666-666666666666';
const USER = { boss: BOSS, lilly: LILLY };
const INSTALL = {
  owner: '27f58af6-a944-4e15-9894-2ab29c68ee43',
  boss: 'dddd0001-2ad3-45f9-b50b-a15edd100001',
  lilly: 'ffff0001-2ad3-45f9-b50b-a15eff100001',
};
const ONE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TWO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const KIT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NAMES = { [ONE]: 'Elias', [TWO]: 'Elias Alias', [KIT]: 'Delia' };
const PLATS = { [ONE]: { instagram: 'max_ig' }, [TWO]: { tiktok: 'max_tt' }, [KIT]: { instagram: 'kit_ig' } };
const ACCOUNTS_PATH = path.join(BASE, 'accounts.json');
const TOMB_PATH = path.join(BASE, 'tombstones.json');
const INTENT_PATH = path.join(BASE, tools.INTENT_FILE);

const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let seqNo = 0;
const tmp = (label) => path.join(BASE, `${label}-${++seqNo}`);
const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };

// ---- the owner's live data: the app's own database + accounts.json -------------------
function seedOwner(file) {
  closeDatabase();
  const db = bootstrap(file);
  for (const f of [TOMB_PATH, INTENT_PATH]) fs.rmSync(f, { force: true });
  const accounts = [];
  for (const [id, plats] of Object.entries(PLATS)) {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, NAMES[id], NOW, NOW);
    const platforms = {};
    for (const [key, handle] of Object.entries(plats)) {
      db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at, enabled, username)
                  VALUES (?, ?, ?, ?, ?, 1, ?)`).run(id, key, key, NOW, NOW, handle);
      platforms[key] = { username: handle };
    }
    accounts.push({ id, name: NAMES[id], platforms });
  }
  fs.writeFileSync(ACCOUNTS_PATH, JSON.stringify({ accounts, revision: 1 }, null, 2));
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
                          VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)`);
  rel.run('rel-one', ONE, 'One Song', 'title:one song', NOW, NOW);
  rel.run('rel-two', TWO, 'Alias Song', 'title:alias song', NOW, NOW);
  // Review 7 F1: twin releases (same song under both artists) with tracks.
  rel.run('rel-twin-a', ONE, 'Twin', 'title:twin', NOW, NOW);
  rel.run('rel-twin-b', TWO, 'Twin', 'title:twin', NOW, NOW);
  const trk = db.prepare("INSERT INTO release_tracks (id, release_id, title, isrc, track_number, payload_json, created_at, updated_at) VALUES (?, ?, 'Twin', ?, 1, '{}', ?, ?)");
  trk.run('trk-a', 'rel-twin-a', 'USAAA2600001', NOW, NOW);
  trk.run('trk-b', 'rel-twin-b', 'USAAA2600002', NOW, NOW);
  const pt = db.prepare("INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, 'imported', '{}')");
  pt.run('rel-one', 'spotify', '2026-10-01T00:00:00.000Z', 100);
  pt.run('rel-one', 'spotify', '2026-10-02T00:00:00.000Z', 110);
  pt.run('rel-two', 'spotify', '2026-10-01T00:00:00.000Z', 7);
  pt.run('rel-two', 'apple', '2026-10-01T00:00:00.000Z', 3);
  pt.run('rel-twin-b', 'spotify', '2026-10-01T00:00:00.000Z', 5);
  const snap = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source, payload_json)
                           VALUES (?, ?, ?, ?, ?, ?, 'exact', '{}')`);
  snap.run(ONE, 'instagram', 'instagram', '2026-10-01', '2026-10-01T10:00:00.000Z', 500);
  snap.run(TWO, 'tiktok', 'tiktok', '2026-10-02', '2026-10-02T10:00:00.000Z', 50);
  snap.run(KIT, 'instagram', 'instagram', '2026-10-01', '2026-10-01T10:00:00.000Z', 70);
  // Review 7 F1: a post of the alias with a visual asset (post_visual_assets keys on post_id).
  const postId = Number(db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at)
                                    VALUES (?, 'tiktok', 'tiktok', 'tt1', ?, ?)`).run(TWO, 'tiktok\u0000tt1', NOW).lastInsertRowid);
  db.prepare(`INSERT INTO post_visual_assets (post_id, asset_type, mime_type, width, height, byte_size, sha256, bytes, source, generated_at, created_at, updated_at)
              VALUES (?, 'thumb', 'image/png', 1, 1, 4, 'x', ?, 'test', ?, ?, ?)`).run(postId, new Uint8Array([1, 2, 3, 4]), NOW, NOW, NOW);
  addPitch(db, TWO, 'Curator A', 'Alias Song');
  // As the app does at insert / boot: every pitch carries its global uid.
  require('../../electron/v2/db/repairs/pitch-uid').fillPitchUids(db);
  return db;
}

function addPitch(db, acc, curator, track) {
  db.prepare("INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status, payload_json) VALUES (?, 'groover', ?, 'L', ?, '2026-10-01', 'pending', '{}')")
    .run(acc, curator, track);
}
function addPoint(db, relId, platform, day, streams) {
  db.prepare("INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, 'imported', '{}')")
    .run(relId, platform, `2026-10-${day}T00:00:00.000Z`, streams);
}
const tiktok = (db, acc, followers, day = '12') => db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
  VALUES (?, 'tiktok', 'tiktok', ?, ?, ?, '{}')`).run(acc, `2026-10-${day}`, `2026-10-${day}T10:00:00.000Z`, followers);
const tiktokRow = (db, followers) => db.prepare('SELECT account_id FROM daily_snapshots WHERE followers = ?').get(followers);

function totals(db, accs = [ONE, TWO, KIT]) {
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

const SVCS = ['apple', 'spotify', 'pitches'];
function fingerprint(db) {
  const out = { totals: totals(db) };
  for (const acc of [ONE, TWO, KIT]) {
    for (const s of SVCS) out[`${acc}:${s}`] = svcBuild.servicePartitionHash(db, acc, s).content_hash;
    out[`${acc}:base`] = JSON.stringify({
      rel: db.prepare('SELECT id, canonical_key FROM releases WHERE account_id = ? ORDER BY id').all(acc).map((r) => ({ ...r })),
      snaps: db.prepare('SELECT platform_key, followers FROM daily_snapshots WHERE account_id = ? ORDER BY platform_key, followers').all(acc).map((r) => ({ ...r })),
      posts: db.prepare('SELECT external_post_id FROM posts WHERE account_id = ? ORDER BY external_post_id').all(acc).map((r) => ({ ...r })),
    });
  }
  return out;
}

/** Every table of the live database, row by row (rowid order), plus the files: byte for byte. */
function liveDump(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    const withoutRowid = /WITHOUT\s+ROWID/i.test(db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name).sql || '');
    const rows = db.prepare(`SELECT ${withoutRowid ? '' : 'rowid AS __r, '}* FROM "${name}" ${withoutRowid ? '' : 'ORDER BY rowid'}`).all();
    out[name] = JSON.stringify(rows, (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : typeof v === 'bigint' ? String(v) : v));
  }
  for (const f of [ACCOUNTS_PATH, TOMB_PATH, INTENT_PATH]) out[path.basename(f)] = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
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
  return { server, org, keys, dev, aid };
}

function leaseManager(relay, ctx) {
  return createCaptureLeaseManager({ relay, getContext: async () => ctx, timers: TIMERS });
}

// ---- the owner (the app's global database) --------------------------------------------
function ownerMac(w, { file: givenFile = null, journalFile = null, workRoot = null, lockWiring = false } = {}) {
  let file = givenFile;
  let db;
  if (!file) { file = tmp('owner.sqlite'); db = seedOwner(file); } else { closeDatabase(); db = bootstrap(file); }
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
    workRoot: o.workRoot, replay: ownerTools.REPLAY,
    quiesce: lockWiring ? require('../../electron/team/owner-tool-lock').quiesceHeld : (ids, fn) => QORDER(ids[0], ids[1], fn), onApplied: () => {},
    ...extra,
  });
  /** One base edition of `acc` from the live database (record: the writer state, as the base publisher does). */
  o.publishBase = async (acc, { record = true } = {}) => {
    const pk = `artist:${w.aid[acc]}`;
    const heads = await relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
    const h = heads.find((x) => x.partition_key === pk);
    let r;
    let bytes;
    let objectPath;
    // A seq an uncommitted bundle object already holds is skipped (as the base publisher does).
    for (let floor = (h ? Number(h.seq) : 0) + 1; ; floor += 1) {
      r = build.buildEdition({ sourceDbPath: file, partition: build.artistPartition(acc), outDir: tmp('base-out'), format: 2, now: NOW, force: true, minSeq: floor });
      bytes = fs.readFileSync(r.filePath);
      objectPath = `${w.org}/${w.aid[acc]}/${r.seq}.sae`;
      try { await relay.storage.upload('editions', objectPath, bytes, { upsert: false }); break; } catch (e) { if (floor > (h ? Number(h.seq) : 0) + 8) throw e; }
    }
    await relay.rpc('edition_commit', {
      p_org_id: w.org, p_install_id: INSTALL.owner, p_partition_key: pk, p_seq: r.seq, p_object_path: objectPath,
      p_sha256: r.sha256, p_size_bytes: r.sizeBytes, p_signature: signEdition(bytes, w.keys.owner.signPrivPkcs8),
      p_manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} },
    });
    if (record) build.recordBuiltEdition(db, r);
  };
  /** The base publisher's rule: every artist whose live content differs from the last build goes out. */
  o.publishChanged = async () => {
    const out = [];
    for (const acc of [ONE, TWO, KIT]) {
      const part = build.artistPartition(acc);
      const last = db.prepare('SELECT content_hash FROM edition_writer_state WHERE partition = ?').get(part);
      const now = build.partitionContentHash({ sourceDbPath: file, partition: part, format: 2 }).content_hash;
      if (!last || last.content_hash !== now) { await o.publishBase(acc); out.push(acc); }
    }
    return out;
  };
  /** An owner tool through the bundle runner, as ipc-handlers _ownerToolUnderLeases runs it. */
  o.tool = (tool, args, accountIds, extra = {}) => bundleRun.runBundle({
    accountIds, label: `Tool ${tool}`, tool, args, commit: () => ownerTools.REPLAY[tool](args), files: { copyTo: ownerTools.copyFiles },
  }, o.deps(extra));
  o.merge = async (fromId, toId, extra = {}) => {
    const pv = tools.previewMergeArtists({ fromId, toId });
    assert.equal(pv.ok, true, JSON.stringify(pv));
    return o.tool('merge', { fromId, toId, planKey: pv.planKey }, [toId, fromId], extra);
  };
  /** Review 9 F1: an owner tool as the app runs it -- the owner-tool mutex, then
   *  `lockIds` + the pending bundle's artists in one sorted acquisition. */
  o.toolLocked = (tool, args, accountIds, { lockIds = accountIds, extra = {}, opts = {} } = {}) => {
    const ownerLock = require('../../electron/team/owner-tool-lock');
    const deps = o.deps(extra);
    return ownerLock.runOwnerTool(lockIds, (held) => bundleRun.runBundle({
      accountIds, label: `Tool ${tool}`, tool, args, quiesced: held,
      commit: () => ownerTools.REPLAY[tool](args), files: { copyTo: ownerTools.copyFiles },
    }, deps), { label: `Tool ${tool}`, deps, ...opts });
  };
  /** The settle tick as the app runs it (never waits). */
  o.settleLocked = (extra = {}, opts = {}) => require('../../electron/team/owner-tool-lock').settleBundle(o.deps(extra), opts);
  o.workLeft = () => { try { return fs.readdirSync(o.workRoot); } catch (_) { return []; } };
  /** A restart: same database file, journal and working root; fresh managers. */
  o.restart = () => { bundleRun._resetLive(); return ownerMac(w, { file, journalFile: o.journalFile, workRoot: o.workRoot, lockWiring }); };
  return o;
}

// ---- a teammate (manager) ---------------------------------------------------------
function freshDb(name) {
  const file = tmp(`${name}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}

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
      hide: (heads) => base.hideArtists(heads),
    },
  });
  const publisher = createServicePublisher({
    relay, getContext: async () => ctx, getSigningKey: async () => w.keys[name].signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: tmp(`${name}-svc-out`), receiver: svc,
  });
  return { name, file, db, relay, ctx, base, svc, publisher, mgr: leaseManager(relay, ctx) };
}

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

async function cycle(m, which, allowed, label) {
  const r = which === 'base' ? await m.base.checkNow() : await m.svc.checkNow();
  const bad = JSON.stringify(r).match(/E_SERVICE_REF_CLASH|E_SERVICE_COLLISION|E_EDITION_FK/);
  assert.equal(bad, null, `${m.name} ${label} ${which}: ${JSON.stringify(r)}`);
  const now = totals(m.db);
  if (allowed) assert.ok(allowed.includes(now), `${m.name} ${label} after the ${which} cycle: ${now} is neither ${allowed.join(' nor ')}`);
  assert.deepEqual(m.db.prepare('PRAGMA foreign_key_check').all(), [], `${m.name} ${label}: references intact`);
}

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
  await settleAll(owner, mates, null, 'first share');
}

const all = (o) => totals(o.db);
const expireLeases = (w) => w.server.sql("UPDATE public.capture_leases SET last_beat_at = now() - interval '6 minutes' WHERE lease_id IS NOT NULL");
const relCount = (db, acc) => db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(acc).n;
const roster = () => JSON.parse(fs.readFileSync(ACCOUNTS_PATH, 'utf8')).accounts;

module.exports = { assert, fs, path, DatabaseSync, BASE, NOW, ONE, TWO, KIT, NAMES, ACCOUNTS_PATH, TOMB_PATH, INTENT_PATH,
  world, ownerMac, teammate, capture, cycle, settleAll, shareAll, all, expireLeases, relCount, roster, totals, fingerprint, liveDump,
  tiktok, tiktokRow, addPoint, addPitch, bundleRun, ownerTools, tools, store, build, svcBuild, reg, closeDatabase, bootstrap };
const scrapeGate = require('../../electron/scrape-gate');
// The pre-review-9 pairwise quiesce (ipc-handlers _quiesceAccountsInOrder), kept so
// the old wiring can still be reproduced.
function QORDER(a, b, fn) {
  const { withAccountQuiesced } = scrapeGate;
  const ids = [...new Set([a, b].filter((x) => x != null && x !== ''))].sort((x, y) => (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0));
  if (ids.length === 0) return fn();
  if (ids.length === 1) return withAccountQuiesced(ids[0], fn);
  return withAccountQuiesced(ids[0], () => withAccountQuiesced(ids[1], fn));
}
module.exports.QORDER = QORDER;
module.exports.scrapeGate = scrapeGate;
