'use strict';

// Review 11 (team sync, MEDIUM + LOW):
//   A manager restricted from an artist (artist_access mode='restrict') AFTER her
//   Mac received it. The owner moves Delia's Instagram -> Elias. Before: her Mac
//   kept Delia's stale copy (it can no longer see Delia's new head), so Elias's
//   reorganisation clashed with it forever (E_EDITION_COLLISION stuck); the
//   catch-up for a Elias service with no head yet said ok, the capture opened, the
//   share was refused E_SERVICE_BUNDLE_HELD and the panel said "Couldn't reach
//   the team server".
//   (1) the server's visibility is authoritative: an artist the user can no
//       longer see leaves her Mac (rows, service partitions), so convergence
//       holds under any build clock; it comes back when the restriction lifts;
//   (2) the catch-up reports a held/stuck reorganisation BEFORE a capture opens;
//   (3) the words name artists (never ids), never "Couldn't reach the team
//       server" for a refusal, never the non-existent "Team -> Share now";
//   (4) the `stuck` flag reaches the team status rows.

const test = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const H = require('./helpers/team-sync-owner-world');

const { assert, bundleRun, scrapeGate, ONE, TWO, KIT } = H;
const ownerLock = require('../electron/team/owner-tool-lock');
const slr = require('../electron/team/service-lease-run');
const wiring = require('../electron/team/team-capture-wiring');
const handlers = require('../electron/ipc/team-capture-handlers');
const ROOT = path.join(__dirname, '..');
const LILLY = '66666666-6666-4666-8666-666666666666';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

function fresh() {
  bundleRun._resetLive();
  ownerLock._reset();
  scrapeGate._reset();
}

function withClock(mode) {
  const orig = H.build.buildEdition;
  let t = Date.parse('2026-10-19T12:00:00.000Z');
  if (mode === 'inc') H.build.buildEdition = (o) => { t += 1000; return orig({ ...o, now: new Date(t).toISOString() }); };
  return () => { H.build.buildEdition = orig; };
}

/** Owner + boss + lilly, everything shared; Lilly restricted from Delia; Delia's Instagram -> Elias. */
async function restrictedMove(w) {
  const owner = H.ownerMac(w, { lockWiring: true });
  const boss = H.teammate(w, 'boss');
  const lilly = H.teammate(w, 'lilly');
  for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
  for (const acc of [ONE, TWO, KIT]) for (const sv of ['apple', 'spotify', 'pitches']) await H.capture(w, owner, acc, sv);
  await H.settleAll(owner, [boss, lilly], null, 'first share');
  await w.server.sql(`INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ('${w.org}', '${LILLY}', '${w.aid[KIT]}', 'restrict')`);
  const pv = H.tools.previewMoveAccount({ fromId: KIT, toId: ONE, platformKey: 'instagram' });
  const mv = await owner.toolLocked('move', { fromId: KIT, toId: ONE, platformKey: 'instagram', planKey: pv.planKey }, [ONE, KIT]);
  assert.equal(mv.share, 'shared', `the move reached the team: ${JSON.stringify(mv).slice(0, 300)}`);
  await H.expireLeases(w);
  await owner.publishChanged();
  return { owner, boss, lilly };
}

const kitRows = (db) => ({
  accounts: db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(KIT).n,
  snaps: db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get(KIT).n,
  pitches: db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id = ?').get(KIT).n,
  state: db.prepare("SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition LIKE ?").get(`artist:${KIT}%`).n,
});
const snaps = (db) => db.prepare('SELECT account_id, platform_key, followers FROM daily_snapshots ORDER BY 1, 2, 3').all().map((r) => `${r.account_id.slice(0, 1)}:${r.platform_key}:${r.followers}`);

for (const clock of ['frozen', 'inc']) {
  test(`r11 (1)(2): a restricted manager's stale copy of Delia leaves; Elias's reorganisation applies; captures share (clock ${clock})`, async () => {
    fresh();
    const restore = withClock(clock);
    const w = await H.world();
    try {
      const { owner, boss, lilly } = await restrictedMove(w);
      for (let i = 0; i < 3; i += 1) {
        await lilly.base.checkNow();
        const r = await lilly.svc.checkNow();
        assert.deepEqual((r.results || []).filter((x) => x.status === 'refused'), [], `lilly cycle ${i}: nothing refused`);
        await boss.base.checkNow(); await boss.svc.checkNow();
      }
      // Delia left Lilly's Mac entirely (incl. the moved Instagram snapshot).
      assert.deepEqual(kitRows(lilly.db), { accounts: 0, snaps: 0, pitches: 0, state: 0 });
      assert.ok(!snaps(lilly.db).some((s) => s.startsWith('c:')), `no Delia snapshot: ${snaps(lilly.db)}`);
      // Elias and the alias equal the owner's; Boss equals the owner everywhere.
      const fo = H.fingerprint(owner.db);
      const fl = H.fingerprint(lilly.db);
      for (const k of Object.keys(fo).filter((x) => x.startsWith(ONE) || x.startsWith(TWO))) assert.equal(fl[k], fo[k], `lilly ${k} = the owner`);
      assert.deepEqual(H.fingerprint(boss.db), fo, 'boss = the owner');
      for (const [k, p] of Object.entries(lilly.base.status().partitions || {})) assert.equal(p.lastError || null, null, `lilly base ${k} has no error`);
      const hidden = Object.values(lilly.base.status().partitions || {}).filter((p) => p && p.hidden);
      assert.deepEqual(hidden.map((p) => p.localPartition), [`artist:${KIT}`], 'Delia is recorded as hidden from this user');

      // The app's import path: catch-up, write, publishOrRollBack -> shared.
      const part = H.reg.servicePartition(ONE, 'pitches');
      const a = await lilly.mgr.acquire({ service: 'pitches', accountId: ONE, artistId: w.aid[ONE] });
      assert.equal(a.ok, true);
      const cu = await lilly.svc.catchUp({ service: 'pitches', accountId: ONE, artistId: w.aid[ONE], lease: lilly.mgr.current() });
      assert.equal(cu.ok, true, JSON.stringify(cu));
      const snapshot = slr.snapshotForLease({ service: 'pitches', accountId: ONE }, { getDb: () => lilly.db });
      H.addPitch(lilly.db, ONE, 'Lilly import', 'T');
      const tc = { teamConfig: () => ({ servicePublisher: {
        publishNow: () => lilly.publisher.publishServiceCapture({ service: 'pitches', accountId: ONE, lease: lilly.mgr })
          .then((r) => (r && r.ok === false ? { ...r, error: r.message || r.code } : r)).catch((e) => ({ ok: false, code: e.code, error: e.message })),
        landed: () => lilly.publisher.checkLanded({ service: 'pitches', accountId: ONE }),
      } }) };
      const out = await slr.publishOrRollBack({ partition: part, ctx: {}, accountId: ONE, snapshot, lease: lilly.mgr }, { teamCapture: tc, publishRetryMs: 0, sleep: async () => {} });
      assert.equal(out.shared, true, JSON.stringify(out));
      await lilly.mgr.release('released');
      const c = await H.capture(w, lilly, ONE, 'spotify');
      assert.equal(c.ok, true);

      // The restriction lifts: Delia comes back and Lilly converges fully.
      await w.server.sql(`DELETE FROM public.artist_access WHERE subject_user_id = '${LILLY}'`);
      for (let i = 0; i < 3; i += 1) { await owner.svc.checkNow(); await lilly.base.checkNow(); await lilly.svc.checkNow(); }
      assert.deepEqual(H.fingerprint(lilly.db), H.fingerprint(owner.db), 'lilly = the owner once Delia is visible again');
      assert.equal(kitRows(lilly.db).accounts, 1);
      assert.ok(!Object.values(lilly.base.status().partitions || {}).some((p) => p && p.hidden), 'nothing hidden any more');
      assert.deepEqual(lilly.db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      restore();
      await w.server.close();
    }
  });
}

test('r11 (2)(3)(4): a stuck reorganisation refuses at catch-up (before a capture opens), in named words, and is flagged on the status rows', async () => {
  fresh();
  const w = await H.world();
  try {
    const { lilly } = await restrictedMove(w);
    // Reproduce the stuck state itself: this Mac does not drop the hidden copy
    // (as before r11), and only the service receiver runs.
    lilly.base.hideArtists = () => [];
    let r = null;
    for (let i = 0; i < 2; i += 1) r = await lilly.svc.checkNow();
    const stuck = (r.results || []).find((x) => x.stuck === true);
    assert.ok(stuck, `a stuck refusal: ${JSON.stringify(r.results)}`);
    assert.match(stuck.message, /Delia/, 'the holding artist is named');
    assert.match(stuck.message, /Elias/, 'the reorganised artist is named');
    assert.doesNotMatch(stuck.message, UUID_RE, 'no raw ids');
    assert.doesNotMatch(stuck.message, /Share now/, 'no non-existent control');
    assert.match(stuck.message, /Publish now in Settings → Team → Editions/, 'a real control');

    // Catch-up for a Elias service that has NO head yet: refused before any capture.
    const cu = await lilly.svc.catchUp({ service: 'amazon', accountId: ONE, artistId: w.aid[ONE], lease: null });
    assert.equal(cu.ok, false, `catch-up must refuse: ${JSON.stringify(cu)}`);
    assert.equal(cu.stuck, true);
    assert.notEqual(cu.status, 'no_head');

    // The capture words (team-capture.reorganisationHeldWords) for both causes.
    const tcap = require('../electron/capture/team-capture');
    const sw = tcap.reorganisationHeldWords('The Amazon capture could not start', 'Elias', { stuck: true, message: stuck.message });
    assert.match(sw, /^The Amazon capture could not start\. An owner/);
    const hw = tcap.reorganisationHeldWords('The Amazon capture could not start', 'Elias', { code: 'E_SERVICE_BUNDLE_HELD' });
    assert.match(hw, /update to Elias hasn’t arrived/);
    assert.doesNotMatch(hw, /reach the team server/);

    // A refused share is never "Couldn't reach the team server".
    const fakeTc = { teamConfig: () => ({ servicePublisher: { publishNow: async () => ({ ok: false, code: 'E_SERVICE_BUNDLE_HELD', error: 'held' }) } }) };
    const snapshot = slr.snapshotForLease({ service: 'pitches', accountId: ONE }, { getDb: () => lilly.db });
    const out = await slr.publishOrRollBack({ partition: H.reg.servicePartition(ONE, 'pitches'), ctx: {}, accountId: ONE, snapshot }, { teamCapture: fakeTc, publishRetryMs: 0, sleep: async () => {} });
    assert.equal(out.rolledBack, true);
    assert.equal(out.code, 'E_SERVICE_BUNDLE_HELD');
    assert.doesNotMatch(out.error, /reach the team server/);
    assert.match(out.error, /Elias/);

    // (4) the stuck flag reaches the team status rows (main -> IPC DTO -> renderer words).
    const rows = wiring.partitionRows({ receiver: lilly.svc.status() }, {});
    const maxRows = rows.filter((x) => x.artistId === ONE);
    assert.ok(maxRows.length && maxRows.every((x) => x.stuck === true && x.state === 'failed'), `Max rows flagged stuck: ${JSON.stringify(maxRows)}`);
    const dto = handlers.partitionDto(maxRows[0]);
    assert.equal(dto.stuck, true);
    const { buildTeamCaptureVM, STUCK_WORDS } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/team-capture-adapter.js')).href);
    assert.match(STUCK_WORDS, /Publish now in Settings › Team › Editions\./);
    const vm = buildTeamCaptureVM({ status: { enabled: true, available: true, services: {} }, partitions: { available: true, partitions: [dto] }, artistNames: { [ONE]: 'Elias' } });
    const row = vm.sync.rows.find((x) => x.key === `${ONE}:${dto.service}`);
    assert.ok(row, `a status row for Elias: ${JSON.stringify(vm.sync)}`);
    assert.equal(row.state, 'failed');
    assert.equal(row.line, STUCK_WORDS);
    assert.match(row.title, /^Elias · /);
  } finally {
    await w.server.close();
  }
});
