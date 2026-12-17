'use strict';

// ONB-12 — pins for the two build pieces electron/main.js's Stage 2A block
// adds on top of the existing bootstrap-import.js:
//
//   (1) getBootstrapStatus() / bootstrapEvents — bootstrap-import.js's own
//       in-memory status tracker and event bus, exercised directly here
//       against a REAL sqlite db + accounts.json fixture (same harness as
//       tests/v2-import-bootstrap.test.js).
//   (2) main.js's broadcast wiring — a STATIC source pin (same style as
//       tests/runner-scheduler-call-site.test.js and friends) confirming the
//       Stage 2A block subscribes to bootstrapEvents and forwards to every
//       window via the SAME BrowserWindow.getAllWindows()-loop idiom the
//       storageEvents -> 'storage:health' bridge already uses a few lines
//       above it — not a new broadcast mechanism.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'import-bootstrap-status-broadcast-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const bootstrapImport = require('../electron/v2/import/bootstrap-import');
const importState = require('../electron/v2/import/import-state');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function _seedAccountsJson(accounts) {
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts }));
}

function _resetState() {
  const statePath = path.join(TEST_BASE, 'sqlite-import-state.json');
  if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
}

// ===========================================================================
// (1) status + event bus — real module, real db
// ===========================================================================

test('getBootstrapStatus(): idle before any run', () => {
  freshDb();
  _resetState();
  _seedAccountsJson([]); // no accounts.json content that would trigger a run
  bootstrapImport.init(TEST_BASE);
  const status = bootstrapImport.getBootstrapStatus();
  assert.equal(status.running, false);
  assert.equal(status.finishedAt, null);
});

test('bootstrapEvents: emits exactly one start then one finish per run, running toggles true then false', async () => {
  freshDb();
  _resetState();
  _seedAccountsJson([
    { id: 'bcast-a1', name: 'Broadcast Artist', platforms: { instagram: { enabled: true, username: 'bcast_ig' } } },
  ]);
  bootstrapImport.init(TEST_BASE);

  const events = [];
  const onStart = (payload) => events.push({ type: 'start', payload });
  const onFinish = (payload) => events.push({ type: 'finish', payload });
  bootstrapImport.bootstrapEvents.on('start', onStart);
  bootstrapImport.bootstrapEvents.on('finish', onFinish);

  try {
    // Read status from WITHIN the 'start' handler — this is the only point
    // running:true is observable synchronously, since the whole import runs
    // to completion inside the same awaited call in this single-threaded
    // test harness.
    let runningDuringStart = null;
    bootstrapImport.bootstrapEvents.once('start', () => {
      runningDuringStart = bootstrapImport.getBootstrapStatus().running;
    });

    await bootstrapImport.runBootstrapImport();

    assert.equal(runningDuringStart, true, 'status must read running:true once the start event has fired');
    assert.equal(events.length, 2, 'exactly one start + one finish for a single run');
    assert.equal(events[0].type, 'start');
    assert.equal(events[1].type, 'finish');

    assert.equal(events[0].payload.reason, 'start');
    assert.equal(events[0].payload.running, true);
    assert.ok(events[0].payload.startedAt, 'start payload carries a startedAt timestamp');
    assert.equal(events[0].payload.finishedAt, null);

    assert.equal(events[1].payload.reason, 'finish');
    assert.equal(events[1].payload.running, false);
    assert.ok(events[1].payload.finishedAt, 'finish payload carries a finishedAt timestamp');

    const finalStatus = bootstrapImport.getBootstrapStatus();
    assert.equal(finalStatus.running, false, 'status must settle back to not-running after finish');
    assert.ok(finalStatus.finishedAt, 'finishedAt is set on the status object too, not only the event payload');
  } finally {
    bootstrapImport.bootstrapEvents.off('start', onStart);
    bootstrapImport.bootstrapEvents.off('finish', onFinish);
  }
});

test('bootstrapEvents: a per-account import failure still reaches finish (running never sticks true)', async () => {
  freshDb();
  _resetState();
  _seedAccountsJson([
    { id: 'bcast-fail', name: 'Failing Artist', platforms: { instagram: { enabled: true, username: 'x' } } },
  ]);
  bootstrapImport.init(TEST_BASE);
  // Corrupt the account's post-index so importPostIndexForAccount throws —
  // ONB-9's per-account try/catch in bootstrap-import.js already swallows
  // this into markAccountFailed(); this test only cares that the status/event
  // bus still reaches 'finish' regardless.
  const dir = path.join(TEST_BASE, 'analytics-data', 'bcast-fail');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'post-index.json'), '{not valid json');

  const events = [];
  const onFinish = (payload) => events.push(payload);
  bootstrapImport.bootstrapEvents.on('finish', onFinish);
  try {
    await bootstrapImport.runBootstrapImport();
    assert.equal(events.length, 1, 'finish must fire exactly once even when an account import fails internally');
    assert.equal(bootstrapImport.getBootstrapStatus().running, false);
  } finally {
    bootstrapImport.bootstrapEvents.off('finish', onFinish);
  }
});

test('runBootstrapImport(): nothing pending — no work, status stays not-running, no crash', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);
  _seedAccountsJson([
    { id: 'bcast-done', name: 'Already Done', platforms: { instagram: { enabled: true, username: 'y' } } },
  ]);
  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport(); // first run completes it
  assert.equal(bootstrapImport.getBootstrapStatus().running, false);

  const events = [];
  const onStart = (payload) => events.push(payload);
  bootstrapImport.bootstrapEvents.on('start', onStart);
  try {
    await bootstrapImport.runBootstrapImport(); // second run: everything already complete
    assert.equal(events.length, 0, 'a run with nothing pending must not emit a start event');
  } finally {
    bootstrapImport.bootstrapEvents.off('start', onStart);
  }
});

// ===========================================================================
// (2) main.js's broadcast wiring — static source pin
// ===========================================================================

test('main.js: Stage 2A subscribes to bootstrapImport.bootstrapEvents for both start and finish', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /bootstrapImport\.bootstrapEvents\.on\('start'/,
    'main.js must subscribe to the start event');
  assert.match(src, /bootstrapImport\.bootstrapEvents\.on\('finish'/,
    'main.js must subscribe to the finish event');
});

test('main.js: the backfill broadcast mirrors the storage:health BrowserWindow-loop idiom exactly', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

  // The storage:health bridge this is meant to mirror.
  assert.match(src, /storageEvents\.on\('health',/, 'precondition: the storage:health bridge this unit mirrors must still exist');
  assert.match(src, /BrowserWindow\.getAllWindows\(\)\.forEach\(w => \{[\s\S]{0,600}?w\.webContents\.send\('storage:health'/,
    'precondition: storage:health uses the getAllWindows().forEach broadcast idiom');

  // The new bridge, same shape: getAllWindows().forEach + webContents.send +
  // a try/catch around the send so one destroyed window can't stop delivery
  // to the rest.
  assert.match(src, /BrowserWindow\.getAllWindows\(\)\.forEach\(w => \{[\s\S]{0,600}?w\.webContents\.send\('import:bootstrap:update'/,
    'the backfill broadcast must use the same getAllWindows().forEach(...).send(...) idiom as storage:health');
  assert.match(src, /w\.webContents\.send\('import:bootstrap:update', payload\);\s*\}\s*\n\s*catch \(err\)/,
    'each send is individually try/caught, same as storage:health, so one dead window does not drop delivery to the rest');
});

test('main.js: the backfill broadcast fires the exact literal the contract declares', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.equal(CHANNELS.IMPORT.BOOTSTRAP_UPDATE, 'import:bootstrap:update');
  const count = (src.match(/'import:bootstrap:update'/g) || []).length;
  assert.ok(count >= 2, 'expected the literal at least twice (start send + finish send)');
});

// ===========================================================================
// WARN-3 · a throwing lifecycle subscriber must not strand running:true
// ===========================================================================

test('WARN-3: a throwing "start" subscriber neither aborts the run nor strands running:true', async () => {
  freshDb();
  _resetState();
  _seedAccountsJson([
    { id: 'warn3-a1', name: 'Warn3 Artist', platforms: { instagram: { enabled: true, username: 'warn3_ig' } } },
  ]);
  bootstrapImport.init(TEST_BASE);

  // `emit` runs subscribers SYNCHRONOUSLY. Before the fix, `_status.running =
  // true` and this emit sat OUTSIDE the try/finally, so this throw escaped
  // runBootstrapImport before the try was entered — leaving running:true set
  // for the rest of the process lifetime and refusing every later import as
  // "already running".
  const boom = () => { throw new Error('subscriber blew up'); };
  bootstrapImport.bootstrapEvents.on('start', boom);

  let finishSeen = 0;
  const onFinish = () => { finishSeen++; };
  bootstrapImport.bootstrapEvents.on('finish', onFinish);

  try {
    await assert.doesNotReject(
      () => bootstrapImport.runBootstrapImport(),
      'a listener\'s bug must not fail the import',
    );
    assert.equal(
      bootstrapImport.getBootstrapStatus().running, false,
      'running must be cleared — this is the stranded-state regression',
    );
    assert.equal(finishSeen, 1, 'the run still completed and announced finish');
  } finally {
    bootstrapImport.bootstrapEvents.off('start', boom);
    bootstrapImport.bootstrapEvents.off('finish', onFinish);
  }

  // The real consequence of stranding: a SECOND run must still be accepted.
  _resetState();
  _seedAccountsJson([
    { id: 'warn3-a2', name: 'Warn3 Artist Two', platforms: { instagram: { enabled: true, username: 'warn3_ig2' } } },
  ]);
  bootstrapImport.init(TEST_BASE);
  let secondStart = 0;
  const onStart2 = () => { secondStart++; };
  bootstrapImport.bootstrapEvents.on('start', onStart2);
  try {
    await bootstrapImport.runBootstrapImport();
    assert.equal(secondStart, 1, 'a later import is not refused as already-running');
    assert.equal(bootstrapImport.getBootstrapStatus().running, false);
  } finally {
    bootstrapImport.bootstrapEvents.off('start', onStart2);
  }
});

test('WARN-3: a throwing "finish" subscriber does not escape the finally block', async () => {
  freshDb();
  _resetState();
  _seedAccountsJson([
    { id: 'warn3-b1', name: 'Warn3 Finish', platforms: { instagram: { enabled: true, username: 'warn3_fin' } } },
  ]);
  bootstrapImport.init(TEST_BASE);

  // A throw from inside `finally` silently DISCARDS whatever the try was
  // already propagating, so this emit is guarded too.
  const boom = () => { throw new Error('finish subscriber blew up'); };
  bootstrapImport.bootstrapEvents.on('finish', boom);
  try {
    await assert.doesNotReject(() => bootstrapImport.runBootstrapImport());
    assert.equal(bootstrapImport.getBootstrapStatus().running, false);
  } finally {
    bootstrapImport.bootstrapEvents.off('finish', boom);
  }
});
