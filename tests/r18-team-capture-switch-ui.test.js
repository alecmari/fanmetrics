'use strict';

// Release 18 (sync-flags): "Streaming captures on this Mac" in Settings › Team
// and in the Welcome join flow.
//
// Pins: who sees the switch (owner / admin / manager, team sync on, connected;
// fix round 3: it is about capturing only, every install receives without it,
// so viewers and artists are not offered it); it stays drawn while saved on or
// running so it can always be turned off; after the team cutover it reads on
// with no control;
// an unread role cannot write it ON; the write is the strict boolean
// settings.teamCapture through the ordinary settings channel; a saved value that
// differs from what this launch runs says "after a restart" (and offers Restart
// only when the build has a relaunch bridge); the Welcome offers it checked for
// a manager or admin, not at all for a viewer, and writes it on Continue.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import('file://' + path.join(ROOT, rel));

const SW = 'renderer/social/screens/settings/sections/team-capture-switch.js';
const TEAM = 'renderer/social/screens/settings/sections/team.js';

function fakeApi({ settings = {}, enabled = false, relaunch = null } = {}) {
  const patches = [];
  const api = {
    settings: {
      load: async () => ({ ...settings }),
      patch: async (p) => { patches.push(p); Object.assign(settings, p); return { success: true, revision: 2 }; },
    },
    teamCapture: { status: async () => ({ ok: true, enabled }) },
  };
  if (relaunch) api.app = { relaunch };
  return { api, patches };
}

async function withWindow(api, fn) {
  const prior = globalThis.window;
  globalThis.window = { api };
  try { return await fn(); } finally {
    if (prior === undefined) delete globalThis.window; else globalThis.window = prior;
  }
}

test('roles: owner, admin and manager may turn it on; viewer, artist and nobody else may not', async () => {
  const s = await imp(SW);
  for (const r of ['owner', 'admin', 'manager', 'MANAGER']) assert.equal(s.canEnableStreamingCapture(r), true, r);
  for (const r of ['viewer', 'artist', 'member', '', null]) assert.equal(s.canEnableStreamingCapture(r), false, String(r));
  for (const r of ['owner', 'admin', 'manager']) assert.equal(s.canUseTeamCapture(r), true, r);
  for (const r of ['viewer', 'artist', 'member', '', null]) assert.equal(s.canUseTeamCapture(r), false, String(r));
  // One set of words for everyone allowed (fix round 3).
  assert.equal(s.teamCaptureCopy('manager').mode, 'capture');
  assert.equal(s.teamCaptureCopy('artist').label, 'Streaming captures on this Mac');
  // Same list as main (electron/v2/sync/team-flags.js).
  const main = require('../electron/v2/sync/team-flags');
  assert.deepEqual([...s.STREAMING_CAPTURE_ROLES], [...main.STREAMING_CAPTURE_ROLES]);
});

test('roleOnThisMac reads the membership of the org this Mac is connected to', async () => {
  const s = await imp(SW);
  const memberships = [{ orgId: 'a', role: 'viewer' }, { orgId: 'b', role: 'Manager' }];
  assert.equal(s.roleOnThisMac({ memberships, orgId: 'b' }), 'manager');
  assert.equal(s.roleOnThisMac({ memberships, orgId: 'a' }), 'viewer');
  assert.equal(s.roleOnThisMac({ memberships, orgId: 'c' }), null);
  assert.equal(s.roleOnThisMac({ memberships: null, orgId: 'b' }), null);
  assert.equal(s.roleOnThisMac({ memberships, orgId: null }), null);
});

test('visibility: capture roles see it; saved on, running or after the cutover, EVERYONE sees it', async () => {
  const s = await imp(SW);
  const ok = { signedIn: true, established: true, editionSyncOn: true, role: 'manager' };
  assert.equal(s.teamCaptureSwitchVisible(ok), true);
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, role: 'owner' }), true, 'the owner’s MacBook can turn it on');
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, role: 'viewer' }), false, 'fix round 3: a viewer receives without it');
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, role: 'artist' }), false);
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, role: null, cutover: true }), true, 'after the cutover it is always shown (on)');
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, role: null }), false);
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, editionSyncOn: false }), false);
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, signedIn: false }), false);
  assert.equal(s.teamCaptureSwitchVisible({ ...ok, established: false }), false);
  // Finding 2: the off switch never disappears while the setting is on.
  for (const lost of [{ editionSyncOn: false }, { signedIn: false }, { established: false }, { role: null }, { role: 'member' }, { role: 'viewer' }]) {
    assert.equal(s.teamCaptureSwitchVisible({ ...ok, ...lost, saved: true }), true, JSON.stringify(lost));
    assert.equal(s.teamCaptureSwitchVisible({ ...ok, ...lost, saved: false, effective: true }), true, 'running: off is offered');
    assert.equal(s.teamCaptureEligible({ ...ok, ...lost }), false);
  }
});

test('view: the switch shows what is saved; a difference from this launch waits for a restart', async () => {
  const s = await imp(SW);
  const L = { locked: false };
  assert.deepEqual(s.teamCaptureSwitchView({ saved: true, effective: true }), { on: true, pending: false, dormant: false, ...L, note: null });
  assert.deepEqual(s.teamCaptureSwitchView({ saved: false, effective: false }), { on: false, pending: false, dormant: false, ...L, note: null });
  assert.deepEqual(s.teamCaptureSwitchView({ saved: true, effective: false }), { on: true, pending: true, dormant: false, ...L, note: s.RESTART_ON_WORDS });
  assert.deepEqual(s.teamCaptureSwitchView({ saved: false, effective: true }), { on: false, pending: true, dormant: false, ...L, note: s.RESTART_OFF_WORDS });
  // Unreadable setting: show what runs, claim nothing pending.
  assert.deepEqual(s.teamCaptureSwitchView({ saved: null, effective: true }), { on: true, pending: false, dormant: false, ...L, note: null });
  // After the team cutover main keeps it on: on and locked, whatever is saved.
  assert.deepEqual(s.teamCaptureSwitchView({ saved: false, effective: true, cutover: true }),
    { on: true, pending: false, dormant: false, locked: true, note: s.CUTOVER_LOCKED_WORDS });
});

test('write: an unread role cannot turn it on (no settings call); a manager writes the strict boolean', async () => {
  const s = await imp(SW);
  const { api, patches } = fakeApi();
  assert.deepEqual(await s.setTeamCaptureSetting(true, { role: 'member' }, api), { ok: false, code: 'E_TEAM_CAPTURE_ROLE' });
  assert.deepEqual(await s.setTeamCaptureSetting(true, { role: null }, api), { ok: false, code: 'E_TEAM_CAPTURE_ROLE' });
  assert.equal(patches.length, 0);
  assert.deepEqual(await s.setTeamCaptureSetting(true, { role: 'manager' }, api), { ok: true });
  assert.deepEqual(patches, [{ teamCapture: true }]);
  // Turning it off never needs a role.
  assert.deepEqual(await s.setTeamCaptureSetting(false, { role: 'viewer' }, api), { ok: true });
  assert.deepEqual(patches[1], { teamCapture: false });
  // The patch channel's refusal is a refusal.
  const refused = { settings: { patch: async () => ({ success: false, code: 'INVALID_PATCH' }) } };
  assert.deepEqual(await s.setTeamCaptureSetting(true, { role: 'admin' }, refused), { ok: false, code: 'INVALID_PATCH' });
});

test('load: saved from settings, effective from TEAM_CAPTURE.STATUS; failures read safely', async () => {
  const s = await imp(SW);
  assert.deepEqual(await s.loadTeamCaptureSwitch(fakeApi({ settings: { teamCapture: true }, enabled: false }).api), { saved: true, effective: false, cutover: false, waiting: null });
  assert.deepEqual(await s.loadTeamCaptureSwitch(fakeApi({ settings: {}, enabled: true }).api), { saved: false, effective: true, cutover: false, waiting: null });
  assert.deepEqual(await s.loadTeamCaptureSwitch(fakeApi({ settings: { teamStreamingCutoverAt: '2026-10-26T12:00:00.000Z' }, enabled: true }).api), { saved: false, effective: true, cutover: true, waiting: null });
  assert.deepEqual(await s.loadTeamCaptureSwitch(fakeApi({ settings: { teamStreamingCutoverAt: 'yes' } }).api), { saved: false, effective: false, cutover: false, waiting: null });
  const broken = { settings: { load: async () => { throw new Error('x'); } }, teamCapture: { status: async () => { throw new Error('y'); } } };
  assert.deepEqual(await s.loadTeamCaptureSwitch(broken), { saved: null, effective: false, cutover: false, waiting: null });
  assert.deepEqual(await s.loadTeamCaptureSwitch(null), { saved: null, effective: false, cutover: false, waiting: null });
  // The renderer key mirrors main's.
  assert.equal(s.TEAM_CUTOVER_SETTING_KEY, require('../electron/v2/sync/team-flags').CUTOVER_KEY);
});

test('relaunch is offered only when the build has the bridge', async () => {
  const s = await imp(SW);
  assert.equal(s.canRelaunch({}), false);
  assert.deepEqual(await s.relaunchApp({}), { ok: false, code: 'E_RELAUNCH_UNAVAILABLE' });
  let asked = 0;
  const api = { app: { relaunch: async () => { asked += 1; } } };
  assert.equal(s.canRelaunch(api), true);
  assert.deepEqual(await s.relaunchApp(api), { ok: true });
  assert.equal(asked, 1);
});

// ── Settings › Team ─────────────────────────────────────────────────────────

function teamVm({ capture = { saved: false, effective: false }, editionSyncEnabled = true } = {}) {
  return {
    editionSyncEnabled,
    team: {
      identity: { available: true, enabled: true, signedIn: true, established: true, loadError: null, orgId: 'org-1' },
      draft: { email: '', role: '' }, busy: false, notice: null, issued: null, error: null, capture,
    },
  };
}

test('Settings › Team: a manager sees the switch with its one-sentence help', async () => {
  const team = await imp(TEAM);
  const s = await imp(SW);
  const html = team.renderTeamSection(teamVm(), { cloudMemberships: [{ orgId: 'org-1', role: 'manager' }] });
  assert.match(html, /data-panel="tm-capture"/);
  assert.match(html, /data-action="sn-team-capture-switch"/);
  assert.match(html, /aria-label="Streaming captures on this Mac"/);
  assert.match(html, /data-on="true"/, 'off now: a click asks for on');
  assert.ok(html.includes(s.TEAM_CAPTURE_HELP.slice(0, 40)));
  assert.doesNotMatch(html, /tm-capture-restart/);
});

test('Settings › Team: hidden for a viewer, with team sync off or an unread role (saved off)', async () => {
  const team = await imp(TEAM);
  const viewer = team.renderTeamSection(teamVm(), { cloudMemberships: [{ orgId: 'org-1', role: 'viewer' }] });
  assert.doesNotMatch(viewer, /tm-capture/, 'fix round 3: a viewer receives without it');
  assert.doesNotMatch(viewer, /Team numbers on this Mac/);
  const syncOff = team.renderTeamSection(teamVm({ editionSyncEnabled: false }), { cloudMemberships: [{ orgId: 'org-1', role: 'owner' }] });
  assert.doesNotMatch(syncOff, /tm-capture/);
  const unread = team.renderTeamSection(teamVm(), { cloudMemberships: null });
  assert.doesNotMatch(unread, /tm-capture/);
  const otherOrg = team.renderTeamSection(teamVm(), { cloudMemberships: [{ orgId: 'org-2', role: 'admin' }] });
  assert.doesNotMatch(otherOrg, /tm-capture/);
});

// Fix round 1, finding 2: saved on, the switch stays reachable to turn OFF after
// team sync is switched off, a sign-out, a demotion or a failed memberships read.
test('Settings › Team: saved on, the off switch survives sync off, sign-out, an unread role and an unconnected org', async () => {
  const team = await imp(TEAM);
  const s = await imp(SW);
  const on = { saved: true, effective: true };
  const owner = { cloudMemberships: [{ orgId: 'org-1', role: 'owner' }] };
  const cases = {
    syncOff: team.renderTeamSection(teamVm({ capture: on, editionSyncEnabled: false }), owner),
    unread: team.renderTeamSection(teamVm({ capture: on }), { cloudMemberships: null }),
  };
  const signedOutVm = teamVm({ capture: on });
  signedOutVm.team.identity = { ...signedOutVm.team.identity, signedIn: false, established: false };
  cases.signedOut = team.renderTeamSection(signedOutVm, owner);
  const unestVm = teamVm({ capture: on });
  unestVm.team.identity = { ...unestVm.team.identity, established: false };
  cases.unestablished = team.renderTeamSection(unestVm, owner);
  const disabledVm = teamVm({ capture: on });
  disabledVm.team.identity = { ...disabledVm.team.identity, enabled: false };
  cases.syncDisabled = team.renderTeamSection(disabledVm, owner);
  for (const [k, html] of Object.entries(cases)) {
    assert.match(html, /data-panel="tm-capture"/, k);
    assert.match(html, /data-action="sn-team-capture-switch"[^>]*data-on="false"|data-on="false"[^>]*data-action="sn-team-capture-switch"/, `${k}: a click asks for OFF`);
    if (k === 'syncOff') {
      // Fix round 2: with sync between Macs off main drops the switch at the
      // next launch, so the row says that, not "not connected".
      assert.doesNotMatch(html, /data-row="tm-capture-offline"/, k);
      assert.ok(html.includes(s.SYNC_OFF_STOP_WORDS), k);
      continue;
    }
    assert.match(html, /data-row="tm-capture-offline"/, k);
    assert.ok(html.includes(s.NOT_CONNECTED_WORDS.slice(0, 40)), k);
  }
  // Saved off and not eligible: nothing is drawn.
  assert.doesNotMatch(team.renderTeamSection(teamVm({ editionSyncEnabled: false }), owner), /tm-capture/);
});

test('Settings › Team: turning it off works outside the team; turning it on there is refused', async () => {
  const team = await imp(TEAM);
  const { api, patches } = fakeApi({ settings: { teamCapture: true } });
  const vm = teamVm({ capture: { saved: true, effective: true }, editionSyncEnabled: false });
  const ctx = { settingsChassis: vm, cloudMemberships: null, _render() {} };
  await withWindow(api, () => team.teamSectionActions['sn-team-capture-switch']({ dataset: { on: 'false' } }, ctx, 'click'));
  assert.deepEqual(patches, [{ teamCapture: false }]);
  assert.equal(ctx.settingsChassis.team.capture.saved, false);
  // Still drawn (running until the restart), with the restart row.
  const after = team.renderTeamSection(ctx.settingsChassis, ctx);
  assert.match(after, /data-row="tm-capture-restart"/);
  // ...and ON is refused while not eligible: no settings call.
  await withWindow(api, () => team.teamSectionActions['sn-team-capture-switch']({ dataset: { on: 'true' } }, ctx, 'click'));
  assert.equal(patches.length, 1);
});

test('Settings › Team: saved on but not running says a restart applies it (quit and reopen without a bridge)', async () => {
  const team = await imp(TEAM);
  const ctx = { cloudMemberships: [{ orgId: 'org-1', role: 'owner' }] };
  const html = await withWindow({}, async () => team.renderTeamSection(teamVm({ capture: { saved: true, effective: false } }), ctx));
  assert.match(html, /data-row="tm-capture-restart"/);
  assert.match(html, /Captures start after Fanmetrics restarts/);
  assert.match(html, /Quit Fanmetrics and open it again/);
  assert.doesNotMatch(html, /sn-team-capture-restart/);
  const withBridge = await withWindow({ app: { relaunch: async () => {} } },
    async () => team.renderTeamSection(teamVm({ capture: { saved: true, effective: false } }), ctx));
  assert.match(withBridge, /data-action="sn-team-capture-restart"/);
});

test('Settings › Team: the switch action writes teamCapture for a manager, never ON for a viewer', async () => {
  const team = await imp(TEAM);
  const { api, patches } = fakeApi();
  const ctx = {
    settingsChassis: teamVm(),
    cloudMemberships: [{ orgId: 'org-1', role: 'manager' }],
    _render() {},
  };
  await withWindow(api, () => team.teamSectionActions['sn-team-capture-switch']({ dataset: { on: 'true' } }, ctx, 'click'));
  assert.deepEqual(patches, [{ teamCapture: true }]);
  assert.equal(ctx.settingsChassis.team.capture.saved, true);
  assert.equal(ctx.settingsChassis.team.capture.busy, false);
  const after = team.renderTeamSection(ctx.settingsChassis, ctx);
  assert.match(after, /Captures start after Fanmetrics restarts/);

  const vctx = { settingsChassis: teamVm(), cloudMemberships: [{ orgId: 'org-1', role: 'viewer' }], _render() {} };
  const v = fakeApi();
  await withWindow(v.api, () => team.teamSectionActions['sn-team-capture-switch']({ dataset: { on: 'true' } }, vctx, 'click'));
  assert.deepEqual(v.patches, [], 'a viewer cannot turn it on');
  assert.notEqual(vctx.settingsChassis.team.capture.saved, true);

  // An unread role never reaches the settings channel.
  const uctx = { settingsChassis: teamVm(), cloudMemberships: [{ orgId: 'org-1', role: 'member' }], _render() {} };
  const u = fakeApi();
  await withWindow(u.api, () => team.teamSectionActions['sn-team-capture-switch']({ dataset: { on: 'true' } }, uctx, 'click'));
  assert.equal(u.patches.length, 0);
});

test('Settings › Team: load reads the saved switch and what this launch runs', async () => {
  const team = await imp(TEAM);
  const { api } = fakeApi({ settings: { teamCapture: true }, enabled: true });
  api.v2 = { identity: { status: async () => ({ ok: true }) } };
  const state = { settingsChassis: {} };
  await withWindow(api, () => team.loadTeamSection(state));
  assert.deepEqual(state.settingsChassis.team.capture, { saved: true, effective: true, cutover: false, waiting: null, busy: false });
});

// ── Welcome › Join ─────────────────────────────────────────────────────────

test('Welcome: offered to a joining owner, admin or manager; checked for admin and manager; never to a viewer or artist', async () => {
  const H = await imp('renderer/social/screens/welcome/index.js');
  const join = (role) => ({ path: 'team', orgId: 'o1', role });
  assert.deepEqual(H.teamCaptureOfferFor(join('manager')), { offered: true, on: true, mode: 'capture' });
  assert.deepEqual(H.teamCaptureOfferFor(join('admin')), { offered: true, on: true, mode: 'capture' });
  assert.deepEqual(H.teamCaptureOfferFor(join('owner')), { offered: true, on: false, mode: 'capture' });
  assert.deepEqual(H.teamCaptureOfferFor(join('viewer')).offered, false);
  assert.deepEqual(H.teamCaptureOfferFor(join('artist')).offered, false);
  assert.deepEqual(H.teamCaptureOfferFor(join('member')).offered, false);
  assert.deepEqual(H.teamCaptureOfferFor({ path: 'fresh', orgId: null, role: 'manager' }).offered, false);
  assert.deepEqual(H.teamCaptureOfferFor({ path: 'team', orgId: null, role: 'manager' }).offered, false);
});

function keepApi(settings = {}) {
  const f = fakeApi({ settings });
  f.api.app = {
    loginItemSet: async () => ({ ok: true }), keepAwakeSet: async () => ({ ok: true }),
    loginItemGet: async () => ({ ok: true, enabled: false, supported: true }), keepAwakeGet: async () => ({ ok: true, enabled: false }),
  };
  return f;
}

test('Welcome: the keep page draws the switch only when offered; Continue saves it; done says restart', async () => {
  const V = await imp('renderer/social/screens/welcome/view.js');
  const A = await imp('renderer/social/adapters/welcome-adapter.js');
  const H = await imp('renderer/social/screens/welcome/index.js');
  const base = { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', orgName: 'Org', role: 'manager' };
  const offered = V.renderWelcome({ ...base, step: 'keep', keep: { ...base.keep, teamCaptureOffered: true, teamCapture: true } }, { artists: [] });
  assert.match(offered, /data-key="teamCapture"/);
  assert.match(offered, /aria-label="Streaming captures on this Mac" data-action="welcome-toggle" data-key="teamCapture"/);
  assert.match(offered, /class="toggle on"[^>]*aria-label="Streaming captures on this Mac"/);
  const notOffered = V.renderWelcome({ ...base, role: 'member', step: 'keep', keep: { ...base.keep, teamCaptureOffered: false } }, { artists: [] });
  assert.doesNotMatch(notOffered, /teamCapture/);
  assert.doesNotMatch(offered, /Team numbers on this Mac/);

  // Continue: login item + keep awake + teamCapture, through fake bridges.
  const { api, patches } = keepApi();
  const ctx = { welcomeFlow: { ...base, step: 'keep', keep: { ...base.keep, loginSupported: true, loginItem: true, keepAwake: true, teamCaptureOffered: true, teamCapturePrior: false, teamCapture: true } }, _render() {} };
  await withWindow(api, () => H.actions['welcome-keep-continue'](null, ctx, 'click'));
  assert.equal(ctx.welcomeFlow.step, 'done', JSON.stringify(ctx.welcomeFlow.notice));
  assert.ok(patches.some((p) => p.teamCapture === true));
  assert.equal(ctx.welcomeFlow.keep.teamCaptureChange, 'on');
  const done = V.renderWelcome(ctx.welcomeFlow, { artists: [] });
  assert.match(done, /Streaming captures start after Fanmetrics restarts/);
  assert.match(done, /Quit it and open it again/);

  // An unread role or a viewer, even with a forged offered flag, never writes it on.
  for (const role of ['member', 'viewer']) {
    const v = keepApi();
    const vctx = { welcomeFlow: { ...base, role, step: 'keep', keep: { ...base.keep, loginSupported: true, teamCaptureOffered: true, teamCapture: true } }, _render() {} };
    await withWindow(v.api, () => H.actions['welcome-keep-continue'](null, vctx, 'click'));
    assert.ok(!v.patches.some((p) => p.teamCapture === true), role);
    assert.notEqual(vctx.welcomeFlow.step, 'done', role);
  }
});

// Fix round 1, finding 5: an earlier run left teamCapture on.
test('Welcome: a profile that already has it on starts checked; unchecking writes OFF; the done page says so', async () => {
  const V = await imp('renderer/social/screens/welcome/view.js');
  const A = await imp('renderer/social/adapters/welcome-adapter.js');
  const H = await imp('renderer/social/screens/welcome/index.js');
  const { api, patches } = keepApi({ teamCapture: true });
  // Enter the keep page through the real step (reads the saved switch).
  const flow = { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', orgName: 'Org', role: 'owner', step: 'sync' };
  const ctx = { welcomeFlow: flow, _render() {} };
  await withWindow(api, () => H.actions['welcome-sync-continue'](null, ctx, 'click'));
  assert.equal(ctx.welcomeFlow.step, 'keep', JSON.stringify(ctx.welcomeFlow.notice));
  assert.equal(ctx.welcomeFlow.keep.teamCapturePrior, true);
  assert.equal(ctx.welcomeFlow.keep.teamCapture, true, 'starts from what the profile holds, even for an owner');
  H.actions['welcome-toggle']({ dataset: { key: 'teamCapture' } }, ctx, 'click');
  assert.equal(ctx.welcomeFlow.keep.teamCapture, false);
  await withWindow(api, () => H.actions['welcome-keep-continue'](null, ctx, 'click'));
  assert.equal(ctx.welcomeFlow.step, 'done', JSON.stringify(ctx.welcomeFlow.notice));
  assert.deepEqual(patches.filter((p) => 'teamCapture' in p), [{ teamCapture: false }]);
  assert.equal(ctx.welcomeFlow.keep.teamCaptureChange, 'off');
  const doneOff = V.renderWelcome(ctx.welcomeFlow, { artists: [] });
  assert.match(doneOff, /Streaming captures here stop going through the team after Fanmetrics restarts/);
  assert.match(doneOff, /This Mac keeps receiving the team’s numbers/);

  // Unchanged (still on): nothing is written.
  const second = keepApi({ teamCapture: true });
  const c2 = { welcomeFlow: { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', role: 'manager', step: 'keep',
    keep: { loginSupported: true, loginItem: true, keepAwake: true, teamCaptureOffered: true, teamCaptureMode: 'capture', teamCapturePrior: true, teamCapture: true, teamCaptureChange: null } }, _render() {} };
  await withWindow(second.api, () => H.actions['welcome-keep-continue'](null, c2, 'click'));
  assert.equal(second.patches.filter((p) => 'teamCapture' in p).length, 0);
  assert.match(V.renderWelcome(c2.welcomeFlow, { artists: [] }), /Streaming captures stay on for this Mac/);
});

test('Welcome: "Not now" writes nothing and the done page tells the truth about the switch', async () => {
  const V = await imp('renderer/social/screens/welcome/view.js');
  const H = await imp('renderer/social/screens/welcome/index.js');
  const A = await imp('renderer/social/adapters/welcome-adapter.js');
  const off = { welcomeFlow: { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', role: 'manager', step: 'keep', keep: { loginItem: true, keepAwake: true, teamCaptureOffered: true, teamCapturePrior: false, teamCapture: true } }, _render() {} };
  H.actions['welcome-keep-skip'](null, off, 'click');
  assert.equal(off.welcomeFlow.keep.teamCapture, false);
  assert.equal(off.welcomeFlow.keep.teamCaptureChange, null);
  assert.doesNotMatch(V.renderWelcome(off.welcomeFlow, { artists: [] }), /Streaming captures/);
  // Left on by an earlier run: "Not now" keeps it, and the done page says it stays on.
  const on = { welcomeFlow: { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', role: 'manager', step: 'keep', keep: { loginItem: true, keepAwake: true, teamCaptureOffered: true, teamCapturePrior: true, teamCapture: false } }, _render() {} };
  H.actions['welcome-keep-skip'](null, on, 'click');
  assert.equal(on.welcomeFlow.keep.teamCapture, true);
  assert.match(V.renderWelcome(on.welcomeFlow, { artists: [] }), /Streaming captures stay on for this Mac/);
});

// ── Fix round 2 ────────────────────────────────────────────────────────────

// Finding 1: main counts the switch only with sync between Macs on
// (team-flags.settingWantsTeamCapture). Saved on with sync off is not "waiting
// for a restart": a restart changes nothing.
test('fix2 F1: view follows main — saved on with sync off is dormant, not pending', async () => {
  const s = await imp(SW);
  const flags = require('../electron/v2/sync/team-flags');
  // Main's own answer for that profile: OFF.
  assert.equal(flags.settingWantsTeamCapture({ teamCapture: true, editionSync: false }), false);
  assert.deepEqual(s.teamCaptureSwitchView({ saved: true, effective: false, role: 'owner', editionSyncOn: false }),
    { on: true, pending: false, dormant: true, locked: false, note: s.SYNC_OFF_WORDS });
  // Running, then sync turned off: the next launch drops it, and says why.
  assert.deepEqual(s.teamCaptureSwitchView({ saved: true, effective: true, role: 'owner', editionSyncOn: false }),
    { on: true, pending: true, dormant: false, locked: false, note: s.SYNC_OFF_STOP_WORDS });
  // Saved off with sync off: nothing to say.
  assert.deepEqual(s.teamCaptureSwitchView({ saved: false, effective: false, editionSyncOn: false }),
    { on: false, pending: false, dormant: false, locked: false, note: null });
  // Sync back on: now a restart applies it.
  assert.equal(s.teamCaptureSwitchView({ saved: true, effective: false, editionSyncOn: true }).pending, true);
});

test('fix2 F1: Settings › Team, saved on with sync off: no Restart, no "not connected", the off switch stays', async () => {
  const team = await imp(TEAM);
  const s = await imp(SW);
  const ctx = { cloudMemberships: [{ orgId: 'org-1', role: 'owner' }] };
  const html = await withWindow({ app: { relaunch: async () => {} } },
    async () => team.renderTeamSection(teamVm({ capture: { saved: true, effective: false }, editionSyncEnabled: false }), ctx));
  assert.match(html, /data-row="tm-capture-sync-off"/);
  assert.ok(html.includes(s.SYNC_OFF_LABEL));
  assert.ok(html.includes(s.SYNC_OFF_WORDS.slice(0, 40)));
  assert.doesNotMatch(html, /data-row="tm-capture-restart"/);
  assert.doesNotMatch(html, /sn-team-capture-restart/);
  assert.doesNotMatch(html, /data-row="tm-capture-offline"/);
  assert.match(html, /data-action="sn-team-capture-switch"[^>]*data-on="false"|data-on="false"[^>]*data-action="sn-team-capture-switch"/);
});

test('fix2 F1: saved on, sync on, signed out and not running: no Restart into a lock that cannot get a turn', async () => {
  const team = await imp(TEAM);
  const vm = teamVm({ capture: { saved: true, effective: false } });
  vm.team.identity = { ...vm.team.identity, signedIn: false, established: false };
  const html = await withWindow({ app: { relaunch: async () => {} } },
    async () => team.renderTeamSection(vm, { cloudMemberships: [{ orgId: 'org-1', role: 'owner' }] }));
  assert.match(html, /data-row="tm-capture-offline"/);
  assert.match(html, /data-row="tm-capture-restart"/);
  assert.doesNotMatch(html, /sn-team-capture-restart/);
  assert.doesNotMatch(html, /Quit Fanmetrics and open it again/);
});

// Fix round 3 (replaces fix round 2's finding 2): every install reads format 2
// and receives service editions whatever the switch says, so no words may
// claim the switch is needed to receive. The switch is only about capturing.
test('fix3: the words never say the switch is needed to receive team numbers', async () => {
  const s = await imp(SW);
  const all = [s.TEAM_CAPTURE_HELP, s.RESTART_ON_WORDS, s.RESTART_OFF_WORDS, s.NOT_CONNECTED_WORDS, s.SYNC_OFF_WORDS,
    s.SYNC_OFF_STOP_WORDS, s.CUTOVER_LOCKED_WORDS, s.ROLE_NOT_ALLOWED_WORDS];
  for (const w of all) {
    assert.doesNotMatch(w, /won.t receive|stops? receiving|needs it on to receive/i, w);
  }
  assert.match(s.TEAM_CAPTURE_HELP, /Every Mac receives the team’s numbers either way/);
  assert.match(s.RESTART_OFF_WORDS, /keeps receiving the team’s numbers/);
  for (const k of ['TEAM_RECEIVE_LABEL', 'TEAM_RECEIVE_HELP', 'RECEIVE_ON_WORDS', 'RECEIVE_OFF_WORDS']) assert.equal(s[k], undefined, k);
  // The Welcome tip and done line carry the same words.
  const V = await imp('renderer/social/screens/welcome/view.js');
  const A = await imp('renderer/social/adapters/welcome-adapter.js');
  const base = { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', step: 'keep' };
  const mgr = V.renderWelcome({ ...base, role: 'manager', keep: { teamCaptureOffered: true, teamCapture: true } }, { artists: [] });
  assert.match(mgr, /Every Mac receives the team’s numbers either way/);
  const off = V.teamCaptureDoneLine({ keep: { teamCaptureChange: 'off' }, canRelaunch: true });
  assert.match(off, /keeps receiving the team’s numbers/);
  assert.doesNotMatch(off, /won.t receive|stops receiving/);
});

test('fix3: Settings › Team after the cutover: on, no control, says why; a viewer saved on is told to turn it off', async () => {
  const team = await imp(TEAM);
  const s = await imp(SW);
  const owner = { cloudMemberships: [{ orgId: 'org-1', role: 'owner' }] };
  const html = team.renderTeamSection(teamVm({ capture: { saved: false, effective: true, cutover: true } }), owner);
  assert.match(html, /data-panel="tm-capture"/);
  assert.doesNotMatch(html, /data-action="sn-team-capture-switch"/, 'no control after the cutover');
  assert.match(html, /class="toggle on"/);
  assert.match(html, /data-row="tm-capture-cutover"/);
  assert.ok(html.includes(s.CUTOVER_LOCKED_WORDS.slice(0, 40)));
  assert.doesNotMatch(html, /tm-capture-restart/);
  // A viewer whose older build saved it on: the off control and the role row.
  const v = team.renderTeamSection(teamVm({ capture: { saved: true, effective: true } }), { cloudMemberships: [{ orgId: 'org-1', role: 'viewer' }] });
  assert.match(v, /data-action="sn-team-capture-switch"[^>]*data-on="false"|data-on="false"[^>]*data-action="sn-team-capture-switch"/);
  assert.match(v, /data-row="tm-capture-role"/);
  assert.doesNotMatch(v, /data-row="tm-capture-offline"/);
  assert.ok(v.includes(s.ROLE_NOT_ALLOWED_WORDS.slice(0, 40)));
});

// Finding 4 (part): Restart runs the normal quit, which cancels a running
// sweep, so it asks first. No DOM here: the confirm resolves false and nothing restarts.
test('fix2 F4: Restart asks first; a declined confirm never relaunches', async () => {
  const team = await imp(TEAM);
  let asked = 0;
  await withWindow({ app: { relaunch: async () => { asked += 1; } } },
    () => team.teamSectionActions['sn-team-capture-restart']({}, {}, 'click'));
  assert.equal(asked, 0);
  const s = await imp(SW);
  assert.match(s.RESTART_CONFIRM.message, /sweep/);
});

// Finding 5: "Use this organization" turns sync between Macs on, but that save
// can fail. The keep page re-reads it and the done page tells the truth.
test('fix2 F5: Welcome with sync between Macs not saved: unchecked, honest done line, no Restart now', async () => {
  const V = await imp('renderer/social/screens/welcome/view.js');
  const A = await imp('renderer/social/adapters/welcome-adapter.js');
  const H = await imp('renderer/social/screens/welcome/index.js');
  const { api, patches } = keepApi({ editionSync: false });
  const flow = { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', orgName: 'Org', role: 'manager', step: 'sync' };
  const ctx = { welcomeFlow: flow, _render() {} };
  await withWindow(api, () => H.actions['welcome-sync-continue'](null, ctx, 'click'));
  assert.equal(ctx.welcomeFlow.step, 'keep', JSON.stringify(ctx.welcomeFlow.notice));
  assert.equal(ctx.welcomeFlow.keep.teamCaptureSyncOn, false);
  assert.equal(ctx.welcomeFlow.keep.teamCapture, false, 'a manager is not pre-checked when it would do nothing');
  assert.match(V.renderWelcome(ctx.welcomeFlow, { artists: [] }), /Needs sync between Macs on/);
  H.actions['welcome-toggle']({ dataset: { key: 'teamCapture' } }, ctx, 'click');
  api.app.relaunch = async () => {};
  await withWindow(api, () => H.actions['welcome-keep-continue'](null, ctx, 'click'));
  assert.equal(ctx.welcomeFlow.step, 'done', JSON.stringify(ctx.welcomeFlow.notice));
  assert.deepEqual(patches.filter((p) => 'teamCapture' in p), [{ teamCapture: true }]);
  const done = V.renderWelcome(ctx.welcomeFlow, { artists: [] });
  assert.match(done, /once sync between Macs is on/);
  assert.doesNotMatch(done, /Streaming captures start after Fanmetrics restarts/);
  assert.doesNotMatch(done, /welcome-restart/);

  // With sync saved on, the manager starts checked as before.
  const ok = keepApi({ editionSync: true });
  const c2 = { welcomeFlow: { ...A.newWelcomeFlow(), path: 'team', orgId: 'o1', role: 'manager', step: 'sync' }, _render() {} };
  await withWindow(ok.api, () => H.actions['welcome-sync-continue'](null, c2, 'click'));
  assert.equal(c2.welcomeFlow.keep.teamCaptureSyncOn, true);
  assert.equal(c2.welcomeFlow.keep.teamCapture, true);
});

test('fix2 F5: "Use this organization" keeps whether sync between Macs was saved', async () => {
  const src = require('fs').readFileSync(path.join(ROOT, 'renderer/social/screens/welcome/index.js'), 'utf8');
  assert.match(src, /flow\.editionSyncOn = await enableEditionSyncOnJoin\(\);/);
});
