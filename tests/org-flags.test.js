'use strict';

// Release 18 lane F1: electron/v2/sync/org-flags.js — the team's sync switches
// are REDUCE-ONLY (they can only pause or tighten), cached on disk (an
// unreadable answer keeps the last cache), unknown keys are ignored, and the
// capture switch only refuses a capture lease. Fake relay (0015 semantics), no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createOrgFlags, sanitizeFlags, compareVersions } = require('../electron/v2/sync/org-flags');
const wiring = require('../electron/v2/sync/safety-wiring');
const { createTeamCaptureWiring, CAPTURE_PAUSED_CODE } = require('../electron/team/team-capture-wiring');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'org-flags-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* ignore */ } });
let n = 0;
const dirOf = () => { n += 1; const d = path.join(BASE, `u${n}`); fs.mkdirSync(d, { recursive: true }); return d; };

function team() {
  const orgId = crypto.randomUUID();
  const writerInstall = crypto.randomUUID();
  const readerInstall = crypto.randomUUID();
  const writerDevice = crypto.randomUUID();
  const readerDevice = crypto.randomUUID();
  const relay = createFakeEditionRelay({
    orgId,
    devices: {
      [writerInstall]: { id: writerDevice, publicKey: 'w', writer: true, label: 'MacBook' },
      [readerInstall]: { id: readerDevice, publicKey: 'r', writer: false, label: 'Mac mini' },
    },
  });
  return { relay, orgId, writerInstall, readerInstall, writerDevice, readerDevice };
}
const ident = (t, install) => async () => ({ signedIn: true, orgId: t.orgId, installId: install });
const noTimers = { setInterval: () => ({ unref() {} }), clearInterval: () => {} };

test('sanitizeFlags keeps only allow-listed keys with valid values; nothing malformed turns on', () => {
  const s = sanitizeFlags({
    publish_paused: true, receive_paused: 'yes', service_capture_paused: 1, auto_update_paused: false,
    diag_upload_allowed: true, verify_mode: 'ENFORCE', shrink_mode: 'enforce', min_app_version: '1.9.0-beta',
    ring: { early_device_ids: ['not-a-uuid', '11111111-1111-4111-8111-111111111111'], hold_hours: 9999, extra: 1 },
    collect_more: true, poll_every_ms: 1, scrape_frequency: 'high',
  });
  assert.deepEqual(s, {
    publish_paused: true, diag_upload_allowed: true, shrink_mode: 'enforce',
    ring: { early_device_ids: ['11111111-1111-4111-8111-111111111111'] },
  });
  assert.deepEqual(sanitizeFlags(null), {});
  assert.deepEqual(sanitizeFlags([true]), {});
  assert.equal(compareVersions('1.8.2', '1.10.0'), -1);
  assert.equal(compareVersions('1.10', '1.10.0'), 0);
  assert.equal(compareVersions('2.0.0-beta.1', '1.99'), 1);
});

test('reduce-only: every flag only pauses or tightens; defaults are warn / not paused', async () => {
  const t = team();
  const f = createOrgFlags({ relay: t.relay, getIdentity: ident(t, t.readerInstall), userDataDir: dirOf(), appVersion: '1.8.5', timers: noTimers });
  await f.refresh();
  assert.equal(f.pauseGate(), null);
  assert.equal(f.shrinkMode(), 'warn');
  assert.equal(f.verifyMode(), 'warn');
  assert.equal(f.capturePaused(), false);
  assert.equal(f.autoUpdatePaused(), false);
  assert.equal(f.diagUploadAllowed(), false);

  t.relay.safety.flags.flags = { publish_paused: true };
  await f.refresh();
  assert.equal(f.pauseGate().code, 'E_SYNC_PUBLISH_PAUSED');
  t.relay.safety.flags.flags = { receive_paused: true };
  await f.refresh();
  assert.equal(f.pauseGate().code, 'E_SYNC_RECEIVE_PAUSED');
  t.relay.safety.flags.flags = { min_app_version: '1.9.0' };
  await f.refresh();
  assert.equal(f.pauseGate().code, 'E_SYNC_APP_TOO_OLD');
  assert.equal(f.versionBehind(), true);
  t.relay.safety.flags.flags = { min_app_version: '1.8.5' };
  await f.refresh();
  assert.equal(f.pauseGate(), null, 'a floor at or below this version never pauses');
  t.relay.safety.flags.flags = { shrink_mode: 'enforce', verify_mode: 'enforce', service_capture_paused: true, auto_update_paused: true, diag_upload_allowed: true };
  await f.refresh();
  assert.equal(f.shrinkMode(), 'enforce');
  assert.equal(f.verifyMode(), 'enforce');
  assert.equal(f.capturePaused(), true);
  assert.equal(f.autoUpdatePaused(), true);
  assert.equal(f.pauseGate(), null, 'tightening a check does not pause sharing');
  // A false value or a server "warn" is the same as unset: nothing loosens below the defaults.
  t.relay.safety.flags.flags = { publish_paused: false, shrink_mode: 'warn' };
  await f.refresh();
  assert.equal(f.pauseGate(), null);
  assert.equal(f.shrinkMode(), 'warn');
});

test('unknown keys in the answer are ignored and never reach the snapshot', async () => {
  const t = team();
  const f = createOrgFlags({ relay: t.relay, getIdentity: ident(t, t.readerInstall), userDataDir: dirOf(), appVersion: '1.8.5', timers: noTimers });
  t.relay.safety.flags.flags = { publish_paused: true, start_collection: true, capture_every_minutes: 1 };
  await f.refresh();
  const snap = f.snapshot();
  assert.equal(snap.ok, true);
  assert.deepEqual(Object.keys(snap.flags), ['publish_paused']);
  assert.deepEqual(snap.active, ['publish_paused']);
  assert.equal(snap.paused.code, 'E_SYNC_PUBLISH_PAUSED');
  assert.equal(snap.source, 'server');
});

test('cache: written on a good answer, kept when the server is unreachable or unreadable, ignored for another org', async () => {
  const t = team();
  const dir = dirOf();
  const f = createOrgFlags({ relay: t.relay, getIdentity: ident(t, t.readerInstall), userDataDir: dir, appVersion: '1.8.5', timers: noTimers });
  t.relay.safety.flags.flags = { receive_paused: true };
  assert.equal((await f.refresh()).ok, true);
  const file = path.join(dir, 'editions', 'org-flags.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).flags.receive_paused, true);

  t.relay.offline = true;
  const r = await f.refresh();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_RELAY_OFFLINE');
  assert.equal(f.pauseGate().code, 'E_SYNC_RECEIVE_PAUSED', 'the last cache stays in force');
  t.relay.offline = false;

  // An answer without a readable flags object keeps the last cache too.
  const odd = { rpc: async (name) => (name === 'org_sync_flags_get' ? { flags: 'garbage' } : []) };
  const g = createOrgFlags({ relay: odd, getIdentity: ident(t, t.readerInstall), userDataDir: dir, appVersion: '1.8.5', timers: noTimers });
  assert.equal(g.pauseGate().code, 'E_SYNC_RECEIVE_PAUSED', 'a fresh start reads the cache before any answer');
  assert.equal((await g.refresh()).code, 'E_FLAGS_UNREADABLE');
  assert.equal(g.pauseGate().code, 'E_SYNC_RECEIVE_PAUSED');

  // A cache file that is not JSON is no cache at all (nothing paused).
  const bad = dirOf();
  fs.mkdirSync(path.join(bad, 'editions'), { recursive: true });
  fs.writeFileSync(path.join(bad, 'editions', 'org-flags.json'), '{not json');
  const h = createOrgFlags({ relay: odd, getIdentity: ident(t, t.readerInstall), userDataDir: bad, appVersion: '1.8.5', timers: noTimers });
  assert.equal(h.pauseGate(), null);

  // Signed in to another org: the cached org's switches do not apply there.
  const other = createOrgFlags({ relay: { rpc: async () => { throw Object.assign(new Error('x'), { code: 'E_RELAY_OFFLINE' }); } }, getIdentity: async () => ({ signedIn: true, orgId: crypto.randomUUID(), installId: t.readerInstall }), userDataDir: dir, appVersion: '1.8.5', timers: noTimers });
  await other.refresh();
  assert.equal(other.pauseGate(), null);
});

test('signed out: nothing is fetched', async () => {
  const t = team();
  const f = createOrgFlags({ relay: t.relay, getIdentity: async () => ({ signedIn: false }), userDataDir: dirOf(), timers: noTimers });
  const before = t.relay.calls.length;
  assert.equal((await f.refresh()).code, 'E_IDENTITY_NO_SESSION');
  assert.equal(t.relay.calls.length, before);
});

test('safety-wiring seams: pauseGate / shrinkPolicy / verifyOptions follow the flags; inert with nothing attached', async () => {
  const t = team();
  assert.equal(wiring.pauseGate(), null);
  assert.deepEqual(wiring.shrinkPolicy(), { mode: 'warn' });
  assert.equal(wiring.verifyOptions.hold, 'warn');
  assert.equal(wiring.verifyOptions.containment, undefined, 'containment keeps edition-apply default (enforce)');
  assert.equal(require('../electron/v2/sync/edition-apply').verifyModes({ verify: wiring.verifyOptions }).containment, 'enforce');
  assert.equal(wiring.flags().code, 'E_NOT_READY');
  const h = wiring.attach({ relay: t.relay, getIdentity: ident(t, t.readerInstall), service: { status: () => ({ role: 'reader', heartbeat: {} }) }, userDataDir: dirOf(), appVersion: '1.8.5', autoStart: false, journal: { record() {} } });
  try {
    t.relay.safety.flags.flags = { publish_paused: true, shrink_mode: 'enforce', verify_mode: 'enforce' };
    await h.orgFlags.refresh();
    assert.equal(wiring.pauseGate().code, 'E_SYNC_PUBLISH_PAUSED');
    assert.deepEqual(wiring.shrinkPolicy(), { mode: 'enforce' });
    assert.equal(wiring.verifyOptions.hold, 'enforce');
    assert.equal(require('../electron/v2/sync/edition-apply').verifyModes({ verify: wiring.verifyOptions }).hold, 'enforce');
    const snap = wiring.flags();
    assert.equal(snap.ok, true);
    assert.equal(snap.shrinkMode, 'enforce');
  } finally { h.detach(); }
  assert.equal(wiring.pauseGate(), null);
});

test('service_capture_paused refuses a capture lease at the gate; seed and reorganise are not captures', async () => {
  let paused = true;
  let gate = null;
  const teamCapture = {
    teamCaptureFlags: () => ({ enabled: true }),
    configureTeamCapture() {},
    connectLeaseRelay: (deps) => { gate = deps.gate; return { on: () => () => {} }; },
    disconnectLeaseRelay: async () => {},
  };
  const handlers = { setTeamCaptureLeaseManager() {}, setTeamCapturePartitionSource() {} };
  const w = createTeamCaptureWiring({ teamCapture, handlers, settleEveryMs: 0, capturePaused: () => paused });
  const service = { serviceEditions: { status: () => ({}), publishNow() {}, catchUpPartition() {}, resolveArtistId() {}, captureGate: async () => null } };
  w.connect(service, {});
  assert.equal(typeof gate, 'function');
  assert.equal((await gate({ service: 'spotify', kind: 'capture' })).code, CAPTURE_PAUSED_CODE);
  assert.equal(await gate({ service: 'spotify', kind: 'reorganise' }), null);
  paused = false;
  assert.equal(await gate({ service: 'spotify', kind: 'capture' }), null, 'switch off: the gate is what it was');
  // The switch only ever refuses; it never opens a gate the service closed.
  paused = false;
  service.serviceEditions.captureGate = async () => ({ code: 'E_CAPTURE_PRECUTOVER' });
  assert.equal((await gate({ service: 'spotify', kind: 'capture' })).code, 'E_CAPTURE_PRECUTOVER');
  await w.disconnect();
});

test('a real capture-lease manager never reaches the server while captures are paused', async () => {
  const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
  let calls = 0;
  const mgr = createCaptureLeaseManager({
    transport: { acquire: async () => { calls += 1; return { ok: true }; }, heartbeat: async () => ({}), release: async () => ({}), status: async () => ({}) },
    getContext: async () => ({ signedIn: true, orgId: crypto.randomUUID(), installId: crypto.randomUUID() }),
    gate: async ({ kind }) => (kind !== 'reorganise' ? { code: CAPTURE_PAUSED_CODE } : null),
    log: { info() {}, warn() {} },
  });
  const r = await mgr.acquire({ service: 'spotify', accountId: 'a1', artistId: crypto.randomUUID() });
  assert.equal(r.ok, false);
  assert.equal(r.code, CAPTURE_PAUSED_CODE);
  assert.equal(calls, 0);
});

test('F3: the team roster versions and the mismatch flag', async () => {
  const t = team();
  const f = createOrgFlags({
    relay: t.relay, getIdentity: ident(t, t.readerInstall), userDataDir: dirOf(), appVersion: '1.8.4', timers: noTimers,
    listDevices: async () => [{ deviceId: t.writerDevice, deviceLabel: 'MacBook', appVersion: '1.8.5' }, { deviceId: t.readerDevice, deviceLabel: 'Mac mini', appVersion: '1.8.4', isMe: true }],
  });
  await f.refresh();
  const v = f.snapshot().team;
  assert.equal(v.source, 'roster');
  assert.deepEqual(v.versions, ['1.8.4', '1.8.5']);
  assert.equal(v.mismatch, true);
  assert.equal(v.thisMacBehind, true);
  assert.equal(JSON.stringify(v).includes(t.readerInstall), false, 'no install id crosses');
});
