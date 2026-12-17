'use strict';

// PLAN-TEAM-SYNC §5.3b SERVER FIRST (2026-10-19), with the REAL owner tools
// (artist-merge mergeArtists / moveAccount / undoArtistTool, data-fixes
// reassignPitchRows) on the app's own database + accounts.json, three Macs
// (the owner, Lilly and the boss as managers) on the real 0001-0014
// migrations (tests/helpers/pglite-relay.js).
//
// The owner tool runs on a private working copy; the live database and
// accounts.json change only once the server accepted the bundle. Pins:
//   - review 7 F1: twin releases with release_tracks + post_visual_assets,
//     the bundle refused E_BUNDLE_STALE -> the live database (every table) and
//     accounts.json / tombstones are byte-identical to before;
//   - review 6: unknown -> a social capture (4242) for the target -> cancelled
//     -> the row is kept and published;
//   - review 7 F2: the target renamed after the merge, then cancelled -> the
//     roster keeps the rename and the alias (nothing to undo);
//   - committed -> the live database equals what teammates have and the real
//     Undo works afterwards (itself a bundle), for merge, move and pitch move;
//   - unknown -> committed after the owner captured social rows for the
//     target -> nothing lost, the row is published above the bundle, Undo works;
//   - no working copy is left on disk on any path.
// After every teammate cycle: no dip, no double count, references intact.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-server-first');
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
const ownerTools = require('../electron/team/owner-tools');
const realTc = require('../electron/capture/team-capture');
const tools = require('../electron/v2/write-models/artist-merge');
const store = require('../electron/store/accounts-store');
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
  require('../electron/v2/db/repairs/pitch-uid').fillPitchUids(db);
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
function ownerMac(w, { file: givenFile = null, journalFile = null, workRoot = null } = {}) {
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
    // Review 8 F1: every bundle-run caller carries quiesce + onApplied (the app's _bundleDeps).
    quiesce: (ids, fn) => fn(), onApplied: () => {},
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
  o.workLeft = () => { try { return fs.readdirSync(o.workRoot); } catch (_) { return []; } };
  /** A restart: same database file, journal and working root; fresh managers. */
  o.restart = () => { bundleRun._resetLive(); return ownerMac(w, { file, journalFile: o.journalFile, workRoot: o.workRoot }); };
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

// ---------------------------------------------------------------------------------------

test('review 7 F1: twin releases with tracks and a post asset, the bundle refused E_BUNDLE_STALE -> the live database and accounts.json are byte-identical', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [lilly, boss]);
  const before = liveDump(owner.db);
  // Between the build and the bundle_commit, a base edition of the target moves
  // its head (no local record: the live database stays as it was).
  const realCommit = owner.bundle.commit;
  let ranOnCopy = null;
  owner.bundle = { ...owner.bundle, commit: async (a) => {
    ranOnCopy = { live: relCount(owner.db, TWO), work: owner.workLeft().length };
    await owner.publishBase(ONE, { record: false });
    return realCommit(a);
  } };
  const r = await owner.merge(TWO, ONE);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.code, 'E_BUNDLE_STALE', JSON.stringify(r));
  assert.equal(r.share, 'not_shared');
  assert.match(r.error, /Not shared — nothing changed/);
  assert.deepEqual(ranOnCopy, { live: 2, work: 1 }, 'the tool ran on the working copy only');
  assert.deepEqual(liveDump(owner.db), before, 'every table, accounts.json and tombstones byte-identical');
  assert.equal(owner.journal.read(), null);
  assert.deepEqual(owner.workLeft(), [], 'the working copy is gone');
  for (const m of [lilly, boss]) for (const which of ['base', 'svc']) await cycle(m, which, [all(owner)], 'refused');
  await w.server.close();
});

test('committed: the live database equals what teammates have; the real Undo works afterwards (merge, move, pitch move)', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  const mates = [lilly, boss];
  await shareAll(w, owner, mates);
  const start = all(owner);
  const startRoster = roster();

  const m = await owner.merge(TWO, ONE);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.equal(m.share, 'shared');
  assert.ok(!m.noUndo, `the live re-run matched what was committed: ${m.shareError || ''}`);
  assert.ok(m.value.undoToken, 'the real tool’s undo token');
  assert.equal(relCount(owner.db, TWO), 0, 'merged on the live database');
  assert.equal(roster().some((a) => a.id === TWO), false, 'merged in accounts.json');
  assert.deepEqual(owner.workLeft(), []);
  // (Delia's mirror row follows the accounts.json revision: published on its own, outside the bundle.)
  assert.deepEqual((await owner.publishChanged()).filter((a) => a !== KIT), [], 'nothing of the bundle left to publish: live = committed');
  const mergedTotals = all(owner);
  await settleAll(owner, mates, [start, mergedTotals], 'merge');

  const u = await owner.tool('undo', { undoToken: m.value.undoToken }, [ONE, TWO]);
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(u.share, 'shared', JSON.stringify(u));
  assert.equal(relCount(owner.db, TWO), 2, 'the merge is undone');
  assert.deepEqual(roster().map((a) => a.id).sort(), startRoster.map((a) => a.id).sort());
  assert.deepEqual(owner.workLeft(), []);
  await owner.publishChanged();
  await settleAll(owner, mates, [mergedTotals, start], 'undo');
  assert.equal(all(owner), start);

  // Move one account (the alias's TikTok) to Elias, then undo it.
  const pv = tools.previewMoveAccount({ fromId: TWO, toId: ONE, platformKey: 'tiktok' });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  const mv = await owner.tool('move', { fromId: TWO, toId: ONE, platformKey: 'tiktok', planKey: pv.planKey }, [ONE, TWO]);
  assert.equal(mv.ok, true, JSON.stringify(mv));
  assert.equal(mv.share, 'shared');
  await owner.publishChanged();
  await settleAll(owner, mates, null, 'move');
  const um = await owner.tool('undo', { undoToken: mv.value.undoToken }, [ONE, TWO]);
  assert.equal(um.ok, true, JSON.stringify(um));
  await owner.publishChanged();
  await settleAll(owner, mates, [start], 'move undone');

  // Move a pitch to Elias.
  const pid = owner.db.prepare('SELECT id FROM pitch_submissions WHERE account_id = ?').get(TWO).id;
  const pm = await owner.tool('pitch_move', { fromAccountId: TWO, toAccountId: ONE, pitchIds: [pid] }, [ONE, TWO]);
  assert.equal(pm.ok, true, JSON.stringify(pm));
  assert.equal(pm.share, 'shared');
  assert.ok(!pm.noUndo, pm.shareError);
  assert.equal(owner.db.prepare('SELECT account_id FROM pitch_submissions WHERE id = ?').get(pid).account_id, ONE);
  await owner.publishChanged();
  await settleAll(owner, mates, null, 'pitch move');
  assert.deepEqual(owner.workLeft(), []);
  await w.server.close();
});

test('review 6: unknown -> a social capture for the target -> cancelled: the row is kept and published; nothing else changed', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = liveDump(owner.db);
  const held = w.server.holdBack('bundle_commit');
  const r = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  assert.deepEqual(liveDump(owner.db), before, 'not on the live data while unconfirmed');
  assert.equal(owner.workLeft().length, 1, 'the copy is kept while unconfirmed');
  tiktok(owner.db, ONE, 4242);
  await expireLeases(w);
  const br = await capture(w, boss, ONE, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '12', 12));
  assert.equal(br.ok, true);
  const bossNow = all(boss);
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'not_shared', JSON.stringify(res));
  assert.deepEqual(owner.workLeft(), []);
  assert.equal((await held.land()).ok, false, 'the late request is refused');
  assert.equal(tiktokRow(owner.db, 4242).account_id, ONE, 'the capture is kept');
  assert.equal(relCount(owner.db, TWO), 2, 'the alias was never merged here');
  assert.equal(roster().some((a) => a.id === TWO), true);
  assert.deepEqual(await owner.publishChanged(), [ONE], 'the capture is published once the bundle resolved');
  await owner.svc.checkNow();
  await settleAll(owner, [boss], [bossNow, all(owner)], 'after the cancel');
  assert.equal(tiktokRow(boss.db, 4242).account_id, ONE, 'the 4242 row reached the teammate');
  await w.server.close();
});

test('review 7 F2: the target renamed after the merge, then cancelled -> the roster keeps the rename and the alias', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const tombBefore = fs.existsSync(TOMB_PATH) ? fs.readFileSync(TOMB_PATH, 'utf8') : null;
  const held = w.server.holdBack('bundle_commit');
  const r = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  await store.withAccountsWrite(async ({ read, write }) => {
    const d = read();
    d.accounts.find((a) => a.id === ONE).name = 'Elias (renamed)';
    return write(d);
  });
  await expireLeases(w);
  assert.equal((await capture(w, boss, ONE, 'spotify', (db) => addPoint(db, 'rel-one', 'spotify', '13', 13))).ok, true);
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'not_shared', JSON.stringify(res));
  assert.equal((await held.land()).ok, false);
  const ro = roster();
  assert.equal(ro.find((a) => a.id === ONE).name, 'Elias (renamed)', 'the rename stays');
  assert.deepEqual(ro.find((a) => a.id === TWO), { id: TWO, name: NAMES[TWO], platforms: PLATS[TWO] && { tiktok: { username: 'max_tt' } } }, 'the alias is there, untouched');
  assert.equal(ro.length, 3);
  assert.equal(fs.existsSync(TOMB_PATH) ? fs.readFileSync(TOMB_PATH, 'utf8') : null, tombBefore, 'no tombstone');
  assert.equal(store.isTombstoned(TWO), false);
  assert.deepEqual(owner.workLeft(), []);
  await w.server.close();
});

test('unknown -> committed after the owner captured social rows for the target: nothing lost, published above the bundle, Undo works', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const lilly = teammate(w, 'lilly');
  const boss = teammate(w, 'boss');
  const mates = [lilly, boss];
  await shareAll(w, owner, mates);
  const start = all(owner);
  // The request is still on the wire and the reorganise leases stay live (their release is lost).
  const held = w.server.holdBack('bundle_commit');
  w.server.failNext('capture_lease_release', { times: Infinity });
  const r = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  w.server.stopFailing('capture_lease_release');
  const token = r.value.undoToken;
  // Meanwhile the owner captures social rows: one for the target, one for the alias.
  tiktok(owner.db, ONE, 4242, '13');
  tiktok(owner.db, TWO, 4343, '14');
  const late = await held.land();
  assert.equal(late.ok, true, `the bundle lands: ${late.error && late.error.message}`);
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'shared', JSON.stringify(res));
  assert.ok(!res.noUndo, JSON.stringify(res));
  assert.deepEqual(owner.workLeft(), []);
  assert.equal(tiktokRow(owner.db, 4242).account_id, ONE, 'the target’s capture is kept');
  assert.equal(tiktokRow(owner.db, 4343).account_id, ONE, 'the alias’s capture went with the merge');
  assert.equal(relCount(owner.db, TWO), 0, 'merged here once confirmed');
  const withCaptures = all(owner);
  // Teammates take the bundle, then the base edition above it with the captures.
  for (const m of mates) for (const which of ['base', 'svc', 'base', 'svc']) await cycle(m, which, null, 'the bundle');
  const merged = all(lilly); // the bundle as committed (the twin release folded)
  assert.equal(all(boss), merged);
  assert.deepEqual((await owner.publishChanged()).filter((a) => a !== KIT), [ONE], 'the target goes out again above the bundle');
  await settleAll(owner, mates, [merged, withCaptures], 'captures above the bundle');
  for (const m of mates) assert.equal(tiktokRow(m.db, 4343).account_id, ONE, `${m.name} has the alias capture`);
  // The real Undo works: the tool's journal is the live one (same token).
  await expireLeases(w); // the run before the restart lost its lease release
  const u = await owner.tool('undo', { undoToken: token }, [ONE, TWO]);
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(u.share, 'shared', JSON.stringify(u));
  assert.equal(relCount(owner.db, TWO), 2, 'undone');
  await owner.publishChanged();
  await settleAll(owner, mates, null, 'undo after the late commit');
  assert.equal(tiktokRow(owner.db, 4242).account_id, ONE, 'still kept after the Undo');
  assert.deepEqual(owner.workLeft(), []);
  await w.server.close();
});

test('a held service partition changed here meanwhile (a boot repair): the committed edition goes in through the receiver path, nothing lost, said plainly', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const held = w.server.holdBack('bundle_commit');
  w.server.failNext('capture_lease_release', { times: Infinity });
  const r = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  w.server.stopFailing('capture_lease_release');
  // A local repair rewrites the alias's pitch uid while the bundle is unconfirmed.
  owner.db.prepare("UPDATE pitch_submissions SET pitch_uid = 'repaired-uid' WHERE account_id = ?").run(TWO);
  assert.equal((await held.land()).ok, true);
  owner = owner.restart();
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'shared', JSON.stringify(res));
  assert.equal(res.noUndo, true);
  assert.match(res.detail, /can’t be undone with Undo/);
  assert.match(res.detail, /Nothing was lost/);
  assert.deepEqual(owner.workLeft(), []);
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions').get().n, 1, 'the pitch is there once');
  for (const s of SVCS) {
    const team = (await owner.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null })).find((h) => h.partition_key === `artist:${w.aid[ONE]}:${s}`);
    if (team) assert.ok(team.change_id || team.seq, `${s} head present`);
  }
  await owner.publishChanged();
  await expireLeases(w);
  await settleAll(owner, [boss], null, 'receiver-path apply');
  await w.server.close();
});

// ---- review 8 -------------------------------------------------------------------------

const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => { const t = setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms (deadlock?)`)), ms); t.unref(); })]);

test('review 8 F1: bundle-run refuses to run or settle without replay / quiesce / onApplied; nothing is touched', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  await shareAll(w, owner, []);
  const held = w.server.holdBack('bundle_commit');
  w.server.failNext('capture_lease_release', { times: Infinity });
  const r = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  w.server.stopFailing('capture_lease_release');
  assert.equal((await held.land()).ok, true);
  owner = owner.restart();
  const before = liveDump(owner.db);
  const journal = JSON.stringify(owner.journal.read());
  for (const missing of ['replay', 'quiesce', 'onApplied']) {
    await assert.rejects(bundleRun.resumeBundle(owner.deps({ [missing]: null })), (e) => e.code === 'E_BUNDLE_DEPS' && e.message.includes(missing), `resume without ${missing}`);
    await assert.rejects(owner.tool('merge', { fromId: KIT, toId: ONE, planKey: 'x' }, [ONE, KIT], { [missing]: null }), (e) => e.code === 'E_BUNDLE_DEPS', `run without ${missing}`);
  }
  assert.deepEqual(liveDump(owner.db), before, 'nothing changed here');
  assert.equal(JSON.stringify(owner.journal.read()), journal, 'the journal is untouched');
  await w.server.close();
});

test('review 8 F1: merge outcome lost, server committed, the owner starts another owner tool -> the earlier merge is replayed (alias gone, Undo kept), no deadlock on the caller quiesce', async () => {
  bundleRun._resetLive();
  const w = await world();
  let owner = ownerMac(w);
  // The alias has no releases (the receiver fallback would "succeed" and hide the half-applied merge).
  owner.db.exec("DELETE FROM release_metric_points WHERE release_id IN ('rel-two','rel-twin-b'); DELETE FROM release_tracks WHERE release_id = 'rel-twin-b'; DELETE FROM releases WHERE id IN ('rel-two','rel-twin-b')");
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const held = w.server.holdBack('bundle_commit');
  w.server.failNext('capture_lease_release', { times: Infinity });
  const r = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  w.server.stopFailing('capture_lease_release');
  const token = r.value.undoToken;
  assert.equal((await held.land()).ok, true);
  owner = owner.restart();
  await expireLeases(w);
  assert.ok(roster().some((a) => a.id === TWO), 'not merged here before the settle');
  // The next owner tool, as the IPC runs it (review 9 F1): the owner-tool
  // mutex, then its own artists AND the pending bundle's in one sorted
  // acquisition; bundle-run's quiesce only checks they are held.
  let notices = 0;
  const ownerLock = require('../electron/team/owner-tool-lock');
  ownerLock._reset();
  const deps = owner.deps({ quiesce: ownerLock.quiesceHeld, onApplied: () => { notices += 1; } });
  const next = await within(ownerLock.runOwnerTool([ONE, KIT], (held) => {
    assert.deepEqual(held, [ONE, TWO, KIT].sort(), 'the pending bundle\'s artists are held too');
    return bundleRun.runBundle({
      accountIds: [ONE, KIT], label: 'Next tool', tool: 'noop', commit: async () => ({ ok: false, code: 'nothing-to-do' }), quiesced: held,
    }, deps);
  }, { label: 'Next tool', deps }), 20000, 'the next owner tool');
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(owner.journal.read(), null, 'the earlier merge settled first');
  assert.equal(roster().some((a) => a.id === TWO), false, 'the alias left the roster');
  assert.equal(store.isTombstoned(TWO), true, 'the alias is tombstoned');
  assert.ok(owner.db.prepare("SELECT COUNT(*) AS n FROM data_change_log WHERE change LIKE 'tool_merge:%'").get().n > 0, 'the real merge ran here (its journal is the Undo)');
  assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id = ?').get(TWO).n, 0);
  assert.ok(notices >= 1, 'the live change was announced (onApplied)');
  assert.deepEqual(owner.workLeft(), []);
  await expireLeases(w);
  const u = await owner.tool('undo', { undoToken: token }, [ONE, TWO]);
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(u.share, 'shared', JSON.stringify(u));
  assert.ok(roster().some((a) => a.id === TWO), 'Undo brought the alias back');
  await w.server.close();
});

test('review 8 F3: not enough room for the copy AND the live backup (2x the database) -> refused before any lease, nothing changed', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  await shareAll(w, owner, []);
  const before = liveDump(owner.db);
  const pc = owner.db.prepare('PRAGMA page_count').get();
  const ps = owner.db.prepare('PRAGMA page_size').get();
  const size = Number(Object.values(pc)[0]) * Number(Object.values(ps)[0]);
  let leases = 0;
  const lease = { ...owner.mgr, acquireSet: async (...a) => { leases += 1; return owner.mgr.acquireSet(...a); } };
  // Room for the copy (1x + margin) but not for the live re-run's backup too.
  const r = await owner.merge(TWO, ONE, { lease, freeBytes: () => size + 64 * 1024 * 1024 + 1 });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.code, 'E_BUNDLE_DISK');
  assert.match(r.error, /not enough free disk space/);
  assert.equal(r.nothingChanged, true);
  assert.equal(leases, 0, 'no lease was taken');
  assert.equal(owner.journal.read(), null);
  assert.deepEqual(owner.workLeft(), []);
  assert.deepEqual(liveDump(owner.db), before);
  // Enough room: it runs.
  const ok = await owner.merge(TWO, ONE, { lease, freeBytes: () => 2 * size + 64 * 1024 * 1024 + 1 });
  assert.equal(ok.share, 'shared', JSON.stringify(ok));
  await w.server.close();
});

test('review 8 F3: the live re-run cannot take its backup after the server committed -> nothing half-applied, the owner is told in words, the next settle finishes it with Undo', async () => {
  bundleRun._resetLive();
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  await shareAll(w, owner, [boss]);
  const before = liveDump(owner.db);
  const bdir = path.join(path.dirname(owner.file), 'backups');
  fs.mkdirSync(bdir, { recursive: true });
  fs.chmodSync(bdir, 0o500);
  let r;
  try { r = await owner.merge(TWO, ONE); } finally { fs.chmodSync(bdir, 0o700); }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  assert.equal(r.code, 'E_BUNDLE_DISK');
  assert.match(r.shareError, /Not enough disk space to finish — free up space; your teammates already have this change/);
  assert.deepEqual(liveDump(owner.db), before, 'nothing changed on this Mac (no receiver fallback)');
  assert.equal(owner.journal.read().phase, 'applying', 'kept for the next settle');
  // Space freed: the next settle tick runs the real tool.
  const res = await bundleRun.resumeBundle(owner.deps());
  assert.equal(res.state, 'shared', JSON.stringify(res));
  assert.ok(!res.noUndo, JSON.stringify(res));
  assert.equal(roster().some((a) => a.id === TWO), false, 'the alias left the roster');
  assert.equal(relCount(owner.db, TWO), 0);
  assert.equal(owner.journal.read(), null);
  assert.deepEqual(owner.workLeft(), []);
  await owner.publishChanged();
  await settleAll(owner, [boss], null, 'after the late backup');
  await w.server.close();
});
