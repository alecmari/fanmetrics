'use strict';

// PLAN-SYNC-1.7 wiring: the host owns WHETHER the edition service exists.
// With settings.editionSync absent/false nothing is constructed or started.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createEditionSyncHost } = require('../electron/v2/sync/edition-sync-host');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeHarness(over = {}) {
  const h = {
    settings: { editionSync: true },
    cfg: { ok: true },
    session: true,
    built: 0,
    started: 0,
    stopped: 0,
    notified: 0,
    changed: 0,
    dataChanged: 0,
    hooks: null,
  };
  Object.assign(h, over);
  h.host = createEditionSyncHost({
    loadSettings: () => h.settings,
    describeRelayConfig: () => h.cfg,
    hasSession: () => h.session,
    buildService: (hooks) => {
      h.built += 1;
      h.hooks = hooks;
      return {
        start: async () => { h.started += 1; },
        stop: () => { h.stopped += 1; },
        notifyDataChanged: () => { h.notified += 1; },
        status: () => ({ role: 'reader', publisher: {}, receiver: {}, heartbeat: {} }),
        publishNow: async () => ({ status: 'published' }),
        checkNow: async () => ({ status: 'ok' }),
        role: async () => 'reader',
      };
    },
    broadcast: () => { h.changed += 1; },
    broadcastDataChanged: () => { h.dataChanged += 1; },
  });
  return h;
}

test('flag absent or false: the service is never constructed, started or notified', async () => {
  for (const settings of [{}, { editionSync: false }, { editionSync: 'true' }, null]) {
    const h = makeHarness({ settings });
    assert.equal(await h.host.reconcile(), false);
    h.host.notifyDataChanged();
    assert.equal(h.built, 0);
    assert.equal(h.started, 0);
    assert.equal(h.notified, 0);
    assert.deepEqual(h.host.status(), { role: 'off', publisher: null, receiver: null, heartbeat: null });
    assert.deepEqual(await h.host.publishNow(), { status: 'skipped', reason: 'edition_sync_off' });
    assert.deepEqual(await h.host.checkNow(), { status: 'skipped', reason: 'edition_sync_off' });
  }
});

test('flag on but relay config bad or no cloud session: still nothing built', async () => {
  const bad = makeHarness({ cfg: { ok: false } });
  await bad.host.reconcile();
  assert.equal(bad.built, 0);
  const signedOut = makeHarness({ session: false });
  await signedOut.host.reconcile();
  assert.equal(signedOut.built, 0);
});

test('starts when all three hold, stops when the flag, config or session goes away', async () => {
  const h = makeHarness();
  assert.equal(await h.host.reconcile(), true);
  assert.equal(h.built, 1);
  assert.equal(h.started, 1);
  await h.host.reconcile(); // idempotent
  assert.equal(h.built, 1);
  h.host.notifyDataChanged();
  assert.equal(h.notified, 1);

  h.settings = { editionSync: false };
  assert.equal(await h.host.reconcile(), false);
  assert.equal(h.stopped, 1);
  h.host.notifyDataChanged();
  assert.equal(h.notified, 1, 'no notify once stopped');

  h.settings = { editionSync: true };
  await h.host.reconcile();
  assert.equal(h.built, 2);
  h.session = false; // sign-out
  await h.host.reconcile();
  assert.equal(h.stopped, 2);
  h.session = true;
  await h.host.reconcile();
  h.cfg = { ok: false };
  await h.host.reconcile();
  assert.equal(h.stopped, 3);
});

test('a start failure leaves no half-running service', async () => {
  const h = makeHarness();
  const host = createEditionSyncHost({
    loadSettings: () => h.settings,
    describeRelayConfig: () => h.cfg,
    hasSession: () => true,
    buildService: () => ({ start: async () => { throw new Error('boom'); }, stop: () => { h.stopped += 1; } }),
  });
  assert.equal(await host.reconcile(), false);
  assert.equal(host.isRunning(), false);
  assert.equal(h.stopped, 1);
});

test('stop() (before-quit) stops a running service and is a no-op when off', async () => {
  const off = makeHarness({ settings: {} });
  off.host.stop();
  assert.equal(off.stopped, 0);
  const on = makeHarness();
  await on.host.reconcile();
  on.host.stop();
  assert.equal(on.stopped, 1);
  assert.equal(on.host.isRunning(), false);
});

test('an apply broadcasts BOTH the data reload push and sync:edition-changed', async () => {
  const h = makeHarness();
  await h.host.reconcile();
  const before = h.changed;
  h.hooks.onApplied();
  assert.equal(h.dataChanged, 1);
  assert.equal(h.changed, before + 1);
});

test('syncNow routes by role and returns null when off', async () => {
  const off = makeHarness({ settings: {} });
  assert.equal(await off.host.syncNow(), null);
  const on = makeHarness();
  await on.host.reconcile();
  assert.equal((await on.host.syncNow()).status, 'ok'); // reader -> checkNow
});

test('wiring pins: main.js reconciles after the DB and stops in before-quit; hooks notify', () => {
  const main = read('electron/main.js');
  assert.match(main, /bootstrapDb\(\);[\s\S]{0,400}void reconcileEditionSync\(\);/);
  const quit = main.slice(main.indexOf("app.on('before-quit'"));
  assert.match(quit.slice(0, 1500), /stopEditionSync\(\)/);

  const h = read('electron/ipc-handlers.js');
  // sweep completion seam, capture import, pitch edits
  assert.match(h, /function _triggerSyncAfterScrapeCompletion\(\) \{[\s\S]{0,300}_notifyEditionDataChanged\(\);/);
  assert.match(h, /importCurrentRun\(runId\);[\s\S]{0,200}_notifyEditionDataChanged\(\)/);
  assert.match(h, /updatePitchStatus\([\s\S]{0,400}_notifyEditionDataChanged\(\)/);
  assert.match(h, /addPitchSubmission\([\s\S]{0,900}_notifyEditionDataChanged\(\)/);
  // settings change and sign-in/out reconcile
  assert.match(h, /teamController\.onEvent\(\(evt\) => \{ if \(evt && evt\.type === 'status'\) void reconcileEditionSync\(\); \}\)/);
  assert.match(h, /'editionSync'\)\) void reconcileEditionSync\(\)/);
  // manual Sync now routes to the edition press only while the service runs
  assert.match(h, /_editionHost && _editionHost\.isRunning\(\)[\s\S]{0,200}_editionHost\.syncNow\(\)/);
});

test('service status carries writerLabel and deviceLabels from the roster', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-wire-'));
  const relay = {
    // The role comes from the server's device_touch answer (D1), not getIdentity.
    rpc: async (name) => (name === 'device_touch' ? { evidence_writer: false, device_id: 'dev-self' } : []),
    storage: { upload: async () => {}, download: async () => Buffer.alloc(0), list: async () => [], remove: async () => [] },
  };
  const svc = createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: 'o', installId: 'i' }),
    getDb: () => null,
    userDataDir: dir,
    sourceDbPath: path.join(dir, 'x.sqlite'),
    listDevices: async () => [{ deviceRowId: 'dev-1', deviceLabel: 'Alec' }, { deviceRowId: 'dev-2', deviceLabel: '  ' }],
    recordBuilt: () => {},
  });
  try {
    assert.equal(svc.status().writerLabel, null);
    assert.deepEqual(svc.status().deviceLabels, {});
    await svc.start();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(svc.status().deviceLabels, { 'dev-1': 'Alec' });
    assert.equal(svc.status().writerLabel, null, 'no applied edition yet, so no writer to name');
  } finally {
    svc.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('onPublished: the host hands the service a hook that broadcasts sync:edition-changed', async () => {
  const h = makeHarness();
  await h.host.reconcile();
  const before = h.changed;
  assert.equal(typeof h.hooks.onPublished, 'function');
  h.hooks.onPublished({ status: 'ok' });
  assert.equal(h.changed, before + 1);
  assert.match(read('electron/ipc-handlers.js'), /onPublished: hooks && hooks\.onPublished/);
  // fix16 sync-role: the service wraps the hook (a not_writer answer re-asks the
  // role first) and still calls the host's hook with every background result.
  assert.match(read('electron/v2/sync/edition-sync-service.js'), /onPublished: \(r\) => \{[^}]*deps\.onPublished\(r\)/);
});

test('old observation push is opt-in: manual Sync now and the after-scrape cadence answer sync-off', () => {
  const h = read('electron/ipc-handlers.js');
  assert.match(h, /if \(_inappSyncEnabled\(\) && !_observationDrainOn\(\)\) return _syncOffEnvelope\(\);\s*return _syncRunGate\.run\(\);/);
  assert.match(h, /settings\.observationDrain !== true\) return;/);
  assert.match(h, /code: 'E_SYNC_OFF'/);
});

test('editionSync / observationDrain are machine-local: never in a workspace export', () => {
  const wt = require('../electron/workspace-transfer');
  for (const k of ['editionSync', 'observationDrain']) assert.ok(!wt.TRANSFERABLE_SETTINGS_KEYS.includes(k), k);
  const out = wt._sanitizeSettings({ theme: 'dusk', editionSync: true, observationDrain: true });
  assert.equal(out.theme, 'dusk');
  assert.ok(!('editionSync' in out) && !('observationDrain' in out));
});

test('welcome: Use this organization also turns editionSync on; Settings > Sync has the switch', async () => {
  const idx = read('renderer/social/screens/welcome/index.js');
  assert.match(idx, /apiEstablish\(\{ orgId: row\.orgId \}\);[\s\S]{0,400}await enableEditionSyncOnJoin\(\);/);
  assert.match(idx, /apiSetInappSyncEnabled\(true\)/, 'the old in-app switch is kept');
  const { pathToFileURL } = require('node:url');
  const url = (r) => pathToFileURL(path.join(ROOT, r)).href;
  const calls = [];
  globalThis.window = { api: { settings: { patch: async (p) => { calls.push(p); return { success: true }; }, load: async () => ({ editionSync: true }) } } };
  try {
    const w = await import(url('renderer/social/adapters/welcome-adapter.js'));
    assert.equal(await w.enableEditionSyncOnJoin(), true);
    assert.deepEqual(calls, [{ editionSync: true }]);
    const e = await import(url('renderer/social/adapters/edition-sync-adapter.js'));
    assert.equal(await e.loadEditionSyncEnabled(), true);
    assert.equal(e.editionSwitchLine({ role: 'writer' }), 'Sends after each sweep');
    assert.equal(e.editionSwitchLine({ role: 'reader', writerLabel: 'Alec' }), 'Receives from Alec');
    assert.equal(e.editionSwitchLine({ role: 'off' }), '');
    const s = await import(url('renderer/social/screens/settings/sections/sync.js'));
    const on = s.editionSwitchRow({ editionSyncEnabled: true, editionStatus: { role: 'reader', writerLabel: 'Alec' } });
    assert.match(on, /data-action="sn-edition-switch"/);
    assert.match(on, /data-on="false"/);
    assert.match(on, /Receives from Alec/);
    const off = s.editionSwitchRow({ editionSyncEnabled: false });
    assert.match(off, /data-on="true"/);
    assert.match(off, /aria-checked="false"/);
  } finally { delete globalThis.window; }
});
