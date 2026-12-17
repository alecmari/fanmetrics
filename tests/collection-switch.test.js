'use strict';

// 1.5.4 item 154-1 — the collection hard-disable, pinned at every gate.
//
// The desktop app does not collect. Four choke points enforce that, and this
// file proves each one refuses when the switch is off AND still works when the
// test/dev override (SA_ENABLE_COLLECTION=1) is set — because the second half
// is what keeps the whole existing scraper suite meaningful. Without it a gate
// that refused unconditionally would look identical to a correct one here.
//
// The env var is per-process and read at CALL time (never cached at module
// load), so these tests can flip it around individual assertions. npm test sets
// it for the suite; every block below that wants the disabled behavior clears
// it and restores the prior value in a finally.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const collectionSwitch = require('../electron/collection-switch');

// Run `fn` with SA_ENABLE_COLLECTION set to `value` (null = unset), restoring
// whatever the suite runner had set afterwards no matter how fn exits.
function withEnv(value, fn) {
  const prior = Object.prototype.hasOwnProperty.call(process.env, 'SA_ENABLE_COLLECTION')
    ? process.env.SA_ENABLE_COLLECTION
    : undefined;
  if (value === null) delete process.env.SA_ENABLE_COLLECTION;
  else process.env.SA_ENABLE_COLLECTION = value;
  try {
    return fn();
  } finally {
    if (prior === undefined) delete process.env.SA_ENABLE_COLLECTION;
    else process.env.SA_ENABLE_COLLECTION = prior;
  }
}

// ── The module itself ────────────────────────────────────────────────────────

test('154-1: collection is DISABLED when SA_ENABLE_COLLECTION is unset', () => {
  withEnv(null, () => {
    assert.equal(collectionSwitch.isCollectionEnabled(), false);
  });
});

test('154-1: collection is ENABLED only for the exact string "1"', () => {
  withEnv('1', () => assert.equal(collectionSwitch.isCollectionEnabled(), true));
  // Everything else is off — no truthiness, no case-insensitivity, no "yes".
  for (const v of ['0', '', 'true', 'TRUE', 'yes', 'on', '2', ' 1']) {
    withEnv(v, () => assert.equal(
      collectionSwitch.isCollectionEnabled(), false,
      `SA_ENABLE_COLLECTION=${JSON.stringify(v)} must NOT enable collection`
    ));
  }
});

test('154-1: assertLocalCollectionEnabled throws a coded, plain-English refusal', () => {
  withEnv(null, () => {
    assert.throws(
      () => collectionSwitch.assertLocalCollectionEnabled('scrape'),
      (err) => {
        assert.equal(err.code, 'COLLECTION_DISABLED');
        assert.equal(err.code, collectionSwitch.COLLECTION_DISABLED);
        assert.equal(err.context, 'scrape');
        assert.match(err.message, /collector Mac/i);
        // Plain English for the user: no env var names, no stack-speak.
        assert.ok(!/SA_ENABLE_COLLECTION/.test(err.message));
        return true;
      }
    );
  });
});

test('154-1: assertLocalCollectionEnabled is silent when the override is set', () => {
  withEnv('1', () => {
    assert.doesNotThrow(() => collectionSwitch.assertLocalCollectionEnabled('scrape'));
  });
});

test('154-1: the switch reads env at CALL time, never cached at module load', () => {
  // A cached read would make the whole suite's SA_ENABLE_COLLECTION=1 sticky
  // and every "disabled" assertion in this file vacuous.
  withEnv(null, () => assert.equal(collectionSwitch.isCollectionEnabled(), false));
  withEnv('1', () => assert.equal(collectionSwitch.isCollectionEnabled(), true));
  withEnv(null, () => assert.equal(collectionSwitch.isCollectionEnabled(), false));
});

// ── 1.8.4 collector mode (owner ruling 2026-11-20) ───────────────────────────
// The persisted per-install setting `collectorMode` is the ONE other input. It
// is read once per launch (latched); the seam below resets the latch.

function withSetting(value, fn) {
  collectionSwitch._setSettingReaderForTests(() => value);
  try { return fn(); } finally { collectionSwitch._resetForTests(); }
}

test('1.8.4: both off (env unset, setting off) → disabled, source off', () => {
  withEnv(null, () => withSetting(false, () => {
    assert.equal(collectionSwitch.isCollectionEnabled(), false);
    assert.equal(collectionSwitch.collectionSource(), 'off');
    assert.throws(() => collectionSwitch.assertLocalCollectionEnabled('scrape'), { code: 'COLLECTION_DISABLED' });
  }));
});

test('1.8.4: setting on (env unset) → enabled, source setting', () => {
  withEnv(null, () => withSetting(true, () => {
    assert.equal(collectionSwitch.isCollectionEnabled(), true);
    assert.equal(collectionSwitch.collectionSource(), 'setting');
    assert.doesNotThrow(() => collectionSwitch.assertLocalCollectionEnabled('scrape'));
  }));
});

test('1.8.4: env on → enabled, source env, whatever the setting says', () => {
  withEnv('1', () => withSetting(false, () => {
    assert.equal(collectionSwitch.isCollectionEnabled(), true);
    assert.equal(collectionSwitch.collectionSource(), 'env');
  }));
  withEnv('1', () => withSetting(true, () => assert.equal(collectionSwitch.collectionSource(), 'env')));
});

test('1.8.4: only a strict boolean true in settings switches collector on', () => {
  for (const v of ['true', 1, 'yes', {}, null, undefined, false]) {
    assert.equal(collectionSwitch.settingWantsCollector({ collectorMode: v }), false, JSON.stringify(v));
  }
  assert.equal(collectionSwitch.settingWantsCollector({ collectorMode: true }), true);
  assert.equal(collectionSwitch.settingWantsCollector(null), false);
});

test('1.8.4: the setting is read once per launch and held (a later change waits for a restart)', () => {
  let reads = 0;
  let value = true;
  collectionSwitch._setSettingReaderForTests(() => { reads += 1; return value; });
  try {
    withEnv(null, () => {
      assert.equal(collectionSwitch.isCollectionEnabled(), true);
      value = false;
      assert.equal(collectionSwitch.isCollectionEnabled(), true, 'latched for the process');
      assert.equal(reads, 1);
      const st = collectionSwitch.collectorSwitchState({ settingNow: false });
      assert.deepEqual(st, { effective: true, source: 'setting', setting: false, pending: true });
    });
  } finally { collectionSwitch._resetForTests(); }
});

test('1.8.4: an unreadable settings store reads as OFF and is not latched', () => {
  collectionSwitch._setSettingsLoaderForTests(() => { throw new Error('no electron'); });
  try {
    withEnv(null, () => assert.equal(collectionSwitch.isCollectionEnabled(), false));
  } finally { collectionSwitch._resetForTests(); }
});

test('1.8.4: default (no seam, plain node, env unset) is OFF — an upgrade changes nothing', () => {
  collectionSwitch._resetForTests();
  withEnv(null, () => assert.equal(collectionSwitch.isCollectionEnabled(), false));
  collectionSwitch._resetForTests();
});

test('1.8.4: collectorMode is allow-listed, strictly boolean, never transferable, never in an edition', () => {
  const fs = require('fs');
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.deepEqual(validateSettingsPatch({ collectorMode: true }), { collectorMode: true });
  assert.throws(() => validateSettingsPatch({ collectorMode: 'true' }), /collectorMode must be a boolean/);
  const wt = fs.readFileSync(path.join(ROOT, 'electron/workspace-transfer.js'), 'utf8');
  const at = wt.indexOf('const TRANSFERABLE_SETTINGS_KEYS');
  const list = wt.slice(at, wt.indexOf(']);', at));
  assert.ok(!/'collectorMode'/.test(list), 'collectorMode must stay machine-local');
  const build = require('../electron/v2/sync/edition-build');
  assert.ok(!build.EDITION_SETTINGS_KEYS.includes('collectorMode'));
});

test('1.8.4: the header records the 2026-11-20 ruling and the untouched guard files', () => {
  const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'collection-switch.js'), 'utf8');
  const header = src.slice(0, src.indexOf("const COLLECTION_DISABLED ="));
  assert.match(header, /2026-11-20/);
  assert.match(header, /tos-guard\.js/);
  assert.match(header, /contract\.js/);
  assert.match(header, /writer/);
});

// ── The error taxonomy ───────────────────────────────────────────────────────

test('154-1: COLLECTION_DISABLED is a known code with an honest plainCause', () => {
  const { classifyError, resolveError, KNOWN_CODES } = require('../electron/shared/error-codes');
  assert.ok(KNOWN_CODES.has('COLLECTION_DISABLED'));
  // The thrown message carries no code token, so classification is by pattern.
  assert.equal(
    classifyError(collectionSwitch.COLLECTION_DISABLED_MESSAGE, { platformKey: 'instagram' }),
    'COLLECTION_DISABLED',
    'the refusal must never be classified as a re-login or a browser failure'
  );
  const resolved = resolveError('COLLECTION_DISABLED', { platformLabel: 'Instagram' });
  assert.equal(resolved.code, 'COLLECTION_DISABLED');
  assert.equal(resolved.transient, false);
  assert.match(resolved.plainCause, /collector Mac/i);
});

// ── GATE 2 · the runner funnel (electron/scraper-runner.js) ──────────────────
//
// Static pin rather than a boot: the runner's own suite already proves the
// funnel is reached from every entry point. What must be pinned HERE is that
// the collection assertion sits at that funnel, before the ToS guard and
// therefore before any run row, browser navigation, or network request.

test('154-1 GATE runner: assertLocalCollectionEnabled sits at the runner funnel', () => {
  const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'scraper-runner.js'), 'utf8');
  const GATE = "collectionSwitch.assertLocalCollectionEnabled('scrape')";
  const TOS = "tosGuard.assertCollectionAllowed(basePlatform, 'scrape')";
  // Search from the funnel: the sweep preflight (1.9 Plan E, Task 1) repeats
  // the same checks earlier in the file, before the lease is asked for.
  const funnel = src.indexOf('async function _runScraperInternal');
  assert.ok(funnel > 0, '_runScraperInternal must exist');
  const mine = src.indexOf(GATE, funnel);
  const tos = src.indexOf(TOS, funnel);
  assert.ok(mine > 0, 'the runner funnel must assert the collection switch');
  assert.ok(tos > 0, 'the ToS guard assertion must still be there — 154-1 adds, never replaces');
  assert.ok(mine < tos, 'the collection gate must come first, at the same pre-run-row boundary');

  // Both live inside _runScraperInternal — the ONE funnel every scrape entry
  // point passes through. A gate placed in runScraper alone would miss
  // runAllScrapers / runScheduledScrapes / the comments chase.
  const nextFn = src.indexOf('\nfunction ', funnel + 1);
  const nextAsyncFn = src.indexOf('\nasync function ', funnel + 1);
  const end = Math.min(...[nextFn, nextAsyncFn].filter((i) => i > 0), src.length);
  assert.ok(funnel < mine && tos < end, 'the gate must be inside _runScraperInternal');

  // B11 (1.9 Plan E, Task 1): the sweep preflight checks the switch too, before
  // the funnel, so a collection-off Mac never asks for a lease.
  const preflight = src.indexOf('function _sweepPreflight');
  const preGate = src.indexOf(GATE, preflight);
  assert.ok(preflight > 0 && preGate > preflight && preGate < funnel,
    'the sweep preflight must assert the collection switch before the funnel');
});

// ── GATE 1 · the scheduler tick (electron/main.js) ───────────────────────────

test('154-1 GATE scheduler: the tick checks the switch and logs once, not per tick', () => {
  const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const fn = src.slice(src.indexOf('function runSchedulerCheck()'));
  const body = fn.slice(0, fn.indexOf('\n  const now = new Date()'));
  assert.match(body, /collectionSwitch\.isCollectionEnabled\(\)/);
  assert.match(body, /_collectionDisabledLogged/,
    'the info log must be once-per-boot — a per-minute line would flood every log file');

  // CAUTION pin (tests/updater-disabled-mode.test.js scans the updater region
  // statically): none of this may land inside it.
  const regionStart = src.indexOf('// ── UPDATER REGION START ');
  const regionEnd = src.indexOf('// ── UPDATER REGION END ');
  const gateAt = src.indexOf('collectionSwitch.isCollectionEnabled()');
  assert.ok(regionStart > 0 && regionEnd > regionStart);
  assert.ok(gateAt > regionEnd || gateAt < regionStart,
    '154-1 code must stay outside the UPDATER REGION the updater test scans');
});

// ── Corrected capture seam + GATE 4 · IPC paths outside scraper-runner ───────
//
// capture:open opens a BaseWindow; v2:postDetail:refresh calls
// src/scrapers/post-refresh directly. The corrected scope preserves manual
// capture without an automation gate, while post refresh retains its gate.

// The two IPC bypass paths are driven end-to-end against the real registered
// handlers in tests/collection-switch-ipc.test.js; the pins below are the
// placement checks that a behavioural test cannot make.

test('154-1 corrected: capture:open does not use the automated collection switch', () => {
  const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const at = src.indexOf('ipcMain.handle(CHANNELS.CAPTURE.OPEN');
  assert.ok(at > 0);
  const handler = src.slice(at, src.indexOf('ipcMain.handle(CHANNELS.CAPTURE.CLOSE'));
  const open = handler.indexOf('openCapture(');
  assert.ok(open > 0, 'capture:open must still delegate to the capture host');
  assert.equal(handler.includes('assertLocalCollectionEnabled'), false,
    'owner-driven capture must not share the automated-scraping switch');
});

test('154-1 GATE v2:postDetail:refresh — refuses before the DB read', () => {
  const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const at = src.indexOf('ipcMain.handle(CHANNELS.V2.POST_DETAIL_REFRESH');
  assert.ok(at > 0);
  const handler = src.slice(at, at + 4000);
  const gate = handler.indexOf('collectionSwitch.isCollectionEnabled()');
  const db = handler.indexOf('getDbSafe()');
  const refresh = handler.indexOf('refreshPost(');
  assert.ok(gate > 0, 'the post-refresh path bypasses scraper-runner and needs its own gate');
  assert.ok(gate < db, 'refuse before touching the database');
  assert.ok(refresh === -1 || gate < refresh, 'refuse before any browser session');
  assert.match(handler.slice(gate, gate + 400), /COLLECTION_DISABLED/);
});

// ── The boot payload the renderer reads ──────────────────────────────────────

test('154-1 corrected: app:build-identity separates automated scraping from manual capture', () => {
  const fs = require('fs');
  const handlers = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const at = handlers.indexOf('ipcMain.handle(CHANNELS.APP.BUILD_IDENTITY');
  const body = handlers.slice(at, handlers.indexOf('ipcMain.handle(CHANNELS.APP.CHANGELOG'));
  assert.match(body, /automatedScrapingEnabled:\s*collectionSwitch\.isCollectionEnabled\(\)/);
  assert.match(body, /manualCaptureWindowAvailable:\s*true/);

  const contract = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-contract.js'), 'utf8');
  const line = contract.split('\n').find((l) => l.includes("BUILD_IDENTITY:"));
  assert.match(line, /automatedScrapingEnabled/);
  assert.match(line, /manualCaptureWindowAvailable/,
    'the contract comment is the channel’s documentation — both distinct capabilities must be declared there');
});
