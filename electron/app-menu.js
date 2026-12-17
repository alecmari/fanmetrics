'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// electron/app-menu.js — the native macOS application menu + Text size.
// 2026-09-27 optimize-16 w2c (owner-approved: Text size control + native menu).
//
// Before this module the app never called Menu.setApplicationMenu, so Electron's
// default menu showed — with Reload and Toggle Developer Tools in every build.
// This replaces it with an Apple-standard menu:
//
//   Fanmetrics  About · Settings… ⌘, · Services · Hide ⌘H · Hide Others
//                     ⌥⌘H · Show All · Quit ⌘Q
//   File              Import CSV… ⌘I · Export… · Close Window ⌘W (release-18;
//                     asks first when closing the last window would stop a sweep)
//   Edit              the standard roles (Undo … Select All, Speech)
//   View              Toggle Sidebar ⌘\ · Command Palette… ⌘K (release-18) ·
//                     Actual Size ⌘0 · Make Text Bigger ⌘+ · Make Text Smaller
//                     ⌘− · Room View ⌥⌘R · Enter Full Screen ⌃⌘F
//   Go                Today ⌘1 … Calendar ⌘6 (the sidebar's own order) · Files ·
//                     Connections · Status · Settings
//   Window            the standard window menu
//   Help              Fanmetrics Help ⌘? · Keyboard Shortcuts
//   Developer         Reload / Force Reload / Developer Tools — ONLY when
//                     !app.isPackaged
//
// NAVIGATION reuses the existing nav push (CHANNELS.NAV.OPEN_ARTIST_AT, the one
// the menu-bar item and notifications use): { artistId: null, route, seg?,
// section? } — artistId null keeps the current artist. It is held until the
// renderer stamps <html data-sa-nav-ready> (the same NAV HANDSHAKE as
// electron/menubar/index.js), so a click that lands mid-boot is not lost.
//
// The Go items SHOW ⌘1–⌘7 but do not register them (registerAccelerator:false):
// the renderer's keydown handler already owns those keys (it clicks the sidebar
// row, and inside the command palette ⌘1–⌘4 pick a scope), so the menu is the
// visible map and the keyboard path stays exactly one.
//
// release-18 (shell unit): FILE › Import CSV… / Export… and VIEW › Toggle
// Sidebar / Command Palette… are renderer-owned too, so they ride the same
// MENU_COMMAND push. Their keys (⌘I, ⌘\, ⌘K) are SHOWN, not registered — the
// renderer's keydown path already owns ⌘\ and ⌘K (and now ⌘I), so a key press
// fires exactly once and a menu click fires exactly once. Import CSV is a
// writer-only action (renderer/social/state/collect-role.js WRITER_ONLY_ACTIONS
// 'open-import'): it is DISABLED, never hidden, on a reader Mac. Main does not
// own the role, so it reads the renderer's <html data-collect-role> stamp (the
// same constant probe as electron/menubar's COLLECT_ROLE_JS) when the window
// loads, gains focus, or the File menu opens. The renderer's dispatcher still
// refuses the action for a reader, so a stale enabled state can never run it.
//
// WINDOW BACKGROUND (release-18): windowBackgroundFor() picks the BrowserWindow
// backgroundColor main.js launches with, so the first native frame matches the
// page's own pre-paint ground (renderer/css-loader.js) instead of always
// flashing #0d1117.
//
// ROOM VIEW and KEYBOARD SHORTCUTS are renderer-owned behaviours with no
// navigation shape, so they go over one push-only channel,
// CHANNELS.NAV.MENU_COMMAND ({ command }). Room View itself belongs to the
// Today unit; this module only sends the command.
//
// TEXT SIZE is the window's webContents zoom factor, stepped over ZOOM_STEPS and
// remembered PER DISPLAY (settings.textZoomByDisplay = { [displayId]: factor },
// written through settings-store.savePartialSettings — its lock + atomic
// write). When the window moves to another display, that display's size is
// applied. Zoom scales CSS px, so every media/container query keeps working in
// CSS px against the smaller effective viewport. Chromium's own zoom paths stay
// off: there is no zoomIn/zoomOut role in this menu, pinch (visual) zoom is
// pinned to 1, and a ctrl-wheel zoom request is ignored — one mechanism.
//
// The traffic lights are native and do not scale with zoom, but the chrome's
// y = 35 centreline (G-TL, DESIGN-1.6 §2.2) is CSS and does, so the lights are
// re-seated on the zoomed centreline whenever the factor changes.
//
// Nothing here reads or writes collection state, opens a network request, or
// polls. Pure kernels are exported for node:test; createAppMenu takes injected
// Electron parts so the controller runs under fakes.
// ─────────────────────────────────────────────────────────────────────────────

/** The Text size ladder (factors of the default size). 1 is Actual Size. */
const ZOOM_STEPS = Object.freeze([0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
const DEFAULT_ZOOM = 1;
/** settings.json key: { [displayId: string]: factor }. */
const ZOOM_SETTINGS_KEY = 'textZoomByDisplay';
/** Hard cap on remembered displays (the validator enforces the same). */
const ZOOM_MAP_MAX_ENTRIES = 32;

/** The sidebar's top-level order (renderer/social/layout/shell.js SIDEBAR_TREE,
 *  which SIDEBAR_SHORTCUTS and the renderer's ⌘1–⌘6 follow). A test pins the
 *  parity so the menu can never drift from the sidebar.
 *  2026-09-27 optimize-16 sidebar (owner-approved second pass): five FIXED
 *  rows (1.7 U0: six, Calendar added). Roster and Ask stay retired from the tree (still reachable via ⌘K /
 *  Today's "All artists" link), Music relabels to "Releases", and Pitching
 *  is folded back INTO Releases rather than kept as its own top-level row —
 *  it keeps its ⌘K door (core/nav-index.js's cmd-pitching-open) and its route
 *  is unchanged, it just has no Go item any more. */
const GO_ITEMS = Object.freeze([
  Object.freeze({ id: 'today', label: 'Today', route: 'today' }),
  Object.freeze({ id: 'audience', label: 'Audience', route: 'explore', seg: 'audience' }),
  Object.freeze({ id: 'music', label: 'Releases', route: 'music', section: 'catalog' }),
  Object.freeze({ id: 'content', label: 'Content', route: 'content' }),
  Object.freeze({ id: 'reports', label: 'Reports', route: 'explore', seg: 'report' }),
  // 1.7 U0: the events Calendar, the sidebar's sixth row (⌘6).
  Object.freeze({ id: 'event-calendar', label: 'Calendar', route: 'event-calendar' }),
]);

/** The sidebar's footer rows (shell.js SIDEBAR_FOOTER, minus Settings, which
 *  has its own Go item below). 2026-09-30: Connections is listed for every
 *  role — the main process does not know the collect role, and the renderer's
 *  own _routeForRole sends a reader somewhere they can use, so the item is
 *  never a dead end. Same order as the sidebar footer (Files, Connections,
 *  Status). No accelerators: ⌘1–⌘6 stay the sidebar's six rows. */
const GO_FOOTER_ITEMS = Object.freeze([
  // 1.7 U0: Files, every role (each Mac keeps its own files).
  Object.freeze({ id: 'files', label: 'Files', route: 'files' }),
  Object.freeze({ id: 'connections', label: 'Connections', route: 'connections' }),
  Object.freeze({ id: 'status', label: 'Status', route: 'status' }),
]);

/** Commands the renderer handles off CHANNELS.NAV.MENU_COMMAND. */
const MENU_COMMANDS = Object.freeze({
  ROOM_VIEW: 'room-view', SHORTCUTS: 'shortcuts', QUESTIONS: 'questions', HELP: 'help', CUSTOMIZE: 'customize',
  // release-18 (shell unit): File and View additions.
  IMPORT_CSV: 'import-csv', EXPORT: 'export', PALETTE: 'palette', SIDEBAR: 'sidebar',
});

/** Menu items that run a writer-only action: disabled (not hidden) for a reader. */
const WRITER_ONLY_MENU_IDS = Object.freeze(['file-import']);

// The renderer's one derived collect role, stamped on <html> (the same probe
// electron/menubar/index.js uses for its Captures line).
const COLLECT_ROLE_JS = "(function(){try{return document.documentElement.dataset.collectRole||null}catch(e){return null}})()";

/**
 * The launch ground for each appearance. These are the page's own pre-paint
 * grounds (renderer/css-loader.js: Daylight's warm paper, Dusk's slate base
 * rung, Midnight's near-black), so the native window, the pre-paint frame and
 * the painted page are one colour.
 */
const WINDOW_BACKGROUNDS = Object.freeze({ light: '#f4f3f0', dark: '#0f1217', midnight: '#050507' });

/**
 * windowBackgroundFor({ theme, systemDark }) → the BrowserWindow backgroundColor.
 * `theme` is main's mirror of the renderer's sa_theme ({ mode, darkTone },
 * electron/window-ground.js). The resolution is css-loader.js's, step for step:
 * a missing theme or junk mode is Daylight (what a fresh profile paints),
 * 'system' follows macOS (nativeTheme.shouldUseDarkColors), and a resolved
 * dark with darkTone 'midnight' is Midnight.
 */
function windowBackgroundFor({ theme = null, systemDark = false } = {}) {
  const t = theme && typeof theme === 'object' && !Array.isArray(theme) ? theme : {};
  let mode = t.mode === 'dark' || t.mode === 'system' ? t.mode : 'light';
  if (mode === 'system') mode = systemDark ? 'dark' : 'light';
  if (mode === 'dark') return t.darkTone === 'midnight' ? WINDOW_BACKGROUNDS.midnight : WINDOW_BACKGROUNDS.dark;
  return WINDOW_BACKGROUNDS.light;
}

// Same probe and pacing as the menu-bar NAV HANDSHAKE (electron/menubar).
const NAV_READY_JS = "(function(){try{return document.documentElement.dataset.saNavReady||null}catch(e){return null}})()";
const NAV_RETRY_MS = 250;
const NAV_MAX_TRIES = 120; // ≈30 s
const PROBE_TIMEOUT_MS = 1500;
// release-18: the role stamp lands during boot; poll for it ≈10 s at most.
const ROLE_MAX_TRIES = 40;

// G-TL: the lights' button frame top sits 7pt above the centreline they share
// with the chrome (main.js trafficLightPosition y 28 ↔ centreline 35 at 1×).
// 2026-09-27 optimize-16: 12 so the lights (≈54pt wide) sit centred in the
// 78pt collapsed rail (12pt either side).
const TL_X = 10; // measured 2026-09-27: lights span ~59.5pt (12→71.5) — x 10 in an 80pt rail leaves ~10pt each side
const TL_CENTRE = 35;
const TL_HALF = 7;

// ── pure kernels ────────────────────────────────────────────────────────────

/** Any value → the nearest ZOOM_STEPS entry; junk → Actual Size. */
function snapZoom(value) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_ZOOM;
  let best = ZOOM_STEPS[0];
  for (const s of ZOOM_STEPS) if (Math.abs(s - v) < Math.abs(best - v)) best = s;
  return best;
}

/**
 * One Text size step. dir > 0 bigger, dir < 0 smaller (clamped at the ends),
 * dir === 0 Actual Size.
 */
function stepZoom(current, dir) {
  if (dir === 0) return DEFAULT_ZOOM;
  const i = ZOOM_STEPS.indexOf(snapZoom(current));
  const j = dir > 0 ? Math.min(ZOOM_STEPS.length - 1, i + 1) : Math.max(0, i - 1);
  return ZOOM_STEPS[j];
}

/** A display id → its settings key, or null when it is not a usable id. */
function displayKey(id) {
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const k = String(id);
  return /^-?\d{1,20}$/.test(k) ? k : null;
}

/** settings → a clean { [displayKey]: step } map (bad entries dropped). */
function readZoomMap(settings) {
  const raw = settings && settings[ZOOM_SETTINGS_KEY];
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (displayKey(k) === null) continue;
    // Numbers only, on the ladder — the same shape the validator accepts.
    if (typeof v !== 'number' || ZOOM_STEPS.indexOf(v) === -1) continue;
    out[k] = v;
  }
  return out;
}

/** The remembered factor for a display, or Actual Size. */
function zoomForDisplay(map, id) {
  const k = displayKey(id);
  if (k === null || !map || !Object.prototype.hasOwnProperty.call(map, k)) return DEFAULT_ZOOM;
  return snapZoom(map[k]);
}

/**
 * A new map with this display's factor set. Actual Size removes the entry (an
 * absent display reads as Actual Size, so settings.json carries only real
 * choices). Returns null when the id is unusable.
 */
function withZoom(map, id, factor) {
  const k = displayKey(id);
  if (k === null) return null;
  const next = { ...(map || {}) };
  delete next[k];
  const f = snapZoom(factor);
  if (f !== DEFAULT_ZOOM) {
    // Keep the newest choices when an unusual number of displays has been seen.
    const keys = Object.keys(next);
    while (keys.length >= ZOOM_MAP_MAX_ENTRIES) delete next[keys.shift()];
    next[k] = f;
  }
  return next;
}

/** The traffic-light frame origin that keeps the lights on the zoomed centreline. */
function trafficLightPositionFor(factor) {
  return { x: TL_X, y: Math.round(TL_CENTRE * snapZoom(factor)) - TL_HALF };
}

/**
 * The menu template (pure data + click closures over `actions`).
 * @param {object} o
 * @param {boolean} o.isPackaged   packaged builds carry no Developer menu
 * @param {string}  [o.appName]
 * @param {object}  o.actions      { settings(), go(item), textSize(dir), roomView(), shortcuts() }
 */
function buildMenuTemplate({ isPackaged, appName = 'Fanmetrics', actions }) {
  const a = actions || {};
  const call = (fn, ...args) => () => { if (typeof fn === 'function') fn(...args); };
  const template = [
    {
      label: appName,
      submenu: [
        { role: 'about', label: `About ${appName}` },
        { type: 'separator' },
        { id: 'app-settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: call(a.settings) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: `Hide ${appName}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: `Quit ${appName}` },
      ],
    },
    {
      // release-18 (shell unit): Apple — every command belongs in the menu bar.
      label: 'File',
      submenu: [
        // Shown, not registered: the renderer's keydown owns ⌘I (and leaves it
        // to the provenance card when a figure has focus).
        {
          id: 'file-import', label: 'Import CSV…', accelerator: 'CmdOrCtrl+I', registerAccelerator: false, click: call(a.importCsv),
        },
        // The Reports screen's own export menu (PDF · Excel · Share…).
        { id: 'file-export', label: 'Export…', click: call(a.exportReport) },
        { type: 'separator' },
        // Not role 'close': closing the LAST window runs window-all-closed,
        // which cancels every in-flight scrape. The guarded action asks first
        // while a run is active (electron/main.js supplies isRunActive).
        { id: 'file-close', label: 'Close Window', accelerator: 'CmdOrCtrl+W', click: call(a.closeWindow) },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        // release-18: the in-app ⌘\ and ⌘K, now in the menu bar. Shown, not
        // registered: the renderer's keydown path keeps owning both keys.
        {
          id: 'view-sidebar', label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+\\', registerAccelerator: false, click: call(a.sidebar),
        },
        {
          id: 'view-palette', label: 'Command Palette…', accelerator: 'CmdOrCtrl+K', registerAccelerator: false, click: call(a.palette),
        },
        { type: 'separator' },
        { id: 'text-actual', label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: call(a.textSize, 0) },
        { id: 'text-bigger', label: 'Make Text Bigger', accelerator: 'CmdOrCtrl+Plus', click: call(a.textSize, 1) },
        // ⌘= is the unshifted key under ⌘+ on most layouts: a hidden twin so
        // both work while the menu shows the one Apple shows.
        { id: 'text-bigger-eq', label: 'Make Text Bigger', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: call(a.textSize, 1) },
        { id: 'text-smaller', label: 'Make Text Smaller', accelerator: 'CmdOrCtrl+-', click: call(a.textSize, -1) },
        { type: 'separator' },
        // 1.6 B4: the Customizer sheet (the renderer owns it; a menu command only).
        { id: 'view-customize', label: 'Customize…', click: call(a.customize) },
        { id: 'room-view', label: 'Room View', accelerator: 'Alt+CmdOrCtrl+R', click: call(a.roomView) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        ...GO_ITEMS.map((item, i) => ({
          id: `go-${item.id}`,
          label: item.label,
          accelerator: `CmdOrCtrl+${i + 1}`,
          // Shown, not registered: the renderer's ⌘1–⌘7 keydown path owns the
          // key (and the command palette's ⌘1–⌘4 scope pick keeps working).
          registerAccelerator: false,
          click: call(a.go, item),
        })),
        { type: 'separator' },
        // 2026-09-27 optimize-16: the Questions library. Shown, not registered:
        // the renderer's own ⇧⌘K keydown path owns the key.
        {
          id: 'go-questions', label: 'All questions', accelerator: 'Shift+CmdOrCtrl+K', registerAccelerator: false, click: call(a.questions),
        },
        { type: 'separator' },
        ...GO_FOOTER_ITEMS.map((item) => ({ id: `go-${item.id}`, label: item.label, click: call(a.go, item) })),
        { id: 'go-settings', label: 'Settings', click: call(a.settings) },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        // 1.6 B5: the built-in guide. Shown, not registered: the renderer's own
        // keydown owns ⌘? (the same split as Go › All questions).
        {
          id: 'help-open', label: 'Fanmetrics Help', accelerator: 'CmdOrCtrl+?', registerAccelerator: false, click: call(a.help),
        },
        { id: 'help-shortcuts', label: 'Keyboard Shortcuts', click: call(a.shortcuts) },
      ],
    },
  ];
  if (!isPackaged) {
    template.push({
      label: 'Developer',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
      ],
    });
  }
  return template;
}

// ── controller ──────────────────────────────────────────────────────────────

/** The live controller (the Customizer's Text size channel reaches it here). */
let _current = null;
function currentAppMenu() { return _current; }

/**
 * createAppMenu(deps) → controller. Pure wiring over injected parts.
 * @param {object} deps
 * @param {object} deps.electron   { Menu, screen, app }
 * @param {()=>object|null} deps.getMainWindow
 * @param {()=>object|null} [deps.openWindow]   create the window when none exists
 * @param {()=>object} deps.loadSettings
 * @param {(patch:object)=>Promise<object>} deps.savePartialSettings
 * @param {object} deps.channels   CHANNELS from ipc-contract
 * @param {object} [deps.timers]   { setTimeout, clearTimeout }
 * @param {object} [deps.log]
 * @param {string} [deps.platform]
 */
function createAppMenu(deps) {
  const E = deps.electron || {};
  const timers = deps.timers || { setTimeout, clearTimeout };
  const log = deps.log || { warn() {}, debug() {} };
  const isMac = (deps.platform || process.platform) === 'darwin';
  const C = deps.channels;
  const st = { menu: null, pending: null, timer: null, busy: false, writes: Promise.resolve(), attached: new WeakSet() };

  function _win() {
    const w = deps.getMainWindow ? deps.getMainWindow() : null;
    return w && !(w.isDestroyed && w.isDestroyed()) ? w : null;
  }

  function _displayIdFor(win) {
    try {
      if (!E.screen || typeof E.screen.getDisplayMatching !== 'function' || !win || typeof win.getBounds !== 'function') return null;
      const d = E.screen.getDisplayMatching(win.getBounds());
      return d ? d.id : null;
    } catch (_) { return null; }
  }

  function _map() {
    try { return readZoomMap(deps.loadSettings ? deps.loadSettings() : {}); } catch (_) { return {}; }
  }

  function _syncItems(factor) {
    const m = st.menu;
    if (!m || typeof m.getMenuItemById !== 'function') return;
    const set = (id, on) => { const it = m.getMenuItemById(id); if (it) it.enabled = on; };
    set('text-bigger', factor < ZOOM_STEPS[ZOOM_STEPS.length - 1]);
    set('text-bigger-eq', factor < ZOOM_STEPS[ZOOM_STEPS.length - 1]);
    set('text-smaller', factor > ZOOM_STEPS[0]);
    set('text-actual', factor !== DEFAULT_ZOOM);
  }

  function _setFactor(win, factor, displayId) {
    const wc = win && win.webContents;
    if (!wc) return;
    try {
      if (typeof wc.getZoomFactor !== 'function' || Math.abs(wc.getZoomFactor() - factor) > 1e-6) wc.setZoomFactor(factor);
    } catch (e) { log.warn('[app-menu] setZoomFactor failed:', e && e.message); }
    if (isMac && typeof win.setWindowButtonPosition === 'function') {
      try { win.setWindowButtonPosition(trafficLightPositionFor(factor)); } catch (_) { /* older runtime */ }
    }
    // 2026-09-27 optimize-16: the renderer sizes the collapsed rail in real
    // points (78pt ÷ zoom) so it always frames the unscaled traffic lights.
    try {
      const z = Number(factor) > 0 ? Number(factor) : 1;
      // 1.6 B4: the renderer also learns WHICH display it is on (a validated
      // numeric id, never free text), so the Customizer can remember and
      // re-apply its per-display preset ("Presenting on a TV" follows the
      // window onto the TV and back) the way Text size already does.
      const dk = displayKey(displayId);
      const tail = dk === null ? '' : `;document.documentElement.dataset.saDisplay='${dk}';window.dispatchEvent(new CustomEvent('sa:display-changed',{detail:{id:'${dk}',zoom:${z}}}))`;
      if (typeof wc.executeJavaScript === 'function') wc.executeJavaScript(`document.documentElement.style.setProperty('--app-zoom','${z}')${tail}`).catch(() => {});
    } catch (_) { /* renderer not ready */ }
    _syncItems(factor);
  }

  /** Apply the remembered size for the display the window is on. */
  function applyZoom(win = _win()) {
    if (!win) return null;
    const id = _displayIdFor(win);
    const factor = zoomForDisplay(_map(), id);
    _setFactor(win, factor, id);
    return factor;
  }

  /** Text size step (dir: 1 bigger, -1 smaller, 0 actual) for the main window's display. */
  function textSize(dir) {
    const win = _win();
    if (!win) return Promise.resolve(null);
    const id = _displayIdFor(win);
    const map = _map();
    return _commitFactor(win, id, stepZoom(zoomForDisplay(map, id), dir));
  }

  /**
   * 1.6 B4: an ABSOLUTE Text size for this window's display (the Customizer's
   * presets and its Text size control). Snapped onto the same ladder the menu
   * steps over and remembered per display by the same write.
   */
  function setTextSize(factor) {
    const win = _win();
    if (!win) return Promise.resolve(null);
    return _commitFactor(win, _displayIdFor(win), snapZoom(factor));
  }

  /** The factor and display the window has right now. */
  function readTextSize() {
    const win = _win();
    if (!win) return { factor: DEFAULT_ZOOM, displayId: null };
    const id = _displayIdFor(win);
    return { factor: zoomForDisplay(_map(), id), displayId: displayKey(id) };
  }

  function _commitFactor(win, id, next) {
    _setFactor(win, next, id);
    // Serialize writes; re-read inside so two quick presses never lose one.
    st.writes = st.writes.then(async () => {
      const fresh = withZoom(_map(), id, next);
      if (fresh === null || typeof deps.savePartialSettings !== 'function') return;
      const res = await deps.savePartialSettings({ [ZOOM_SETTINGS_KEY]: fresh });
      if (res && res.success === false) log.warn('[app-menu] text size not saved:', res.message || 'blocked');
    }).catch((e) => { log.warn('[app-menu] text size save failed:', e && e.message); });
    return st.writes.then(() => next);
  }

  /** Hook a (new) main window: size on load, re-apply on display change. */
  function attachWindow(win) {
    if (!win || st.attached.has(win)) return;
    st.attached.add(win);
    const wc = win.webContents;
    try {
      // Pinch zoom off (Chromium's visual zoom), so Text size is the one scale.
      if (wc && typeof wc.setVisualZoomLevelLimits === 'function') {
        const r = wc.setVisualZoomLevelLimits(1, 1);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      }
      // ctrl-wheel / trackpad zoom requests: deliberately not honoured.
      if (wc && typeof wc.on === 'function') {
        wc.on('did-finish-load', () => { applyZoom(win); refreshRoleItems({ untilStamped: true }); });
        wc.on('zoom-changed', () => { /* one mechanism: the View menu */ });
      }
      if (typeof win.on === 'function') {
        win.on('moved', () => applyZoom(win));
        win.on('focus', () => { refreshRoleItems(); });
      }
    } catch (e) { log.warn('[app-menu] attach failed:', e && e.message); }
    applyZoom(win);
  }

  // ── nav push with the NAV HANDSHAKE ──
  function _queue(channel, payload) {
    let win = _win();
    if (!win && typeof deps.openWindow === 'function') { try { win = deps.openWindow(); } catch (_) { win = null; } }
    if (process.env.SA_UNATTENDED !== '1') {
      try { if (win && typeof win.show === 'function') win.show(); if (win && typeof win.focus === 'function') win.focus(); } catch (_) { /* */ }
    }
    st.pending = { channel, payload, tries: 0 };
    if (st.timer) { try { timers.clearTimeout(st.timer); } catch (_) { /* */ } st.timer = null; }
    _deliver();
    return payload;
  }

  async function _deliver() {
    if (st.busy || !st.pending) return;
    st.busy = true;
    const p = st.pending;
    p.tries += 1;
    let ready = false;
    let wc = null;
    try {
      const w = _win();
      wc = w ? w.webContents : null;
      const loading = !!(wc && typeof wc.isLoading === 'function' && wc.isLoading());
      if (wc && !loading && typeof wc.send === 'function' && typeof wc.executeJavaScript === 'function') {
        const v = await Promise.race([
          wc.executeJavaScript(NAV_READY_JS, false),
          new Promise((r) => timers.setTimeout(() => r(null), PROBE_TIMEOUT_MS)),
        ]);
        ready = v === '1';
      }
    } catch (_) { ready = false; }
    st.busy = false;
    if (st.pending !== p) { _deliver(); return; }
    const now = _win();
    if (ready && wc && now && now.webContents === wc) {
      st.pending = null;
      try { wc.send(p.channel, p.payload); } catch (e) { log.warn('[app-menu] send failed:', e && e.message); }
      refreshRoleItems();
      return;
    }
    if (p.tries >= NAV_MAX_TRIES) { st.pending = null; log.warn('[app-menu] the window never became ready; menu command dropped'); return; }
    st.timer = timers.setTimeout(() => { st.timer = null; _deliver(); }, NAV_RETRY_MS);
  }

  /** Go › <item>: the nav push, current artist kept. */
  function go(item) {
    const payload = { artistId: null, route: item && item.route ? String(item.route) : 'today' };
    if (item && item.seg) payload.seg = String(item.seg);
    if (item && item.section) payload.section = String(item.section);
    return _queue(C.NAV.OPEN_ARTIST_AT, payload);
  }

  function menuCommand(command) { return _queue(C.NAV.MENU_COMMAND, { command }); }

  const actions = {
    settings: () => go({ route: 'settings' }),
    go,
    textSize: (dir) => { textSize(dir); },
    roomView: () => menuCommand(MENU_COMMANDS.ROOM_VIEW),
    shortcuts: () => menuCommand(MENU_COMMANDS.SHORTCUTS),
    questions: () => menuCommand(MENU_COMMANDS.QUESTIONS),
    help: () => menuCommand(MENU_COMMANDS.HELP),
    customize: () => menuCommand(MENU_COMMANDS.CUSTOMIZE),
    importCsv: () => menuCommand(MENU_COMMANDS.IMPORT_CSV),
    exportReport: () => menuCommand(MENU_COMMANDS.EXPORT),
    palette: () => menuCommand(MENU_COMMANDS.PALETTE),
    sidebar: () => menuCommand(MENU_COMMANDS.SIDEBAR),
    closeWindow: () => closeWindowGuarded(),
  };

  /**
   * File › Close Window (⌘W). Closing the last window runs main's
   * window-all-closed, which cancels every in-flight scrape with no question
   * asked — so while a run is active and this is the last window, ask first.
   * Resolves to true when the window was closed.
   */
  async function closeWindowGuarded() {
    const BW = E.BrowserWindow;
    let w = null;
    try { w = BW && typeof BW.getFocusedWindow === 'function' ? BW.getFocusedWindow() : null; } catch (_) { w = null; }
    if (!w) w = _win();
    if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) return false;
    let others = [];
    try {
      others = (BW && typeof BW.getAllWindows === 'function' ? BW.getAllWindows() : [])
        .filter((x) => x && x !== w && !(typeof x.isDestroyed === 'function' && x.isDestroyed()));
    } catch (_) { others = []; }
    let active = false;
    try { active = others.length === 0 && typeof deps.isRunActive === 'function' && !!deps.isRunActive(); } catch (_) { active = false; }
    if (active) {
      if (!E.dialog || typeof E.dialog.showMessageBox !== 'function') return false; // cannot ask: keep it open
      let res = null;
      try {
        res = await E.dialog.showMessageBox(w, {
          type: 'warning',
          buttons: ['Keep window open', 'Close and stop'],
          defaultId: 0,
          cancelId: 0,
          message: 'A sweep is still running',
          detail: 'Closing the last window stops the sweep in progress.',
        });
      } catch (_) { res = null; }
      if (!res || res.response !== 1) return false;
      if (typeof w.isDestroyed === 'function' && w.isDestroyed()) return false;
    }
    try { w.close(); return true; } catch (_) { return false; }
  }

  /** Writer-only items: enabled unless the renderer says this Mac is a reader. */
  function _syncRoleItems(role) {
    const m = st.menu;
    if (!m || typeof m.getMenuItemById !== 'function') return;
    for (const id of WRITER_ONLY_MENU_IDS) {
      const it = m.getMenuItemById(id);
      if (it) it.enabled = role !== 'reader';
    }
  }

  /**
   * Read the renderer's role stamp and (dis)able the writer-only items.
   * `{ untilStamped: true }` (the did-finish-load call) keeps polling at the
   * nav-handshake pace until the renderer has stamped a role, so a reader's
   * first File-menu open is already right.
   */
  async function refreshRoleItems({ untilStamped = false, tries = 0 } = {}) {
    const w = _win();
    const wc = w ? w.webContents : null;
    if (!wc || typeof wc.executeJavaScript !== 'function') return null;
    let role = null;
    try {
      role = await Promise.race([
        wc.executeJavaScript(COLLECT_ROLE_JS, false),
        new Promise((r) => timers.setTimeout(() => r(null), PROBE_TIMEOUT_MS)),
      ]);
    } catch (_) { role = null; }
    // Unread (still booting) keeps the last state; only a real stamp changes it.
    if (role === 'reader' || role === 'writer') { _syncRoleItems(role); return role; }
    if (untilStamped && tries + 1 < ROLE_MAX_TRIES) {
      timers.setTimeout(() => { void refreshRoleItems({ untilStamped: true, tries: tries + 1 }); }, NAV_RETRY_MS);
    }
    return null;
  }

  function install() {
    if (!E.Menu) return null;
    const isPackaged = !!(E.app && E.app.isPackaged);
    // The product brand, never the package name (a dev launch reports its npm
    // name through app.getName()).
    const appName = 'Fanmetrics';
    st.menu = E.Menu.buildFromTemplate(buildMenuTemplate({ isPackaged, appName, actions }));
    E.Menu.setApplicationMenu(st.menu);
    // The File menu re-reads the role each time it opens (a sign-in or invite
    // can change it while the window keeps focus).
    try {
      const imp = typeof st.menu.getMenuItemById === 'function' ? st.menu.getMenuItemById('file-import') : null;
      const fileMenu = imp && imp.menu;
      if (fileMenu && typeof fileMenu.on === 'function') fileMenu.on('menu-will-show', () => { refreshRoleItems(); });
    } catch (_) { /* */ }
    // Display topology changes (a monitor unplugged, arrangement changed) can
    // move the window between displays without a 'moved' event.
    try {
      if (E.screen && typeof E.screen.on === 'function') {
        const re = () => applyZoom();
        E.screen.on('display-removed', re);
        E.screen.on('display-added', re);
        E.screen.on('display-metrics-changed', re);
      }
    } catch (_) { /* */ }
    return st.menu;
  }

  const controller = { install, attachWindow, applyZoom, textSize, setTextSize, readTextSize, go, menuCommand, refreshRoleItems, closeWindowGuarded, actions, _state: st };
  _current = controller;
  return controller;
}

/**
 * initAppMenu({ getMainWindow, openWindow }) — the one call electron/main.js
 * makes (after app ready). Never throws; returns the controller or null.
 */
function initAppMenu(opts = {}) {
  let log = { warn() {}, debug() {} };
  try { log = require('electron-log'); } catch (_) { /* */ }
  try {
    const electron = require('electron');
    const store = require('./store/settings-store');
    const { CHANNELS } = require('./ipc-contract');
    const ctl = createAppMenu({
      electron,
      getMainWindow: opts.getMainWindow,
      openWindow: opts.openWindow,
      isRunActive: opts.isRunActive,
      loadSettings: store.loadSettings,
      savePartialSettings: store.savePartialSettings,
      channels: CHANNELS,
      log,
    });
    ctl.install();
    return ctl;
  } catch (e) {
    log.warn('[app-menu] init failed (Electron default menu stays):', e && e.message);
    return null;
  }
}

module.exports = {
  initAppMenu,
  currentAppMenu,
  createAppMenu,
  buildMenuTemplate,
  snapZoom,
  stepZoom,
  displayKey,
  readZoomMap,
  zoomForDisplay,
  withZoom,
  trafficLightPositionFor,
  ZOOM_STEPS,
  DEFAULT_ZOOM,
  ZOOM_SETTINGS_KEY,
  ZOOM_MAP_MAX_ENTRIES,
  GO_ITEMS,
  GO_FOOTER_ITEMS,
  MENU_COMMANDS,
  NAV_READY_JS,
  COLLECT_ROLE_JS,
  WRITER_ONLY_MENU_IDS,
  WINDOW_BACKGROUNDS,
  windowBackgroundFor,
};
