'use strict';

// Release 18 (sync-flags): the DEFAULT setting reader goes through the real
// settings store (electron/store/settings-store.js) — Electron is stubbed only
// for its userData path. A packaged app with no env vars and settings.json
// { teamCapture: true } runs as a capturer; without the key it does not. Fix
// round 3: it RECEIVES (format 2, service editions) either way, and the base
// edition format follows the persisted team cutover, never the switch.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'r18-team-capture-store-'));
const realLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => UD, isPackaged: false, getVersion: () => '0.0.0-test' },
      safeStorage: { isEncryptionAvailable: () => false },
    };
  }
  return realLoad.call(this, request, parent, isMain);
};

const flags = require('../electron/v2/sync/team-flags');
const build = require('../electron/v2/sync/edition-build');
const teamCapture = require('../electron/capture/team-capture');

test.after(() => {
  Module._load = realLoad;
  fs.rmSync(UD, { recursive: true, force: true });
});

function writeSettings(obj) {
  fs.writeFileSync(path.join(UD, 'settings.json'), JSON.stringify({ _revision: 1, ...obj }));
  flags._resetForTests();
  teamCapture._resetForTests();
}

test('settings.json without teamCapture: capture off, receive on, format 1', () => {
  writeSettings({ editionSync: true });
  assert.equal(teamCapture.teamCaptureFlags().enabled, false);
  assert.equal(build.serviceEditionsEnabled(), true);
  assert.equal(build.buildFormat({}), 1);
});

test('settings.json { teamCapture: true }, no env: capture on, from the setting; format still 1', () => {
  writeSettings({ editionSync: true, teamCapture: true });
  const f = teamCapture.teamCaptureFlags();
  assert.equal(f.enabled, true);
  assert.equal(f.serviceEditions, true);
  assert.equal(f.inconsistent, false);
  assert.equal(flags.teamSyncFlags().source, 'setting');
  assert.equal(build.serviceEditionsEnabled(), true);
  assert.equal(teamCapture.teamConfig().enabled, true);
  // The critic's finding: the writer's switch must not flip the team's format.
  assert.equal(build.buildFormat({}), 1);
});

test('a string "true" in settings.json is not on', () => {
  writeSettings({ editionSync: true, teamCapture: 'true' });
  assert.equal(teamCapture.teamCaptureFlags().enabled, false);
});

test('read once per process: a later write waits for the next launch', () => {
  writeSettings({ editionSync: true, teamCapture: true });
  assert.equal(teamCapture.teamCaptureFlags().enabled, true);
  fs.writeFileSync(path.join(UD, 'settings.json'), JSON.stringify({ _revision: 2, editionSync: true, teamCapture: false }));
  assert.equal(teamCapture.teamCaptureFlags().enabled, true);
});

// Fix round 1 (critic finding 2): team sync switched off with the switch left on
// would refuse every streaming and pitch capture (the lock needs a lease, and
// with sync off there is no lease manager). At the next launch it reads OFF.
test('teamCapture left on with team sync off: capture off at launch, the lock does not apply', () => {
  writeSettings({ editionSync: false, teamCapture: true });
  assert.equal(teamCapture.teamCaptureFlags().enabled, false);
  assert.equal(teamCapture.teamLockApplies('spotify'), false);
  assert.equal(teamCapture.teamLockApplies('groover'), false);
  writeSettings({ teamCapture: true });
  assert.equal(teamCapture.teamLockApplies('spotify'), false, 'editionSync absent is off too');
});

// ── Fix round 3: the team cutover state (teamCutoverDone / markTeamCutoverDone) ──

const CUT = flags.CUTOVER_KEY;
function readFile() { return JSON.parse(fs.readFileSync(path.join(UD, 'settings.json'), 'utf8')); }

test('cutover: format 1 until markTeamCutoverDone, then 2 at once (no restart), through the real store', async () => {
  writeSettings({ editionSync: true, teamCapture: true });
  assert.equal(CUT, 'teamStreamingCutoverAt');
  assert.equal(flags.teamCutoverDone(), false);
  assert.equal(build.buildFormat({}), 1);
  const r = await flags.markTeamCutoverDone({ at: '2026-10-26T12:00:00.000Z' });
  assert.deepEqual(r, { ok: true, at: '2026-10-26T12:00:00.000Z' });
  assert.equal(readFile()[CUT], '2026-10-26T12:00:00.000Z', 'persisted in settings.json');
  assert.equal(readFile().teamCapture, true, 'other keys kept');
  assert.equal(flags.teamCutoverDone(), true);
  assert.equal(build.buildFormat({}), 2);
  // An explicit opts.format still wins (tests, the seed tool).
  assert.equal(build.buildFormat({ format: 1 }), 1);
  // Idempotent: a second call keeps the first time.
  const again = await flags.markTeamCutoverDone({ at: '2027-01-01T00:00:00.000Z' });
  assert.equal(again.already, true);
  assert.equal(readFile()[CUT], '2026-10-26T12:00:00.000Z');
});

test('cutover: never downgrades within a run, even if the record vanishes or the file turns unreadable', () => {
  writeSettings({ editionSync: true, [CUT]: '2026-10-26T12:00:00.000Z' });
  assert.equal(build.buildFormat({}), 2);
  fs.writeFileSync(path.join(UD, 'settings.json'), JSON.stringify({ _revision: 9, editionSync: true }));
  assert.equal(build.buildFormat({}), 2);
  fs.writeFileSync(path.join(UD, 'settings.json'), '{not json');
  assert.equal(build.buildFormat({}), 2);
  assert.equal(flags.teamCutoverDone(), true);
});

test('cutover: a recorded cutover keeps CAPTURE on at launch (with team sync on), switch or not', () => {
  writeSettings({ editionSync: true, teamCapture: false, [CUT]: '2026-10-26T12:00:00.000Z' });
  assert.equal(teamCapture.teamCaptureFlags().enabled, true);
  assert.equal(teamCapture.teamLockApplies('spotify'), true);
  writeSettings({ editionSync: false, [CUT]: '2026-10-26T12:00:00.000Z' });
  assert.equal(teamCapture.teamCaptureFlags().enabled, false, 'team sync off: nothing is shared, no lock');
  assert.equal(build.buildFormat({}), 2, 'the format stays 2');
  // Junk values are not a cutover.
  for (const v of ['', 'yes', true, 1, null]) {
    writeSettings({ editionSync: true, [CUT]: v });
    assert.equal(flags.teamCutoverDone(), false, String(v));
    assert.equal(build.buildFormat({}), 1, String(v));
  }
});

test('cutover: the renderer settings channel can neither set nor clear it', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.throws(() => validateSettingsPatch({ [CUT]: '2026-10-26T12:00:00.000Z' }), /Unknown settings key/);
  assert.throws(() => validateSettingsPatch({ [CUT]: null }), /Unknown settings key/);
  assert.ok(!build.EDITION_SETTINGS_KEYS.includes(CUT), 'never travels in an edition');
  const wt = fs.readFileSync(path.join(__dirname, '..', 'electron/workspace-transfer.js'), 'utf8');
  const list = wt.slice(wt.indexOf('const TRANSFERABLE_SETTINGS_KEYS'), wt.indexOf(']);', wt.indexOf('const TRANSFERABLE_SETTINGS_KEYS')));
  assert.ok(!list.includes(CUT), 'machine-local');
});

test('cutover: the environment still decides the format for dev and tests', () => {
  writeSettings({ editionSync: true, [CUT]: '2026-10-26T12:00:00.000Z' });
  assert.equal(flags.baseEditionFormat({ SA_TEAM_CAPTURE: '0' }), 1);
  assert.equal(flags.baseEditionFormat({ SA_TEAM_CAPTURE: '1', SA_SERVICE_EDITIONS: '1' }), 2);
  writeSettings({ editionSync: true });
  assert.equal(flags.baseEditionFormat({ SA_TEAM_CAPTURE: '1', SA_SERVICE_EDITIONS: '1' }), 2);
  assert.equal(flags.baseEditionFormat({}), 1);
});
