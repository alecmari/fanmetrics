'use strict';

// 1.8.3 review D3: a head refused with a NON-skip code (FK, collision, org
// pending, apply, no artist yet...) stays "new" and is retried every cycle.
// The retry is right; a full "Before team update" database copy on EVERY
// cycle is not (keep-10 retention would rotate the useful copies out within
// hours). Pins: one pre-apply copy per (partition, seq, sha) attempt, in both
// the base receiver and the service receiver; a newer head of the same
// partition gets a fresh copy.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('r183-preapply');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const build = require('../electron/v2/sync/edition-build');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { createServiceReceiver, codeOf } = require('../electron/v2/sync/service-receiver');
const { createServicePublisher } = require('../electron/v2/sync/service-publisher');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createFakeServiceRelay } = require('./helpers/fake-service-relay');

const NOW = '2026-10-20T12:00:00.000Z';
const MAX = 'acc-mel';
const J = '{}';
const TEMPLATE = path.join(BASE, 't.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let n = 0;
function newMac(name) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  fs.chmodSync(file, 0o644);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}
function seed(db) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(MAX, 'Elias', NOW, NOW);
  for (let d = 1; d <= 3; d++) {
    db.prepare('INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(MAX, 'instagram', 'instagram', `2026-10-0${d}`, NOW, 500 + d, J);
  }
}
const ROSTER = { accounts: [{ id: MAX, name: 'Elias', platforms: {} }] };

test('base receiver: a head that keeps failing (E_EDITION_FK) gets ONE pre-apply copy; a newer head gets another', async () => {
  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: { 'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true }, 'install-r': { id: 'dev-r', publicKey: 'x', writer: false } } });
  const w = newMac('w');
  seed(w.db);
  const pub = createEditionPublisher({
    relay, getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8, sourceDbPath: w.file, recordBuilt: (res) => build.recordBuiltEdition(w.db, res),
    workDir: path.join(BASE, 'work-w'), getAccounts: () => ROSTER, getSettings: () => ({ workspaceName: 't' }),
  });
  await pub.publishNow();
  const r = newMac('r');
  const before = [];
  const recv = createEditionReceiver({
    relay, getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => r.db, statePath: path.join(BASE, 'r-state.json'),
    applyOptions: {
      applyRoster: false, applySettings: false,
      _afterInsert: (db, m) => { if (m.partition === build.artistPartition(MAX)) { const e = new Error('simulated broken reference'); e.code = 'E_EDITION_FK'; throw e; } },
    },
    beforeApply: async ({ heads }) => { before.push(heads.map((h) => `${h.partition_key}@${h.seq}`).sort()); },
  });
  for (let i = 0; i < 4; i++) await recv.checkNow();
  const failing = Object.entries(recv.status().partitions).find(([, p]) => p.lastError);
  assert.ok(failing, 'the artist head is still refused');
  assert.equal(failing[1].lastError.code, 'E_EDITION_FK');
  assert.equal(before.length, 1, `one pre-apply copy for the same failing head, got ${JSON.stringify(before)}`);

  // The writer publishes a newer edition of that artist: a new attempt, a new copy.
  w.db.prepare('INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(MAX, 'instagram', 'instagram', '2026-10-04', NOW, 600, J);
  await pub.publishNow();
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(before.length, 2, `a newer head of the failing partition gets one fresh copy, got ${JSON.stringify(before)}`);
});

test('service receiver: a head waiting on E_SERVICE_NO_ARTIST gets ONE pre-apply copy across cycles', async () => {
  process.env.SA_SERVICE_EDITIONS = '1';
  process.env.SA_TEAM_CAPTURE = '1';
  const keys = { owner: generateDeviceKeys('owner'), zoe: generateDeviceKeys('zoe'), boss: generateDeviceKeys('boss') };
  const devices = {};
  for (const [name, k] of Object.entries(keys)) devices[`inst-${name}`] = { id: k.deviceId, publicKey: k.signPub, writer: name === 'owner', revoked: false, streaming: true };
  const relay = createFakeServiceRelay({ devices });
  const aid = (await relay.rpc('edition_artist_ensure', { p_org_id: relay.orgId, p_install_id: 'inst-owner', p_local_ref: MAX, p_display_name: MAX })).artist_id;

  // Zoe captures Spotify and publishes a service edition.
  const z = newMac('zoe');
  seed(z.db);
  z.db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('rel-1', MAX, 'Song A', 'title:song a', J, NOW, NOW);
  z.db.prepare('INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run('rel-1', 'spotify', '2026-10-02', 130, J, MAX);
  const zctx = { signedIn: true, orgId: relay.orgId, installId: 'inst-zoe', deviceId: keys.zoe.deviceId, isWriter: false, role: 'reader' };
  const zmap = new Map([[aid, MAX]]);
  const zrecv = createServiceReceiver({ relay, getContext: async () => zctx, getDb: () => z.db, statePath: path.join(BASE, 'z-svc.json'), resolveAccountId: async (a, hint) => (zmap.get(a) === hint ? hint : null) });
  const zpub = createServicePublisher({ relay, getContext: async () => zctx, getSigningKey: async () => keys.zoe.signPrivPkcs8, sourceDbPath: z.file, getDb: () => z.db, workDir: path.join(BASE, 'z-out'), receiver: zrecv });
  const a = await relay.rpc('capture_lease_acquire', { p_org_id: relay.orgId, p_install_id: 'inst-zoe', p_service: 'spotify', p_artist_id: aid, p_kind: 'capture' });
  const l = { orgId: relay.orgId, service: 'spotify', artistId: aid, accountId: MAX, leaseId: a.lease_id, fence: a.fence };
  const lease = { ...l, current: () => l, async runCommit(fn) { try { return { ok: true, value: await fn(l) }; } catch (e) { return { ok: false, code: codeOf(e) || e.code, error: e.message }; } } };
  const cu = await zrecv.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease });
  assert.equal(cu.ok, true, JSON.stringify(cu));
  const pr = await zpub.publishServiceCapture({ service: 'spotify', accountId: MAX, lease });
  assert.equal(pr.ok, true, JSON.stringify(pr));

  // Boss has not received the artist yet: every cycle waits with E_SERVICE_NO_ARTIST.
  const b = newMac('boss');
  const bctx = { signedIn: true, orgId: relay.orgId, installId: 'inst-boss', deviceId: keys.boss.deviceId, isWriter: false, role: 'reader' };
  const before = [];
  const brecv = createServiceReceiver({
    relay, getContext: async () => bctx, getDb: () => b.db, statePath: path.join(BASE, 'b-svc.json'),
    resolveAccountId: async () => null,
    beforeApply: async ({ heads }) => { before.push(heads.map((h) => `${h.partition_key}@${h.seq}`)); },
  });
  for (let i = 0; i < 3; i++) await brecv.checkNow();
  const st = brecv.status().byPartition || {};
  const waiting = Object.values(brecv.status().partitions || st).find((p) => p && p.lastError);
  assert.ok(waiting, 'the service head is still waiting');
  assert.equal(waiting.lastError.code, 'E_SERVICE_NO_ARTIST');
  assert.equal(before.length, 1, `one pre-apply copy for the same waiting head, got ${JSON.stringify(before)}`);
});
