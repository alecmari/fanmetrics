'use strict';

// 1.7 U11a rev 2 (critic N4) — the menu bar's Friday digest wiring:
// createMenuBar({ enableDigest: true }) defers the first check, probes the
// Mac's role before composing, composes an unknown role as a reader, and
// stop() clears the digest timer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMenuBar } = require('../electron/menubar');

const FRI_0930 = new Date(2026, 9, 2, 9, 30, 0); // local Friday 09:30, the digest is due
const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }];

function harness({ role = 'reader', enableDigest = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-dg-mb-'));
  const delays = [];
  const intervals = [];
  const cleared = [];
  const composed = [];
  const posted = [];
  const order = [];
  class Tray { setImage() {} setTitle() {} setToolTip() {} setContextMenu() {} destroy() {} on() {} }
  class Notification {
    constructor(o) { posted.push(o); }
    static isSupported() { return true; }
    on() {}
    show() {}
  }
  const win = {
    isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {},
    webContents: {
      executeJavaScript: async (js) => {
        if (/collectRole/.test(js)) { order.push('role'); return role; }
        return null;
      },
      send() {}, isLoading: () => false, once() {},
    },
  };
  let id = 0;
  const bar = createMenuBar({
    electron: {
      Tray, Notification,
      Menu: { buildFromTemplate: (t) => ({ items: t }) },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, setTemplateImage() {} }) },
      app: { on() {}, removeListener() {}, focus() {}, quit() {} },
      BrowserWindow: { getFocusedWindow: () => null },
    },
    getMainWindow: () => win,
    openWindow: () => win,
    userDataDir: dir,
    loadSettings: () => ({}),
    writer: (p, d) => fs.writeFileSync(p, d),
    log: { info() {}, warn() {}, debug() {} },
    now: () => FRI_0930,
    enableDigest,
    composeDigest: (args) => {
      order.push('compose');
      composed.push(args);
      return { ok: true, quiet: true, total: 0, lines: [], windowLabel: '7 days to Sep 30', more: { count: 0, note: null, lines: 0, events: 0 } };
    },
    timers: {
      // Probe timeouts never fire (every fake probe answers); the rest queue.
      setTimeout: (fn, ms) => { if (ms === 1500) return 0; id += 1; delays.push({ id, fn, ms }); return id; },
      clearTimeout: (h) => { cleared.push(h); },
      setInterval: () => { id += 1; intervals.push(id); return id; },
      clearInterval: (h) => { cleared.push(h); },
    },
    readers: {
      listArtists: () => ARTISTS,
      headline: () => ({ services: [], followerCards: [] }),
      loadFindings: () => ({ read: true, findings: [] }),
      signature: () => 'sig',
    },
  });
  const settle = () => new Promise((r) => setImmediate(r));
  return { bar, dir, delays, intervals, cleared, composed, posted, order, settle };
}

async function runDigestFirstCheck(h) {
  // The digest timer's first check is the 8 s delayed setTimeout it queued
  // second (after the menu bar's own boot refresh); run only that one.
  const st = h.bar._state;
  assert.ok(st.digest, 'the digest timer is running');
  const first = st.digest._state.first;
  assert.ok(first, 'the first digest check is deferred, not run inside start()');
  const d = h.delays.find((x) => x.id === first);
  assert.equal(d.ms, 8000, 'deferred by FIRST_REFRESH_DELAY_MS');
  const ret = d.fn();
  await ret;
  for (let i = 0; i < 5; i += 1) await h.settle();
  return st.digest._state.last;
}

test('start() composes nothing; the first check probes the role, then composes as a reader', async () => {
  const h = harness({ role: 'reader' });
  h.bar.start();
  assert.equal(h.composed.length, 0, 'nothing composed on the boot path');
  const last = await runDigestFirstCheck(h);
  assert.equal(h.composed.length, 1);
  assert.equal(h.composed[0].role, 'reader');
  assert.deepEqual(h.composed[0].artists, ARTISTS);
  assert.equal(h.composed[0].now, FRI_0930.toISOString());
  assert.deepEqual(h.order.slice(0, 2), ['role', 'compose'], 'the role probe runs before compose');
  assert.equal(last.posted, true);
  assert.equal(h.posted.length, 1);
  h.bar.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('a writer Mac composes as a writer', async () => {
  const h = harness({ role: 'writer' });
  h.bar.start();
  await runDigestFirstCheck(h);
  assert.equal(h.composed[0].role, 'writer');
  h.bar.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('an unknown role (probe answers null) composes as a reader, never a writer', async () => {
  const h = harness({ role: null });
  h.bar.start();
  await runDigestFirstCheck(h);
  assert.equal(h.composed.length, 1);
  assert.equal(h.composed[0].role, 'reader');
  h.bar.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('stop() stops and clears the digest timer', () => {
  const h = harness();
  h.bar.start();
  const dg = h.bar._state.digest;
  const { timer, first } = dg._state;
  h.bar.stop();
  assert.equal(h.bar._state.digest, null);
  assert.equal(dg._state.timer, null);
  assert.equal(dg._state.first, null);
  assert.ok(h.cleared.includes(timer) && h.cleared.includes(first), 'both digest timers cleared');
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('without enableDigest the menu bar starts no digest timer', () => {
  const h = harness({ enableDigest: false });
  h.bar.start();
  assert.equal(h.bar._state.digest, undefined);
  h.bar.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});
