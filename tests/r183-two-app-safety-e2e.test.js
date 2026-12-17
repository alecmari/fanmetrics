'use strict';

// 1.8.3 two-app safety-net end to end.
//
// Alec's MacBook (the writer) and Al's Mac mini (a manager) each run the REAL
// EditionSyncService over their own database and user-data folder, against the
// REAL team-server migrations 0001-0015 on an in-memory PGlite
// (tests/helpers/pglite-relay.js). The safety-net clients (org flags, health
// reporter, cross-check) are the real ones, one set per Mac, wired the way
// safety-wiring.js wires them (the late-bound pauseGate / shrinkPolicy /
// beforeApply / onHeartbeat seams). Nothing here reaches a live server.
//
//   1. the writer publishes, the reader applies; the post-apply verify passes
//   2. a large shrink: warn mode applies and warns on both Macs (a "Before team
//      update" copy keeps every row); enforce mode keeps the reader's rows until
//      the person accepts
//   3. the cover bug: an automatic release cover from a capture on the
//      Manager never holds the next team update (a hand-set cover still does)
//   4. streaming captures on the service-only Mac never leave a recurring
//      "Use the team's data" hold
//   5. the reduce-only org flags (the off-switch): publish_paused stops sharing
//      and resuming works; receive_paused stops receiving; a non-admin cannot flip one
//   6. the cross-check, forced on both Macs, reports matching row counts
//   7. health reports land for both devices (codes and counts only)

const W = require('./helpers/team-sync-owner-world');
// The 1.8.3 target state: both team flags on, so base editions are format 2.
process.env.SA_SERVICE_EDITIONS = '1';
process.env.SA_TEAM_CAPTURE = '1';

const { assert, fs, path, world, ownerMac, teammate, BASE, ONE, TWO } = W;
const test = require('node:test');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { createOrgFlags } = require('../electron/v2/sync/org-flags');
const { createHealthReporter } = require('../electron/v2/sync/health-reporter');
const { createCrosscheck } = require('../electron/v2/sync/crosscheck');
const { createSyncJournal } = require('../electron/v2/sync/sync-journal');
const flagsMod = require('../electron/v2/sync/team-flags');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');

const NOW = '2026-10-19T12:00:00.000Z';
const noTimers = { setInterval: () => ({ unref() {} }), clearInterval() {} };
const leaseTimers = { setTimeout: () => ({ unref() {} }), clearTimeout() {}, setInterval: () => ({ unref() {} }), clearInterval() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P_ONE = `artist:${ONE}`;
const P_TWO = `artist:${TWO}`;
let seqNo = 0;

/** Poll `fn` until it returns truthy (or fail with `label`). */
async function until(label, fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`timed out waiting for ${label}`);
    await sleep(40);
  }
}

/**
 * The two Macs. `writer` = Alec's MacBook (the owner), `reader` = Al's Mac mini (a manager).
 * Each has: the Mac fixture (db, file, relay, ctx), the real sync service, org flags,
 * a health reporter and a cross-check, all over that Mac's own user-data folder.
 */
async function twoMacs({ tag, readerShrinkMode = 'warn' } = {}) {
  seqNo += 1;
  const w = await world();
  await w.server.profile(W.NAMES && '44444444-4444-4444-8444-444444444444', 'Al');
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  const mode = { reader: readerShrinkMode };
  const settings = { editionSync: true, teamCapture: true };
  flagsMod._setSettingsLoaderForTests(() => settings);
  const copies = []; // the reader's "Before team update" copies

  function mac(who, fixture, role) {
    const ud = path.join(BASE, `${tag}-${seqNo}-${who}`);
    const getIdentity = async () => ({ signedIn: true, orgId: w.org, installId: fixture.ctx.installId });
    const flags = createOrgFlags({ relay: fixture.relay, getIdentity, userDataDir: ud, appVersion: '1.8.3', timers: noTimers });
    const journal = createSyncJournal({ userDataDir: ud });
    const m = { who, role, fixture, ud, flags, journal, getIdentity, health: null, cc: null, svc: null };
    // The seam the app gives the service: a copy of this Mac's database before an update lands.
    const beforeApply = async () => {
      if (who !== 'boss') return;
      const dest = path.join(BASE, `${tag}-${seqNo}-pre-apply-${copies.length + 1}.sqlite`);
      fixture.db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
      copies.push(dest);
    };
    m.svc = createEditionSyncService({
      relay: fixture.relay, getIdentity,
      getSigningKey: async () => w.keys[who].signPrivPkcs8,
      sourceDbPath: fixture.file, getDb: () => fixture.db, userDataDir: ud, workDir: path.join(ud, 'editions'),
      getAccounts: () => ({ accounts: [] }), getSettings: () => ({}),
      applyOptions: { applyRoster: false, applySettings: false },
      heartbeatMs: 864e5, pollMs: 864e5, quietMs: 6e5, minIntervalMs: 0,
      pauseGate: () => flags.pauseGate(),
      shrinkPolicy: () => ({ mode: who === 'boss' ? mode.reader : 'warn' }),
      beforeApply,
      onHeartbeat: (st) => { if (m.health) m.health.onHeartbeat(st).catch(() => {}); },
      // Streaming-service editions (the team-capture seam), as the app wires them on the main computer.
      ...(who === 'owner' ? {
        teamCapture: { teamCaptureFlags: () => ({ enabled: true }), teamConfig: () => ({ lease: m.lease }) },
        seedPublishRetryMs: 0,
        markCutover: (opts) => flagsMod.markTeamCutoverDone({ ...opts, save: async (patch) => { Object.assign(settings, patch); return { success: true }; } }),
      } : {}),
    });
    if (who === 'owner') {
      m.lease = createCaptureLeaseManager({ relay: fixture.relay, getContext: async () => fixture.ctx, timers: leaseTimers, gate: (a) => m.svc.serviceEditions.captureGate(a) });
    }
    m.health = createHealthReporter({
      relay: fixture.relay, getIdentity, service: m.svc, journal, userDataDir: ud, appVersion: '1.8.3',
      flagsSeenAt: () => flags.fetchedAt(), timers: noTimers,
    });
    m.cc = createCrosscheck({ relay: fixture.relay, getIdentity, service: m.svc, userDataDir: ud, dbPath: fixture.file });
    return m;
  }
  const writer = mac('owner', owner, 'writer');
  const reader = mac('boss', boss, 'reader');
  const orgAdmin = (flagsObj) => owner.relay.rpc('org_sync_flags_set', { p_org_id: w.org, p_flags: flagsObj });
  async function start() {
    await writer.svc.start();
    await reader.svc.start();
    await writer.flags.refresh();
    await reader.flags.refresh();
  }
  async function stop() {
    for (const m of [writer, reader]) { try { m.flags.stop(); m.health.stop(); await m.svc.stop(); } catch (_) { /* ignore */ } }
    flagsMod._resetForTests();
    try { await w.server.close(); } catch (_) { /* ignore */ }
  }
  /** Share the streaming history too (the seed), so the service-only Mac holds the same service rows as the writer. */
  async function shareServices({ settle = true } = {}) {
    const seed = await writer.svc.serviceEditions.seedRun();
    assert.equal(seed.ok, true, JSON.stringify(seed));
    assert.equal(seed.failed.length, 0, JSON.stringify(seed));
    assert.equal(seed.cutover.done, true, JSON.stringify(seed.cutover));
    for (let i = 0; i < 3; i += 1) {
      await writer.svc.serviceEditions.checkNow();
      await reader.svc.checkNow();
      await reader.svc.serviceEditions.checkNow();
    }
    assert.match(W.totals(boss.db), /^spotify=222\/4 apple=3\/1 /, 'the service-only Mac holds the streaming rows');
    if (settle) {
      // The writer's next ordinary sweep reaches the Mac before its first capture (the usual order), which
      // re-stores the received baseline over the rows it now holds.
      addPost(owner.db, ONE, 'settle');
      writer.svc.notifyDataChanged();
      assert.equal((await writer.svc.publishNow()).status, 'ok');
      const c = await reader.svc.checkNow();
      assert.equal(appliedOf(c, `artist:${ONE}`).status, 'applied', JSON.stringify(c.results));
    }
  }
  return { shareServices, settings, w, owner, boss, writer, reader, mode, copies, orgAdmin, start, stop };
}

const count = (db, sql, ...a) => db.prepare(sql).get(...a).n;
const snaps = (db, acc) => count(db, 'SELECT COUNT(*) n FROM daily_snapshots WHERE account_id = ?', acc);
function addDays(db, acc, n) {
  const ins = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                          VALUES (?, 'instagram', 'instagram', ?, ?, ?, '{}')`);
  const t0 = Date.UTC(2026, 7, 1);
  for (let i = 0; i < n; i += 1) {
    const d = new Date(t0 + i * 86400000).toISOString().slice(0, 10);
    ins.run(acc, d, `${d}T10:00:00.000Z`, 500 + i);
  }
}
const addPost = (db, acc, ext) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acc, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
const postsOf = (db, acc) => count(db, 'SELECT COUNT(*) n FROM posts WHERE account_id = ?', acc);
const appliedOf = (checked, partition) => (checked.results || []).find((r) => r.localPartition === partition);
async function shareAndReceive(t, { expectApplied = [] } = {}) {
  t.writer.svc.notifyDataChanged();
  const pub = await t.writer.svc.publishNow();
  assert.equal(pub.status, 'ok', JSON.stringify(pub));
  const chk = await t.reader.svc.checkNow();
  for (const p of expectApplied) {
    const r = appliedOf(chk, p);
    assert.ok(r && r.status === 'applied', `${p}: ${JSON.stringify(chk.results || chk)}`);
  }
  return { pub, chk };
}

// ---------------------------------------------------------------------------------
test('1. the writer publishes, the reader applies, the post-apply verify passes', async () => {
  const t = await twoMacs({ tag: 's1' });
  try {
    await t.start();
    assert.equal(await t.writer.svc.role(), 'writer');
    assert.equal(await t.reader.svc.role(), 'reader');
    const pub = await t.writer.svc.publishNow();
    assert.equal(pub.status, 'ok', JSON.stringify(pub));
    assert.deepEqual(pub.failed, []);
    assert.ok(pub.committed.includes(P_ONE) && pub.committed.includes('org'), JSON.stringify(pub.committed));
    const chk = await t.reader.svc.checkNow();
    assert.equal(chk.status, 'ok', JSON.stringify(chk));
    const applied = (chk.results || []).filter((r) => r.status === 'applied');
    assert.ok(applied.length >= 4, `org + 3 artists: ${JSON.stringify(chk.results)}`);
    // Same rows on both Macs.
    // The base partitions (releases, snapshots, posts) are identical; streaming rows travel in the service partitions.
    const baseOf = (db) => { const f = W.fingerprint(db); return [ONE, TWO, W.KIT].map((a) => f[`${a}:base`]); };
    assert.deepEqual(baseOf(t.boss.db), baseOf(t.owner.db));
    assert.match(W.totals(t.boss.db), /releases=4 snaps=3\/620/);
    assert.equal(snaps(t.boss.db, ONE), snaps(t.owner.db, ONE));
    assert.deepEqual(t.boss.db.prepare('PRAGMA foreign_key_check').all(), []);
    // The post-apply verify passed: no verify failure, no shrink, no hold, no receive error.
    const st = t.reader.svc.status();
    assert.deepEqual(st.verifyFailures, [], 'verify passed');
    assert.deepEqual(st.shrinkBlocks, []);
    assert.deepEqual(st.shrinkWarnings, []);
    assert.equal(st.demotionHold, null);
    assert.equal(t.reader.svc.status().receiver.lastError, null);
    assert.deepEqual(t.reader.journal.tail(50).filter((e) => e.kind === 'verify' && e.code), [], 'no verify code journalled');
    // A second check changes nothing.
    const again = await t.reader.svc.checkNow();
    assert.deepEqual((again.results || []).filter((r) => r.status === 'applied'), []);
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
test('2. a large shrink: warn mode applies and warns; enforce mode keeps the reader\'s rows until accepted; a copy keeps every row', async () => {
  const t = await twoMacs({ tag: 's2' });
  try {
    addDays(t.owner.db, ONE, 60);
    addDays(t.owner.db, TWO, 60);
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE, P_TWO] });
    const before = { one: snaps(t.boss.db, ONE), two: snaps(t.boss.db, TWO) };
    assert.equal(before.one, snaps(t.owner.db, ONE));
    assert.ok(before.one >= 60);

    // ---- warn (the default): the writer loses 45 days of ONE and shares anyway ----
    t.owner.db.prepare("DELETE FROM daily_snapshots WHERE account_id = ? AND snapshot_date >= '2026-08-16'").run(ONE);
    const keptOne = snaps(t.owner.db, ONE);
    assert.ok(before.one - keptOne >= 40);
    const copiesBefore = t.copies.length;
    const { pub } = await shareAndReceive(t, { expectApplied: [P_ONE] });
    const wSt = t.writer.svc.status();
    const wWarn = (wSt.publisher.shrinkWarnings || {})[P_ONE];
    assert.ok(wWarn, `the writer's own shrink check warned: ${JSON.stringify(wSt.publisher.shrinkWarnings)}`);
    assert.equal(wWarn.mode, 'warn');
    assert.equal(wWarn.blocked, false);
    assert.ok(pub.committed.includes(P_ONE), 'warn mode shares it');
    const rSt = t.reader.svc.status();
    const rWarn = rSt.shrinkWarnings.find((x) => x.partition === P_ONE);
    assert.ok(rWarn, `the reader's shrink check reports it: ${JSON.stringify(rSt.shrinkWarnings)}`);
    assert.ok(rWarn.before > rWarn.after, JSON.stringify(rWarn));
    assert.deepEqual(rSt.shrinkBlocks, [], 'warn mode blocks nothing');
    assert.equal(snaps(t.boss.db, ONE), keptOne, 'the team\'s copy applied');
    // No data loss: the "Before team update" copy still holds every row the Mac had.
    assert.ok(t.copies.length > copiesBefore, 'a copy was made before the update');
    const { DatabaseSync } = require('node:sqlite');
    const copy = new DatabaseSync(t.copies[t.copies.length - 1], { readOnly: true });
    try { assert.equal(snaps(copy, ONE), before.one, 'the copy kept all of ONE\'s rows'); } finally { copy.close(); }
    assert.ok(t.reader.journal.tail(100).some((e) => e.code === 'E_EDITION_SHRINK' && e.partition === P_ONE), 'journalled E_EDITION_SHRINK');
    // The reader's data is not lost to a verify failure either.
    assert.deepEqual(rSt.verifyFailures, []);

    // ---- enforce: the reader keeps its rows until the person accepts -----------------
    t.mode.reader = 'enforce';
    t.owner.db.prepare("DELETE FROM daily_snapshots WHERE account_id = ? AND snapshot_date >= '2026-08-16'").run(TWO);
    const { chk } = await shareAndReceive(t);
    const x = appliedOf(chk, P_TWO);
    assert.ok(!x || x.status !== 'applied', `held back: ${JSON.stringify(chk.results)}`);
    assert.equal(snaps(t.boss.db, TWO), before.two, 'enforce: the reader\'s rows are untouched');
    const blocks = t.reader.svc.status().shrinkBlocks;
    assert.equal(blocks.length, 1, JSON.stringify(blocks));
    assert.equal(blocks[0].partition, P_TWO);
    // Accept the team's smaller copy: it applies right after.
    assert.equal(t.reader.svc.acceptShrink(P_TWO).ok, true);
    await until('the accepted copy to apply', () => snaps(t.boss.db, TWO) === snaps(t.owner.db, TWO));
    assert.deepEqual(t.reader.svc.status().shrinkBlocks.filter((b) => !b.kept), []);
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
const streamingCapture = (db, acc, relId, at) => {
  // What one streaming capture does to the base releases table (sync-import upsertRelease + addReleaseAdamIds).
  const row = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(relId);
  const payload = { ...JSON.parse(row.payload_json), source: 'extension', isrc: 'US1234567890', spotifyTrackId: 'trk1', adamIds: ['111'] };
  db.prepare('UPDATE releases SET title = ?, release_type = ?, release_date = ?, payload_json = ?, updated_at = ? WHERE id = ?')
    .run('ONE SONG', 'track', '2026-08-29', JSON.stringify(payload), at, relId);
  db.prepare("INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, 'spotify', ?, 500, 'imported', '{}')")
    .run(relId, acc, `${at.slice(0, 10)}T00:00:00.000Z`);
  db.prepare('INSERT INTO releases (id,account_id,title,release_type,release_date,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(`rel-new-${at}`, acc, `New ${at}`, null, null, `title:new ${at}`, JSON.stringify({ source: 'extension' }), at, at);
  // ...and its own service-owned rows: the new release is pointed at only by a streaming point.
  db.prepare("INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, 'spotify', ?, 7, 'imported', '{}')")
    .run(`rel-new-${at}`, acc, `${at.slice(0, 10)}T00:00:00.000Z`);
};

function handSetCover(t, relId) {
  const p = JSON.parse(t.boss.db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(relId).payload_json);
  t.boss.db.prepare('UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify({ ...p, artworkUrl: 'https://example.invalid/mine.jpg', artworkSource: 'manual' }), '2026-10-22T10:00:00.000Z', relId);
}

test('3. the cover bug: an automatic release cover from a capture on the Manager never holds the next update', async () => {
  const { applyCaptureArtwork } = require('../electron/covers/auto-cover');
  const t = await twoMacs({ tag: 's3' });
  try {
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    await t.shareServices();
    for (const [i, at] of [[1, '2026-10-20T09:00:00.000Z'], [2, '2026-10-21T09:00:00.000Z']]) {
      streamingCapture(t.boss.db, ONE, 'rel-one', at);
      const r = applyCaptureArtwork({ accountId: ONE, releaseId: 'rel-one', artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg', match: { title: 'One Song' }, db: t.boss.db });
      assert.equal(r && r.applied, true, `sweep ${i}: the capture cover was stored on the Manager`);
      addPost(t.owner.db, ONE, `sweep-${i}`);
      await shareAndReceive(t, { expectApplied: [P_ONE] });
      assert.equal(t.reader.svc.status().demotionHold, null, `sweep ${i}: no hold from an automatic cover`);
      assert.equal(postsOf(t.boss.db, ONE), postsOf(t.owner.db, ONE), `sweep ${i}: the writer's posts arrived`);
      assert.equal(count(t.boss.db, 'SELECT COUNT(*) n FROM releases WHERE id = ?', `rel-new-${at}`), 1, 'the capture\'s own release survives the apply');
    }
    // Control: a cover chosen by hand IS still held (the guard has not gone blind).
    handSetCover(t, 'rel-twin-a');
    addPost(t.owner.db, ONE, 'sweep-3');
    t.writer.svc.notifyDataChanged();
    assert.equal((await t.writer.svc.publishNow()).status, 'ok');
    const chk = await t.reader.svc.checkNow();
    const x = appliedOf(chk, P_ONE);
    assert.ok(!x || x.status !== 'applied', `a hand-set cover is held: ${JSON.stringify(chk.results)}`);
    assert.notEqual(t.reader.svc.status().demotionHold, null);
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
test('4. streaming captures on the service-only Mac leave no recurring "Use the team\'s data" hold', async () => {
  const t = await twoMacs({ tag: 's4' });
  try {
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    await t.shareServices();
    for (const [i, at] of [[1, '2026-10-20T09:00:00.000Z'], [2, '2026-10-21T09:00:00.000Z'], [3, '2026-10-22T09:00:00.000Z']]) {
      streamingCapture(t.boss.db, ONE, 'rel-one', at);
      addPost(t.owner.db, ONE, `s4-${i}`); // the writer's own sweep
      await shareAndReceive(t, { expectApplied: [P_ONE] });
      const st = t.reader.svc.status();
      assert.equal(st.demotionHold, null, `sweep ${i}: no demotion hold`);
      assert.equal(postsOf(t.boss.db, ONE), postsOf(t.owner.db, ONE), `sweep ${i}: the writer's posts arrived`);
      assert.equal(count(t.boss.db, 'SELECT COUNT(*) n FROM releases WHERE id = ?', `rel-new-${at}`), 1, `sweep ${i}: the capture's own release is kept`);
    }
    const dir = path.join(t.reader.ud, 'editions', 'demotion-backups');
    assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'no rescue backup was needed');
    // Control: a genuine local edit to shared data is still held.
    addPost(t.boss.db, ONE, 'manager-only');
    addPost(t.owner.db, ONE, 's4-4');
    t.writer.svc.notifyDataChanged();
    assert.equal((await t.writer.svc.publishNow()).status, 'ok');
    const chk = await t.reader.svc.checkNow();
    const x = appliedOf(chk, P_ONE);
    assert.ok(!x || x.status !== 'applied', `a genuine local edit is held: ${JSON.stringify(chk.results)}`);
    assert.notEqual(t.reader.svc.status().demotionHold, null);
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
test('5. the reduce-only org flags (the off-switch) pause publishing and receiving; resuming works; a manager cannot flip one', async () => {
  const t = await twoMacs({ tag: 's5' });
  try {
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    assert.equal(t.writer.flags.pauseGate(), null, 'nothing paused to begin with');

    // A manager is not allowed to throw the switch.
    await assert.rejects(() => t.boss.relay.rpc('org_sync_flags_set', { p_org_id: t.w.org, p_flags: { publish_paused: true } }), /E_FLAGS_NOT_ADMIN/);
    // Only known reduce-only keys are accepted.
    await assert.rejects(() => t.orgAdmin({ publish_everything: true }), /E_FLAGS_UNKNOWN_KEY/);

    // publish_paused: the writer stops sharing; the reader still has the last good copy.
    await t.orgAdmin({ publish_paused: true });
    await t.writer.flags.refresh();
    await t.reader.flags.refresh();
    assert.equal(t.writer.flags.pauseGate().code, 'E_SYNC_PUBLISH_PAUSED');
    addPost(t.owner.db, ONE, 's5-paused');
    t.writer.svc.notifyDataChanged();
    const paused = await t.writer.svc.publishNow();
    assert.equal(paused.status, 'skipped', JSON.stringify(paused));
    assert.equal(paused.reason, 'paused');
    await t.reader.svc.checkNow();
    assert.notEqual(postsOf(t.boss.db, ONE), postsOf(t.owner.db, ONE), 'nothing new was shared while paused');
    assert.equal(count(t.boss.db, 'SELECT COUNT(*) n FROM posts WHERE external_post_id = ?', 's5-paused'), 0);

    // Resume: clear the flag; the pending change goes out and the reader gets it.
    await t.orgAdmin({ publish_paused: null });
    await t.writer.flags.refresh();
    assert.equal(t.writer.flags.pauseGate(), null, 'resumed');
    t.writer.svc.notifyDataChanged();
    const resumed = await t.writer.svc.publishNow();
    assert.equal(resumed.status, 'ok', JSON.stringify(resumed));
    await t.reader.svc.checkNow();
    assert.equal(count(t.boss.db, 'SELECT COUNT(*) n FROM posts WHERE external_post_id = ?', 's5-paused'), 1, 'the change arrived after resuming');

    // receive_paused: the writer still publishes; the reader stops receiving; clearing it catches up.
    await t.orgAdmin({ receive_paused: true });
    await t.writer.flags.refresh();
    await t.reader.flags.refresh();
    assert.equal(t.reader.flags.pauseGate().code, 'E_SYNC_RECEIVE_PAUSED');
    assert.equal(t.writer.flags.pauseGate().publish, false, 'a receive pause never stops the writer sharing');
    addPost(t.owner.db, ONE, 's5-recv');
    t.writer.svc.notifyDataChanged();
    assert.equal((await t.writer.svc.publishNow()).status, 'ok');
    await t.reader.svc.checkNow();
    assert.equal(count(t.boss.db, 'SELECT COUNT(*) n FROM posts WHERE external_post_id = ?', 's5-recv'), 0, 'the reader received nothing while paused');
    await t.orgAdmin({ receive_paused: null });
    await t.reader.flags.refresh();
    assert.equal(t.reader.flags.pauseGate(), null);
    await t.reader.svc.checkNow();
    assert.equal(count(t.boss.db, 'SELECT COUNT(*) n FROM posts WHERE external_post_id = ?', 's5-recv'), 1, 'caught up after resuming');
    assert.equal(postsOf(t.boss.db, ONE), postsOf(t.owner.db, ONE));
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
test('6. the cross-check, forced on both Macs, reports matching row counts', async () => {
  const t = await twoMacs({ tag: 's6' });
  try {
    addDays(t.owner.db, ONE, 20);
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    const w1 = await t.writer.cc.run({ force: true });
    assert.equal(w1.ok, true, JSON.stringify(w1));
    assert.equal(w1.role, 'writer');
    const r1 = await t.reader.cc.run({ force: true });
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(r1.role, 'reader');
    assert.ok(r1.partitions.length >= 4, JSON.stringify(r1.partitions.map((p) => p.partition)));
    for (const p of r1.partitions) assert.equal(p.verdict, 'match', JSON.stringify(p));
    assert.equal(r1.verdict, 'match');
    const one = r1.partitions.find((p) => p.partition === P_ONE);
    assert.ok(one && one.local && one.team, JSON.stringify(one));
    assert.equal(one.local.rows, one.team.rows, 'row counts agree');
    assert.ok(one.local.rows >= 20);
    // The server's own view, as the owner sees it: both Macs posted counts, nothing differs.
    const server = await t.owner.relay.rpc('sync_crosscheck', { p_org_id: t.w.org });
    const text = JSON.stringify(server);
    assert.equal(/"verdict":"(count_drift|hash_drift|missing)"/.test(text), false, text.slice(0, 400));
    // Only counts and hashes were posted (no post id, no row value).
    const rows = await t.w.server.sql('SELECT * FROM public.sync_counts');
    assert.ok(rows.length >= 2, 'both devices posted');
    assert.equal(JSON.stringify(rows).includes('sweep'), false);
    // Drift is seen: a post only the reader has makes it a local_change, with no data touched.
    addPost(t.boss.db, ONE, 'only-on-the-mini');
    const drift = await t.reader.cc.run({ force: true });
    assert.equal(drift.partitions.find((p) => p.partition === P_ONE).verdict, 'local_change');
    assert.equal(postsOf(t.boss.db, ONE), postsOf(t.owner.db, ONE) + 1, 'the check changed no data');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
test('7. health reports land for both devices (codes and counts only)', async () => {
  const t = await twoMacs({ tag: 's7' });
  try {
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    // The service's own heartbeat (onHeartbeat seam) posts; make sure of it for both Macs.
    for (const m of [t.writer, t.reader]) {
      const hb = await m.health.onHeartbeat({ state: 'ok' });
      assert.ok(hb.report.ok || hb.report.code === 'E_HEALTH_THROTTLED' || hb.report.skipped === 'backoff', JSON.stringify(hb));
    }
    const list = await until('both devices to report', async () => {
      const l = await t.owner.relay.rpc('device_health_list', { p_org_id: t.w.org });
      return l.length >= 2 ? l : null;
    });
    const byId = new Map(list.map((r) => [r.device_id, r]));
    const wr = byId.get(t.w.dev.owner);
    const rd = byId.get(t.w.dev.boss);
    assert.ok(wr && rd, JSON.stringify(list.map((r) => r.device_id)));
    assert.equal(wr.role, 'writer');
    assert.equal(rd.role, 'reader');
    for (const r of [wr, rd]) {
      assert.equal(r.app_version, '1.8.3');
      assert.equal(r.verify_failures, 0);
      assert.equal(r.shrink_blocks, 0);
      assert.equal(r.hold_kind, null);
    }
    assert.ok(wr.last_publish_ok_at, 'the writer reports its last publish');
    assert.ok(rd.last_receive_ok_at, 'the reader reports its last receive');
    // Allow-listed shape: no free text, no values anywhere in the stored rows.
    const stored = JSON.stringify(await t.w.server.sql('SELECT * FROM public.device_health'));
    assert.equal(/One Song|Alias Song|streams/.test(stored), false);
    // A member sees the same list as the owner (any active member may read it).
    const asBoss = await t.boss.relay.rpc('device_health_list', { p_org_id: t.w.org });
    assert.equal(asBoss.length, list.length);
    assert.equal(asBoss.filter((r) => r.is_me).length, 1);
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// 4b (closed in 1.9): the base apply stores the received hold baseline before the streaming-history seed
// (service partitions) reaches the Mac; a release only streaming rows point at then leaves the hold.
// The service apply now re-stores that baseline in its own transaction (edition-sync-service
// restoreHoldAfterService), so the Mac's first streaming capture + the next writer sweep, with NO base
// apply in between, is not held. (Before 1.9 this was held once.)
test('4b. first capture straight after the streaming seed, before any further base apply, is not held', async () => {
  const t = await twoMacs({ tag: 's4b' });
  try {
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    await t.shareServices({ settle: false });
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-20T09:00:00.000Z');
    addPost(t.owner.db, ONE, 'gap-1');
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    assert.equal(t.reader.svc.status().demotionHold, null);
  } finally { await t.stop(); }
});

// 3b (closed in 1.9, hold v3): a release only streaming rows point at is still left out of the hold,
// apart from its hand-set cover, so a cover chosen by hand there (rel-one) is held and kept instead of
// being replaced by the writer's next update (before 1.9 it was replaced with no hold and no warning).
// A release that a base row also points at (rel-twin-a above) was already held.
test('3b. a hand-set cover on a streaming-only release is held, not silently replaced', async () => {
  const t = await twoMacs({ tag: 's3b' });
  try {
    await t.start();
    await shareAndReceive(t, { expectApplied: [P_ONE] });
    await t.shareServices();
    handSetCover(t, 'rel-one');
    addPost(t.owner.db, ONE, 'gap-cover');
    t.writer.svc.notifyDataChanged();
    assert.equal((await t.writer.svc.publishNow()).status, 'ok');
    await t.reader.svc.checkNow();
    const kept = JSON.parse(t.boss.db.prepare('SELECT payload_json FROM releases WHERE id = ?').get('rel-one').payload_json);
    assert.equal(kept.artworkUrl, 'https://example.invalid/mine.jpg', 'the hand-set cover survived the update (or the update was held)');
  } finally { await t.stop(); }
});
