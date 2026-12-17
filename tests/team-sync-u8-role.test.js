'use strict';

// PLAN-TEAM-SYNC U8 — the streaming-only role and the team capture UI.
//   1. captureScope derivation matrix (owner device, admin/manager teammate,
//      artist/viewer, signed out, unanswered membership, flag off);
//   2. a streaming capturer loses every social sweep / refresh / scheduler /
//      API-connections control in all three layers (CSS list == JS list,
//      dispatcher refusal, Settings rail, palette);
//   3. a reader keeps no capture surface (Connections stays gone);
//   4. the lane escapes user, device and artist names and draws no social
//      control;
//   5. the read-only IPC handlers: flag off answers enabled:false without the
//      manager, DTOs carry no lease id or fence, partitions are [] until U6.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');

const ORG = 'org-1';
const mem = (role, orgId = ORG) => [{ orgId, role }];

test('captureScope matrix: flag off mirrors collectRole exactly (UI unchanged)', async () => {
  const { deriveCaptureScope } = await import(url('adapters/team-capture-adapter.js'));
  for (const editionRole of ['writer', 'reader', 'off']) {
    for (const role of ['owner', 'admin', 'manager', 'viewer', 'artist']) {
      const collectRole = ['owner', 'admin', 'manager'].includes(role) ? 'writer' : 'reader';
      const r = deriveCaptureScope({ enabled: false, collectRole, editionRole, signedIn: true, orgId: ORG, memberships: mem(role) });
      assert.equal(r.scope, collectRole === 'reader' ? 'none' : 'full', `${role}/${editionRole}`);
    }
  }
});

test('captureScope matrix: flag on', async () => {
  const { deriveCaptureScope } = await import(url('adapters/team-capture-adapter.js'));
  const on = (o) => deriveCaptureScope({ enabled: true, signedIn: true, orgId: ORG, ...o }).scope;
  // the owner's device (the evidence writer) keeps everything
  assert.equal(on({ collectRole: 'writer', editionRole: 'writer', memberships: mem('owner') }), 'full');
  // admin / manager on a teammate install = streaming capturer
  assert.equal(on({ collectRole: 'writer', editionRole: 'reader', memberships: mem('admin') }), 'streaming');
  assert.equal(on({ collectRole: 'writer', editionRole: 'reader', memberships: mem('manager') }), 'streaming');
  // artist / viewer (collectRole reader) = none
  assert.equal(on({ collectRole: 'reader', editionRole: 'reader', memberships: mem('artist') }), 'none');
  assert.equal(on({ collectRole: 'reader', editionRole: 'reader', memberships: mem('viewer') }), 'none');
  // a membership in ANOTHER org never makes this Mac a capturer
  assert.equal(on({ collectRole: 'writer', editionRole: 'reader', memberships: mem('admin', 'org-2') }), 'none');
  // membership read did not answer: last confirmed (same org) else none
  assert.equal(on({ collectRole: 'writer', editionRole: 'reader', memberships: null }), 'none');
  assert.equal(on({ collectRole: 'writer', editionRole: 'reader', memberships: null, lastConfirmed: { scope: 'streaming', orgId: ORG } }), 'streaming');
  assert.equal(on({ collectRole: 'writer', editionRole: 'reader', memberships: null, lastConfirmed: { scope: 'streaming', orgId: 'org-2' } }), 'none');
  // edition sync not running: today's gating
  assert.equal(on({ collectRole: 'writer', editionRole: 'off', memberships: mem('manager') }), 'full');
  // signed out: a solo install is the owner's; a former teammate Mac is none
  assert.equal(deriveCaptureScope({ enabled: true, signedIn: false, collectRole: 'writer', editionRole: 'off' }).scope, 'full');
  assert.equal(deriveCaptureScope({ enabled: true, signedIn: false, collectRole: 'writer', editionRole: 'off', lastConfirmed: { scope: 'streaming', orgId: ORG } }).scope, 'none');
  // only a live answer is confirmed (saved)
  assert.equal(deriveCaptureScope({ enabled: true, signedIn: true, orgId: ORG, collectRole: 'writer', editionRole: 'reader', memberships: mem('admin') }).confirmed, true);
});

test('streaming removal list: CSS hide set equals STREAMING_REMOVED_ACTIONS, and it covers sweeps/refresh/scheduler/API', async () => {
  const { STREAMING_REMOVED_ACTIONS } = await import(url('state/collect-role.js'));
  const css = read('renderer/social/styles/02-shell-topbar.css');
  const fromCss = [...css.matchAll(/html\[data-capture-scope="streaming"\] \[data-action="([^"]+)"\]/g)].map((m) => m[1]);
  assert.deepEqual([...fromCss].sort(), [...STREAMING_REMOVED_ACTIONS].sort());
  for (const a of ['content-post-refresh', 'artist-drawer-toggle-auto-scrape', 'connections-connect', 'connections-meta-oauth-start', 'connections-tiktok-oauth-start', 'capture']) {
    assert.ok(STREAMING_REMOVED_ACTIONS.includes(a), a);
  }
  assert.ok(!STREAMING_REMOVED_ACTIONS.includes('team-capture-start'));
  // the bundle carries the rule (css freshness)
  assert.ok(read('renderer/social/styles.css').includes('html[data-capture-scope="streaming"] [data-action="connections-connect"]'));
});

test('dispatcher refusal: only the streaming scope refuses, and team-capture-start passes', async () => {
  const { isRefusedForCaptureScope, socialCaptureOnly, captureScopeOf } = await import(url('state/collect-role.js'));
  const t = (action) => ({ dataset: { action }, closest: () => null });
  assert.equal(isRefusedForCaptureScope('streaming', t('connections-connect')), true);
  assert.equal(isRefusedForCaptureScope('streaming', t('content-post-refresh')), true);
  assert.equal(isRefusedForCaptureScope('streaming', t('team-capture-start')), false);
  assert.equal(isRefusedForCaptureScope('full', t('connections-connect')), false);
  assert.equal(isRefusedForCaptureScope('none', t('connections-connect')), false); // reader layer handles none
  assert.equal(isRefusedForCaptureScope('streaming', { dataset: { action: 'x' }, closest: (s) => (s === '[data-social-capture]' ? {} : null) }), true);
  assert.equal(socialCaptureOnly({ captureScope: 'streaming' }, '<b>x</b>'), '');
  assert.equal(socialCaptureOnly({ captureScope: 'full' }, '<b>x</b>'), '<b>x</b>');
  assert.equal(captureScopeOf({}), 'full');
  const app = read('renderer/social/app.js');
  assert.match(app, /if \(isRefusedForCaptureScope\(state\.captureScope, target\)\) return Promise\.resolve\(\);/);
});

test('Settings: a streaming capturer has no Connections & keys; others keep it', async () => {
  const { renderSettingsSidebar } = await import(url('screens/settings/rail.js'));
  const { settingsSidebarModel } = await import(url('screens/settings/view.js'));
  const streaming = settingsSidebarModel(null, { captureScope: 'streaming', settingsSectionId: 'general' });
  assert.deepEqual(streaming.hidden, ['connections-keys']);
  assert.ok(!renderSettingsSidebar(streaming).includes('data-id="connections-keys"'));
  const full = settingsSidebarModel(null, { captureScope: 'full', settingsSectionId: 'general' });
  assert.equal(full.hidden, undefined);
  assert.ok(renderSettingsSidebar(full).includes('data-id="connections-keys"'));
});

test('palette: the capture verb opens the streaming lane for a capturer, nothing for none', async () => {
  const { cmdkSearch, STREAMING_CAPTURE_ACTION } = await import(url('core/nav-index.js'));
  const ids = (o) => cmdkSearch('capture', o).flat.map((x) => x.id);
  assert.ok(ids({ captureScope: 'full' }).includes('cmd-capture-next'));
  const s = cmdkSearch('capture', { captureScope: 'streaming' }).flat.find((x) => x.id === STREAMING_CAPTURE_ACTION.id);
  assert.ok(s, 'streaming capture entry');
  assert.equal(s.route, 'connections');
  assert.ok(!ids({ captureScope: 'streaming' }).includes('cmd-capture-next'));
  assert.ok(!ids({ captureScope: 'none' }).some((id) => id.startsWith('cmd-capture')));
});

test('reader: Connections is not a destination (unchanged gate)', async () => {
  const { sidebarDestinations } = await import(url('layout/shell.js'));
  const reader = sidebarDestinations({ collectRole: 'reader' }).map((d) => d.id);
  assert.ok(!reader.includes('connections'));
});

function status(services, extra = {}) {
  return { ok: true, enabled: true, available: true, services, fetchedAt: 1, error: null, mine: null, ...extra };
}

test('VM words: held, free, mine, offline, last run', async () => {
  const { buildTeamCaptureVM, OFFLINE_REASON } = await import(url('adapters/team-capture-adapter.js'));
  const now = new Date(2026, 9, 20, 15, 0).getTime();
  const started = new Date(2026, 9, 20, 14, 14).getTime();
  const tue = new Date(2026, 9, 20 - 1, 9, 40).getTime();
  const vm = buildTeamCaptureVM({
    status: status({
      spotify: { holder: { user: 'Zoe', artist: 'Elias', startedAt: started }, lastRun: null },
      apple: { holder: null, lastRun: { user: 'Alec', artist: null, endedAt: tue } },
    }),
    scope: 'streaming', artistId: 'a1', artistName: 'Elias', now,
  });
  const sp = vm.rows.find((r) => r.service === 'spotify');
  assert.equal(sp.line, 'Zoe is capturing Spotify for Elias · started 2:14');
  assert.equal(sp.canStart, false);
  assert.equal(sp.reason, 'Zoe is using the Spotify login');
  const am = vm.rows.find((r) => r.service === 'apple');
  assert.equal(am.line, 'Apple Music · free');
  assert.match(am.sub, /^Last run by Alec, \w{3} 9:40$/);
  assert.equal(am.canStart, true);
  // Four streaming lanes plus the one pitches lock (owner 2026-10-19).
  assert.deepEqual(vm.counts, { running: 1, free: 4 });
  const pl = vm.rows.find((r) => r.service === 'pitches');
  assert.equal(pl.label, 'Pitching');
  assert.equal(pl.canStart, false, 'pitching starts from a pitching site, not this lane');
  const off = buildTeamCaptureVM({ status: { ok: true, enabled: true, available: true, services: {}, error: 'E_LEASE_OFFLINE' }, scope: 'streaming', artistId: 'a1' });
  assert.ok(off.rows.every((r) => !r.canStart && r.reason === OFFLINE_REASON));
  assert.equal(OFFLINE_REASON, 'Can’t reach the team server — captures need it');
  const none = buildTeamCaptureVM({ status: status({}), scope: 'none', artistId: 'a1' });
  assert.ok(none.rows.every((r) => !r.canStart));
  const sync = buildTeamCaptureVM({
    status: status({}), scope: 'streaming', now,
    partitions: { available: true, partitions: [{ artistId: 'a1', service: 'spotify', from: 'Zoe', at: new Date(2026, 9, 20, 10, 2).getTime() }] },
    artistNames: { a1: 'Elias' },
  });
  assert.equal(sync.sync.rows[0].title, 'Elias · Spotify');
  assert.equal(sync.sync.rows[0].line, 'updated from Zoe’s Mac, 10:02');
});

test('lane render: escapes user, device and artist names; draws no social control', async () => {
  const { buildTeamCaptureVM } = await import(url('adapters/team-capture-adapter.js'));
  const { renderTeamCapturePage, renderTeamCaptureStrip } = await import(url('screens/connections/team-capture-view.js'));
  const evil = '<img src=x onerror=alert(1)>';
  const vm = buildTeamCaptureVM({
    status: status({ spotify: { holder: { user: evil, artist: evil, device: evil, startedAt: 1 }, lastRun: { user: evil, endedAt: 2 } } }),
    partitions: { available: true, partitions: [{ artistId: 'a1', service: 'apple', artist: evil, from: evil, at: 3 }] },
    scope: 'streaming', artistId: 'a1', artistName: evil,
  });
  const html = renderTeamCapturePage(vm, { artistName: evil });
  assert.ok(!html.includes('<img'), 'no raw tag');
  assert.ok(html.includes('&lt;img'));
  for (const a of ['connections-connect', 'connections-open-capture', 'data-action="capture"', 'cx:', 'auto-scrape', 'post-refresh', 'status-run']) {
    assert.ok(!html.includes(a), a);
  }
  assert.ok(html.includes('data-action="team-capture-start"'));
  const strip = renderTeamCaptureStrip(vm);
  assert.ok(!strip.includes('<img') && !strip.includes('team-capture-start'));
  assert.equal(renderTeamCaptureStrip({ enabled: false }), '');
  // loading state draws without a VM
  assert.match(renderTeamCapturePage(null, {}), /aria-busy="true"/);
});

// ── IPC (main) ──────────────────────────────────────────────────────────────

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (ch, fn) => handlers.set(ch, fn) };
}
const { CHANNELS } = require(path.resolve(ROOT, 'electron', 'ipc-contract.js'));

test('IPC: flag off answers enabled:false and never touches the manager', async () => {
  const { registerTeamCaptureHandlers } = require(path.resolve(ROOT, 'electron', 'ipc', 'team-capture-handlers.js'));
  const ipc = fakeIpc();
  let touched = 0;
  registerTeamCaptureHandlers({
    ipcMain: ipc, CHANNELS, validateSender: () => {},
    deps: { isEnabled: () => false, getLeaseManager: () => { touched += 1; return null; } },
  });
  const res = await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.STATUS)({ sender: { id: 1 } }, {});
  assert.deepEqual(res, { ok: true, enabled: false, available: false });
  const p = await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.PARTITIONS)({ sender: { id: 1 } }, {});
  assert.deepEqual(p.partitions, []);
  assert.equal(touched, 0);
});

test('IPC: flag on — token-free DTO, refresh, watch per sender, partition stub', async () => {
  const { registerTeamCaptureHandlers } = require(path.resolve(ROOT, 'electron', 'ipc', 'team-capture-handlers.js'));
  const ipc = fakeIpc();
  let refreshed = 0; let watching = 0; let stopped = 0;
  const raw = {
    services: { spotify: { holder: { user: 'Zoe\u0000', device: 'Zoe’s MacBook', artist: 'Elias', startedAt: 10, lastBeatAt: 11, isMe: false, leaseId: 'L', fence: 9 }, lastRun: null } },
    fetchedAt: 5, error: null,
    mine: { service: 'apple', artistId: 'a1', leaseId: 'secret-lease', fence: 4, state: 'live', startedAt: 7, hardCapAt: 8 },
  };
  const mgr = {
    status: () => raw,
    refreshStatus: async () => { refreshed += 1; return raw; },
    watchStatus: () => { watching += 1; return () => { stopped += 1; }; },
  };
  registerTeamCaptureHandlers({ ipcMain: ipc, CHANNELS, validateSender: () => {}, deps: { isEnabled: () => true, getLeaseManager: () => mgr } });
  const ev = { sender: { id: 7 } };
  const res = await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.STATUS)(ev, { refresh: true });
  assert.equal(refreshed, 1);
  assert.equal(res.enabled, true);
  assert.equal(res.services.spotify.holder.user, 'Zoe');
  assert.equal(res.services.apple.holder, null);
  assert.ok(!JSON.stringify(res).includes('secret-lease'));
  assert.ok(!('fence' in res.mine) && !('leaseId' in res.mine));
  assert.equal((await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.WATCH)(ev, { watching: true })).watching, true);
  await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.WATCH)(ev, { watching: true });
  assert.equal(watching, 1, 'one watch per sender');
  await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.WATCH)(ev, { watching: false });
  assert.equal(stopped, 1);
  const p = await ipc.handlers.get(CHANNELS.TEAM_CAPTURE.PARTITIONS)(ev, {});
  assert.equal(p.available, false);
  assert.deepEqual(p.partitions, []);
  // a refused sender answers E_SENDER (the _wrap policy)
  const ipc2 = fakeIpc();
  registerTeamCaptureHandlers({ ipcMain: ipc2, CHANNELS, validateSender: () => { throw new Error('Blocked'); }, deps: { isEnabled: () => true, getLeaseManager: () => mgr } });
  assert.equal((await ipc2.handlers.get(CHANNELS.TEAM_CAPTURE.STATUS)(ev, {})).code, 'E_SENDER');
});

test('IPC: contract, preload mirror and registration agree', () => {
  const preload = read('electron/preload.js');
  for (const [k, ch] of Object.entries(CHANNELS.TEAM_CAPTURE)) {
    assert.ok(preload.includes(`${k}:`) && preload.includes(`'${ch}'`), ch);
  }
  assert.match(preload, /teamCapture: \{/);
  assert.match(read('electron/ipc-handlers.js'), /registerTeamCaptureHandlers\(\{ ipcMain, CHANNELS, validateSender, BrowserWindow \}\)/);
  // read-only: the module never acquires, releases or opens a capture
  const src = read('electron/ipc/team-capture-handlers.js');
  for (const bad of ['.acquire(', '.release(', 'openCapture(', 'CHANNELS.CAPTURE.']) assert.ok(!src.includes(bad), bad);
});
