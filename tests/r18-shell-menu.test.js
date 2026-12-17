'use strict';
// release-18 shell unit — the File menu, View › Toggle Sidebar / Command
// Palette…, the writer-only disable for a reader, the renderer side of the new
// menu commands, and the theme-aware launch background (electron/app-menu.js,
// electron/main.js, renderer/social/app.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const M = require('../electron/app-menu');
const { CHANNELS } = require('../electron/ipc-contract');

const ROOT = path.join(__dirname, '..');

function walk(items, out = []) {
  for (const it of items || []) {
    out.push(it);
    if (Array.isArray(it.submenu)) walk(it.submenu, out);
  }
  return out;
}

// ── File menu ──────────────────────────────────────────────────────────────

test('File menu: between the app menu and Edit — Import CSV… ⌘I, Export…, separator, Close Window', () => {
  const t = M.buildMenuTemplate({ isPackaged: true, actions: {} });
  assert.equal(t[1].label, 'File');
  assert.equal(t[2].role, 'editMenu');
  const file = t[1].submenu;
  assert.equal(file[0].id, 'file-import');
  assert.equal(file[0].label, 'Import CSV…');
  assert.equal(file[0].accelerator, 'CmdOrCtrl+I');
  // Shown, not registered: the renderer's keydown owns ⌘I.
  assert.equal(file[0].registerAccelerator, false);
  assert.equal(file[1].id, 'file-export');
  assert.equal(file[1].label, 'Export…');
  assert.equal(file[2].type, 'separator');
  // fix round 1: not role 'close' — the guarded action (asks before the last
  // window's close cancels an in-flight sweep).
  assert.equal(file[3].id, 'file-close');
  assert.equal(file[3].role, undefined);
  assert.equal(file[3].label, 'Close Window');
  assert.equal(file[3].accelerator, 'CmdOrCtrl+W');
  assert.equal(file.length, 4);
});

test('View menu: Toggle Sidebar ⌘\\ and Command Palette… ⌘K are shown, never registered (no double fire)', () => {
  const t = M.buildMenuTemplate({ isPackaged: true, actions: {} });
  const view = t.find((m) => m.label === 'View').submenu;
  const sb = view.find((i) => i.id === 'view-sidebar');
  const pal = view.find((i) => i.id === 'view-palette');
  assert.equal(sb.accelerator, 'CmdOrCtrl+\\');
  assert.equal(pal.accelerator, 'CmdOrCtrl+K');
  assert.equal(sb.registerAccelerator, false);
  assert.equal(pal.registerAccelerator, false);
  // No accelerator anywhere in the menu is registered twice.
  const registered = walk(t).filter((i) => i.accelerator && i.registerAccelerator !== false && i.visible !== false).map((i) => i.accelerator);
  assert.equal(new Set(registered).size, registered.length);
});

test('File / View clicks call their actions', () => {
  const calls = [];
  const actions = {
    importCsv: () => calls.push('import'),
    exportReport: () => calls.push('export'),
    palette: () => calls.push('palette'),
    sidebar: () => calls.push('sidebar'),
  };
  const all = walk(M.buildMenuTemplate({ isPackaged: true, actions }));
  for (const id of ['file-import', 'file-export', 'view-palette', 'view-sidebar']) all.find((i) => i.id === id).click();
  assert.deepEqual(calls, ['import', 'export', 'palette', 'sidebar']);
});

// ── controller: commands + writer-only disable ─────────────────────────────

function fakeWorld({ role = 'writer', runActive = false, others = [], response = 0 } = {}) {
  const sent = [];
  const listeners = {};
  const menuListeners = {};
  const state = { role };
  const wc = {
    isLoading: () => false,
    executeJavaScript: async (js) => (js === M.COLLECT_ROLE_JS ? state.role : '1'),
    send: (ch, p) => sent.push([ch, p]),
    on: (ev, fn) => { (listeners['wc:' + ev] = listeners['wc:' + ev] || []).push(fn); },
    getZoomFactor: () => 1,
    setZoomFactor() {},
  };
  const win = {
    webContents: wc,
    getBounds: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    isDestroyed: () => false,
    show() {}, focus() {},
    on: (ev, fn) => { (listeners['win:' + ev] = listeners['win:' + ev] || []).push(fn); },
  };
  win.closed = 0;
  win.close = () => { win.closed += 1; };
  const dialogs = [];
  const items = {};
  const fileMenu = { on: (ev, fn) => { (menuListeners[ev] = menuListeners[ev] || []).push(fn); } };
  const electron = {
    app: { isPackaged: true },
    Menu: {
      buildFromTemplate: (t) => {
        for (const it of walk(t)) if (it.id) items[it.id] = { enabled: true, menu: it.id.startsWith('file-') ? fileMenu : null };
        return { template: t, getMenuItemById: (id) => items[id] || null };
      },
      setApplicationMenu: (m) => { electron.installed = m; },
    },
    BrowserWindow: {
      getFocusedWindow: () => win,
      getAllWindows: () => [win, ...others],
    },
    dialog: {
      showMessageBox: async (w0, opts) => { dialogs.push(opts); return { response }; },
    },
  };
  const ctl = M.createAppMenu({
    electron,
    platform: 'darwin',
    getMainWindow: () => win,
    loadSettings: () => ({}),
    savePartialSettings: async () => ({ success: true }),
    channels: CHANNELS,
    isRunActive: () => runActive,
    timers: { setTimeout: (fn) => { setImmediate(fn); return 1; }, clearTimeout() {} },
  });
  return { ctl, win, wc, electron, items, sent, listeners, menuListeners, state, dialogs };
}

const tick = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test('controller: File and View items push their menu commands over the existing channel', async () => {
  const w = fakeWorld();
  w.ctl.install();
  const all = walk(w.electron.installed.template);
  for (const id of ['file-import', 'file-export', 'view-palette', 'view-sidebar']) {
    all.find((i) => i.id === id).click();
    await tick();
  }
  assert.deepEqual(w.sent, [
    [CHANNELS.NAV.MENU_COMMAND, { command: 'import-csv' }],
    [CHANNELS.NAV.MENU_COMMAND, { command: 'export' }],
    [CHANNELS.NAV.MENU_COMMAND, { command: 'palette' }],
    [CHANNELS.NAV.MENU_COMMAND, { command: 'sidebar' }],
  ]);
});

test('controller: Import CSV… is disabled (not hidden) on a reader Mac and re-enabled for a writer', async () => {
  const w = fakeWorld({ role: 'reader' });
  w.ctl.install();
  w.ctl.attachWindow(w.win);
  // The page loads: the role stamp is read.
  w.listeners['wc:did-finish-load'].forEach((fn) => fn());
  await tick();
  assert.equal(w.items['file-import'].enabled, false);
  assert.notEqual(w.items['file-import'].visible, false);
  // Export is for every role.
  assert.equal(w.items['file-export'].enabled, true);
  // The role changes (a sign-in): opening the File menu re-reads it.
  w.state.role = 'writer';
  assert.ok(w.menuListeners['menu-will-show'], 'File menu re-reads the role when it opens');
  w.menuListeners['menu-will-show'].forEach((fn) => fn());
  await tick();
  assert.equal(w.items['file-import'].enabled, true);
  // Window focus re-reads it too.
  w.state.role = 'reader';
  w.listeners['win:focus'].forEach((fn) => fn());
  await tick();
  assert.equal(w.items['file-import'].enabled, false);
  // An unread stamp (still booting) never flips the state.
  w.state.role = null;
  assert.equal(await w.ctl.refreshRoleItems(), null);
  assert.equal(w.items['file-import'].enabled, false);
});

test('the writer-only menu ids name writer-only renderer actions', async () => {
  const { WRITER_ONLY_ACTIONS } = await import('../renderer/social/state/collect-role.js');
  assert.ok(WRITER_ONLY_ACTIONS.includes('open-import'));
  assert.deepEqual([...M.WRITER_ONLY_MENU_IDS], ['file-import']);
});

// ── renderer side ──────────────────────────────────────────────────────────

test('renderer: the new menu commands reuse the in-app paths', () => {
  const app = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const start = app.indexOf('nav.onMenuCommand((m) => {');
  assert.ok(start > 0);
  assert.match(app.slice(start, start + 2500), /if \(_shellMenuCommand\(cmd\)\) return;/);
  const fn = app.indexOf('function _shellMenuCommand(cmd) {');
  assert.ok(fn > 0);
  const block = app.slice(fn, fn + 1200);
  assert.match(block, /cmd === 'palette'\) \{ _dispatchSynthetic\('palette-open'\)/);
  assert.match(block, /cmd === 'sidebar'\) \{ _toggleSidebarFromShortcut\(\)/);
  assert.match(block, /cmd === 'import-csv'\) \{ _dispatchSynthetic\('open-import'\)/);
  assert.match(block, /cmd === 'export'\) \{ _openReportExport\(\)/);
  // ⌘\ keydown and the menu share one helper (one path, one toggle).
  assert.match(app, /_toggleSidebarFromShortcut\(\)\) event\.preventDefault\(\)/);
  // ⌘I yields to the provenance card on a focused figure.
  assert.match(app, /\.pp-num\[data-pp\]/);
});

// ── window background ──────────────────────────────────────────────────────

test('windowBackgroundFor resolves exactly as css-loader.js does (no mirror = Daylight, System = macOS)', () => {
  const B = M.WINDOW_BACKGROUNDS;
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'light' }, systemDark: true }), B.light);
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'dark' }, systemDark: false }), B.dark);
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'dark', darkTone: 'midnight' } }), B.midnight);
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'system' }, systemDark: true }), B.dark);
  // css-loader: a resolved dark with darkTone midnight is Midnight, System included.
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'system', darkTone: 'midnight' }, systemDark: true }), B.midnight);
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'system', darkTone: 'midnight' }, systemDark: false }), B.light);
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'system' }, systemDark: false }), B.light);
  // Critic repro (b): a fresh profile on a Dark-mode Mac paints light (css-loader
  // falls back to 'light'), so the window must launch light too.
  assert.equal(M.windowBackgroundFor({ theme: null, systemDark: true }), B.light);
  assert.equal(M.windowBackgroundFor({ theme: { mode: 'junk' }, systemDark: true }), B.light);
  assert.equal(M.windowBackgroundFor({ theme: 'dark', systemDark: false }), B.light);
  assert.equal(M.windowBackgroundFor(), B.light);
});

test('windowBackgroundFor matches the page pre-paint grounds (renderer/css-loader.js)', () => {
  const loader = fs.readFileSync(path.join(ROOT, 'renderer/css-loader.js'), 'utf8');
  for (const hex of Object.values(M.WINDOW_BACKGROUNDS)) assert.ok(loader.includes(`'${hex}'`), `${hex} is a css-loader ground`);
});

test('main.js: BrowserWindow backgroundColor is chosen by nativeTheme + stored appearance', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  const i = main.indexOf('mainWindow = new BrowserWindow({');
  const opts = main.slice(i, main.indexOf('webPreferences', i));
  assert.doesNotMatch(opts, /backgroundColor:\s*'#0d1117'/);
  assert.match(opts, /nativeTheme\.shouldUseDarkColors/);
  assert.match(opts, /windowBackgroundFor\(/);
  // fix round 1: main's sa_theme mirror, never settings.uiTheme (the renderer
  // never writes it, so it is always the migration default).
  assert.match(opts, /window-ground'\)\.loadGround\(app\.getPath\('userData'\)\)/);
  assert.doesNotMatch(opts, /uiTheme/);
  assert.match(main, /require\('\.\/window-ground'\)\.trackGround\(mainWindow, app\.getPath\('userData'\)\)/);
  assert.match(main, /window-ground'\)\.captureGround\(getMainWindow\(\), app\.getPath\('userData'\)/);
});

// ── fix round 1 · Close Window asks before stopping a sweep ────────────────

test('Close Window: no run active → closes at once, no question', async () => {
  const w = fakeWorld();
  w.ctl.install();
  assert.equal(await w.ctl.closeWindowGuarded(), true);
  assert.equal(w.win.closed, 1);
  assert.equal(w.dialogs.length, 0);
});

test('Close Window: a run is active on the last window → asks; "Keep window open" keeps it', async () => {
  const w = fakeWorld({ runActive: true, response: 0 });
  w.ctl.install();
  assert.equal(await w.ctl.closeWindowGuarded(), false);
  assert.equal(w.win.closed, 0);
  assert.equal(w.dialogs.length, 1);
  assert.equal(w.dialogs[0].cancelId, 0);
  assert.equal(w.dialogs[0].defaultId, 0);
  assert.deepEqual(w.dialogs[0].buttons, ['Keep window open', 'Close and stop']);
});

test('Close Window: a run is active → "Close and stop" closes', async () => {
  const w = fakeWorld({ runActive: true, response: 1 });
  w.ctl.install();
  assert.equal(await w.ctl.closeWindowGuarded(), true);
  assert.equal(w.win.closed, 1);
});

test('Close Window: another window stays open → no question (window-all-closed will not run)', async () => {
  const other = { isDestroyed: () => false };
  const w = fakeWorld({ runActive: true, others: [other] });
  w.ctl.install();
  assert.equal(await w.ctl.closeWindowGuarded(), true);
  assert.equal(w.dialogs.length, 0);
});

test('Close Window: the menu item runs the guarded action', async () => {
  const w = fakeWorld({ runActive: true, response: 0 });
  w.ctl.install();
  walk(w.electron.installed.template).find((i) => i.id === 'file-close').click();
  await tick();
  assert.equal(w.dialogs.length, 1);
  assert.equal(w.win.closed, 0);
});

test('scraper-runner exposes a read-only hasActiveScrapes() and main wires it to the menu', () => {
  const runner = fs.readFileSync(path.join(ROOT, 'electron/scraper-runner.js'), 'utf8');
  assert.match(runner, /function hasActiveScrapes\(\) \{\n\s*return _activeRuns\.size > 0 \|\| _activeScrapes\.size > 0;\n\}/);
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  assert.match(main, /isRunActive: \(\) => \{\n\s*try \{ return require\('\.\/scraper-runner'\)\.hasActiveScrapes\(\); \}/);
});

// ── fix round 1 · the reader state is right on the first File-menu open ───

test('did-finish-load keeps polling until the role is stamped, then disables Import CSV… for a reader', async () => {
  const w = fakeWorld({ role: null });
  w.ctl.install();
  w.ctl.attachWindow(w.win);
  w.listeners['wc:did-finish-load'].forEach((fn) => fn());
  await tick(4);
  assert.equal(w.items['file-import'].enabled, true, 'not stamped yet: unchanged');
  w.state.role = 'reader';
  await tick(12);
  assert.equal(w.items['file-import'].enabled, false, 'the retry saw the stamp');
});

test('a focus/menu refresh never starts a poll (only the load does)', async () => {
  const w = fakeWorld({ role: null });
  w.ctl.install();
  let probes = 0;
  const orig = w.wc.executeJavaScript;
  w.wc.executeJavaScript = async (js) => { if (js === M.COLLECT_ROLE_JS) probes += 1; return orig(js); };
  await w.ctl.refreshRoleItems();
  await tick(10);
  assert.equal(probes, 1);
});

// ── fix round 1 · the menu cannot open things over a confirm or the palette ─

function confirmDoc({ confirm = false } = {}) {
  const backdrop = { classList: { contains: (c) => c === 'sa-confirm-backdrop' } };
  const root = { id: 'sa-confirm-root', children: confirm ? [backdrop] : [] };
  return {
    getElementById: (id) => (id === 'sa-confirm-root' ? root : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    body: { children: [] },
    activeElement: null,
  };
}

function withDoc(doc, fn) {
  const prev = globalThis.document;
  globalThis.document = doc;
  try { return fn(); } finally {
    if (prev === undefined) delete globalThis.document; else globalThis.document = prev;
  }
}

test('renderer: palette / import-csv / sidebar / export menu commands are refused while a confirm is up', async () => {
  const app = await import('file://' + path.join(ROOT, 'renderer/social/app.js'));
  const { state } = await import('file://' + path.join(ROOT, 'renderer/social/state/index.js'));
  const prevImport = state.importState;
  const prevPalette = state.palette;
  try {
    state.palette = null;
    for (const cmd of ['palette', 'import-csv', 'sidebar', 'export']) {
      assert.equal(withDoc(confirmDoc({ confirm: true }), () => app._shellMenuCommandForTest(cmd)), true, cmd + ' is one of ours');
    }
    assert.ok(!(state.palette && state.palette.open), 'the palette did not open behind the confirm');
    assert.ok(!(state.importState && state.importState.open && state.importState !== prevImport), 'Import did not open behind the confirm');
    // Not one of the four: left to the existing branches.
    assert.equal(withDoc(confirmDoc({ confirm: true }), () => app._shellMenuCommandForTest('help')), false);
  } finally {
    state.importState = prevImport;
    state.palette = prevPalette;
  }
});

test('renderer: the four menu commands are refused while the palette owns the keyboard', async () => {
  const fsrc = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const i = fsrc.indexOf('function _shellMenuCommand(cmd) {');
  const body = fsrc.slice(i, fsrc.indexOf('\n}\n', i));
  const guardConfirm = body.indexOf('if (_liveConfirmDialog()) return true;');
  const guardPalette = body.indexOf('if (state.palette && state.palette.open) return true;');
  const firstRun = body.indexOf('_dispatchSynthetic(');
  assert.ok(guardConfirm > 0 && guardPalette > 0 && firstRun > 0);
  assert.ok(guardConfirm < firstRun && guardPalette < firstRun, 'both guards run before any command');
});

test('renderer: with a confirm up, ⌘K / ⇧⌘K / ⌘I / ⌘\\ are preventDefault-ed (macOS would hand them to the menu); Escape is not', async () => {
  const app = await import('file://' + path.join(ROOT, 'renderer/social/app.js'));
  const press = (init) => {
    const ev = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, prevented: false, ...init };
    ev.preventDefault = () => { ev.prevented = true; };
    withDoc(confirmDoc({ confirm: true }), () => app._globalKeydownForTest(ev));
    return ev.prevented;
  };
  assert.equal(press({ key: 'k', metaKey: true }), true);
  assert.equal(press({ key: 'K', metaKey: true, shiftKey: true }), true);
  assert.equal(press({ key: 'i', metaKey: true }), true);
  assert.equal(press({ key: '\\', metaKey: true }), true);
  assert.equal(press({ key: 'Escape' }), false, 'Escape stays the confirm dialog\'s own');
  assert.equal(press({ key: 'c', metaKey: true }), false, 'copy is untouched');
});
