'use strict';

// 1.7 U11a — the Friday digest timer and its IPC handlers.
//   · posts on the set day at/after the set time, once per local day;
//   · missed while asleep: posts once on wake, the same day only;
//   · switched off: nothing; settings validate strictly; handlers never throw.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDigestTimer, digestSettingsOf, isDue } = require('../electron/menubar/digest-timer');
const store = require('../electron/menubar/digest-store');
const { registerDigestHandlers } = require('../electron/ipc/digest-handlers');
const { CHANNELS } = require('../electron/ipc-contract');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-digest-timer-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ } });

// Local-time instants (the timer reads the Mac's own clock).
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
const FRI_0859 = at(2026, 10, 2, 8, 59);
const FRI_0900 = at(2026, 10, 2, 9, 0);
const FRI_1500 = at(2026, 10, 2, 15, 0);
const SAT_0905 = at(2026, 10, 3, 9, 5);

const VM = { ok: true, quiet: false, total: 1, windowLabel: '7 days to Sep 30', lines: [{ kind: 'show', notifyText: 'Delia: Knuckleheads · Sat, Oct 3' }], more: { count: 0, note: null } };

function harness({ settings = {}, vm = VM } = {}) {
  let clock = FRI_0859;
  let file = path.join(BASE, `s-${Math.random().toString(16).slice(2)}.json`);
  const posted = [];
  const pm = { handlers: {}, on(e, f) { this.handlers[e] = f; }, removeListener(e) { delete this.handlers[e]; } };
  const intervals = [];
  const t = createDigestTimer({
    loadSettings: () => settings,
    compose: () => vm,
    storePath: file,
    post: (n) => posted.push(n),
    nowMs: () => clock,
    timers: { setInterval: (f) => { intervals.push(f); return 1; }, clearInterval() {} },
    powerMonitor: pm,
  });
  return { t, posted, pm, intervals, file, set: (ms) => { clock = ms; } };
}

test('defaults: on, Friday, 09:00; bad stored values fall back', () => {
  assert.deepEqual(digestSettingsOf({}), { enabled: true, day: 5, time: '09:00' });
  assert.deepEqual(digestSettingsOf({ digestEnabled: false, digestDay: 9, digestTime: '25:00' }), { enabled: false, day: 5, time: '09:00' });
  assert.equal(isDue(FRI_0859, digestSettingsOf({})), false);
  assert.equal(isDue(FRI_0900, digestSettingsOf({})), true);
  assert.equal(isDue(SAT_0905, digestSettingsOf({})), false);
});

test('posts once at the set time, with the window as subtitle, route today and the digest id beside it', () => {
  const h = harness();
  h.t.start();
  assert.equal(h.posted.length, 0, 'not before 9:00');
  h.set(FRI_0900);
  h.intervals[0]();
  assert.equal(h.posted.length, 1);
  const n = h.posted[0];
  assert.equal(n.subtitle, '7 days to Sep 30');
  assert.equal(n.route, 'today', 'a route the renderer knows (critic C1)');
  assert.match(n.digestId, /^dg-\d{8}-[0-9a-f]{6}$/);
  assert.equal(store.loadDigest(h.file).digestId, n.digestId);
  h.intervals[0]();
  h.set(FRI_1500);
  h.intervals[0]();
  assert.equal(h.posted.length, 1, 'once per day');
  h.t.stop();
  assert.equal(h.pm.handlers.resume, undefined, 'stop removes the resume listener');
});

test('missed while asleep: posts once on wake the same day, never the next day', () => {
  const h = harness();
  h.t.start();
  h.set(FRI_1500); // asleep through 9:00; wakes at 3 pm
  h.pm.handlers.resume();
  h.pm.handlers.resume();
  assert.equal(h.posted.length, 1);

  const h2 = harness();
  h2.t.start();
  h2.set(SAT_0905); // asleep all Friday
  h2.pm.handlers.resume();
  assert.equal(h2.posted.length, 0, 'a missed day is skipped');
});

test('switched off posts nothing; an unreadable compose retries without storing', () => {
  const off = harness({ settings: { digestEnabled: false } });
  off.set(FRI_0900);
  off.t.start();
  assert.equal(off.posted.length, 0);
  const bad = harness({ vm: { ok: false } });
  bad.set(FRI_0900);
  bad.t.start();
  assert.equal(bad.posted.length, 0);
  assert.equal(store.listDigests(bad.file).length, 0);
});

function fakeIpc() {
  const h = {};
  return { h, ipcMain: { handle(ch, fn) { h[ch] = fn; } } };
}

test('handlers: registered on the contract channels, sender-checked, validated, never throw', async () => {
  const { h, ipcMain } = fakeIpc();
  const file = path.join(BASE, 'h.json');
  let saved = {};
  registerDigestHandlers({
    ipcMain, CHANNELS,
    validateSender: (e) => { if (!e || !e.ok) throw new Error('blocked'); },
    deps: { storePath: file, loadSettings: () => saved, savePartialSettings: async (p) => { saved = { ...saved, ...p }; return { success: true }; } },
  });
  for (const k of ['LOAD', 'LIST', 'MARK_SEEN', 'SETTINGS', 'SETTINGS_SET']) assert.equal(typeof h[CHANNELS.DIGEST[k]], 'function', k);
  const ok = { ok: true };
  assert.equal((await h[CHANNELS.DIGEST.LOAD]({ ok: false })).code, 'E_SENDER');
  assert.equal((await h[CHANNELS.DIGEST.LOAD](ok, null)).code, 'E_NONE');
  assert.equal((await h[CHANNELS.DIGEST.LOAD](ok, { digestId: '../x' })).code, 'E_INVALID');
  const rec = store.saveDigest(file, VM, { nowMs: FRI_0900 });
  const vm = await h[CHANNELS.DIGEST.LOAD](ok, { digestId: rec.digestId });
  assert.equal(vm.ok, true);
  assert.equal(vm.lines[0].seenAt, null);
  assert.deepEqual(await h[CHANNELS.DIGEST.MARK_SEEN](ok, { digestId: rec.digestId, lineIndex: 0 }), { ok: true });
  assert.equal((await h[CHANNELS.DIGEST.MARK_SEEN](ok, { digestId: rec.digestId, lineIndex: 'x' })).code, 'E_INVALID');
  assert.equal((await h[CHANNELS.DIGEST.LIST](ok)).length, 1);
  assert.deepEqual(await h[CHANNELS.DIGEST.SETTINGS](ok), { enabled: true, day: 5, time: '09:00' });
  assert.equal((await h[CHANNELS.DIGEST.SETTINGS_SET](ok, { time: '9am' })).code, 'E_INVALID');
  assert.equal((await h[CHANNELS.DIGEST.SETTINGS_SET](ok, { enabled: 'false' })).code, 'E_INVALID');
  assert.equal((await h[CHANNELS.DIGEST.SETTINGS_SET](ok, {})).code, 'E_INVALID');
  assert.deepEqual(await h[CHANNELS.DIGEST.SETTINGS_SET](ok, { enabled: false, day: 1, time: '08:30' }), { ok: true, enabled: false, day: 1, time: '08:30' });
});

// ── revision 1 (critic F5): never on the boot path; role resolved first ─────

test('start() never composes synchronously; the first check is deferred', () => {
  let composed = 0;
  const timeouts = [];
  const file = path.join(BASE, 'defer.json');
  const t = createDigestTimer({
    loadSettings: () => ({}),
    compose: () => { composed += 1; return VM; },
    storePath: file,
    post: () => {},
    nowMs: () => FRI_1500, // due, not yet sent: the old start() composed right here
    timers: { setInterval: () => 1, clearInterval() {}, setTimeout: (f, ms) => { timeouts.push({ f, ms }); return 2; }, clearTimeout() {} },
    firstDelayMs: 8000,
  });
  t.start();
  assert.equal(composed, 0, 'nothing composed inside start()');
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 8000);
  timeouts[0].f();
  assert.equal(composed, 1, 'the deferred first check composes');
  t.stop();
});

test('prepare (the role probe) is awaited before compose; ticks during the wait do not overlap', async () => {
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  let role = null;
  const posted = [];
  const file = path.join(BASE, 'prep.json');
  const t = createDigestTimer({
    loadSettings: () => ({}),
    prepare: async () => { order.push('prepare'); await gate; role = 'reader'; },
    compose: () => { order.push(`compose:${role}`); return VM; },
    storePath: file,
    post: (n) => posted.push(n),
    nowMs: () => FRI_1500,
    timers: { setInterval: () => 1, clearInterval() {}, setTimeout: () => 2, clearTimeout() {} },
  });
  const p = t.check('tick');
  assert.ok(p && typeof p.then === 'function');
  assert.equal(t.check('tick'), null, 'busy while preparing');
  release();
  const res = await p;
  assert.equal(res.posted, true);
  assert.deepEqual(order, ['prepare', 'compose:reader']);
  assert.equal(posted.length, 1);
  assert.equal((await t.check('tick')).why, 'sent');
});

test('a failing prepare still composes (with whatever role is known), once', async () => {
  const file = path.join(BASE, 'prep-fail.json');
  let composed = 0;
  const t = createDigestTimer({
    loadSettings: () => ({}),
    prepare: async () => { throw new Error('window gone'); },
    compose: () => { composed += 1; return VM; },
    storePath: file,
    post: () => {},
    nowMs: () => FRI_1500,
    timers: { setInterval: () => 1, clearInterval() {}, setTimeout: () => 2, clearTimeout() {} },
  });
  assert.equal((await t.check('tick')).posted, true);
  assert.equal(composed, 1);
});
