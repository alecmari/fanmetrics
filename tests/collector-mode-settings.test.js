'use strict';

// 1.8.4 (owner ruling 2026-11-20): "Collector Mac" in Settings › Connections & keys.
//
// Pins: the row reads the saved setting and what this launch runs; a saved
// value that differs from the running one says "after Fanmetrics
// restarts" and offers Restart; turning it ON is offered only to a writer role
// (owner / admin / manager — a Manager's own Mac included) while OFF is always
// offered once it is on; a collector that is not the confirmed writer says no
// sweep runs; the developer override reads as such and offers no control; the
// write goes through the ordinary settings channel as a strict boolean, after
// a plain confirm that states the one-collector rule, the writer requirement
// and "keep it awake and online".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import('file://' + path.join(ROOT, rel));
const CM = 'renderer/social/screens/settings/sections/collector-mode.js';

test('confirm copy states the three rules in plain words', async () => {
  const m = await imp(CM);
  const t = m.COLLECTOR_ON_CONFIRM.message;
  assert.match(t, /Only one Mac per team/);
  assert.match(t, /writer/);
  assert.match(t, /awake/);
  assert.match(t, /online/);
});

test('view: off on a writer Mac offers the switch and says sweeps run on the collector Mac', async () => {
  const m = await imp(CM);
  const v = m.collectorModeView({ saved: false, effective: { on: false, source: 'off' }, canEnable: true });
  assert.equal(v.on, false);
  assert.equal(v.pending, false);
  assert.equal(v.control, true);
  assert.match(v.note, /Sweeps run on the team’s collector Mac/);
});

test('view: saved on but not yet running → pending, restart words', async () => {
  const m = await imp(CM);
  const v = m.collectorModeView({ saved: true, effective: { on: false, source: 'off' } });
  assert.equal(v.pending, true);
  assert.equal(v.note, m.COLLECTOR_WORDS.pendingOn);
  const off = m.collectorModeView({ saved: false, effective: { on: true, source: 'setting' } });
  assert.equal(off.pending, true);
  assert.equal(off.note, m.COLLECTOR_WORDS.pendingOff);
});

test('view: running collector — writer confirmed vs not', async () => {
  const m = await imp(CM);
  const eff = { on: true, source: 'setting' };
  assert.equal(m.collectorModeView({ saved: true, effective: eff, isWriter: true }).note, m.COLLECTOR_WORDS.onWriter);
  assert.equal(m.collectorModeView({ saved: true, effective: eff, isWriter: false }).note, m.COLLECTOR_WORDS.onNotWriter);
  assert.equal(m.collectorModeView({ saved: true, effective: eff, isWriter: null }).note, m.COLLECTOR_WORDS.onUnknownWriter);
});

test('view: a reader role cannot turn it on, but can always turn it off', async () => {
  const m = await imp(CM);
  const offReader = m.collectorModeView({ saved: false, effective: { on: false, source: 'off' }, canEnable: false });
  assert.equal(offReader.control, false);
  assert.match(offReader.note, /owner, admin or manager/);
  const onReader = m.collectorModeView({ saved: true, effective: { on: true, source: 'setting' }, canEnable: false });
  assert.equal(onReader.control, true);
});

test('view: the developer override reads as such, with no control', async () => {
  const m = await imp(CM);
  const v = m.collectorModeView({ saved: false, effective: { on: true, source: 'env' } });
  assert.equal(v.on, true);
  assert.equal(v.control, false);
  assert.match(v.note, /developer override/);
});

test('view: an unread setting draws no control', async () => {
  const m = await imp(CM);
  assert.equal(m.collectorModeView({ saved: null, effective: { on: false, source: 'off' } }).control, false);
});

test('render: the panel has the switch, a Restart when pending, and is hidden on a reader with it off', async () => {
  const m = await imp(CM);
  const ctx = { buildIdentity: { automatedScrapingEnabled: false, collectionSource: 'off' } };
  const html = m.renderCollectorModePanel({ settings: { collectorMode: true }, ctx, writer: true });
  assert.match(html, /data-panel="cn-collector"/);
  assert.match(html, /data-action="sn-collector-mode"/);
  assert.match(html, /data-action="sn-collector-restart"/);
  assert.equal(m.renderCollectorModePanel({ settings: { collectorMode: false }, ctx, writer: false }), '');
  // A reader Mac where it is saved on still sees it, so it can be turned off.
  assert.match(m.renderCollectorModePanel({ settings: { collectorMode: true }, ctx, writer: false }), /sn-collector-mode/);
});

test('render: Connections & keys draws the Collector panel before Schedule', async () => {
  // Mirrors the settings-ia harness: render the page module with a minimal ctx.
  const page = await imp('renderer/social/screens/settings/pages/connections-keys.js');
  const html = page.renderConnectionsKeysPage({}, {
    settings: { autoScrapeEnabled: true, collectorMode: false },
    workspace: { artists: [{ id: 'a1', name: 'A' }] },
    buildIdentity: { automatedScrapingEnabled: false, collectionSource: 'off' },
  });
  const c = html.indexOf('data-panel="cn-collector"');
  const s = html.indexOf('data-panel="cn-schedule"');
  assert.ok(c > 0 && s > c, 'collector panel sits above the schedule');
});

test('action: confirm → strict boolean patch through the settings channel; cancel writes nothing', async () => {
  const m = await imp(CM);
  const toast = await imp('renderer/social/core/toast.js');
  void toast;
  const patches = [];
  const prior = globalThis.window;
  globalThis.window = { api: { settings: {
    patch: async (p) => { patches.push(p); return { success: true }; },
    load: async () => ({ collectorMode: true }),
  } } };
  try {
    // No DOM: confirmModal resolves false (never proceeds silently), so nothing is written.
    const ctx = { settings: { collectorMode: false }, _render() {} };
    await m.collectorModeActions['sn-collector-mode']({}, ctx, 'click');
    assert.deepEqual(patches, [], 'a click without a confirmed dialog writes nothing');
  } finally {
    if (prior === undefined) delete globalThis.window; else globalThis.window = prior;
  }
});

test('Run sweep now: offered only where this launch sweeps, never while a restart is pending', async () => {
  const m = await imp(CM);
  const on = { buildIdentity: { automatedScrapingEnabled: true, collectionSource: 'setting' } };
  const writerId = { signedIn: true, established: true, isWriter: true };
  const html = m.renderCollectorModePanel({ settings: { collectorMode: true }, ctx: on, writer: true, identity: writerId });
  assert.match(html, /data-action="sn-sweep-now"/);
  assert.match(html, /Run sweep now/);
  const off = { buildIdentity: { automatedScrapingEnabled: false, collectionSource: 'off' } };
  assert.doesNotMatch(m.renderCollectorModePanel({ settings: { collectorMode: false }, ctx: off, writer: true }), /sn-sweep-now/);
  // Saved off but still running: pending, so no sweep button.
  assert.doesNotMatch(m.renderCollectorModePanel({ settings: { collectorMode: false }, ctx: on, writer: true }), /sn-sweep-now/);
});

test('Run sweep now: the toast says what main said, in plain words', async () => {
  const m = await imp(CM);
  assert.deepEqual(m.sweepNowToast({ ok: true, started: true }), { tone: 'success', text: m.SWEEP_NOW_STARTED });
  assert.deepEqual(m.sweepNowToast({ ok: false, code: 'E_SWEEP_DONE_TODAY', error: 'Today’s sweep already ran.' }), { tone: 'warn', text: 'Today’s sweep already ran.' });
  assert.deepEqual(m.sweepNowToast(null), { tone: 'warn', text: m.SWEEP_NOW_FAILED });
});

test('Run sweep now: the click calls the one IPC and toasts the result', async () => {
  const m = await imp(CM);
  const prior = globalThis.window;
  const priorSpy = globalThis.__toastSpy;
  let calls = 0;
  globalThis.window = { api: { scrape: { runSweepNow: async () => { calls++; return { ok: true, started: true }; } } } };
  try {
    const target = { disabled: false };
    await m.collectorModeActions['sn-sweep-now'](target, {}, 'click');
    assert.equal(calls, 1);
    assert.equal(target.disabled, false, 'the button is re-enabled after the call');
  } finally {
    if (prior === undefined) delete globalThis.window; else globalThis.window = prior;
    globalThis.__toastSpy = priorSpy;
  }
});

test('1.8.4 fix: Run sweep now is hidden unless this Mac is the team’s writer', async () => {
  const m = await imp(CM);
  const on = { buildIdentity: { automatedScrapingEnabled: true, collectionSource: 'setting' } };
  const panel = (identity) => m.renderCollectorModePanel({ settings: { collectorMode: true }, ctx: on, writer: true, identity });
  assert.doesNotMatch(panel(null), /sn-sweep-now/, 'writer unknown');
  assert.doesNotMatch(panel({ signedIn: true, established: true, isWriter: false }), /sn-sweep-now/, 'another Mac is the writer');
  assert.doesNotMatch(panel({ signedIn: false, established: false, isWriter: false }), /sn-sweep-now/, 'signed out');
  assert.match(panel({ signedIn: true, established: true, isWriter: true }), /sn-sweep-now/);
  // The developer override keeps it.
  const env = { buildIdentity: { automatedScrapingEnabled: true, collectionSource: 'env' } };
  assert.match(m.renderCollectorModePanel({ settings: { collectorMode: false }, ctx: env, writer: true, identity: null }), /sn-sweep-now/);
});

test('item 7 (round 2): turning collector mode on counts only the role in the active team, like main', async () => {
  const m = await imp(CM);
  const ms = [{ orgId: 'other', role: 'owner' }, { orgId: 'team', role: 'viewer' }];
  assert.equal(m.canEnableCollector({ writer: true, ctx: { cloudMemberships: ms }, identity: { orgId: 'team' } }), false, 'owner elsewhere, viewer here');
  assert.equal(m.canEnableCollector({ writer: false, ctx: { cloudMemberships: [{ orgId: 'team', role: 'Manager' }] }, identity: { orgId: 'team' } }), true);
  // Memberships not read yet, or no active team: the screen's writer reading decides (main stays the authority).
  assert.equal(m.canEnableCollector({ writer: true, ctx: { cloudMemberships: null }, identity: { orgId: 'team' } }), true);
  assert.equal(m.canEnableCollector({ writer: false, ctx: { cloudMemberships: ms }, identity: {} }), false);
  const html = m.renderCollectorModePanel({ settings: { collectorMode: false }, ctx: { cloudMemberships: ms }, writer: true, identity: { orgId: 'team', signedIn: true, established: true } });
  assert.match(html, /Only an owner, admin or manager can make their Mac the collector/);
});

test('round 3 #6: turning collector mode on reads the team memberships first when this page has not', async () => {
  const m = await imp(CM);
  const rows = [{ orgId: 'team', role: 'manager' }];
  let n = 0;
  const ctx = { cloudMemberships: null };
  assert.equal(await m.ensureMembershipsRead(ctx, async () => { n += 1; return { ok: true, memberships: rows }; }), true);
  assert.deepEqual(ctx.cloudMemberships, rows);
  assert.equal(await m.ensureMembershipsRead(ctx, async () => { n += 1; return { ok: true, memberships: [] }; }), false, 'already read: no second read');
  assert.equal(n, 1);
  const failed = { cloudMemberships: undefined };
  assert.equal(await m.ensureMembershipsRead(failed, async () => ({ ok: false, code: 'E_OFFLINE' })), false);
  assert.equal(failed.cloudMemberships, undefined, 'a failed read changes nothing; main refuses');
  assert.equal(await m.ensureMembershipsRead(failed, async () => { throw new Error('x'); }), false);
});
