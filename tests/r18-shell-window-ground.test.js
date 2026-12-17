'use strict';
// release-18 shell unit, fix round 1 — the launch ground follows the app's
// OWN appearance. settings.uiTheme is never written by the renderer, so main
// keeps a mirror of sa_theme's mode + darkTone (electron/window-ground.js) and
// windowBackgroundFor resolves it exactly as renderer/css-loader.js does.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const G = require('../electron/window-ground');
const M = require('../electron/app-menu');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'r18-ground-'));
}

/** Run the probe against a fake localStorage holding `raw` for sa_theme. */
function probe(raw) {
  const ctx = { localStorage: { getItem: (k) => (k === 'sa_theme' ? raw : null) } };
  return vm.runInNewContext(G.GROUND_PROBE_JS, ctx);
}

test('the probe reads sa_theme mode + darkTone only, and survives junk', () => {
  assert.deepEqual({ ...probe(JSON.stringify({ mode: 'dark', darkTone: 'midnight', preset: 'x' })) }, { mode: 'dark', darkTone: 'midnight' });
  assert.deepEqual({ ...probe(null) }, { mode: null });
  assert.equal(probe('{not json'), null);
});

test('sanitizeGround applies css-loader.js fallbacks', () => {
  assert.deepEqual(G.sanitizeGround({ mode: 'dark', darkTone: 'midnight' }), { mode: 'dark', darkTone: 'midnight' });
  assert.deepEqual(G.sanitizeGround({ mode: 'system' }), { mode: 'system', darkTone: 'dusk' });
  assert.deepEqual(G.sanitizeGround({ mode: null }), { mode: 'light', darkTone: 'dusk' });
  assert.deepEqual(G.sanitizeGround({ mode: 'neon', darkTone: 'x' }), { mode: 'light', darkTone: 'dusk' });
  assert.equal(G.sanitizeGround(null), null);
  assert.equal(G.sanitizeGround('dark'), null);
  assert.equal(G.sanitizeGround([]), null);
});

test('save → load round-trips, and an unchanged appearance is not rewritten', () => {
  const dir = tmpDir();
  assert.equal(G.loadGround(dir), null, 'no mirror yet');
  assert.equal(G.saveGround(dir, { mode: 'dark', darkTone: 'dusk' }), true);
  assert.deepEqual(G.loadGround(dir), { mode: 'dark', darkTone: 'dusk' });
  assert.equal(G.saveGround(dir, { mode: 'dark', darkTone: 'dusk' }), false, 'same value: no write');
  assert.equal(G.saveGround(dir, { mode: 'dark', darkTone: 'midnight' }), true);
  assert.deepEqual(G.loadGround(dir), { mode: 'dark', darkTone: 'midnight' });
  fs.writeFileSync(G.groundPath(dir), '{broken');
  assert.equal(G.loadGround(dir), null, 'a corrupt mirror reads as none');
  assert.equal(G.saveGround('', { mode: 'dark' }), false, 'no directory: no write');
});

test('critic repro (a): Dusk on a light Mac launches on the Dusk ground, not light', () => {
  const dir = tmpDir();
  G.saveGround(dir, { mode: 'dark', darkTone: 'dusk' });
  assert.equal(M.windowBackgroundFor({ theme: G.loadGround(dir), systemDark: false }), M.WINDOW_BACKGROUNDS.dark);
  G.saveGround(dir, { mode: 'dark', darkTone: 'midnight' });
  assert.equal(M.windowBackgroundFor({ theme: G.loadGround(dir), systemDark: false }), M.WINDOW_BACKGROUNDS.midnight);
});

test('critic repro (b): a fresh profile on a Dark-mode Mac launches light, as css-loader paints', () => {
  const dir = tmpDir();
  assert.equal(M.windowBackgroundFor({ theme: G.loadGround(dir), systemDark: true }), M.WINDOW_BACKGROUNDS.light);
  // The renderer has no sa_theme yet: the probe says { mode: null } → light.
  G.saveGround(dir, probe(null));
  assert.equal(M.windowBackgroundFor({ theme: G.loadGround(dir), systemDark: true }), M.WINDOW_BACKGROUNDS.light);
  // System on a Dark Mac follows macOS, like css-loader's matchMedia.
  G.saveGround(dir, { mode: 'system' });
  assert.equal(M.windowBackgroundFor({ theme: G.loadGround(dir), systemDark: true }), M.WINDOW_BACKGROUNDS.dark);
});

function fakeWin(result, { destroyed = false } = {}) {
  const listeners = {};
  const wc = {
    executeJavaScript: (js) => (js === G.GROUND_PROBE_JS ? (typeof result === 'function' ? result() : Promise.resolve(result)) : Promise.resolve(null)),
    on: (ev, fn) => { (listeners['wc:' + ev] = listeners['wc:' + ev] || []).push(fn); },
    isDestroyed: () => destroyed,
  };
  return {
    webContents: wc,
    isDestroyed: () => destroyed,
    on: (ev, fn) => { (listeners['win:' + ev] = listeners['win:' + ev] || []).push(fn); },
    listeners,
  };
}

test('captureGround probes the page and persists what it saw', async () => {
  const dir = tmpDir();
  const t = await G.captureGround(fakeWin({ mode: 'dark', darkTone: 'midnight' }), dir);
  assert.deepEqual(t, { mode: 'dark', darkTone: 'midnight' });
  assert.deepEqual(G.loadGround(dir), { mode: 'dark', darkTone: 'midnight' });
});

test('captureGround is bounded and never throws (hung page, rejected probe, destroyed window)', async () => {
  const dir = tmpDir();
  const timers = { setTimeout: (fn) => { setImmediate(fn); return 1; } };
  assert.equal(await G.captureGround(fakeWin(() => new Promise(() => {})), dir, { timers }), null);
  assert.equal(await G.captureGround(fakeWin(() => Promise.reject(new Error('gone'))), dir), null);
  assert.equal(await G.captureGround(fakeWin({ mode: 'dark' }, { destroyed: true }), dir), null);
  assert.equal(await G.captureGround(null, dir), null);
  assert.equal(G.loadGround(dir), null, 'nothing was written');
});

test('trackGround refreshes the mirror on load, focus, blur and close', async () => {
  const dir = tmpDir();
  let theme = { mode: 'light' };
  const win = fakeWin(() => Promise.resolve(theme));
  G.trackGround(win, dir);
  for (const k of ['wc:did-finish-load', 'win:focus', 'win:blur', 'win:close']) {
    assert.ok(win.listeners[k] && win.listeners[k].length === 1, k + ' hooked');
  }
  theme = { mode: 'dark', darkTone: 'dusk' };
  win.listeners['win:blur'][0]();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(G.loadGround(dir), { mode: 'dark', darkTone: 'dusk' });
});

test('main.js reads the mirror for the launch ground and captures it once more at quit', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const quit = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('window-all-closed'"));
  const cap = quit.indexOf("require('./window-ground').captureGround(");
  const sqlite = quit.indexOf('closeSqliteDb()');
  assert.ok(cap > 0 && cap < sqlite, 'captured early in the quit chain, while the page is still alive');
  assert.match(quit, /captureGround\(getMainWindow\(\), app\.getPath\('userData'\), \{ timeoutMs: 300 \}\)/);
});
