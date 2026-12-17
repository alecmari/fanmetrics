'use strict';
// 2026-09-27 optimize-16 w2c — native application menu + per-display Text size
// (electron/app-menu.js). Template shape (no Developer items when packaged),
// zoom step clamp, per-display persistence + re-apply on display change, the
// nav push / menu command handshake, the validate key, and main.js wiring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const M = require('../electron/app-menu');
const { validateSettingsPatch } = require('../electron/shared/validate');
const { CHANNELS } = require('../electron/ipc-contract');

const ROOT = path.join(__dirname, '..');

function walk(items, out = []) {
  for (const it of items || []) {
    out.push(it);
    if (Array.isArray(it.submenu)) walk(it.submenu, out);
  }
  return out;
}

// ── template shape ─────────────────────────────────────────────────────────

test('menu template: Apple-standard top level, Developer only when unpackaged', () => {
  const dev = M.buildMenuTemplate({ isPackaged: false, actions: {} });
  const pkg = M.buildMenuTemplate({ isPackaged: true, actions: {} });
  const tops = (t) => t.map((m) => m.label || m.role);
  // release-18 (shell unit): File sits between the app menu and Edit.
  assert.deepEqual(tops(pkg), ['Fanmetrics', 'File', 'editMenu', 'View', 'Go', 'windowMenu', 'help']);
  assert.deepEqual(tops(dev), ['Fanmetrics', 'File', 'editMenu', 'View', 'Go', 'windowMenu', 'help', 'Developer']);
  const devRoles = ['reload', 'forceReload', 'toggleDevTools'];
  for (const r of devRoles) {
    assert.ok(walk(dev).some((i) => i.role === r), `dev has ${r}`);
    assert.ok(!walk(pkg).some((i) => i.role === r), `packaged has no ${r}`);
  }
  // No Chromium zoom roles anywhere: Text size is the one mechanism.
  for (const t of [dev, pkg]) {
    assert.ok(!walk(t).some((i) => ['zoomIn', 'zoomOut', 'resetZoom', 'viewMenu'].includes(i.role)));
  }
  // Product brand only — never an org/tenant name, never "Electron".
  const s = JSON.stringify(pkg);
  assert.ok(!/Green Door|Electron/i.test(s));
});

test('menu template: app menu, View text size + Room View, Go order', () => {
  const t = M.buildMenuTemplate({ isPackaged: true, actions: {} });
  const all = walk(t);
  const byId = (id) => all.find((i) => i.id === id);
  const app = t[0].submenu;
  assert.equal(app[0].role, 'about');
  assert.equal(byId('app-settings').label, 'Settings…');
  assert.equal(byId('app-settings').accelerator, 'CmdOrCtrl+,');
  for (const r of ['services', 'hide', 'hideOthers', 'unhide', 'quit']) assert.ok(app.some((i) => i.role === r), r);

  assert.equal(byId('text-bigger').accelerator, 'CmdOrCtrl+Plus');
  assert.equal(byId('text-bigger-eq').accelerator, 'CmdOrCtrl+=');
  assert.equal(byId('text-bigger-eq').visible, false);
  assert.equal(byId('text-smaller').accelerator, 'CmdOrCtrl+-');
  assert.equal(byId('text-actual').accelerator, 'CmdOrCtrl+0');
  assert.equal(byId('room-view').accelerator, 'Alt+CmdOrCtrl+R');
  const menu = (label) => t.find((m) => m.label === label);
  assert.ok(menu('View').submenu.some((i) => i.role === 'togglefullscreen'));

  // 2026-09-27 optimize-16 sidebar (second pass): Roster and Ask retire from
  // the tree, Music relabels to Releases, and Pitching folds back into
  // Releases (its own ⌘K door instead — core/nav-index.js's
  // cmd-pitching-open) rather than keeping a top-level Go item.
  const go = menu('Go').submenu.filter((i) => i.id && i.id.startsWith('go-') && !['go-settings', 'go-questions', 'go-status', 'go-connections', 'go-files'].includes(i.id));
  assert.deepEqual(go.map((i) => i.label), ['Today', 'Audience', 'Releases', 'Content', 'Reports', 'Calendar']); // 1.7 U0: + Calendar (⌘6)
  // 2026-09-27 optimize-16: Go › All questions ⇧⌘K (shown, the renderer owns the key).
  const q = menu('Go').submenu.find((i) => i.id === 'go-questions');
  assert.ok(q, 'Go › All questions exists');
  assert.equal(q.label, 'All questions');
  assert.equal(q.accelerator, 'Shift+CmdOrCtrl+K');
  assert.equal(q.registerAccelerator, false);
  go.forEach((i, n) => {
    assert.equal(i.accelerator, `CmdOrCtrl+${n + 1}`);
    // Shown, not registered: the renderer's keydown path owns ⌘1–⌘7.
    assert.equal(i.registerAccelerator, false);
  });
});

test('Go items mirror the sidebar tree exactly (route/seg/section, order)', async () => {
  const { SIDEBAR_TREE } = await import('../renderer/social/layout/shell.js');
  const tree = SIDEBAR_TREE.map((i) => ({ id: i.id, route: i.route, seg: i.seg || null, section: i.section || null }));
  const menu = M.GO_ITEMS.map((i) => ({ id: i.id, route: i.route, seg: i.seg || null, section: i.section || null }));
  assert.deepEqual(menu, tree);
});

test('menu clicks call the matching actions', () => {
  const calls = [];
  const actions = {
    settings: () => calls.push(['settings']),
    go: (item) => calls.push(['go', item.id]),
    textSize: (d) => calls.push(['text', d]),
    roomView: () => calls.push(['room']),
    shortcuts: () => calls.push(['shortcuts']),
  };
  const all = walk(M.buildMenuTemplate({ isPackaged: true, actions }));
  for (const id of ['app-settings', 'text-bigger', 'text-bigger-eq', 'text-smaller', 'text-actual', 'room-view', 'go-audience', 'go-settings', 'help-shortcuts']) {
    all.find((i) => i.id === id).click();
  }
  assert.deepEqual(calls, [
    ['settings'], ['text', 1], ['text', 1], ['text', -1], ['text', 0], ['room'], ['go', 'audience'], ['settings'], ['shortcuts'],
  ]);
});

// ── zoom kernels ───────────────────────────────────────────────────────────

test('stepZoom: steps, clamps at both ends, 0 = Actual Size', () => {
  assert.deepEqual([...M.ZOOM_STEPS], [0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
  assert.equal(M.stepZoom(1, 1), 1.1);
  assert.equal(M.stepZoom(1.1, 1), 1.25);
  assert.equal(M.stepZoom(1, -1), 0.9);
  assert.equal(M.stepZoom(0.9, -1), 0.9);
  assert.equal(M.stepZoom(2, 1), 2);
  assert.equal(M.stepZoom(1.75, 0), 1);
  // Off-ladder values snap first, then step.
  assert.equal(M.stepZoom(1.3, 1), 1.5);
  assert.equal(M.stepZoom(9, 1), 2);
  assert.equal(M.stepZoom(NaN, 1), 1.1);
  assert.equal(M.snapZoom(-1), 1);
  assert.equal(M.snapZoom('1.5'), 1.5);
});

test('readZoomMap / withZoom / zoomForDisplay: clean per-display map', () => {
  const map = M.readZoomMap({ textZoomByDisplay: { 1: 1.25, 2: 3, x: 1.5, 3: '1.1', 4: 1.1 } });
  assert.deepEqual(map, { 1: 1.25, 4: 1.1 });
  assert.equal(M.zoomForDisplay(map, 1), 1.25);
  assert.equal(M.zoomForDisplay(map, 99), 1);
  assert.deepEqual(M.readZoomMap({ textZoomByDisplay: [1] }), {});
  assert.deepEqual(M.withZoom(map, 7, 1.5), { 1: 1.25, 4: 1.1, 7: 1.5 });
  // Actual Size drops the entry.
  assert.deepEqual(M.withZoom(map, 1, 1), { 4: 1.1 });
  assert.equal(M.withZoom(map, 'bad', 1.5), null);
  // Bounded: the oldest entries fall off.
  let m = {};
  for (let i = 0; i < M.ZOOM_MAP_MAX_ENTRIES + 5; i++) m = M.withZoom(m, i, 1.5);
  assert.equal(Object.keys(m).length, M.ZOOM_MAP_MAX_ENTRIES);
  assert.ok(m[String(M.ZOOM_MAP_MAX_ENTRIES + 4)]);
});

test('traffic lights stay on the zoomed y = 35 centreline (G-TL)', () => {
  assert.deepEqual(M.trafficLightPositionFor(1), { x: 10, y: 28 });
  assert.deepEqual(M.trafficLightPositionFor(1.5), { x: 10, y: 46 });
  assert.deepEqual(M.trafficLightPositionFor(0.9), { x: 10, y: 25 });
});

// ── controller over fakes ──────────────────────────────────────────────────

function fakeWorld({ displayId = 1, ready = '1' } = {}) {
  let disk = {};
  const saves = [];
  const sent = [];
  const listeners = {};
  const screenListeners = {};
  const wc = {
    zoom: 1,
    limits: null,
    getZoomFactor() { return this.zoom; },
    setZoomFactor(z) { this.zoom = z; },
    setVisualZoomLevelLimits(a, b) { this.limits = [a, b]; },
    isLoading: () => false,
    executeJavaScript: async () => ready,
    send: (ch, p) => sent.push([ch, p]),
    on: (ev, fn) => { (listeners['wc:' + ev] = listeners['wc:' + ev] || []).push(fn); },
  };
  const win = {
    webContents: wc,
    display: displayId,
    button: null,
    getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
    isDestroyed: () => false,
    show() {}, focus() {},
    setWindowButtonPosition(p) { this.button = p; },
    on: (ev, fn) => { (listeners['win:' + ev] = listeners['win:' + ev] || []).push(fn); },
  };
  const items = {};
  const electron = {
    app: { isPackaged: true },
    screen: {
      getDisplayMatching: () => ({ id: win.display }),
      on: (ev, fn) => { (screenListeners[ev] = screenListeners[ev] || []).push(fn); },
    },
    Menu: {
      buildFromTemplate: (t) => {
        for (const it of walk(t)) if (it.id) items[it.id] = { enabled: true };
        return { template: t, getMenuItemById: (id) => items[id] || null };
      },
      setApplicationMenu: (m) => { electron.installed = m; },
    },
  };
  const ctl = M.createAppMenu({
    electron,
    platform: 'darwin',
    getMainWindow: () => win,
    loadSettings: () => JSON.parse(JSON.stringify(disk)),
    savePartialSettings: async (patch) => {
      validateSettingsPatch(patch); // the same allowlist a renderer patch meets
      saves.push(patch);
      disk = { ...disk, ...patch };
      return { success: true };
    },
    channels: CHANNELS,
    timers: { setTimeout: (fn) => { setImmediate(fn); return 1; }, clearTimeout() {} },
  });
  return { ctl, win, wc, electron, items, saves, sent, listeners, screenListeners, disk: () => disk };
}

test('controller: install sets the application menu; attach pins pinch zoom off', () => {
  const w = fakeWorld();
  w.ctl.install();
  assert.ok(w.electron.installed);
  w.ctl.attachWindow(w.win);
  assert.deepEqual(w.wc.limits, [1, 1]);
  assert.ok(w.listeners['win:moved'] && w.listeners['wc:did-finish-load']);
  // Attaching twice does not double-hook.
  w.ctl.attachWindow(w.win);
  assert.equal(w.listeners['win:moved'].length, 1);
  // Actual Size at 1× is disabled, the ends enabled.
  assert.equal(w.items['text-actual'].enabled, false);
  assert.equal(w.items['text-bigger'].enabled, true);
});

test('controller: text size persists per display and re-applies on display change', async () => {
  const w = fakeWorld({ displayId: 1 });
  w.ctl.install();
  w.ctl.attachWindow(w.win);
  assert.equal(await w.ctl.textSize(1), 1.1);
  assert.equal(await w.ctl.textSize(1), 1.25);
  assert.equal(w.wc.zoom, 1.25);
  assert.deepEqual(w.disk().textZoomByDisplay, { 1: 1.25 });
  assert.deepEqual(w.win.button, { x: 10, y: 37 });

  // Move to display 2 (never sized): Actual Size there.
  w.win.display = 2;
  w.listeners['win:moved'].forEach((fn) => fn());
  assert.equal(w.wc.zoom, 1);
  assert.equal(await w.ctl.textSize(-1), 0.9);
  assert.equal(await w.ctl.textSize(-1), 0.9); // clamped
  assert.equal(w.items['text-smaller'].enabled, false);
  assert.deepEqual(w.disk().textZoomByDisplay, { 1: 1.25, 2: 0.9 });

  // Back to display 1 via a topology change: its own size returns.
  w.win.display = 1;
  w.screenListeners['display-metrics-changed'].forEach((fn) => fn());
  assert.equal(w.wc.zoom, 1.25);

  // Actual Size on display 1 removes its entry.
  assert.equal(await w.ctl.textSize(0), 1);
  assert.deepEqual(w.disk().textZoomByDisplay, { 2: 0.9 });

  // A reload re-applies the stored size.
  w.win.display = 2;
  w.wc.zoom = 1;
  w.listeners['wc:did-finish-load'].forEach((fn) => fn());
  assert.equal(w.wc.zoom, 0.9);
});

test('controller: Go / Settings use the existing nav push; Room View the menu command', async () => {
  const w = fakeWorld();
  w.ctl.install();
  const t = w.electron.installed.template;
  walk(t).find((i) => i.id === 'go-audience').click();
  await new Promise((r) => setImmediate(r));
  walk(t).find((i) => i.id === 'app-settings').click();
  await new Promise((r) => setImmediate(r));
  walk(t).find((i) => i.id === 'room-view').click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(w.sent, [
    [CHANNELS.NAV.OPEN_ARTIST_AT, { artistId: null, route: 'explore', seg: 'audience' }],
    [CHANNELS.NAV.OPEN_ARTIST_AT, { artistId: null, route: 'settings' }],
    [CHANNELS.NAV.MENU_COMMAND, { command: 'room-view' }],
  ]);
});

test('controller: a command waits for the renderer handshake', async () => {
  const w = fakeWorld({ ready: null });
  w.ctl.install();
  w.ctl.menuCommand('shortcuts');
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(w.sent.length, 0);
  w.wc.executeJavaScript = async () => '1';
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(w.sent, [[CHANNELS.NAV.MENU_COMMAND, { command: 'shortcuts' }]]);
});

// ── validate key ───────────────────────────────────────────────────────────

test('validate: textZoomByDisplay accepts only display ids → Text size steps', () => {
  assert.deepEqual(validateSettingsPatch({ textZoomByDisplay: { 1: 1.25, '-3': 0.9 } }).textZoomByDisplay, { 1: 1.25, '-3': 0.9 });
  assert.equal(validateSettingsPatch({ textZoomByDisplay: null }).textZoomByDisplay, null);
  for (const step of M.ZOOM_STEPS) validateSettingsPatch({ textZoomByDisplay: { 1: step } });
  assert.throws(() => validateSettingsPatch({ textZoomByDisplay: { 1: 1.3 } }), /Text size step/);
  assert.throws(() => validateSettingsPatch({ textZoomByDisplay: { 1: '1.25' } }), /Text size step/);
  assert.throws(() => validateSettingsPatch({ textZoomByDisplay: { abc: 1.25 } }), /display id/);
  assert.throws(() => validateSettingsPatch({ textZoomByDisplay: [1.25] }), /must be an object/);
  assert.throws(() => validateSettingsPatch({ textZoomByDisplay: 1.25 }), /must be an object|Unsupported/);
  const many = {};
  for (let i = 0; i <= M.ZOOM_MAP_MAX_ENTRIES; i++) many[i] = 1.5;
  assert.throws(() => validateSettingsPatch({ textZoomByDisplay: many }), /too many/);
});

// ── wiring ─────────────────────────────────────────────────────────────────

test('wiring: main.js installs the menu before the window; preload mirrors the channel', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  const init = main.indexOf("require('./app-menu').initAppMenu(");
  assert.ok(init > 0);
  const firstCreate = main.indexOf('createWindow();', init);
  assert.ok(firstCreate > init, 'menu installed before the first window');
  assert.match(main, /_appMenu\.attachWindow\(mainWindow\)/);
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  assert.match(preload, /MENU_COMMAND:\s*'nav:menu-command'/);
  assert.match(preload, /onMenuCommand:\s*\(cb\)\s*=>\s*_subscribe\(C\.NAV\.MENU_COMMAND, cb\)/);
  assert.equal(CHANNELS.NAV.MENU_COMMAND, 'nav:menu-command');
});
