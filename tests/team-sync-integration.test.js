'use strict';

// PLAN-TEAM-SYNC integration (single writer after U2-U8):
//   1. flags: SA_TEAM_CAPTURE=1 needs SA_SERVICE_EDITIONS=1 (an inconsistent pair
//      is OFF everywhere: team-capture state, U8 handlers default);
//   2. wiring: the lease manager connects when the edition service starts (with
//      THAT service's relay / identity and serviceEditions seams), the U8
//      handlers get the manager and the partition source, the receiver hears
//      lease status; stop (sign-out) ends a running capture FIRST, then
//      disposes the manager and clears every seam; flag off = pass-through;
//   3. partitionRows: received vs shared, newest wins, local account ids;
//   4. U8 surfaces U7's team.message / team.shareError (escaped).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const teamCapture = require('../electron/capture/team-capture');
const handlers = require('../electron/ipc/team-capture-handlers');
const { createTeamCaptureWiring, partitionRows } = require('../electron/team/team-capture-wiring');
const { CHANNELS } = require('../electron/ipc-contract');

const ON = { SA_TEAM_CAPTURE: '1', SA_SERVICE_EDITIONS: '1' };

// ── 1. flags ────────────────────────────────────────────────────────────────

test('flags: team capture needs service editions; the inconsistent pair is refused (off) with a reason', () => {
  // Release 18 fix round 3: with no environment, RECEIVE (service editions) is
  // on for every install and CAPTURE follows the persisted switch (off here).
  assert.deepEqual(teamCapture.teamCaptureFlags({}), { enabled: false, serviceEditions: true, inconsistent: false, reason: null });
  // Review F3: both or neither - service editions alone are refused too.
  const alone = teamCapture.teamCaptureFlags({ SA_SERVICE_EDITIONS: '1' });
  assert.deepEqual([alone.enabled, alone.serviceEditions, alone.inconsistent], [false, false, true]);
  assert.deepEqual(teamCapture.teamCaptureFlags(ON), { enabled: true, serviceEditions: true, inconsistent: false, reason: null });
  const bad = teamCapture.teamCaptureFlags({ SA_TEAM_CAPTURE: '1' });
  assert.equal(bad.enabled, false);
  assert.equal(bad.inconsistent, true);
  assert.match(bad.reason, /SA_TEAM_CAPTURE=1 needs SA_SERVICE_EDITIONS=1/);
});

test('flags: the U8 handlers and the capture lock read the same rule from the environment', async () => {
  const fakeIpc = () => { const h = new Map(); return { h, handle: (c, f) => h.set(c, f) }; };
  const status = async () => {
    const ipc = fakeIpc();
    handlers.registerTeamCaptureHandlers({ ipcMain: ipc, CHANNELS, validateSender: () => {} });
    return ipc.h.get(CHANNELS.TEAM_CAPTURE.STATUS)({ sender: { id: 1 } }, {});
  };
  try {
    process.env.SA_TEAM_CAPTURE = '1';
    assert.equal((await status()).enabled, false, 'team capture alone is refused');
    teamCapture._resetForTests();
    assert.equal(teamCapture.installTeamCapture({}), false);
    process.env.SA_SERVICE_EDITIONS = '1';
    assert.equal((await status()).enabled, true);
    teamCapture._resetForTests();
    assert.equal(teamCapture.teamConfig().enabled, true);
  } finally {
    delete process.env.SA_TEAM_CAPTURE;
    delete process.env.SA_SERVICE_EDITIONS;
    teamCapture._resetForTests();
    handlers.setTeamCaptureLeaseManager(null);
    handlers.setTeamCapturePartitionSource(null);
  }
});

// ── 2. wiring ───────────────────────────────────────────────────────────────

function fakeEditionService() {
  const calls = [];
  const se = {
    publishNow: async (partition, lease) => { calls.push(['publishNow', partition, lease && lease.leaseId]); return { ok: true, status: 'committed', seq: 2 }; },
    catchUpPartition: async (partition, lease) => { calls.push(['catchUp', partition, lease && lease.artistId]); return { ok: true }; },
    resolveArtistId: async (accountId) => { calls.push(['resolve', accountId]); return 'uuid-mel'; },
    noteLeaseStatus: (st) => { calls.push(['noteLeaseStatus', !!st]); },
    status: () => ({
      receiver: { byPartition: { 'artist:acc-mel:apple': { partition: 'artist:acc-mel:apple', appliedAt: '2026-10-19T10:00:00.000Z', senderDeviceId: 'dev-zoe', lastError: null } } },
      publisher: { partitions: {} },
    }),
  };
  const svc = {
    serviceEditions: se,
    started: 0,
    stopped: 0,
    start: async () => { svc.started += 1; calls.push(['start']); },
    stop: () => { svc.stopped += 1; calls.push(['stop']); return Promise.resolve(); },
    status: () => ({ deviceLabels: { 'dev-zoe': 'Zoe’s MacBook' } }),
  };
  return { svc, se, calls };
}

function fakeManager() {
  const listeners = new Map();
  const m = {
    disposed: 0,
    status: () => ({ services: {}, fetchedAt: 1, error: null, mine: null }),
    on: (ev, fn) => { listeners.set(ev, fn); return () => listeners.delete(ev); },
    emit: (ev, p) => { const f = listeners.get(ev); if (f) f(p); },
    listeners,
    dispose: async () => { m.disposed += 1; },
    current: () => null,
  };
  return m;
}

test('wiring: start connects the lock to THIS service; the U8 handlers get the manager + partitions; stop ends the capture, then disposes and clears', async () => {
  teamCapture._resetForTests();
  const { svc, calls } = fakeEditionService();
  const mgr = fakeManager();
  const order = [];
  const relay = { rpc: async () => null };
  const getContext = async () => ({ signedIn: true, orgId: 'org', installId: 'inst' });
  // connectLeaseRelay builds the manager from relay/getContext; the fake stands in.
  const tc = {
    ...teamCapture,
    connectLeaseRelay: (opts) => { order.push(['connect', opts.relay === relay, opts.getContext === getContext]); return teamCapture.connectLeaseRelay({ ...opts, manager: mgr }); },
  };
  const host = { endTeamCapture: async () => { order.push(['endTeamCapture', teamCapture.teamConfig().lease === mgr]); return true; } };
  const w = createTeamCaptureWiring({ teamCapture: tc, handlers, captureHost: () => host, env: ON });
  const wrapped = w.wrapService(svc, { relay, getContext });
  assert.notEqual(wrapped, svc);
  assert.equal(handlers._registry.manager, null);
  await wrapped.start();
  assert.equal(w.connected(), true);
  assert.deepEqual(order[0], ['connect', true, true]);
  assert.equal(teamCapture.teamConfig().lease, mgr);
  assert.equal(handlers._registry.manager, mgr);
  assert.equal(teamCapture.teamLockApplies('spotify'), true);
  // The capture-host seams call through to serviceEditions.
  const cfg = teamCapture.teamConfig();
  assert.equal(await cfg.resolveArtistId('acc-mel'), 'uuid-mel');
  await cfg.catchUp('artist:acc-mel:spotify', { artistId: 'uuid-mel' });
  await cfg.servicePublisher.publishNow('artist:acc-mel:spotify', { leaseId: 'L1' });
  assert.deepEqual(calls.slice(1, 4), [['resolve', 'acc-mel'], ['catchUp', 'artist:acc-mel:spotify', 'uuid-mel'], ['publishNow', 'artist:acc-mel:spotify', 'L1']]);
  // Lease status reaches the receiver.
  mgr.emit('status', mgr.status());
  assert.deepEqual(calls[calls.length - 1], ['noteLeaseStatus', true]);
  // The partition source answers with local account ids and device labels.
  const rows = await handlers._registry.partitions();
  assert.deepEqual(rows, [{ artistId: 'acc-mel', service: 'apple', from: 'Zoe’s MacBook', at: Date.parse('2026-10-19T10:00:00.000Z'), state: 'ok' }]);
  assert.deepEqual(rows.map(handlers.partitionDto).map((r) => r.from), ['Zoe’s MacBook']);

  // Sign-out: the capture ends while the lease is still connected, THEN the service stops.
  await wrapped.stop();
  assert.deepEqual(order[1], ['endTeamCapture', true]);
  assert.equal(mgr.disposed, 1);
  assert.equal(teamCapture.teamConfig().lease, null);
  assert.equal(teamCapture.teamConfig().servicePublisher, null);
  assert.equal(teamCapture.teamConfig().catchUp, null);
  assert.equal(teamCapture.teamConfig().resolveArtistId, null);
  assert.equal(handlers._registry.manager, null);
  assert.equal(handlers._registry.partitions, null);
  // Review F3: signed out with the flags on, the lock still applies - service writes are
  // refused in words, never written unleased.
  assert.equal(teamCapture.teamLockApplies('spotify'), true);
  assert.equal(mgr.listeners.size, 0, 'status feed unsubscribed');
  assert.equal(svc.stopped, 1);
  assert.equal(calls[calls.length - 1][0], 'stop');
  assert.equal(w.connected(), false);

  // Signing in again builds a fresh connection.
  const mgr2 = fakeManager();
  const tc2 = { ...teamCapture, connectLeaseRelay: (opts) => teamCapture.connectLeaseRelay({ ...opts, manager: mgr2 }) };
  const w2 = createTeamCaptureWiring({ teamCapture: tc2, handlers, captureHost: () => host, env: ON });
  await w2.wrapService(svc, { relay, getContext }).start();
  assert.equal(teamCapture.teamConfig().lease, mgr2);
  await w2.disconnect();
  teamCapture._resetForTests();
});

test('wiring: flag off or the inconsistent pair = the service passes through untouched; no service editions = no lock', async () => {
  teamCapture._resetForTests();
  const warned = [];
  const log = { warn: (m) => warned.push(m), info() {} };
  for (const env of [{}, { SA_SERVICE_EDITIONS: '1' }, { SA_TEAM_CAPTURE: '1' }]) {
    const { svc } = fakeEditionService();
    const w = createTeamCaptureWiring({ teamCapture, handlers, env, log });
    assert.equal(w.wrapService(svc, {}), svc, JSON.stringify(env));
    assert.equal(w.connect(svc, {}), null);
  }
  assert.ok(warned.some((m) => /needs SA_SERVICE_EDITIONS=1/.test(m)));
  // Flags on, but the service was built without serviceEditions: no manager.
  const { svc } = fakeEditionService();
  delete svc.serviceEditions;
  const w = createTeamCaptureWiring({ teamCapture, handlers, env: ON, log });
  await w.wrapService(svc, {}).start();
  assert.equal(w.connected(), false);
  assert.equal(teamCapture.teamConfig().lease, null);
  assert.ok(warned.some((m) => /service editions are not running/.test(m)));
  teamCapture._resetForTests();
});

test('wiring: disconnect never hangs on a stuck dispose and still clears the seams', async () => {
  teamCapture._resetForTests();
  teamCapture.configureTeamCapture({ enabled: true });
  const stuck = { status: () => ({}), dispose: () => new Promise(() => {}) };
  teamCapture.connectLeaseRelay({ manager: stuck });
  const t0 = Date.now();
  assert.equal(await teamCapture.disconnectLeaseRelay({ disposeTimeoutMs: 30 }), true);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(teamCapture.teamConfig().lease, null);
  assert.equal(await teamCapture.disconnectLeaseRelay(), false, 'idempotent');
  teamCapture._resetForTests();
});

// ── 3. partition rows ───────────────────────────────────────────────────────

test('partitionRows: newest of received / shared wins; errors and waits in words; non-service keys dropped', () => {
  const rows = partitionRows({
    receiver: {
      byPartition: {
        'artist:a:spotify': { appliedAt: '2026-10-19T10:00:00.000Z', senderDeviceId: 'd1', lastError: null },
        'artist:b:apple': { appliedAt: '2026-10-18T10:00:00.000Z', senderDeviceId: 'd2', lastError: { code: 'E_SERVICE_NO_ARTIST' }, waiting: 'artist' },
        'artist:c:amazon': { appliedAt: null, lastError: { code: 'E_EDITION_HASH' }, waiting: null },
        'artist:d': { appliedAt: '2026-10-19T10:00:00.000Z' },
      },
    },
    publisher: {
      partitions: {
        'artist:a:spotify': { state: 'shared', committedAt: '2026-10-19T11:00:00.000Z' },
        'artist:e:pandora': { state: 'not_shared', at: '2026-10-19T12:00:00.000Z', error: { code: 'E_RELAY_OFFLINE' } },
      },
    },
  }, { deviceLabels: { d1: 'Zoe', d2: 'Boss' } });
  const by = Object.fromEntries(rows.map((r) => [`${r.artistId}:${r.service}`, r]));
  assert.deepEqual(by['a:spotify'], { artistId: 'a', service: 'spotify', from: null, at: Date.parse('2026-10-19T11:00:00.000Z'), state: 'ok' }, 'my newer share wins');
  assert.equal(by['b:apple'].state, 'stale');
  assert.equal(by['b:apple'].from, 'Boss');
  assert.equal(by['c:amazon'].state, 'failed');
  assert.equal(by['e:pandora'].state, 'failed');
  assert.ok(!('d:undefined' in by) && rows.every((r) => r.artistId !== 'd'));
  assert.deepEqual(partitionRows(null), []);
});

// ── 4. U8 surfaces U7's words ───────────────────────────────────────────────

test('U8 lane: U7 shareError / end message become an escaped notice; the share failure wins', async () => {
  const { teamCaptureNoticeFrom, buildTeamCaptureVM } = await import(url('adapters/team-capture-adapter.js'));
  const { renderTeamCapturePage, renderTeamCaptureStrip } = await import(url('screens/connections/team-capture-view.js'));
  const { noteTeamCaptureStatus } = await import(url('screens/connections/team-capture-handlers.js'));
  const evil = '<img src=x onerror=alert(1)>';
  assert.equal(teamCaptureNoticeFrom(null), null);
  assert.equal(teamCaptureNoticeFrom({ state: 'closed', platform: 'groover' }), null, 'no team fields, no notice');
  const closed = { state: 'closed', platform: 'spotify', team: { service: 'spotify', message: 'The Spotify capture closed after 5 minutes without activity.', shareError: `Couldn’t reach the team server — nothing was saved. ${evil}` } };
  const n = teamCaptureNoticeFrom(closed, 5);
  assert.deepEqual(n, { service: 'spotify', tone: 'warn', text: `Couldn’t reach the team server — nothing was saved. ${evil}`, at: 5 });
  const ended = teamCaptureNoticeFrom({ state: 'closed', team: { service: 'apple', message: 'A team admin ended this Apple Music capture.' } });
  assert.equal(ended.tone, 'info');
  assert.equal(ended.service, 'apple');

  const status = { ok: true, enabled: true, available: true, services: {}, fetchedAt: 1, error: null, mine: null };
  const vm = buildTeamCaptureVM({ status, scope: 'streaming', artistId: 'a1', notice: n });
  assert.equal(vm.notice.tone, 'warn');
  const html = renderTeamCapturePage(vm, {});
  assert.ok(!html.includes('<img'), 'escaped');
  assert.ok(html.includes('&lt;img'));
  assert.match(html, /class="tcap-notice" role="status" data-tone="warn"/);
  assert.match(renderTeamCaptureStrip(vm), /tcap-notice/);
  assert.equal(buildTeamCaptureVM({ status }).notice, null);
  assert.doesNotMatch(renderTeamCapturePage(buildTeamCaptureVM({ status }), {}), /tcap-notice/);

  // The push handler keeps the notice on state; a new clean streaming run clears it.
  const state = { teamCaptureNotice: null };
  assert.equal(noteTeamCaptureStatus(closed, state), true);
  assert.equal(state.teamCaptureNotice.tone, 'warn');
  assert.equal(noteTeamCaptureStatus(closed, state), false, 'same words: no repaint');
  assert.equal(noteTeamCaptureStatus({ state: 'closed', platform: 'groover' }, state), false);
  assert.ok(state.teamCaptureNotice, 'a pitching close leaves it');
  assert.equal(noteTeamCaptureStatus({ state: 'running', team: { service: 'spotify', shareError: null } }, state), true);
  assert.equal(state.teamCaptureNotice, null);
});

test('protected files are untouched', () => {
  const { execFileSync } = require('child_process');
  const diff = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', 'electron/tos-guard.js', 'electron/capture/contract.js'], { cwd: ROOT }).toString().trim();
  assert.equal(diff, '');
});
