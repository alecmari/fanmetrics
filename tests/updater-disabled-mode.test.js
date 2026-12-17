'use strict';

// Stage 1.1 — the updates-disabled switch.
//
// Internal users run from a source checkout, which executes the real updater
// path against the live GitHub feed. That is not acceptable on a machine which
// is not meant to receive releases, so there is one explicit switch that turns
// the mechanism off.
//
// WHY THIS FILE LOOKS THE WAY IT DOES. Its predecessor asserted the same
// properties entirely by grepping electron/main.js for guard TEXT. Deleting the
// early return from all four gates while leaving the guard text in place kept
// it at 8/8 green — a suite that cannot fail is worse than no suite, because it
// is read as evidence. So the entry points moved into
// electron/updater-logic.js's createUpdaterEntryPoints, which a plain-node test
// can require, and the gates below are EXECUTED against a stub autoUpdater that
// throws on contact. The static scans that remain are an INVERSE scan (find
// every trigger, demand a gate) rather than a whitelist of four known names —
// a brand-new ungated trigger is what they exist to catch.
//
// ROUND 2. The first inverse scan was still a whitelist, one level down: it
// matched five hardcoded DOT-CALL names, so `autoUpdater['checkForUpdates']()`
// injected into electron/main.js left it at 37/37 green. §4 now scans the
// OBJECT instead of the names — every member access on `autoUpdater` in either
// file must be an allowlisted non-trigger (main.js) or gate-dominated
// (updater-logic.js), computed access is red outright, and aliasing the object
// into another binding is red. A method electron-updater grows next year is
// caught with no list to update.
//
// ROUND 3. That was still SYNTAX-shaped. Each scan matched the token followed
// by a particular punctuation — a dot, a bracket, an `=` — so
// `(autoUpdater)["downloadUpdate"]()` injected after `autoUpdater.autoDownload
// = true;` in electron/main.js left the suite at 45/45 green: a parenthesis is
// none of those shapes. Bracket, alias, parenthesis is an arms race no scan
// wins one regex at a time. §4 now ACCOUNTS FOR EVERY OCCURRENCE OF THE TOKEN
// instead: each `autoUpdater` in the non-comment source of either file must
// land on an explicitly enumerated allowed occurrence, and anything else is red
// with a file:line — whatever surrounds it. The object cannot be touched
// without naming it, so there is no fourth syntax to discover.
//
// Coverage map, one section per finding in
// docs/alpha/HANDOFF-FABLE5-INTERNAL-CAMPAIGN.md §1:
//   §1  parser semantics + the loud warning        (P3 — semantic inversion)
//   §2  the one typed decision                     (P2 — anti-laundering)
//   §3  EXECUTED gates, both arms                  (P1 — the suite can now fail)
//   §4  the inverse scan over both files           (P2 — whitelist replaced)
//   §5  the before-quit quitAndInstall             (P2 — the ungated trigger)
//   §6  structural anti-laundering                 (P2)
//   §7  start:internal                             (acceptance criterion)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const L = require('../electron/updater-logic');

const ROOT = path.join(__dirname, '..');
const MAIN_PATH = path.join(ROOT, 'electron', 'main.js');
const LOGIC_PATH = path.join(ROOT, 'electron', 'updater-logic.js');
const MAIN_RAW = fs.readFileSync(MAIN_PATH, 'utf8');
const LOGIC_RAW = fs.readFileSync(LOGIC_PATH, 'utf8');

// ─────────────────────────────────────────────────────────────────────────────
// §1 — Flag parsing: which values mean what, and what an unknown value does
// ─────────────────────────────────────────────────────────────────────────────

const ENV = L.DISABLE_UPDATES_ENV;
const withValue = (v) => ({ [ENV]: v });

test('§1 the values that turn updates OFF', () => {
  // "disabled" is the value a human is most likely to type into
  // SA_DISABLE_UPDATES, and the previous revision left updates ON for it while
  // "enabled" turned them OFF — a safety switch that reads as set and behaves
  // as unset. Both directions are pinned here so the inversion cannot return.
  for (const v of ['1', 'true', 'yes', 'on', 'disable', 'disabled']) {
    assert.strictEqual(L.updatesDisabled(withValue(v)), true, `${JSON.stringify(v)} must disable`);
    assert.strictEqual(L.updatesDisabled(withValue(v.toUpperCase())), true, 'case must not matter');
    assert.strictEqual(L.updatesDisabled(withValue(`  ${v}  `)), true, 'surrounding space must not matter');
  }
  assert.deepStrictEqual([...L.DISABLE_TOKENS].sort(), ['1', 'disable', 'disabled', 'on', 'true', 'yes']);
});

test('§1 the values that explicitly leave updates ON', () => {
  for (const v of ['0', 'false', 'no', 'off', 'enable', 'enabled', '', '   ']) {
    const d = L.updaterDisabledDecision(withValue(v), () => {
      assert.fail(`${JSON.stringify(v)} is a recognised value — it must not warn`);
    });
    assert.strictEqual(d.disabled, false, `${JSON.stringify(v)} must NOT disable`);
    assert.strictEqual(d.reason, 'keep-token', 'a recognised keep value is classified, not guessed at');
  }
});

test('§1 an unset or non-string value leaves updates ON without a warning', () => {
  for (const v of [undefined, null, 1, true, {}, []]) {
    const d = L.updaterDisabledDecision(withValue(v), () => assert.fail('must not warn for a non-string'));
    assert.strictEqual(d.disabled, false, 'only a recognised STRING disables');
    assert.strictEqual(d.reason, 'unset');
  }
  assert.strictEqual(L.updaterDisabledDecision({}).reason, 'unset');
  assert.strictEqual(L.updaterDisabledDecision(undefined).disabled, false);
});

test('§1 an UNRECOGNISED value warns loudly, names the accepted values, and leaves updates ON', () => {
  for (const v of ['maybe', 'ON!', '2', 'disabled ish', 'yes please', 'TRUEISH']) {
    const warnings = [];
    const d = L.updaterDisabledDecision(withValue(v), (text) => warnings.push(text));

    assert.strictEqual(d.disabled, false,
      'an unrecognised value must resolve toward NOT disabled — noticing that updates still run is recoverable');
    assert.strictEqual(d.reason, 'unrecognised-token');
    assert.strictEqual(warnings.length, 1, `${JSON.stringify(v)} must produce exactly one warning, never silence`);

    const w = warnings[0];
    assert.ok(w.includes(ENV), 'the warning names the variable');
    assert.ok(w.includes(JSON.stringify(v)), 'the warning quotes the value it did not understand');
    for (const token of L.DISABLE_TOKENS) {
      assert.ok(w.includes(token), `the warning must list the OFF value ${token}`);
    }
    for (const token of L.KEEP_TOKENS.filter(Boolean)) {
      assert.ok(w.includes(token), `the warning must list the ON value ${token}`);
    }
    assert.ok(/LEFT ON/.test(w), 'the warning states which way it resolved');
    assert.strictEqual(d.warning, w, 'the decision carries the same warning it emitted');
  }
});

test('§1 the warning goes somewhere by default — silence is not the fallback', () => {
  const priorWarn = console.warn;
  const seen = [];
  console.warn = (...args) => seen.push(args.join(' '));
  try {
    L.updaterDisabledDecision(withValue('probably'));
  } finally {
    console.warn = priorWarn;
  }
  assert.strictEqual(seen.length, 1, 'with no sink supplied the warning still reaches console.warn');
  assert.ok(seen[0].includes(ENV));
});

// ─────────────────────────────────────────────────────────────────────────────
// §2 — One typed decision
// ─────────────────────────────────────────────────────────────────────────────

test('§2 the decision is typed, frozen, and names the switch that produced it', () => {
  const d = L.updaterDisabledDecision(withValue('1'));
  assert.strictEqual(d.disabled, true);
  assert.strictEqual(d.code, 'UPDATES_DISABLED', 'one stable identifier all the way to the renderer');
  assert.strictEqual(d.code, L.UPDATES_DISABLED_CODE);
  assert.strictEqual(d.state, 'disabled');
  assert.notStrictEqual(d.state, 'error', 'nothing failed');
  assert.notStrictEqual(d.state, 'not-available', 'nothing was checked');
  assert.ok(d.message && d.message.length > 0, 'the UI needs words');
  assert.strictEqual(d.via, ENV, 'the decision names the switch that caused it');
  assert.strictEqual(d.reason, 'disable-token');
  assert.ok(Object.isFrozen(d), 'a consumer must not be able to flip the decision after the fact');
  assert.throws(() => { 'use strict'; d.disabled = false; }, 'frozen means frozen');
});

test('§2 the decision is pure in its environment — repeated calls do not drift', () => {
  const on = withValue('1');
  const off = {};
  assert.strictEqual(L.updaterDisabledDecision(on).disabled, true);
  assert.strictEqual(L.updaterDisabledDecision(off).disabled, false);
  assert.strictEqual(L.updaterDisabledDecision(on).disabled, true);
  assert.strictEqual(L.updatesDisabled(on), L.updaterDisabledDecision(on).disabled,
    'updatesDisabled is a read of the one decision, not a second source of truth');
});

test('§2 the status surface carries the same code and message as the decision', () => {
  const s = L.updatesDisabledStatus(withValue('disabled'));
  assert.strictEqual(s.disabled, true);
  assert.strictEqual(s.code, L.UPDATES_DISABLED_CODE);
  assert.strictEqual(s.message, L.UPDATES_DISABLED_MESSAGE);
  assert.strictEqual(s.via, ENV);
  const off = L.updatesDisabledStatus({});
  assert.strictEqual(off.disabled, false);
  assert.strictEqual(off.code, null, 'no code when nothing is switched off');
});

// ─────────────────────────────────────────────────────────────────────────────
// §3 — EXECUTED gates
//
// Every stub method and every timer here throws on contact. A gate that stopped
// gating does not produce a softer assertion message — it produces a thrown
// error from inside the code under test. This is the section that makes the
// mutation "delete the early return" red.
// ─────────────────────────────────────────────────────────────────────────────

const TRIGGER_NAMES = ['checkForUpdates', 'checkForUpdatesAndNotify', 'downloadUpdate', 'quitAndInstall', 'setFeedURL'];

function makeHarness() {
  const contacts = [];
  const autoUpdater = {};
  for (const name of TRIGGER_NAMES) {
    autoUpdater[name] = (...args) => {
      contacts.push({ kind: 'autoUpdater', name, args });
      return undefined;
    };
  }
  const timers = [];
  const setTimeoutFn = (fn, ms) => { timers.push({ kind: 'setTimeout', ms, fn }); return { id: 'timeout' }; };
  const setIntervalFn = (fn, ms) => { timers.push({ kind: 'setInterval', ms, fn }); return { id: 'interval' }; };
  const logs = [];
  const log = {
    info: (...a) => logs.push(['info', a.join(' ')]),
    warn: (...a) => logs.push(['warn', a.join(' ')]),
    error: (...a) => logs.push(['error', a.join(' ')]),
  };
  return { contacts, timers, logs, autoUpdater, setTimeoutFn, setIntervalFn, log };
}

function entryPointsFor(envValue) {
  const h = makeHarness();
  const env = envValue === undefined ? {} : withValue(envValue);
  h.entry = L.createUpdaterEntryPoints({
    autoUpdater: h.autoUpdater,
    env,
    log: h.log,
    setTimeoutFn: h.setTimeoutFn,
    setIntervalFn: h.setIntervalFn,
    onWarn: () => {},
  });
  return h;
}

const FEED = { provider: 'github', owner: 'o', repo: 'r', private: true, token: 'tok' };

// ── the DISABLED arm ────────────────────────────────────────────────────────

test('§3 DISABLED: the mechanism refuses before any feed, timer or check', () => {
  for (const token of L.DISABLE_TOKENS) {
    const h = entryPointsFor(token);
    const gate = h.entry.beginMechanism('update mechanism');
    assert.strictEqual(gate.skipped, true, `${token}: the mechanism must refuse`);
    assert.strictEqual(gate.ok, false);
    assert.strictEqual(gate.code, L.UPDATES_DISABLED_CODE);
    assert.strictEqual(gate.state, 'disabled');
    assert.ok(gate.message, 'the refusal carries words for the UI');
    assert.deepStrictEqual(h.contacts, [], `${token}: nothing may touch autoUpdater`);
    assert.deepStrictEqual(h.timers, [], `${token}: nothing may arm a timer`);
  }
});

test('§3 DISABLED: configureFeed never calls setFeedURL', () => {
  const h = entryPointsFor('1');
  const res = h.entry.configureFeed(FEED);
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, L.UPDATES_DISABLED_CODE);
  assert.deepStrictEqual(h.contacts, [],
    'a configured feed is already a credentialled network target — it must not be reached');
});

test('§3 DISABLED: armPolling arms no timer at all', () => {
  const h = entryPointsFor('1');
  const res = h.entry.armPolling({ label: 'auto-updater', initialMs: 5000, intervalMs: 14400000, run: () => {} });
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(res.initial, null);
  assert.strictEqual(res.repeat, null);
  assert.deepStrictEqual(h.timers, [],
    'an armed timer is a deferred network request — there is no "armed but inert"');
  assert.deepStrictEqual(h.contacts, []);
});

test('§3 DISABLED: checkNow never calls checkForUpdates, in either auto mode', async () => {
  for (const mode of ['signed-auto', 'private-auto-manual', 'unsigned-manual', null]) {
    const h = entryPointsFor('1');
    const res = await h.entry.checkNow({ mode });
    assert.deepStrictEqual(h.contacts, [], `${mode}: no check may be made`);
    assert.strictEqual(res.skipped, true, `${mode}: the result must say the check was skipped`);
    assert.strictEqual(res.checked, false, `${mode}: nothing was checked`);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, L.UPDATES_DISABLED_CODE);
    assert.strictEqual(res.state, 'disabled');
    assert.ok(res.message, 'the renderer needs the reason, not a bare resolved promise');
  }
});

test('§3 DISABLED: downloadNow never calls downloadUpdate', async () => {
  // ROUND 2. `downloadUpdate` used to appear only in a comment and in a scan's
  // name list — the one trigger with no executed control behind it, so the one
  // arm nobody could prove. It now has a gated entry point and both arms run.
  for (const token of L.DISABLE_TOKENS) {
    const h = entryPointsFor(token);
    const res = await h.entry.downloadNow();
    assert.deepStrictEqual(h.contacts, [], `${token}: no download may be started`);
    assert.strictEqual(res.skipped, true, `${token}: the result must say the download was skipped`);
    assert.strictEqual(res.downloaded, false, `${token}: nothing was downloaded`);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, L.UPDATES_DISABLED_CODE);
    assert.strictEqual(res.state, 'disabled');
    assert.ok(res.message, 'the refusal carries the reason, not a bare resolved promise');
  }
});

test('§3 DISABLED: install refuses with a typed code before choosing a route', () => {
  const h = entryPointsFor('1');
  const refusal = h.entry.refuseInstallIfDisabled();
  assert.ok(refusal, 'install must refuse — it replaces the running app bundle');
  assert.strictEqual(refusal.ok, false);
  assert.strictEqual(refusal.skipped, true);
  assert.strictEqual(refusal.code, L.UPDATES_DISABLED_CODE);
  assert.ok(refusal.error, 'the refusal carries user-facing words, not just a code');
  assert.deepStrictEqual(h.contacts, []);
});

test('§3 DISABLED: the before-quit hand-off never calls quitAndInstall, even when every other condition is met', () => {
  const h = entryPointsFor('1');
  const res = h.entry.installOnQuit({ updateDownloaded: true, mode: 'signed-auto', pendingQuitInstall: false });
  assert.strictEqual(res.installed, false);
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(res.code, L.UPDATES_DISABLED_CODE);
  assert.deepStrictEqual(h.contacts, [],
    'this is reachable on ANY quit after a download lands — it does not pass through installUpdateNow');
});

test('§3 DISABLED: a full sweep of every entry point leaves autoUpdater untouched', async () => {
  const h = entryPointsFor('disabled');
  h.entry.beginMechanism('update mechanism');
  h.entry.beginMechanism('legacy manual checker');
  h.entry.configureFeed(FEED);
  h.entry.armPolling({ label: 'auto-updater', initialMs: 5000, intervalMs: 14400000, run: () => {} });
  h.entry.armPolling({ label: 'legacy manual', initialMs: 10000, intervalMs: 14400000, run: () => {} });
  await h.entry.checkNow({ mode: 'signed-auto' });
  await h.entry.checkNow({ mode: 'private-auto-manual' });
  await h.entry.downloadNow();
  h.entry.refuseInstallIfDisabled();
  h.entry.installOnQuit({ updateDownloaded: true, mode: 'signed-auto', pendingQuitInstall: false });
  h.entry.status();

  assert.deepStrictEqual(h.contacts, [], 'zero contacts with the updater across every entry point');
  assert.deepStrictEqual(h.timers, [], 'zero timers armed across every entry point');
});

// ── the ENABLED arm — the positive control ──────────────────────────────────
//
// Without these, every assertion above would still pass against an
// implementation that simply never calls autoUpdater at all. These prove the
// stub is wired to code that really does reach the updater.

test('§3 ENABLED (control): the mechanism proceeds', () => {
  for (const value of [undefined, '0', 'false', 'enabled', 'off']) {
    const h = entryPointsFor(value);
    const gate = h.entry.beginMechanism('update mechanism');
    assert.strictEqual(gate.skipped, false, `${String(value)}: the mechanism must proceed`);
    assert.strictEqual(gate.ok, true);
  }
});

test('§3 ENABLED (control): configureFeed really calls setFeedURL with the feed it was given', () => {
  const h = entryPointsFor(undefined);
  const res = h.entry.configureFeed(FEED);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.skipped, false);
  assert.strictEqual(h.contacts.length, 1, 'the control arm must reach the updater');
  assert.strictEqual(h.contacts[0].name, 'setFeedURL');
  assert.deepStrictEqual(h.contacts[0].args, [FEED]);
});

test('§3 ENABLED (control): armPolling really arms both timers with the cadence it was given', () => {
  const h = entryPointsFor(undefined);
  const run = () => {};
  const res = h.entry.armPolling({ label: 'auto-updater', initialMs: 5000, intervalMs: 14400000, run });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(h.timers.length, 2);
  assert.deepStrictEqual(
    h.timers.map((t) => [t.kind, t.ms]),
    [['setTimeout', 5000], ['setInterval', 14400000]],
  );
  assert.strictEqual(h.timers[0].fn, run, 'the callback is passed through unchanged');
});

test('§3 ENABLED (control): checkNow really calls checkForUpdates in both auto modes', async () => {
  for (const mode of ['signed-auto', 'private-auto-manual']) {
    const h = entryPointsFor(undefined);
    h.autoUpdater.checkForUpdates = () => {
      h.contacts.push({ kind: 'autoUpdater', name: 'checkForUpdates', args: [] });
      return Promise.resolve({ updateInfo: { version: '9.9.9' } });
    };
    const res = await h.entry.checkNow({ mode });
    assert.strictEqual(h.contacts.length, 1, `${mode}: the control arm must really check`);
    assert.strictEqual(h.contacts[0].name, 'checkForUpdates');
    assert.strictEqual(res.checked, true);
    assert.strictEqual(res.skipped, false);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.version, '9.9.9');
  }
});

test('§3 ENABLED (control): downloadNow really calls downloadUpdate', async () => {
  const h = entryPointsFor(undefined);
  const res = await h.entry.downloadNow();
  assert.strictEqual(h.contacts.length, 1, 'the control arm must really reach the updater');
  assert.strictEqual(h.contacts[0].name, 'downloadUpdate');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.skipped, false);
  assert.strictEqual(res.downloaded, true);
  assert.strictEqual(res.state, 'downloaded');
});

test('§3 ENABLED (control): a failing download reports as an error, never as "disabled"', async () => {
  const h = entryPointsFor(undefined);
  h.autoUpdater.downloadUpdate = () => Promise.reject(new Error('ECONNRESET objects.githubusercontent.com'));
  const res = await h.entry.downloadNow();
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.skipped, false, 'a network failure is not a skip');
  assert.strictEqual(res.state, 'error');
  assert.strictEqual(res.code, 'UPDATE_DOWNLOAD_FAILED');
  assert.notStrictEqual(res.code, L.UPDATES_DISABLED_CODE,
    'reclassifying a real failure as "updates are off" would hide breakage behind an intended state');
  assert.ok(res.message.includes('ECONNRESET'), 'the real reason survives');
});

test('§3 ENABLED (control): a failing check reports as an error, never as "disabled"', async () => {
  const h = entryPointsFor(undefined);
  h.autoUpdater.checkForUpdates = () => Promise.reject(new Error('ENOTFOUND github.com'));
  const res = await h.entry.checkNow({ mode: 'signed-auto' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.skipped, false, 'a network failure is not a skip');
  assert.strictEqual(res.state, 'error');
  assert.strictEqual(res.code, 'UPDATE_CHECK_FAILED');
  assert.notStrictEqual(res.code, L.UPDATES_DISABLED_CODE,
    'reclassifying a real failure as "updates are off" would hide breakage behind an intended state');
  assert.ok(res.message.includes('ENOTFOUND'), 'the real reason survives');
});

test('§3 ENABLED (control): a non-auto mode reports honestly that nothing was checked', async () => {
  const h = entryPointsFor(undefined);
  const res = await h.entry.checkNow({ mode: 'unsigned-manual' });
  assert.deepStrictEqual(h.contacts, [], 'there is no feed to check in this mode');
  assert.strictEqual(res.checked, false);
  assert.strictEqual(res.skipped, false, 'not skipped by the switch — there is simply nothing to check');
  assert.strictEqual(res.code, 'NO_AUTOMATIC_CHECK');
  assert.notStrictEqual(res.code, L.UPDATES_DISABLED_CODE);
});

test('§3 ENABLED (control): install is not refused', () => {
  const h = entryPointsFor(undefined);
  assert.strictEqual(h.entry.refuseInstallIfDisabled(), null, 'nothing to refuse when the switch is off');
});

test('§3 ENABLED (control): the before-quit hand-off really calls quitAndInstall when eligible', () => {
  const h = entryPointsFor(undefined);
  const res = h.entry.installOnQuit({ updateDownloaded: true, mode: 'signed-auto', pendingQuitInstall: false });
  assert.strictEqual(res.installed, true);
  assert.strictEqual(h.contacts.length, 1);
  assert.strictEqual(h.contacts[0].name, 'quitAndInstall');
  assert.deepStrictEqual(h.contacts[0].args, [false, true], 'the Squirrel.Mac call shape is unchanged');
});

test('§3 ENABLED (control): the before-quit hand-off keeps its original eligibility conditions', () => {
  const cases = [
    [{ updateDownloaded: false, mode: 'signed-auto', pendingQuitInstall: false }, 'NO_DOWNLOADED_UPDATE'],
    [{ updateDownloaded: true, mode: 'private-auto-manual', pendingQuitInstall: false }, 'ROUTE_NOT_SQUIRREL'],
    [{ updateDownloaded: true, mode: 'unsigned-manual', pendingQuitInstall: false }, 'ROUTE_NOT_SQUIRREL'],
    [{ updateDownloaded: true, mode: 'signed-auto', pendingQuitInstall: true }, 'ALREADY_SCHEDULED'],
  ];
  for (const [spec, code] of cases) {
    const h = entryPointsFor(undefined);
    const res = h.entry.installOnQuit(spec);
    assert.strictEqual(res.installed, false, `${code}: must not install`);
    assert.strictEqual(res.code, code);
    assert.strictEqual(res.skipped, false, `${code}: this is not the switch refusing`);
    assert.deepStrictEqual(h.contacts, []);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// §4 — The inverse scan
//
// Not a whitelist of four known entry-point names. This finds EVERY trigger and
// every timer arming in the updater surface and demands a gate for each, so a
// brand-new ungated trigger added later turns it red without anyone having to
// remember to extend a list.
// ─────────────────────────────────────────────────────────────────────────────

// Blank out whole-line comments (and whole-line block comments) while preserving
// every byte offset, so index-based region lookups still work and a trigger name
// mentioned in prose is not mistaken for a call. Deliberately does NOT touch
// trailing comments on code lines — scanning those too is the conservative
// direction.
function blankFullLineComments(src) {
  const lines = src.split('\n');
  let inBlock = false;
  const out = lines.map((line) => {
    const t = line.trim();
    const blank = ' '.repeat(line.length);
    if (inBlock) {
      if (t.includes('*/')) inBlock = false;
      return blank;
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true;
      return blank;
    }
    if (t.startsWith('//') || t.startsWith('*')) return blank;
    return line;
  });
  return out.join('\n');
}

const MAIN = blankFullLineComments(MAIN_RAW);
const LOGIC = blankFullLineComments(LOGIC_RAW);

const TRIGGER_RE = new RegExp(`\\.(?:${TRIGGER_NAMES.join('|')})\\s*\\(`, 'g');
const TIMER_RE = /\b(?:setTimeout|setInterval|setTimeoutFn|setIntervalFn)\s*\(/g;

// ── The member-access scan ──────────────────────────────────────────────────
//
// TRIGGER_NAMES is the harness's stub surface and it makes failure messages
// readable, but a scan built on it is still a WHITELIST OF FIVE DOT-CALLS —
// exactly the shape this section claimed to have replaced. It misses three
// things, and the first one was demonstrated: injecting
//
//     autoUpdater['checkForUpdates']()
//
// into electron/main.js left this suite at 37/37 green.
//
//   • bracket notation — autoUpdater['checkForUpdates']()
//   • computed access  — autoUpdater[name]()
//   • any method electron-updater grows after this file was written
//
// So the scan inverts once more, off names and onto the OBJECT. It finds every
// member access on `autoUpdater` in both files, and each one must be either an
// explicitly allowlisted NON-trigger member (main.js, which owns configuration
// and listener wiring and nothing else) or dominated by the canonical gate
// (updater-logic.js). Anything else is a trigger candidate and is red without
// anyone having to add its name anywhere.
//
// Computed access is red OUTRIGHT in both files: no legitimate use of it
// exists, and its whole effect is to hide the member name from every static
// reader. A conscious future use has to come here and say so.
const AUTOUPDATER_MEMBER_RE = /\bautoUpdater\s*\.\s*([A-Za-z0-9_$]+)/g;
const AUTOUPDATER_COMPUTED_RE = /\bautoUpdater\s*\[/g;
// `const au = autoUpdater;` / `const { checkForUpdates } = autoUpdater;` — the
// other way to put the object somewhere the member scan is not looking. The
// sanctioned injection site is the shorthand property `autoUpdater,` in main.js
// and the destructured parameter default in the factory; neither is an
// assignment FROM the binding, so both are outside this pattern.
const AUTOUPDATER_ALIAS_RE = /=\s*autoUpdater\b(?!\s*[.[])/g;

// ── ROUND 3: the token itself ───────────────────────────────────────────────
//
// The three scans above are kept because their failure messages name the exact
// move they catch, but none of them is load-bearing any more. This is:
// `\bautoUpdater\b` over the non-comment source, every hit accounted for. The
// underscore-prefixed `_autoUpdaterWired` bookkeeping flag in main.js is not a
// hit — there is no word boundary before its `a`.
const AUTOUPDATER_TOKEN = 'autoUpdater';
const AUTOUPDATER_TOKEN_RE = /\bautoUpdater\b/g;

function tokenHits(src) {
  return findAll(src, AUTOUPDATER_TOKEN_RE);
}

// The complete set of members main.js may touch. Every one is configuration or
// listener registration: none of them reaches the network or the installer, and
// none of them is a method that could. A member outside this set is a trigger
// candidate, and main.js is allowed no triggers at all — they live in
// updater-logic.js's factory where this suite executes the gate against a stub.
const MAIN_ALLOWED_AUTOUPDATER_MEMBERS = new Set([
  'logger',                // logger wiring (main.js owns the log transport)
  'forceDevUpdateConfig',  // dev-only opt-in flag, no call of its own
  'autoDownload',          // configuration flag
  'autoInstallOnAppQuit',  // configuration flag, set to false
  'on',                    // event listener registration
]);

function memberHits(src) {
  const hits = [];
  const re = new RegExp(AUTOUPDATER_MEMBER_RE.source, 'g');
  let m;
  while ((m = re.exec(src))) hits.push({ index: m.index, member: m[1] });
  return hits;
}

function findAll(src, re) {
  const hits = [];
  const r = new RegExp(re.source, 'g');
  let m;
  while ((m = r.exec(src))) hits.push({ index: m.index, text: m[0] });
  return hits;
}

function lineOf(src, index) {
  return src.slice(0, index).split('\n').length;
}

function matchBrace(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Every `function name(...) {` declared inside `region`, with its body bounds.
function collectFunctions(src, regionStart, regionEnd) {
  const region = src.slice(regionStart, regionEnd);
  const re = /(?:^|\n)(\s*)(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{/g;
  const out = [];
  let m;
  while ((m = re.exec(region))) {
    const braceIdx = regionStart + m.index + m[0].length - 1;
    const end = matchBrace(src, braceIdx);
    if (end === -1) continue;
    out.push({ name: m[2], bodyStart: braceIdx + 1, end });
  }
  return out;
}

function innermostFunction(fns, index) {
  let best = null;
  for (const f of fns) {
    if (index > f.bodyStart && index < f.end) {
      if (!best || (f.bodyStart > best.bodyStart)) best = f;
    }
  }
  return best;
}

// ── main.js ─────────────────────────────────────────────────────────────────

const REGION_START_MARK = '// ── UPDATER REGION START ';
const REGION_END_MARK = '// ── UPDATER REGION END ';

test('§4 main.js declares an updater region', () => {
  assert.ok(MAIN_RAW.includes(REGION_START_MARK), 'the region start marker must exist');
  assert.ok(MAIN_RAW.includes(REGION_END_MARK), 'the region end marker must exist');
  assert.ok(MAIN_RAW.indexOf(REGION_START_MARK) < MAIN_RAW.indexOf(REGION_END_MARK));
});

test('§4 INVERSE SCAN: main.js contains NO updater trigger at all — every one lives behind the gate in updater-logic', () => {
  const hits = findAll(MAIN, TRIGGER_RE).map((h) => `${h.text.trim()} at electron/main.js:${lineOf(MAIN, h.index)}`);
  assert.deepStrictEqual(hits, [],
    'checkForUpdates / checkForUpdatesAndNotify / downloadUpdate / quitAndInstall / setFeedURL may only be '
    + 'called from electron/updater-logic.js::createUpdaterEntryPoints, where the gate is executed by this suite. '
    + 'Add one here and this assertion is what tells you.');
});

test('§4 INVERSE SCAN: neither file uses COMPUTED member access on autoUpdater', () => {
  for (const [label, src] of [['electron/main.js', MAIN], ['electron/updater-logic.js', LOGIC]]) {
    const hits = findAll(src, AUTOUPDATER_COMPUTED_RE).map((h) => `${label}:${lineOf(src, h.index)}`);
    assert.deepStrictEqual(hits, [],
      `${label}: autoUpdater[...] hides the member name from every static reader — `
      + "autoUpdater['checkForUpdates']() reads as no trigger at all, and it left this suite at 37/37 green. "
      + 'No legitimate computed access on autoUpdater exists in either file. A conscious future use must edit '
      + 'this test and say why, rather than slip past a name-based scan.');
  }
});

test('§4 INVERSE SCAN: neither file aliases the autoUpdater object into another binding', () => {
  for (const [label, src] of [['electron/main.js', MAIN], ['electron/updater-logic.js', LOGIC]]) {
    const hits = findAll(src, AUTOUPDATER_ALIAS_RE).map((h) => `${label}:${lineOf(src, h.index)}`);
    assert.deepStrictEqual(hits, [],
      `${label}: copying autoUpdater into another binding (const au = autoUpdater) moves every later member `
      + 'access out of this scan\'s sight. The object is injected into the factory once, by shorthand property, '
      + 'and read there under the gate.');
  }
});

test('§4 INVERSE SCAN: every autoUpdater member main.js touches is an allowlisted NON-trigger', () => {
  const stray = memberHits(MAIN)
    .filter((h) => !MAIN_ALLOWED_AUTOUPDATER_MEMBERS.has(h.member))
    .map((h) => `autoUpdater.${h.member} at electron/main.js:${lineOf(MAIN, h.index)}`);
  assert.deepStrictEqual(stray, [],
    'main.js may only touch autoUpdater for configuration and listener wiring '
    + `(${[...MAIN_ALLOWED_AUTOUPDATER_MEMBERS].join(', ')}). Every other member is treated as a trigger `
    + 'candidate, whatever it is named and whenever electron-updater grew it, and belongs in '
    + 'electron/updater-logic.js::createUpdaterEntryPoints behind the gate. Widening this set is a deliberate '
    + 'edit to this test, not something a new call site can do on its own.');
});

test('§4 INVERSE SCAN: the allowlist is real — it is checked against members that are actually present', () => {
  // A guard on the guard. If main.js stops touching autoUpdater entirely, the
  // allowlist assertion above passes vacuously and would keep passing while the
  // scan pointed at nothing. This is what says the scan is aimed at live code.
  const present = new Set(memberHits(MAIN).map((h) => h.member));
  assert.ok(present.size > 0, 'main.js must still wire the updater — otherwise the member scan proves nothing');
  for (const member of present) {
    assert.ok(MAIN_ALLOWED_AUTOUPDATER_MEMBERS.has(member), `unexpected member survived the scan: ${member}`);
  }
  for (const allowed of MAIN_ALLOWED_AUTOUPDATER_MEMBERS) {
    assert.ok(present.has(allowed),
      `the allowlist carries "${allowed}", which main.js no longer uses — a stale entry is a hole held open`);
  }
});

// ── TOKEN ACCOUNTING — main.js ──────────────────────────────────────────────
//
// The two allowed occurrence CLASSES in main.js, located by their exact source
// form rather than by a shape the token happens to sit in:
//
//   (1) the one binding site — `const { autoUpdater } = require('electron-updater');`
//   (2) the one injection site — the shorthand property inside the
//       createUpdaterEntryPoints call, which hands the object to the factory
//
// plus (3) an allowlisted NON-trigger member access, which must be written
// plainly: the token preceded by whitespace and followed immediately by
// `.<allowlisted member>`. `(autoUpdater).on(…)` is red. That is deliberate —
// there is no reason to write it that way, and refusing the exotic forms is
// what keeps the accounting decidable by reading.
const MAIN_REQUIRE_FORM_RE = /const \{ autoUpdater \} = require\('electron-updater'\);/g;
const MAIN_INJECTION_FORM_RE = /\n\s*autoUpdater,\n/g;
const MAIN_MEMBER_AFTER_RE = new RegExp(
  `^\\.(?:${[...MAIN_ALLOWED_AUTOUPDATER_MEMBERS].join('|')})\\b`,
);

// The single index at which each sanctioned occurrence starts. Both are pinned
// to exactly one match: a SECOND require or a SECOND injection is itself the
// defect, not a second thing to allow.
function mainSanctionedIndices() {
  const req = findAll(MAIN, MAIN_REQUIRE_FORM_RE);
  assert.strictEqual(req.length, 1,
    'main.js must bind autoUpdater exactly once, by the canonical destructured require');

  const ctorAt = MAIN.indexOf('createUpdaterEntryPoints({');
  assert.ok(ctorAt > -1, 'main.js must construct the gated entry points');
  const ctorEnd = MAIN.indexOf('});', ctorAt);
  assert.ok(ctorEnd > ctorAt, 'the entry-point construction must be brace-balanced');
  const inj = findAll(MAIN.slice(ctorAt, ctorEnd), MAIN_INJECTION_FORM_RE);
  assert.strictEqual(inj.length, 1,
    'the object is handed to the factory exactly once, by shorthand property');

  return {
    require: req[0].index + req[0].text.indexOf(AUTOUPDATER_TOKEN),
    injection: ctorAt + inj[0].index + inj[0].text.indexOf(AUTOUPDATER_TOKEN),
  };
}

test('§4 TOKEN ACCOUNTING: every occurrence of the autoUpdater token in main.js is an accounted-for one', () => {
  // ROUND 3 REPRO, before the fix: adding
  //
  //     (autoUpdater)["downloadUpdate"]();
  //
  // after `autoUpdater.autoDownload = true;` left the suite at 45/45 green —
  // the member scan wants a dot, the computed scan wants the bracket to touch
  // the token, the alias scan wants an `=`. This test does not look at what is
  // around the token at all unless the token is on the allowed list, so that
  // injection is red here, and so is the next syntax nobody has thought of.
  const { require: requireIdx, injection: injectionIdx } = mainSanctionedIndices();
  const hits = tokenHits(MAIN);

  assert.ok(hits.length >= 3,
    'main.js must still bind, inject and configure the updater — finding almost no occurrences means this '
    + 'accounting is pointed at the wrong file, not that the file got safer');

  const unaccounted = [];
  for (const hit of hits) {
    if (hit.index === requireIdx || hit.index === injectionIdx) continue;

    const prev = hit.index === 0 ? '\n' : MAIN[hit.index - 1];
    const after = MAIN.slice(hit.index + AUTOUPDATER_TOKEN.length);
    const plainlyWritten = prev === ' ' || prev === '\n' || prev === '\t';
    if (plainlyWritten && MAIN_MEMBER_AFTER_RE.test(after)) continue;

    const line = lineOf(MAIN, hit.index);
    unaccounted.push(`electron/main.js:${line}: ${MAIN.split('\n')[line - 1].trim()}`);
  }

  assert.deepStrictEqual(unaccounted, [],
    'every occurrence of the identifier `autoUpdater` in main.js must be the one require, the one injection '
    + `into createUpdaterEntryPoints, or a plainly-written access to an allowlisted non-trigger member `
    + `(${[...MAIN_ALLOWED_AUTOUPDATER_MEMBERS].join(', ')}). Any other occurrence is a way of reaching the `
    + 'updater object from a file that is allowed no triggers — parenthesised, bracketed, aliased, spread or '
    + 'interpolated makes no difference, because touching the object requires naming it. Triggers belong in '
    + 'electron/updater-logic.js::createUpdaterEntryPoints, where this suite executes the gate against a stub.');
});

test('§4 TOKEN ACCOUNTING: electron-updater is required exactly once, into that one binding', () => {
  // The accounting above is only airtight if `autoUpdater` is the ONLY name the
  // module's object can arrive under: `const up = require('electron-updater').autoUpdater;`
  // would never write the token at all. So the import itself is pinned.
  //
  // The bare token `electron-updater` occurs three more times in main.js, all
  // inside user-facing log copy ("Updater: signed build — electron-updater
  // for check/download/install"). Asserting a total of one across the file
  // would mean rewording shipping log lines for no safety gain, so what is
  // pinned is the property that actually creates a binding: exactly one
  // non-comment line both names the module and requires it, and that line is
  // the canonical destructure.
  const importLines = MAIN.split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => line.includes('electron-updater') && line.includes('require'));

  assert.strictEqual(importLines.length, 1,
    `main.js must require electron-updater exactly once — found: ${importLines.map((l) => `main.js:${l.n}`).join(', ')}`);
  assert.strictEqual(importLines[0].line.trim(), "const { autoUpdater } = require('electron-updater');",
    'and it must arrive under the canonical name, because that name is what the token accounting counts');

  assert.ok(!LOGIC.includes("require('electron-updater')"),
    'updater-logic.js must never require the module itself — it only ever sees the object main.js injects, '
    + 'which is what lets this suite substitute a stub and execute the gates');
});

test('§4 INVERSE SCAN: every timer armed in main.js\'s updater region goes through the gated entry point', () => {
  const start = MAIN_RAW.indexOf(REGION_START_MARK);
  const end = MAIN_RAW.indexOf(REGION_END_MARK);
  const region = MAIN.slice(start, end);
  const bare = findAll(region, /\b(?:setTimeout|setInterval)\s*\(/g);
  const fns = collectFunctions(MAIN, start, end);

  for (const hit of bare) {
    const abs = start + hit.index;
    const fn = innermostFunction(fns, abs);
    assert.ok(fn, `a timer at electron/main.js:${lineOf(MAIN, abs)} sits outside every function — it cannot be gated`);
    const body = MAIN.slice(fn.bodyStart, abs);
    // The one canonical form main.js is allowed to use for a raw timer: the
    // install refusal, which returns before anything is scheduled.
    const gateAt = body.indexOf('const refusal = updaterEntryPoints.refuseInstallIfDisabled();');
    const returnAt = gateAt === -1 ? -1 : body.indexOf('if (refusal) return', gateAt);
    assert.ok(gateAt > -1 && returnAt > gateAt,
      `${fn.name} arms a timer at electron/main.js:${lineOf(MAIN, abs)} without a preceding disabled gate`);
  }

  // And the cadence timers really did move to the gated entry point.
  assert.strictEqual(findAll(region, /updaterEntryPoints\.armPolling\(/g).length, 2,
    'both the electron-updater cadence and the legacy cadence arm through armPolling');
});

test('§5 the before-quit handler routes its install through the gated entry point', () => {
  const at = MAIN.indexOf("app.on('before-quit'");
  assert.ok(at > -1, 'main.js must register a before-quit handler');
  const body = MAIN.slice(at, MAIN.indexOf("app.on('window-all-closed'", at));
  assert.ok(body.includes('updaterEntryPoints.installOnQuit('),
    'the quit-time install must go through the gated entry point');
  assert.deepStrictEqual(findAll(body, TRIGGER_RE), [],
    'the before-quit handler was the one ungated trigger — it must hold no direct updater call');
});

// ── updater-logic.js ────────────────────────────────────────────────────────

const FACTORY_DECL = 'function createUpdaterEntryPoints(options = {}) {';
const CANONICAL_GATE = 'const decision = gate();';
const CANONICAL_BRANCH = 'if (decision.disabled) {';

function factoryBounds() {
  const declAt = LOGIC.indexOf(FACTORY_DECL);
  assert.ok(declAt > -1, 'updater-logic.js must declare createUpdaterEntryPoints with the expected signature');
  const braceIdx = LOGIC.indexOf('{', declAt + FACTORY_DECL.length - 1);
  const end = matchBrace(LOGIC, braceIdx);
  assert.ok(end > braceIdx, 'the factory body must be brace-balanced');
  return { start: braceIdx + 1, end };
}

test('§4 INVERSE SCAN: every updater trigger in updater-logic.js is inside the gated factory', () => {
  const { start, end } = factoryBounds();
  const stray = findAll(LOGIC, TRIGGER_RE)
    .filter((h) => h.index < start || h.index > end)
    .map((h) => `${h.text.trim()} at electron/updater-logic.js:${lineOf(LOGIC, h.index)}`);
  assert.deepStrictEqual(stray, [],
    'a trigger outside createUpdaterEntryPoints has no gate in front of it');
});

test('§4 INVERSE SCAN: every autoUpdater MEMBER ACCESS in updater-logic.js is dominated by the canonical gate', () => {
  // The name-independent form of the assertion below it. Whatever the member is
  // called — checkForUpdates, downloadUpdate, or something electron-updater adds
  // next year — reaching it from this file requires the gate, the canonical
  // branch, and a return before it.
  const { start, end } = factoryBounds();
  const fns = collectFunctions(LOGIC, start, end);
  const hits = memberHits(LOGIC);

  // The standing floor: setFeedURL, checkForUpdates and quitAndInstall are
  // structural — the feature cannot exist without them — so finding fewer than
  // three means the scan is pointed at the wrong place, or the object was
  // aliased out of its sight, not that the file got safer.
  assert.ok(hits.length >= 3,
    'the factory is the only place this file touches autoUpdater — finding almost none means the scan '
    + 'is pointed at the wrong place, or the object was aliased out of its sight');

  for (const hit of hits) {
    const where = `electron/updater-logic.js:${lineOf(LOGIC, hit.index)}`;
    assert.ok(hit.index > start && hit.index < end,
      `autoUpdater.${hit.member} at ${where} sits outside createUpdaterEntryPoints — it has no gate in front of it`);

    const fn = innermostFunction(fns, hit.index);
    assert.ok(fn, `autoUpdater.${hit.member} at ${where} is not inside any function — it cannot be gated`);

    const before = LOGIC.slice(fn.bodyStart, hit.index);
    const gateAt = before.indexOf(CANONICAL_GATE);
    assert.ok(gateAt > -1,
      `${fn.name} reaches autoUpdater.${hit.member} at ${where} without "${CANONICAL_GATE}" before it`);

    const branchAt = before.indexOf(CANONICAL_BRANCH, gateAt);
    assert.ok(branchAt > gateAt,
      `${fn.name}: the gate at ${where} must branch with exactly "${CANONICAL_BRANCH}"`);

    const returnAt = before.indexOf('return', branchAt);
    assert.ok(returnAt > branchAt,
      `${fn.name}: the disabled branch must RETURN before autoUpdater.${hit.member} at ${where}. `
      + 'A guard whose body falls through to the call is not a guard.');
  }
});

// ── TOKEN ACCOUNTING — updater-logic.js ─────────────────────────────────────
//
// One allowed occurrence outside a gate: the destructured parameter default in
// the factory prologue, which is how the object arrives. Every other occurrence
// of the token must be inside the factory AND inside an entry point dominated
// by the canonical gate — the same dominance logic the member scan above uses,
// applied to the token rather than to `autoUpdater.<name>`, so a parenthesised
// or bracketed reach for the object is caught here too.
const LOGIC_INJECTION_FORM_RE = /\n\s*autoUpdater = null,\n/g;

test('§4 TOKEN ACCOUNTING: every occurrence of the autoUpdater token in updater-logic.js is injected or gate-dominated', () => {
  const { start, end } = factoryBounds();
  const fns = collectFunctions(LOGIC, start, end);

  const inj = findAll(LOGIC, LOGIC_INJECTION_FORM_RE);
  assert.strictEqual(inj.length, 1,
    'the factory takes the updater object exactly once, as a destructured option with a null default');
  const injectionIdx = inj[0].index + inj[0].text.indexOf(AUTOUPDATER_TOKEN);
  assert.ok(injectionIdx > start && injectionIdx < end, 'the injection site is inside the factory');
  assert.strictEqual(innermostFunction(fns, injectionIdx), null,
    'the injection site belongs in the factory prologue — inside an entry point it would be a rebind');
  const declAt = LOGIC.lastIndexOf('const {', injectionIdx);
  assert.ok(declAt > start && LOGIC.indexOf('} = options;', declAt) > injectionIdx,
    'and it is a read of the factory options, not a fresh binding from somewhere else');

  const hits = tokenHits(LOGIC);
  assert.ok(hits.length >= 4,
    'setFeedURL, checkForUpdates and quitAndInstall are structural — the feature cannot exist without them, so '
    + 'finding almost no occurrences means this accounting is pointed at the wrong place, not that the file '
    + 'got safer');

  for (const hit of hits) {
    if (hit.index === injectionIdx) continue;
    const where = `electron/updater-logic.js:${lineOf(LOGIC, hit.index)}`;
    const text = LOGIC.split('\n')[lineOf(LOGIC, hit.index) - 1].trim();

    assert.ok(hit.index > start && hit.index < end,
      `an autoUpdater token at ${where} sits outside createUpdaterEntryPoints — nothing gates it: ${text}`);

    const fn = innermostFunction(fns, hit.index);
    assert.ok(fn,
      `an autoUpdater token at ${where} sits in the factory prologue but is not the injection site — `
      + `nothing gates it: ${text}`);

    const before = LOGIC.slice(fn.bodyStart, hit.index);
    const gateAt = before.indexOf(CANONICAL_GATE);
    assert.ok(gateAt > -1,
      `${fn.name} names autoUpdater at ${where} without "${CANONICAL_GATE}" before it: ${text}`);

    const branchAt = before.indexOf(CANONICAL_BRANCH, gateAt);
    assert.ok(branchAt > gateAt,
      `${fn.name}: the gate before ${where} must branch with exactly "${CANONICAL_BRANCH}"`);

    const returnAt = before.indexOf('return', branchAt);
    assert.ok(returnAt > branchAt,
      `${fn.name}: the disabled branch must RETURN before the autoUpdater token at ${where}. `
      + 'A guard whose body falls through is not a guard.');
  }
});

test('§4 INVERSE SCAN: every trigger and every timer inside the factory is dominated by the canonical gate', () => {
  const { start, end } = factoryBounds();
  const fns = collectFunctions(LOGIC, start, end);
  const hits = [
    ...findAll(LOGIC.slice(start, end), TRIGGER_RE),
    ...findAll(LOGIC.slice(start, end), TIMER_RE),
  ].map((h) => ({ ...h, index: start + h.index }));

  assert.ok(hits.length >= 5,
    'the factory is where the triggers live — finding almost none means the scan is pointed at the wrong place');

  for (const hit of hits) {
    const where = `electron/updater-logic.js:${lineOf(LOGIC, hit.index)}`;
    const fn = innermostFunction(fns, hit.index);
    assert.ok(fn, `${hit.text.trim()} at ${where} is not inside any function — it cannot be gated`);

    const before = LOGIC.slice(fn.bodyStart, hit.index);
    const gateAt = before.indexOf(CANONICAL_GATE);
    assert.ok(gateAt > -1,
      `${fn.name} reaches ${hit.text.trim()} at ${where} without "${CANONICAL_GATE}" before it`);

    const branchAt = before.indexOf(CANONICAL_BRANCH, gateAt);
    assert.ok(branchAt > gateAt,
      `${fn.name}: the gate at ${where} must branch with exactly "${CANONICAL_BRANCH}"`);

    // The early return is the load-bearing part. Deleting it — the exact
    // mutation that left the previous suite green — moves the first `return`
    // after the trigger, and this is the assertion that goes red.
    const returnAt = before.indexOf('return', branchAt);
    assert.ok(returnAt > branchAt,
      `${fn.name}: the disabled branch must RETURN before ${hit.text.trim()} at ${where}. `
      + 'A guard whose body falls through to the trigger is not a guard.');
  }
});

test('§4 the gate form is exactly one shape — every gated entry point opens with it', () => {
  const { start, end } = factoryBounds();
  const body = LOGIC.slice(start, end);
  const gates = findAll(body, /const decision = /g);
  assert.ok(gates.length >= 6, 'every entry point carries its own gate');
  for (const g of gates) {
    const line = body.slice(g.index, body.indexOf('\n', g.index)).trim();
    assert.strictEqual(line, CANONICAL_GATE,
      `the decision may only be produced by gate() — found: ${line}`);
  }
  // gate() itself is the only producer, and it reads nothing but the env.
  assert.match(LOGIC, /function gate\(\) \{\s*\n\s*return updaterDisabledDecision\(env, onWarn\);\s*\n\s*\}/,
    'gate() must be a bare read of the one decision');
});

// ─────────────────────────────────────────────────────────────────────────────
// §6 — Structural anti-laundering
//
// The rule is not "please do not OR an error into the boolean". The rule is
// that a call site CANNOT, because there is one producer and the consumers are
// scanned for composition.
// ─────────────────────────────────────────────────────────────────────────────

test('§6 nothing but the flag can produce "disabled"', () => {
  const start = LOGIC.indexOf('function updaterDisabledDecision(');
  assert.ok(start > -1);
  const body = LOGIC.slice(start, matchBrace(LOGIC, LOGIC.indexOf('{', start)));
  assert.match(LOGIC, /function updaterDisabledDecision\(env = process\.env, onWarn = null\)/,
    'the decision takes ONLY an env and a warning sink — it cannot see a network result or a codesign result');
  for (const term of ['catch', 'error', 'err', 'fail', 'token.includes', 'startsWith']) {
    assert.ok(!body.includes(term),
      `updaterDisabledDecision must not reference ${term} — that is how laundering starts`);
  }
  // Exactly one place in the whole file sets disabled true.
  const producers = findAll(LOGIC, /disabled: true/g);
  assert.strictEqual(producers.length, 1, 'exactly one expression in updater-logic.js produces disabled: true');
  assert.ok(producers[0].index > start && producers[0].index < matchBrace(LOGIC, LOGIC.indexOf('{', start)),
    'and it is inside updaterDisabledDecision');
});

test('§6 no gate composes the decision with anything', () => {
  const { start, end } = factoryBounds();
  const regions = [
    ['electron/updater-logic.js', LOGIC, start, end],
    ['electron/main.js', MAIN, MAIN_RAW.indexOf(REGION_START_MARK), MAIN_RAW.indexOf(REGION_END_MARK)],
  ];
  for (const [label, src, from, to] of regions) {
    const slice = src.slice(from, to);
    slice.split('\n').forEach((line, i) => {
      if (!/\.(?:disabled|skipped)\b/.test(line)) return;
      for (const op of ['||', '&&', '??']) {
        assert.ok(!line.includes(op),
          `${label}: the decision may not be composed with ${op} — line ${lineOf(src, from) + i}: ${line.trim()}`);
      }
    });
  }
});

test('§6 main.js consults the switch ONLY through the gated entry points', () => {
  assert.ok(!MAIN.includes('updaterLogic.updatesDisabled('),
    'main.js must not re-derive the boolean — every consumption goes through updaterEntryPoints');
  assert.ok(!MAIN.includes('updaterLogic.updatesDisabledStatus('),
    'the status surface too');
  assert.match(MAIN, /const updaterEntryPoints = updaterLogic\.createUpdaterEntryPoints\(\{/,
    'main.js constructs the gated entry points with the real autoUpdater');
  const ctorAt = MAIN.indexOf('createUpdaterEntryPoints({');
  const ctor = MAIN.slice(ctorAt, MAIN.indexOf('});', ctorAt));
  assert.ok(/\n\s*autoUpdater,/.test(ctor), 'the real autoUpdater is injected — not a copy the tests never see');
});

test('§6 every disabled branch in main.js RETURNS — a guard that falls through is not a guard', () => {
  const start = MAIN_RAW.indexOf(REGION_START_MARK);
  const end = MAIN_RAW.indexOf(REGION_END_MARK);
  const region = MAIN.slice(start, end);
  const branches = findAll(region, /if \((?:gate\.skipped|refusal)\)/g);
  assert.ok(branches.length >= 3, 'the mechanism, the legacy checker and install each branch on the gate');

  for (const b of branches) {
    const after = region.slice(b.index + b.text.length);
    const line = `electron/main.js:${lineOf(MAIN, start + b.index)}`;
    if (after.trimStart().startsWith('{')) {
      const openAt = b.index + b.text.length + (after.length - after.trimStart().length);
      const block = region.slice(openAt, matchBrace(region, openAt) + 1);
      assert.match(block, /\breturn\b/,
        `the disabled branch at ${line} must return before the work it prevents`);
    } else {
      assert.match(after.trimStart().slice(0, 40), /^return\b/,
        `the disabled branch at ${line} must return before the work it prevents`);
    }
  }
});

test('§6 every updater entry point in main.js delegates to the gated surface', () => {
  const expected = {
    setupUpdateMechanism: 'updaterEntryPoints.beginMechanism(',
    setupLegacyManualUpdater: 'updaterEntryPoints.beginMechanism(',
    triggerUpdateCheck: 'updaterEntryPoints.checkNow(',
    installUpdateNow: 'updaterEntryPoints.refuseInstallIfDisabled(',
    getUpdaterStatusSnapshot: 'updaterEntryPoints.status(',
  };
  const start = MAIN_RAW.indexOf(REGION_START_MARK);
  const end = MAIN_RAW.indexOf(REGION_END_MARK);
  const fns = collectFunctions(MAIN, start, end);
  for (const [name, call] of Object.entries(expected)) {
    const fn = fns.find((f) => f.name === name);
    assert.ok(fn, `main.js must define ${name} inside the updater region`);
    const body = MAIN.slice(fn.bodyStart, fn.end);
    assert.ok(body.includes(call), `${name} must consult the switch via ${call}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// §7 — The sanctioned internal launch command
// ─────────────────────────────────────────────────────────────────────────────

test('§7 package.json ships a start:internal that sets the flag, and leaves start alone', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.scripts.start, 'electron .',
    'public behaviour is unchanged — bare `npm start` still runs the normal updater path');
  assert.strictEqual(pkg.scripts['start:internal'], `${ENV}=1 electron .`,
    'the sanctioned internal command sets the switch itself so nobody has to remember an env var');
  assert.strictEqual(L.updatesDisabled({ [ENV]: '1' }), true,
    'and the value it sets is one the parser actually honours');
});
