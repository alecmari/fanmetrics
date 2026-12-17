'use strict';

// Release 18 lane F2: the team's update ring.
//   - updater-logic ringDecision is pure: paused / no team / no ring / early /
//     early healthy after the hold / max wait / hold;
//   - org-flags ringInputs: by default the writer device is the early ring
//     ("the main Mac gets updates first"); earlyHealthy needs an early device on
//     the new version with zero verify failures and zero shrink blocks;
//   - main.js asks it at the install decision (both install routes and the
//     before-quit install), and it is a no-op with nothing attached.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { ringDecision, DEFAULT_RING_HOLD_HOURS, MAX_RING_WAIT_HOURS, RING_HOLD_CODE, RING_PAUSED_CODE } = require('../electron/updater-logic');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createOrgFlags } = require('../electron/v2/sync/org-flags');
const wiring = require('../electron/v2/sync/safety-wiring');

const H = 3600 * 1000;
const T0 = Date.parse('2026-10-27T00:00:00.000Z');
const ME = '00000000-0000-4000-8000-000000000001';
const WRITER = '00000000-0000-4000-8000-000000000002';

test('ringDecision: every branch', () => {
  const base = { ring: { early_device_ids: [WRITER] }, releasedAt: new Date(T0).toISOString(), now: T0 + H, deviceId: ME };
  assert.deepEqual(ringDecision({ ...base, autoUpdatePaused: true }).reason, 'paused');
  assert.equal(ringDecision({ ...base, autoUpdatePaused: true }).install, false);
  assert.equal(ringDecision({ ...base, earlyHealthy: true, autoUpdatePaused: true }).install, false, 'paused wins over everything');
  assert.deepEqual(ringDecision({ ...base, deviceId: null }), { install: true, reason: 'no_team', waitUntil: null, message: null });
  assert.equal(ringDecision({ ...base, ring: null }).reason, 'no_ring');
  assert.equal(ringDecision({ ...base, ring: { early_device_ids: [] } }).reason, 'no_ring');
  assert.equal(ringDecision({ ...base, deviceId: WRITER }).reason, 'early');
  // Not early, early not healthy yet: hold until the max wait.
  const held = ringDecision(base);
  assert.equal(held.install, false);
  assert.equal(held.reason, 'ring_hold');
  assert.equal(held.waitUntil, new Date(T0 + MAX_RING_WAIT_HOURS * H).toISOString());
  assert.ok(held.message);
  // Early healthy but inside the hold (default 24 h).
  const soon = ringDecision({ ...base, earlyHealthy: true });
  assert.equal(soon.install, false);
  assert.equal(soon.waitUntil, new Date(T0 + DEFAULT_RING_HOLD_HOURS * H).toISOString());
  assert.equal(ringDecision({ ...base, earlyHealthy: true, now: T0 + DEFAULT_RING_HOLD_HOURS * H }).reason, 'early_healthy');
  assert.equal(ringDecision({ ...base, earlyHealthy: true, ring: { early_device_ids: [WRITER], hold_hours: 0 } }).reason, 'early_healthy');
  assert.equal(ringDecision({ ...base, earlyHealthy: true, holdHours: 2, now: T0 + 2 * H }).reason, 'early_healthy');
  assert.equal(ringDecision({ ...base, earlyHealthy: true, releasedAt: null }).reason, 'early_healthy', 'no release date: a healthy early ring is enough');
  assert.equal(ringDecision({ ...base, releasedAt: null }).install, false);
  assert.equal(ringDecision({ ...base, now: T0 + MAX_RING_WAIT_HOURS * H }).reason, 'max_wait', 'never stranded on an old version');
  assert.equal(typeof RING_HOLD_CODE, 'string');
  assert.equal(typeof RING_PAUSED_CODE, 'string');
});

test('ringInputs: the writer device is the early ring by default; healthy means the new version, no verify failures, no shrink blocks', async () => {
  const orgId = crypto.randomUUID();
  const wInstall = crypto.randomUUID();
  const meInstall = crypto.randomUUID();
  const relay = createFakeEditionRelay({ orgId, devices: { [wInstall]: { id: WRITER, publicKey: 'w', writer: true }, [meInstall]: { id: ME, publicKey: 'm', writer: false } } });
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-'));
  // The writer reports 1.9.0, healthy.
  await relay.rpc('device_health_report', { p_org_id: orgId, p_install_id: wInstall, p_report: { app_version: '1.9.0', role: 'writer', verify_failures: 0, shrink_blocks: 0 } });
  const f = createOrgFlags({ relay, getIdentity: async () => ({ signedIn: true, orgId, installId: meInstall }), userDataDir: ud, appVersion: '1.8.5', getDeviceId: () => ME, timers: { setInterval: () => ({ unref() {} }), clearInterval() {} } });
  await f.refresh();
  let inp = f.ringInputs({ version: '1.9.0' });
  assert.deepEqual(inp.ring.early_device_ids, [WRITER]);
  assert.equal(inp.defaultRing, true);
  assert.equal(inp.earlyHealthy, true);
  assert.equal(inp.deviceId, ME);
  assert.equal(f.ringInputs({ version: '1.9.1' }).earlyHealthy, false, 'the early device is not on that version');
  assert.equal(ringDecision({ ...inp, releasedAt: new Date(T0).toISOString(), now: T0 + 30 * H }).reason, 'early_healthy');
  assert.equal(ringDecision({ ...inp, releasedAt: new Date(T0).toISOString(), now: T0 + 1 * H }).install, false, 'this Mac waits its turn');
  // A verify failure on the early device: not healthy.
  relay.clock += 11 * 60 * 1000;
  await relay.rpc('device_health_report', { p_org_id: orgId, p_install_id: wInstall, p_report: { verify_failures: 1 } });
  await f.refresh();
  assert.equal(f.ringInputs({ version: '1.9.0' }).earlyHealthy, false);
  // The writer device itself installs first.
  const w = createOrgFlags({ relay, getIdentity: async () => ({ signedIn: true, orgId, installId: wInstall }), userDataDir: ud, getDeviceId: () => WRITER, isEvidenceWriter: () => true, timers: { setInterval: () => ({ unref() {} }), clearInterval() {} } });
  await w.refresh();
  assert.equal(ringDecision({ ...w.ringInputs({ version: '1.9.0' }), now: T0 }).reason, 'early');
  // The org flag ring replaces the default, and auto_update_paused holds everyone.
  relay.safety.flags.flags = { ring: { early_device_ids: [ME], hold_hours: 6 }, auto_update_paused: true };
  await f.refresh();
  inp = f.ringInputs({ version: '1.9.0' });
  assert.deepEqual(inp.ring.early_device_ids, [ME]);
  assert.equal(inp.holdHours, 6);
  assert.equal(ringDecision({ ...inp, now: T0 }).reason, 'paused');
  fs.rmSync(ud, { recursive: true, force: true });
});

test('with nothing attached the ring is a no-op (no inputs)', () => {
  assert.equal(wiring.ringInputs({ version: '1.9.0' }), null);
});

test('main.js asks the ring at the install decision: both routes and the before-quit install', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const install = src.slice(src.indexOf('function installUpdateNow()'), src.indexOf('// ── UPDATER REGION END'));
  assert.ok(install.length > 100);
  const squirrel = install.indexOf("=== 'squirrel'");
  const firstRing = install.indexOf('_ringRefusal()');
  assert.ok(firstRing > squirrel && firstRing < install.indexOf('_pendingQuitInstall'), 'squirrel route asks the ring before scheduling');
  const manual = install.indexOf('manualInstallUpdate()');
  const ringBeforeManual = install.lastIndexOf('_ringRefusal()', manual);
  assert.ok(ringBeforeManual > firstRing && ringBeforeManual < manual, 'manual route asks the ring before the swap');
  const quit = src.slice(src.indexOf('const ringHoldsQuit'), src.indexOf('const quitInstall = updaterEntryPoints.installOnQuit'));
  assert.ok(/_ringRefusal\(\)/.test(quit));
  assert.ok(/updateDownloaded: updateDownloaded && !ringHoldsQuit/.test(src));
  assert.ok(/updaterLogic\.ringDecision\(/.test(src));
  assert.ok(/releasedAt: updaterLogic\.ringClockStart\(info\.releaseDate/.test(src), 'the release date (or download time) is captured at download');
});
