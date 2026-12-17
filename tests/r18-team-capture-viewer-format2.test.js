'use strict';

// Release 18 (sync-flags) fix round 3, critic finding (medium): the writer's
// "Streaming captures on this Mac" switch flipped the WHOLE team's edition
// format, and installs with the switch off then refused every org/base
// edition (E_EDITION_FORMAT). READING is now decoupled from CAPTURING.
//
// Pins:
//   - an install with the switch OFF (no env) applies a format-2 base edition
//     with the default applier, and still applies format 1;
//   - an install with the switch OFF applies a teammate's service edition
//     through a default service receiver (no `enabled` seam);
//   - a viewer cannot turn the switch on (Settings helper, Welcome offer);
//   - the writer's switch does not change what it builds (format 1 until the
//     team cutover, then 2).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const BASE = makeTempBase('r18-viewer-f2');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const flags = require('../electron/v2/sync/team-flags');
const teamCapture = require('../electron/capture/team-capture');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { createServiceReceiver, codeOf } = require('../electron/v2/sync/service-receiver');
const { createServicePublisher } = require('../electron/v2/sync/service-publisher');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeServiceRelay } = require('./helpers/fake-service-relay');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import('file://' + path.join(ROOT, rel));
const NOW = '2026-10-26T12:00:00.000Z';
const MAX = 'acc-mel';
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let n = 0;
function newMac(name) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}

function ownerMac() {
  const owner = newMac('owner');
  owner.db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(MAX, 'Elias', NOW, NOW);
  owner.db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
    VALUES ('rel-1', ?, 'Song A', 'title:song a', '{}', ?, ?)`).run(MAX, NOW, NOW);
  owner.db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
    VALUES ('rel-1', 'spotify', '2026-10-01', 100, '{}', ?)`).run(MAX);
  return owner;
}
function baseEdition(owner, format) {
  return build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: path.join(BASE, `out-${++n}`), now: NOW, ...(format ? { format } : {}) });
}

test.afterEach(() => { flags._resetForTests(); teamCapture._resetForTests(); });

test('switch OFF, no env: the default applier reads a format-2 base edition, and format 1 still', async () => {
  flags._setSettingReaderForTests(() => false);
  assert.equal(teamCapture.teamCaptureFlags().enabled, false, 'not a capturer');
  const owner = ownerMac();
  const v2 = baseEdition(owner, 2);
  assert.equal(v2.manifest.format, 2);
  const a = newMac('viewer');
  const r = await applyEdition(a.db, v2.filePath, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(a.db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(MAX), 'the artist arrived');
  const v1 = baseEdition(owner, 1);
  const b = newMac('viewer');
  const r1 = await applyEdition(b.db, v1.filePath, { now: NOW });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  // The explicit format-1 reader (opts) still refuses format 2 and keeps its data.
  const c = newMac('old');
  const r0 = await applyEdition(c.db, v2.filePath, { now: NOW, acceptFormat2: false });
  assert.equal(r0.code, 'E_EDITION_FORMAT');
  owner.db.close(); a.db.close(); b.db.close(); c.db.close();
});

test('the writer\u2019s switch does not change what it builds: format 1 until the team cutover', () => {
  for (const on of [false, true]) {
    flags._resetForTests();
    flags._setSettingReaderForTests(() => on);
    flags._setSettingsLoaderForTests(() => ({ editionSync: true, teamCapture: on }));
    const owner = ownerMac();
    assert.equal(baseEdition(owner).manifest.format, 1, `switch ${on ? 'on' : 'off'}`);
    owner.db.close();
  }
  flags._setSettingsLoaderForTests(() => ({ editionSync: true, teamCapture: true, [flags.CUTOVER_KEY]: NOW }));
  const owner = ownerMac();
  assert.equal(baseEdition(owner).manifest.format, 2, 'after the cutover');
  owner.db.close();
});

test('switch OFF, no env: a default service receiver applies a teammate\u2019s service edition', async () => {
  flags._setSettingReaderForTests(() => false);
  assert.equal(build.serviceEditionsEnabled(), true);
  const keys = { zoe: generateDeviceKeys('zoe'), boss: generateDeviceKeys('boss'), owner: generateDeviceKeys('owner') };
  const devices = {};
  for (const [name, k] of Object.entries(keys)) devices[`inst-${name}`] = { id: k.deviceId, publicKey: k.signPub, writer: name === 'owner', revoked: false, streaming: true };
  const relay = createFakeServiceRelay({ devices });
  const aid = (await relay.rpc('edition_artist_ensure', { p_org_id: relay.orgId, p_install_id: 'inst-owner', p_local_ref: MAX, p_display_name: 'Elias' })).artist_id;
  function macOf(name, { enabled } = {}) {
    const m = ownerMac();
    const ctx = { signedIn: true, orgId: relay.orgId, installId: `inst-${name}`, deviceId: keys[name].deviceId, isWriter: false, role: 'reader' };
    const work = path.join(BASE, `work-${name}-${++n}`);
    const receiver = createServiceReceiver({
      relay, getContext: async () => ctx, getDb: () => m.db, statePath: path.join(work, 'svc.json'),
      resolveAccountId: async (a, hint) => (a === aid ? hint : null),
      ...(enabled ? { enabled } : {}),
    });
    return { ...m, ctx, receiver, work };
  }
  // Zoe (a manager with her switch on) captures under a lease and publishes.
  const zoe = macOf('zoe', { enabled: () => true });
  const publisher = createServicePublisher({
    relay, getContext: async () => zoe.ctx, getSigningKey: async () => keys.zoe.signPrivPkcs8,
    sourceDbPath: zoe.file, getDb: () => zoe.db, workDir: path.join(zoe.work, 'out'), receiver: zoe.receiver, enabled: () => true,
  });
  const a = await relay.rpc('capture_lease_acquire', { p_org_id: relay.orgId, p_install_id: 'inst-zoe', p_service: 'spotify', p_artist_id: aid, p_kind: 'capture' });
  const l0 = { orgId: relay.orgId, service: 'spotify', artistId: aid, accountId: MAX, leaseId: a.lease_id, fence: a.fence };
  const lease = { ...l0, current: () => l0, async runCommit(fn) { try { return { ok: true, value: await fn(l0) }; } catch (e) { return { ok: false, code: codeOf(e) || e.code, error: e.message }; } } };
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease });
  zoe.db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
    VALUES ('rel-1', 'spotify', '2026-10-02', 222, '{}', ?)`).run(MAX);
  const pub = await publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease });
  assert.equal(pub.ok, true, JSON.stringify(pub));
  // The boss's Mac, switch OFF, default receiver (no `enabled` seam): applies it.
  const boss = macOf('boss');
  const r = await boss.receiver.checkNow();
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.deepEqual(r.results.map((x) => x.status), ['applied']);
  assert.equal(svcBuild.servicePartitionHash(boss.db, MAX, 'spotify').content_hash, svcBuild.servicePartitionHash(zoe.db, MAX, 'spotify').content_hash);
  zoe.db.close(); boss.db.close();
});

test('a viewer or an artist is not offered the switch and cannot save it on; only capture roles can', async () => {
  const s = await imp('renderer/social/screens/settings/sections/team-capture-switch.js');
  for (const role of ['viewer', 'artist']) {
    assert.equal(s.canUseTeamCapture(role), false, role);
    assert.equal(s.teamCaptureSwitchVisible({ signedIn: true, established: true, editionSyncOn: true, role }), false, role);
    const patches = [];
    const api = { settings: { patch: async (p) => { patches.push(p); return { success: true }; } } };
    assert.deepEqual(await s.setTeamCaptureSetting(true, { role }, api), { ok: false, code: 'E_TEAM_CAPTURE_ROLE' });
    assert.deepEqual(patches, []);
    // Saved on by an older build: still drawn, so it can be turned off.
    assert.equal(s.teamCaptureSwitchVisible({ signedIn: true, established: true, editionSyncOn: true, role, saved: true }), true);
    assert.deepEqual(await s.setTeamCaptureSetting(false, { role }, api), { ok: true });
    assert.deepEqual(patches, [{ teamCapture: false }]);
    assert.equal(flags.canEnableTeamCapture(role), false);
  }
  for (const role of ['owner', 'admin', 'manager']) assert.equal(s.canUseTeamCapture(role), true, role);
  assert.equal(s.teamCaptureCopy('viewer').label, 'Streaming captures on this Mac');
  // Same role lists as main.
  assert.deepEqual([...s.ORG_ROLES].sort(), [...flags.ORG_ROLES].sort());
  assert.deepEqual([...s.STREAMING_CAPTURE_ROLES].sort(), [...flags.STREAMING_CAPTURE_ROLES].sort());
});
