'use strict';

// Release 18 (sync-flags): the persisted per-install switch settings.teamCapture
// for a packaged app (opened from Finder / at login, so no env vars). Fix round
// 3: it decides CAPTURING only; RECEIVING (service editions, format 2) is on for
// every install with no environment.
//
// Pins:
//   - both-or-neither survives in the environment: env pairs that disagree
//     stay OFF (capture and receive).
//   - the setting path: no env + settings.teamCapture === true → capture on,
//     through every reader (team-capture.teamCaptureFlags, team-capture
//     state.enabled / teamLockApplies); receive is on either way.
//   - env wins: either variable set (even '0') decides alone.
//   - roles (fix round 3): only owner / admin / manager may turn it on (it is
//     about capturing); viewers and artists cannot.
//   - team sync off: a switch left on reads as OFF at launch (fix round 1).
//   - runtime, not import time: the flags are read when asked, after settings load,
//     and the setting is held for the life of the process (a mid-run write waits
//     for a restart).
//   - settings channel: strictly boolean, allow-listed, never transferable.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const flags = require('../electron/v2/sync/team-flags');
const build = require('../electron/v2/sync/edition-build');
const teamCapture = require('../electron/capture/team-capture');

const SAVED = { team: process.env.SA_TEAM_CAPTURE, service: process.env.SA_SERVICE_EDITIONS };
function clearEnv() { delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS; }
function restore() {
  clearEnv();
  if (SAVED.team !== undefined) process.env.SA_TEAM_CAPTURE = SAVED.team;
  if (SAVED.service !== undefined) process.env.SA_SERVICE_EDITIONS = SAVED.service;
  flags._resetForTests();
  teamCapture._resetForTests();
}

test.afterEach(restore);

test('pure resolver: both or neither from the environment, unchanged', () => {
  const r = (env, setting = false) => flags.resolveTeamSyncFlags({ env, setting });
  assert.deepEqual(
    [r({}).enabled, r({}).serviceEditions, r({}).source],
    [false, true, 'default'],
  );
  const both = r({ SA_TEAM_CAPTURE: '1', SA_SERVICE_EDITIONS: '1' });
  assert.equal(both.enabled, true);
  assert.equal(both.serviceEditions, true);
  assert.equal(both.source, 'env');
  const teamOnly = r({ SA_TEAM_CAPTURE: '1' });
  assert.equal(teamOnly.enabled, false);
  assert.equal(teamOnly.serviceEditions, false);
  assert.equal(teamOnly.inconsistent, true);
  assert.match(teamOnly.reason, /SA_TEAM_CAPTURE=1 needs SA_SERVICE_EDITIONS=1/);
  const serviceOnly = r({ SA_SERVICE_EDITIONS: '1' });
  assert.equal(serviceOnly.enabled, false);
  assert.equal(serviceOnly.serviceEditions, false);
  assert.equal(serviceOnly.inconsistent, true);
});

test('setting path: no env + teamCapture on → capture on; receive on either way', () => {
  const on = flags.resolveTeamSyncFlags({ env: {}, setting: true });
  assert.deepEqual(
    { enabled: on.enabled, serviceEditions: on.serviceEditions, inconsistent: on.inconsistent, source: on.source },
    { enabled: true, serviceEditions: true, inconsistent: false, source: 'setting' },
  );
  const off = flags.resolveTeamSyncFlags({ env: {}, setting: false });
  assert.equal(off.enabled, false);
  assert.equal(off.serviceEditions, true, 'fix round 3: receiving never needs the switch');
  // A non-boolean truthy value is not "on".
  assert.equal(flags.resolveTeamSyncFlags({ env: {}, setting: 'true' }).enabled, false);
  assert.equal(flags.resolveTeamSyncFlags({ env: {}, setting: 1 }).enabled, false);
});

test('setting path reaches every reader: team-capture, edition-build, the lock', () => {
  clearEnv();
  flags._setSettingReaderForTests(() => true);
  const tc = teamCapture.teamCaptureFlags();
  assert.equal(tc.enabled, true);
  assert.equal(tc.serviceEditions, true);
  assert.equal(flags.teamSyncFlags().source, 'setting');
  assert.equal(build.serviceEditionsEnabled(), true);
  assert.equal(teamCapture.teamConfig().enabled, true);
  assert.equal(teamCapture.teamLockApplies('spotify'), true);
  assert.equal(teamCapture.teamLockApplies('instagram'), false);

  flags._setSettingReaderForTests(() => false);
  assert.equal(teamCapture.teamCaptureFlags().enabled, false);
  assert.equal(build.serviceEditionsEnabled(), true, 'switch off: this install still receives');
  assert.equal(teamCapture.teamConfig().enabled, false);
  assert.equal(teamCapture.teamLockApplies('spotify'), false);
});

test('env wins over the setting, both ways', () => {
  flags._setSettingReaderForTests(() => true);
  // Explicitly off in the environment: the setting is ignored.
  process.env.SA_TEAM_CAPTURE = '0';
  assert.equal(teamCapture.teamCaptureFlags().enabled, false);
  assert.equal(build.serviceEditionsEnabled(), false);
  assert.equal(flags.teamSyncFlags().source, 'env');
  // One env flag alone is the old inconsistent pair, even with the setting on.
  process.env.SA_TEAM_CAPTURE = '1';
  const half = teamCapture.teamCaptureFlags();
  assert.equal(half.enabled, false);
  assert.equal(half.inconsistent, true);
  assert.equal(build.serviceEditionsEnabled(), false);
  // Both env flags on with the setting off: on.
  process.env.SA_SERVICE_EDITIONS = '1';
  flags._setSettingReaderForTests(() => false);
  assert.equal(teamCapture.teamCaptureFlags().enabled, true);
  assert.equal(build.serviceEditionsEnabled(), true);
  // An explicit env object passed by a caller is honoured the same way.
  assert.equal(build.serviceEditionsEnabled({ SA_SERVICE_EDITIONS: '1', SA_TEAM_CAPTURE: '1' }), true);
  assert.equal(build.serviceEditionsEnabled({ SA_SERVICE_EDITIONS: '1' }), false);
});

test('the setting reader is consulted only when the environment is silent', () => {
  let reads = 0;
  flags._setSettingReaderForTests(() => { reads += 1; return true; });
  process.env.SA_TEAM_CAPTURE = '1';
  process.env.SA_SERVICE_EDITIONS = '1';
  teamCapture.teamCaptureFlags();
  build.serviceEditionsEnabled();
  assert.equal(reads, 0);
  clearEnv();
  teamCapture.teamCaptureFlags();
  assert.equal(reads, 1);
});

test('runtime, not import time: settings are read when asked and held for the process', () => {
  clearEnv();
  // Modules were imported above with the default (unreadable outside Electron)
  // reader. Installing a reader now still takes effect: nothing was captured.
  let value = true;
  let reads = 0;
  flags._setSettingReaderForTests(() => { reads += 1; return value; });
  assert.equal(teamCapture.teamConfig().enabled, true);
  // A write later in the same run does not flip the live flags (no half state
  // mid-run); it waits for the next launch.
  value = false;
  assert.equal(teamCapture.teamConfig().enabled, true);
  assert.equal(build.serviceEditionsEnabled(), true);
  assert.equal(reads, 1);
  // The UI's view of it: effective on, saved off → restart pending.
  const st = flags.teamSyncSwitchState({ env: {}, settingNow: false });
  assert.deepEqual(st, { effective: true, source: 'setting', setting: false, pending: true });
  assert.equal(flags.teamSyncSwitchState({ env: {}, settingNow: true }).pending, false);
});

test('an unreadable settings file reads as OFF and is retried, not latched', () => {
  clearEnv();
  let fail = true;
  flags._setSettingReaderForTests(() => { if (fail) throw new Error('not ready'); return true; });
  assert.equal(teamCapture.teamCaptureFlags().enabled, false);
  fail = false;
  assert.equal(teamCapture.teamCaptureFlags().enabled, true);
});

test('default reader outside Electron fails closed (plain node: no userData)', () => {
  clearEnv();
  flags._resetForTests();
  assert.equal(flags.teamSyncFlags({}).enabled, false, 'capture off');
  assert.equal(build.serviceEditionsEnabled({}), true, 'receive on');
  assert.equal(flags.teamCutoverDone(), false, 'no cutover');
  assert.equal(build.buildFormat({}), 1, 'format 1');
});

test('configureTeamCapture({ enabled }) still pins the lock; reset returns to the flags', () => {
  clearEnv();
  flags._setSettingReaderForTests(() => false);
  teamCapture.configureTeamCapture({ enabled: true });
  assert.equal(teamCapture.teamConfig().enabled, true);
  teamCapture._resetForTests();
  assert.equal(teamCapture.teamConfig().enabled, false);
});

test('installTeamCapture follows the setting at boot', () => {
  clearEnv();
  flags._setSettingReaderForTests(() => false);
  assert.equal(teamCapture.installTeamCapture({}), false);
  teamCapture._resetForTests();
  flags._setSettingReaderForTests(() => true);
  const lines = [];
  assert.equal(teamCapture.installTeamCapture({ log: { info: (m) => lines.push(m) } }), true);
  assert.ok(lines.some((l) => /streaming captures on \(settings\.teamCapture\)/.test(l)));
});

test('roles: only owner, admin and manager may turn it on (capture); viewers and artists cannot', () => {
  for (const r of ['owner', 'admin', 'manager', 'Manager', ' admin ']) {
    assert.equal(flags.canCaptureStreaming(r), true, r);
    assert.equal(flags.canEnableTeamCapture(r), true, r);
  }
  // Fix round 3: receiving no longer needs the switch, so a viewer or an
  // artist is never offered it (the server refuses them a lease anyway).
  for (const r of ['viewer', 'artist', 'Viewer']) {
    assert.equal(flags.canEnableTeamCapture(r), false, r);
    assert.equal(flags.canCaptureStreaming(r), false, r);
  }
  for (const r of ['member', '', null, undefined, 42]) {
    assert.equal(flags.canEnableTeamCapture(r), false, String(r));
    assert.equal(flags.canCaptureStreaming(r), false, String(r));
  }
  // Mirrors the server's sync_authz.is_streaming_role (0012) and org_role (0001).
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/platform-migrations/0012_capture_leases.sql'), 'utf8');
  assert.match(sql, /p_role IN \('owner', 'admin', 'manager'\)/);
  assert.deepEqual([...flags.STREAMING_CAPTURE_ROLES], ['owner', 'admin', 'manager']);
  const roles = fs.readFileSync(path.join(ROOT, 'supabase/platform-migrations/0001_team_platform_foundation.sql'), 'utf8');
  assert.match(roles, /org_role AS ENUM \('owner', 'admin', 'manager', 'artist', 'viewer'\)/);
  assert.deepEqual([...flags.ORG_ROLES].sort(), ['admin', 'artist', 'manager', 'owner', 'viewer']);
});

test('fix round 1: the switch counts only with team sync on (a stranded switch reads OFF at launch)', () => {
  assert.equal(flags.settingWantsTeamCapture({ teamCapture: true, editionSync: true }), true);
  assert.equal(flags.settingWantsTeamCapture({ teamCapture: true, editionSync: false }), false);
  assert.equal(flags.settingWantsTeamCapture({ teamCapture: true }), false);
  assert.equal(flags.settingWantsTeamCapture({ teamCapture: 'true', editionSync: true }), false);
  assert.equal(flags.settingWantsTeamCapture({ teamCapture: false, editionSync: true }), false);
  assert.equal(flags.settingWantsTeamCapture(null), false);
});

test('settings channel: teamCapture is allow-listed, strictly boolean, and never transferable', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.deepEqual(validateSettingsPatch({ teamCapture: true }), { teamCapture: true });
  assert.deepEqual(validateSettingsPatch({ teamCapture: false }), { teamCapture: false });
  assert.throws(() => validateSettingsPatch({ teamCapture: 'true' }), /teamCapture must be a boolean/);
  assert.throws(() => validateSettingsPatch({ teamCapture: 1 }), /teamCapture must be a boolean/);
  const wt = fs.readFileSync(path.join(ROOT, 'electron/workspace-transfer.js'), 'utf8');
  const list = wt.slice(wt.indexOf('const TRANSFERABLE_SETTINGS_KEYS'), wt.indexOf(']);', wt.indexOf('const TRANSFERABLE_SETTINGS_KEYS')));
  assert.ok(!/'teamCapture'/.test(list), 'teamCapture must stay machine-local');
  assert.ok(!build.EDITION_SETTINGS_KEYS.includes('teamCapture'));
});

test('no module captures the flags at import time', () => {
  const files = [
    'electron/capture/team-capture.js',
    'electron/v2/sync/edition-build.js',
    'electron/v2/sync/team-flags.js',
  ];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    // A top-level `const X = teamCaptureFlags(...)` / `serviceEditionsEnabled()` /
    // `teamSyncFlags()` evaluated at load would miss the setting.
    assert.ok(!/^(const|let|var)\s+\w+\s*=\s*(teamCaptureFlags|serviceEditionsEnabled|teamSyncFlags)\(/m.test(src), f);
    assert.ok(!/^\s{2}enabled:\s*teamCaptureFlags\(\)/m.test(src), f);
  }
  // Every direct env read of the two flags lives in team-flags.js alone.
  const offenders = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'node_modules') walk(p); continue; }
      if (!ent.name.endsWith('.js')) continue;
      const src = fs.readFileSync(p, 'utf8');
      if (/env(\.|\[')SA_(TEAM_CAPTURE|SERVICE_EDITIONS)\b/.test(src)) offenders.push(path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, 'electron'));
  assert.deepEqual(offenders, []);
});
