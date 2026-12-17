// `dialog` is destructured here (rather than lazily re-required at each use)
// because the renderer-crash give-up path needs it: by the time that fires the
// renderer is gone, so a native dialog is the only surface left to tell the
// user anything on.
const { app, BrowserWindow, shell, session, crashReporter, dialog } = require('electron');
const path = require('path');
const runtimeIdentity = require('./runtime-identity');
// Dev/testing escape hatch: point this process at an isolated profile so a
// second instance can coexist with a production one (separate single-instance
// lock, separate stores/DB/log). Never set by the packaged app. Must run
// before ANY app.getPath('userData') read — module-scope paths (scheduler
// state, electron-log transport) resolve userData at load time.
//
// F-01 (runtime identity): the env var stays the manual override, but a
// NON-PACKAGED launch now derives its own app id + profile deterministically
// from the checkout path even when the var is unset, so a 1.0.2 checkout and
// this 1.5 checkout no longer contend for one singleton lock or one store.
// Packaged behaviour is untouched: real appId, shared default profile.
const REPO_ROOT = path.join(__dirname, '..');
const RUNTIME_IDENTITY = runtimeIdentity.deriveRuntimeIdentity({
  packaged: app.isPackaged,
  checkoutPath: REPO_ROOT,
  envUserDataDir: process.env.SA_USER_DATA_DIR,
  defaultUserDataDir: app.getPath('userData'),
  appName: app.getName(),
  version: app.getVersion(),
});
if (RUNTIME_IDENTITY.userDataDir) {
  app.setPath('userData', RUNTIME_IDENTITY.userDataDir);
}
// Unattended runs (test agents, smoke checks) must never take keyboard focus
// from whatever the owner is working in (owner, 2026-10-01: "i need focus to
// stay on whatever im working on"). Those launches always pass
// --use-mock-keychain; SA_NO_FOCUS=1 forces the mode and SA_FOCUS=1 opts out.
// The window still opens, behind the frontmost app, with no Dock icon, and
// keeps rendering at full speed while covered so screenshots and timings stay
// true.
const UNATTENDED = process.env.SA_FOCUS !== '1'
  && (process.env.SA_NO_FOCUS === '1' || process.argv.includes('--use-mock-keychain'));
if (UNATTENDED) {
  process.env.SA_UNATTENDED = '1'; // read by ipc-handlers, menubar and app-menu
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  if (process.platform === 'darwin' && typeof app.setActivationPolicy === 'function') {
    try { app.setActivationPolicy('accessory'); } catch (_) { /* best effort */ }
  }
}
if (!RUNTIME_IDENTITY.packaged) {
  // Distinct OS-level identity for the dev build. app.setName also moves the
  // dev updater-cache dir (`${app.getName()}-updater`), which is the same
  // isolation this block exists for.
  //
  // 2026-09-01: the name is `osAppName`, NOT `appName`. app.setName() keys the
  // safeStorage keychain item, i.e. the key that decrypts the profile's
  // secrets.enc — so it must follow the PROFILE. A dev launch pointed at the
  // shared profile via SA_USER_DATA_DIR keeps the base name (and its existing
  // key); only the derived checkout-private profile gets the fingerprinted
  // name. See runtime-identity.js's header for the incident this closes.
  try { app.setName(RUNTIME_IDENTITY.osAppName); } catch (_) { /* non-fatal */ }
  try { app.setAppUserModelId(RUNTIME_IDENTITY.appId); } catch (_) { /* non-fatal */ }
}
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const log = require('electron-log');
// Install the log-redactor hook BEFORE any handler or connector module loads so
// that no secret value (token, secret, password, …) can reach any log transport
// even at module-load time. Track-B §2.2 (M1/M2) — "Never-logged guarantee —
// built, not assumed."
const { makeRedactHook } = require('./shared/log-redactor');
const updaterLogic = require('./updater-logic');
log.hooks.push(makeRedactHook());

// F-01: the FIRST launch after a dev build moves onto its own profile starts
// empty, which looks like data loss. Say where the old shared profile went and
// how to run against it. Nothing is copied or deleted.
// It is also SURFACED IN THE APP, not only in the log. A notice that only
// reaches main.log is a notice for whoever thinks to open main.log, and the
// person who needs it is the one staring at an app that just came up empty.
// Computed ONCE here, at boot, because it is a statement about the launch:
// `legacyProfileNotice` returns null the moment the derived profile directory
// exists on disk, so re-deriving it later in the session would always answer
// null and the renderer would never see it.
let _legacyProfileNotice = null;
try {
  _legacyProfileNotice = runtimeIdentity.legacyProfileNotice(RUNTIME_IDENTITY) || null;
  if (_legacyProfileNotice) log.warn(_legacyProfileNotice);
} catch (_) { /* never break boot over a notice */ }

/** The boot-time fresh-profile notice, or null. Read by the app:buildIdentity
 *  handler; dev-only by construction (legacyProfileNotice returns null when
 *  packaged). */
function getLegacyProfileNotice() { return _legacyProfileNotice; }

// D-distribution-46: keep more on-disk log history for field support. Default
// electron-log rotates at 1 MB and keeps a single .old.log — too small to catch
// a weekly auto-scrape failure cycle. Bump the active file to 10 MB and keep two
// rolled archives (main.old1.log, main.old2.log) ≈ 30 MB of history total.
try {
  log.transports.file.maxSize = 10 * 1024 * 1024;
  log.transports.file.archiveLogFn = (oldFile) => {
    try {
      const file = oldFile && oldFile.path ? oldFile.path : String(oldFile);
      const info = path.parse(file);
      const a1 = path.join(info.dir, `${info.name}.old1${info.ext}`);
      const a2 = path.join(info.dir, `${info.name}.old2${info.ext}`);
      try { fs.rmSync(a2, { force: true }); } catch (_) { /* none yet */ }
      try { if (fs.existsSync(a1)) fs.renameSync(a1, a2); } catch (_) { /* skip */ }
      try { fs.renameSync(file, a1); } catch (_) { /* skip */ }
    } catch (_) { /* never break logging over rotation */ }
  };
} catch (_) { /* electron-log transport unavailable (e.g. under test) */ }

// D-distribution-23: save crash minidumps locally (no upload) so a customer can
// attach them after a GPU/renderer crash. Must start before app is ready.
try { crashReporter.start({ uploadToServer: false }); } catch (_) { /* unavailable in some runtimes */ }

// D-distribution-22: surface otherwise-silent main-process crashes to the log.
// electron-log does NOT install these — without them an unexpected throw or a
// rejected promise leaves the user on a frozen white screen with nothing on disk.
process.on('uncaughtException', (err) => {
  try { log.error('[uncaughtException]', err); } catch (_) { /* logging itself failed */ }
});
process.on('unhandledRejection', (reason) => {
  try { log.error('[unhandledRejection]', reason); } catch (_) { /* logging itself failed */ }
});
// PERF-152 (3): bounded renderer crash recovery.
//
// A dead renderer used to leave the user staring at a blank window with a line
// in main.log and no way back except force-quitting the app. Recreate the
// window instead — the whole UI is a file:// load with all state on disk, so a
// fresh window is a full recovery, not a patch.
//
// DELIBERATELY NOT BRANCHING ON `details.reason`. Electron reports a renderer
// killed for memory pressure as reason 'crashed' (and on macOS often
// 'abnormal-exit'), not 'oom' — a reason-based branch would silently skip
// recovery for the single most common cause. Every non-clean exit recovers.
//
// The bound is what makes this safe: a renderer that crashes on load would
// otherwise recreate forever, burning CPU and stacking windows. Three
// recreations inside a five-minute sliding window, then stop and TELL the user
// in a native dialog — the renderer is gone, so an in-app message has nowhere
// to render.
const RENDERER_RECOVERY_MAX = 3;
const RENDERER_RECOVERY_WINDOW_MS = 5 * 60 * 1000;
/** Timestamps (ms) of recent recreations, pruned to the sliding window. */
let _rendererRecoveryTimes = [];
/** Latched once the bound is hit, so the dialog is shown exactly once. */
let _rendererRecoveryGaveUp = false;

function _recoverMainWindowAfterCrash(now = Date.now()) {
  _rendererRecoveryTimes = _rendererRecoveryTimes.filter(t => now - t < RENDERER_RECOVERY_WINDOW_MS);
  if (_rendererRecoveryTimes.length >= RENDERER_RECOVERY_MAX) {
    if (_rendererRecoveryGaveUp) return false;
    _rendererRecoveryGaveUp = true;
    log.error(`[render-process-gone] giving up after ${RENDERER_RECOVERY_MAX} recoveries `
      + `in ${RENDERER_RECOVERY_WINDOW_MS / 60000} minutes`);
    try {
      dialog.showErrorBox(
        'Fanmetrics keeps closing its window',
        'The app window stopped responding and could not be restored after several '
        + 'tries. Your data is safe on this Mac — nothing was lost. Please quit '
        + 'Fanmetrics and open it again. If it keeps happening, the details '
        + 'are in the app log.'
      );
    } catch (_) { /* dialog unavailable — the log line above still stands */ }
    return false;
  }
  _rendererRecoveryTimes.push(now);
  log.warn(`[render-process-gone] recreating the main window `
    + `(${_rendererRecoveryTimes.length}/${RENDERER_RECOVERY_MAX} in the last `
    + `${RENDERER_RECOVERY_WINDOW_MS / 60000} minutes)`);
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
  } catch (e) {
    try { log.warn('[render-process-gone] destroying the dead window failed:', e.message); } catch (_) { /* */ }
  }
  mainWindow = null;
  try {
    createWindow();
    return true;
  } catch (e) {
    try { log.error('[render-process-gone] window recreation failed:', e.message); } catch (_) { /* */ }
    return false;
  }
}

app.on('render-process-gone', (_e, wc, details) => {
  try { log.error('[render-process-gone]', details && (details.reason || details)); } catch (_) { /* */ }
  // Only the MAIN window is recoverable. Any other webContents (a devtools
  // host, a future child window) is logged and left alone — recreating the
  // main window because something else died would be a worse outcome.
  try {
    const isMain = !!(mainWindow && !mainWindow.isDestroyed()
      && wc && mainWindow.webContents === wc);
    if (!isMain) return;
  } catch (_) { return; }
  try { _recoverMainWindowAfterCrash(); } catch (e) {
    try { log.error('[render-process-gone] recovery threw:', e.message); } catch (_) { /* */ }
  }
});
// GPU / utility child processes: LOG ONLY, no recreate. Electron respawns its
// own GPU process, and the renderer survives a GPU crash by falling back to
// software compositing — tearing down the user's window here would turn a
// recoverable blink into a visible interruption.
app.on('child-process-gone', (_e, details) => {
  try { log.error('[child-process-gone]', details && (details.type || ''), details && (details.reason || details)); } catch (_) { /* */ }
});

const {
  registerIpcHandlers,
  _isAllowedExternalUrl,
  sweepCoverCache,
  // SD-60 — the auto-scrape scheduler's evidence-writer gate (scheduled runs
  // only; manual collection never consults it).
  _scheduledCaptureWriterGate,
  // U2 after-scrape sync cadence. The SAME trigger the RUN_ALL and REFRESH
  // handlers use, so all three completion seams share one coalescing gate.
  // It never throws and owns its own settings gating — call sites add none.
  _triggerSyncAfterScrapeCompletion,
  reconcileEditionSync,
  stopEditionSync,
  setDbBootFailure,
} = require('./ipc-handlers');
const { autoUpdater } = require('electron-updater');
const { atomicWriteSync, storageEvents, sweepStaleTmp } = require('./atomic-write');
const {
  computeNextScheduledAtMsForCadence,
  computeNextScheduledAtMsForCadenceWithCatchup,
} = require('./shared/scheduler');
const { bootstrap: bootstrapDb, closeDatabase: closeSqliteDb, getDb: getSqliteDb } = require('./v2/db/index');
const bootstrapImport = require('./v2/import/bootstrap-import');
// 1.7 U4: the Files engine, Quick Look and the calendar service for this Mac.
const v17Services = require('./v17-services');
// 154-1: the desktop app does not collect. See electron/collection-switch.js.
const collectionSwitch = require('./collection-switch');
// 1.8.4 collector mode: the sweep's pure bookkeeping (period, retry, run-now floor).
const sweepPlan = require('./shared/sweep-plan');
// 154-6 A1 (covers-as-resources): `sa-cover://<sha1>` serves the downscaled
// cover variant out of userData/cover-cache-small. registerCoverScheme() MUST
// run before app 'ready' (privileged-scheme registration is ready-gated);
// installCoverProtocol() runs inside whenReady below. Deliberately outside the
// UPDATER REGION — it is not an updater surface and must not read as one.
const coverProtocol = require('./cover-protocol');
if (!coverProtocol.registerCoverScheme()) {
  log.warn('[sa-cover] protocol not installed — covers will not paint');
}

let mainWindow;
// U20 (1.6) — menu-bar headline + Mac notifications (electron/menubar/). Local
// DB reads only; no collection, no IPC. Null off macOS or when init fails.
let _menuBar = null;
// 2026-09-27 optimize-16 w2c — the native application menu + per-display Text
// size (electron/app-menu.js). Null until app ready, or when init fails (the
// Electron default menu then stays).
let _appMenu = null;
let downloadedZipPath = null; // Track the downloaded update zip
let updateDownloaded = false;  // Track if download completed successfully
// SHA-512 the update feed published for the file at downloadedZipPath, captured
// from the update-downloaded event. The install gate requires the on-disk
// latest-mac.yml to agree with it — the yml lives in the same user-writable
// directory as the zip, so on its own it vouches for nothing.
let _feedSha512 = null;
let rendererCspHeaderInstalled = false;

function installRendererCspHeader() {
  if (rendererCspHeaderInstalled) return;
  rendererCspHeaderInstalled = true;
  const rendererIndexUrl = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).toString();
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'mainFrame' || details.url !== rendererIndexUrl) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    const responseHeaders = { ...details.responseHeaders };
    const existingKey = Object.keys(responseHeaders)
      .find((key) => key.toLowerCase() === 'content-security-policy');
    if (existingKey) {
      const existingValues = Array.isArray(responseHeaders[existingKey])
        ? responseHeaders[existingKey]
        : [String(responseHeaders[existingKey])];
      responseHeaders[existingKey] = [
        ...existingValues,
        "frame-ancestors 'none'",
      ];
    } else {
      responseHeaders['Content-Security-Policy'] = ["frame-ancestors 'none'"];
    }
    callback({ responseHeaders });
  });
}

function createWindow() {
  installRendererCspHeader();
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: !UNATTENDED,
    // release-18 (shell unit): the launch ground follows the app's OWN
    // appearance — main's mirror of the renderer's sa_theme
    // (electron/window-ground.js; the stored settings theme is never written) — and
    // resolves exactly as the page's pre-paint ground does
    // (renderer/css-loader.js): no mirror yet = Daylight, System = macOS
    // (nativeTheme). Any failure keeps the old dark ground.
    backgroundColor: (() => {
      try {
        const { nativeTheme } = require('electron');
        return require('./app-menu').windowBackgroundFor({
          theme: require('./window-ground').loadGround(app.getPath('userData')),
          systemDark: !!(nativeTheme && nativeTheme.shouldUseDarkColors),
        });
      } catch (_) { return '#0d1117'; }
    })(),
    // macOS: hide the native title bar (titleBarStyle: 'hiddenInset') so our
    // sidebar/topbar extend to the window edge.
    // G-TL (adopted, optimize-16 w1c unit 1.9, 2026-09-25; DESIGN-1.6 §2.2):
    // the traffic lights, the sidebar toggle and the 38px toolbar capsules (top
    // 16) share ONE centreline at y = 35. trafficLightPosition places the top
    // of the button frame (14–16pt tall), so y 28 centres the lights at ≈35
    // (was y 12, centred at ≈19 in the old 36px brand strip). x is unchanged.
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 10, y: 28 } }
      : { roundedCorners: false }
    ),
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: !UNATTENDED,
    },
  });
  // Unattended windows are never put on screen (an on-screen accessory window
  // floats over the owner's full-screen apps). The page still renders hidden, so
  // CDP screenshots and timings work. SA_SHOW_WINDOW=1 shows it, behind, for debugging.
  if (UNATTENDED && process.env.SA_SHOW_WINDOW === '1') mainWindow.showInactive();
  // w2c: Text size (per-display zoom) follows this window across displays.
  try { if (_appMenu) _appMenu.attachWindow(mainWindow); } catch (e) { log.warn('[app-menu] attach failed:', e && e.message); }
  // release-18: keep the launch-ground mirror in step with the in-app appearance.
  try { require('./window-ground').trackGround(mainWindow, app.getPath('userData')); } catch (_) { /* best effort */ }
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Set title after page loads so it doesn't get overwritten by <title> tag.
  // Version is surfaced inside Settings/Usage surfaces — keep the chrome clean.
  // F-01: packaged builds keep the plain product title. A dev launch carries
  // the design-generation tag + checkout fingerprint so two side-by-side
  // windows are tellable apart at a glance.
  mainWindow.webContents.once('did-finish-load', () => {
    mainWindow.setTitle(RUNTIME_IDENTITY.windowTitle);
  });

  // Open external links in the default browser instead of Electron. Both
  // window.open and out-of-origin navigations route through the shared
  // _openExternalIfAllowed gate so the URL policy stays identical to the
  // SHELL.OPEN_EXTERNAL handler.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    _openExternalIfAllowed(url);
    return { action: 'deny' };
  });

  // Block all navigations away from the app's own page. 1.7 D12: only the
  // renderer's index.html may load (a reload, any query or hash); any other
  // file:// URL (an unhandled drop of a file onto the window) is refused and
  // never opened, so a dropped file can never replace the app.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (_isAppIndexUrl(url)) return; // allow in-app navigation
    event.preventDefault();
    if (typeof url === 'string' && /^file:/i.test(url)) {
      log.warn('Blocked navigation to a local file');
      return;
    }
    _openExternalIfAllowed(url);
  });
}

// 1.7 D12: true only for the renderer's own index.html (query and hash ignored).
function _isAppIndexUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'file:') return false;
    const { fileURLToPath } = require('url');
    return path.resolve(fileURLToPath(`file://${u.host}${u.pathname}`)) === path.resolve(__dirname, '..', 'renderer', 'index.html');
  } catch (_) {
    return false;
  }
}

// Decide what to do with a URL the renderer wants opened externally. Returns
// true if shell.openExternal was called, false if rejected. Reuses the
// SHELL.OPEN_EXTERNAL allowlist so window.open / will-navigate / IPC all share
// the same policy. Log string mirrors the IPC handler so a single grep finds
// every blocked attempt.
function _openExternalIfAllowed(url) {
  if (_isAllowedExternalUrl(url)) {
    shell.openExternal(url);
    return true;
  }
  log.warn('Blocked open-external: URL rejected by policy:', url);
  return false;
}

// --- Manual update installer (macOS bundle swap outside Squirrel.Mac) ---
//
// S-01 / P0-03. Every decision this installer makes lives in
// electron/updater-logic.js::planManualInstall as injectable pure functions;
// the code below is I/O glue only. The gates, in order:
//
//   1. install source  — only a file a completed updater download handed us.
//                        Scanning writable caches is refused in packaged builds
//                        in every updater mode.
//   2. published hash  — latest-mac.yml must be present, readable, parseable,
//                        must bind a SHA-512 to this exact file, must agree
//                        with the hash the feed reported, and the file must
//                        match it. No branch skips this.
//   3. code signature  — the extracted .app must pass
//                        `codesign --verify --deep --strict` AND carry the
//                        Developer ID Team this build requires.
//
// Any failure aborts before anything is moved, and surfaces the reason.
//
// This closes the install path only. Where the artifact came from — the feed
// origin and the per-user PAT that reaches it — is a separate open problem
// (P0-04); nothing here speaks to it.

function _computeSha512File(filePath) {
  return updaterLogic.computeSha512File(filePath);
}

// Directories the DEV-ONLY cache-scan escape hatch may look in. Every one of
// them is user-writable, which is exactly why resolveInstallZip refuses to use
// them in a packaged app. The legacy `green-door-analytics-updater` path stays in
// the list for pre-rebrand developer profiles.
function _updaterCacheDirs() {
  const caches = path.join(app.getPath('home'), 'Library', 'Caches');
  return [
    path.join(caches, 'fanmetrics-updater', 'pending'),
    path.join(caches, 'fanmetrics-updater'),
    path.join(caches, `${app.getName()}-updater`, 'pending'),
    path.join(caches, `${app.getName()}-updater`),
    path.join(caches, 'green-door-analytics-updater', 'pending'),
    path.join(caches, 'green-door-analytics-updater'),
  ];
}

// spawnSync-shaped runner handed to the verification kernels.
function _execSync(cmd, args) {
  return spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// Expand with ditto, not unzip: ditto is the tool that preserves the symlinks
// and extended attributes inside a .app, and an unzip-flattened bundle fails
// codesign verification for reasons unrelated to its actual signature.
function _extractUpdateZip(zipPath, destDir) {
  try {
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  } catch (e) {
    return { ok: false, detail: e.message };
  }
  const res = _execSync('/usr/bin/ditto', ['-x', '-k', zipPath, destDir]);
  if (!res || res.error) return { ok: false, detail: res && res.error ? res.error.message : 'ditto failed to start' };
  if (res.status !== 0) return { ok: false, detail: `${res.stderr || ''}`.trim().slice(0, 400) };
  return { ok: true };
}

function manualInstallUpdate() {
  const { dialog } = require('electron');
  const crypto = require('crypto');

  const appPath = app.getPath('exe').replace(/\/Contents\/MacOS\/.*$/, '');
  // Fresh, 0700, unpredictable staging directory per attempt so a previous
  // run's leftovers can never be the thing that gets installed.
  const tempDir = path.join(
    app.getPath('temp'),
    `fanmetrics-update-${crypto.randomBytes(8).toString('hex')}`
  );

  const plan = updaterLogic.planManualInstall({
    mode: _updaterMode,
    platform: process.platform,
    isPackaged: app.isPackaged,
    env: process.env,
    buildInfo: getBuildInfo(),
    downloadedZipPath,
    feedSha512: _feedSha512,
    cacheDirs: _updaterCacheDirs(),
    appPath,
    tempDir,
    appPid: process.pid,
    deps: {
      exists: (p) => fs.existsSync(p),
      readText: (p) => fs.readFileSync(p, 'utf8'),
      computeSha512: _computeSha512File,
      selectNewestZip: updaterLogic.selectNewestZip,
      exec: _execSync,
      extractZip: _extractUpdateZip,
      findAppBundle: (d) => updaterLogic.findAppBundle(d, fs),
    },
  });

  if (!plan.ok) {
    log.error(`Manual update refused [${plan.code}] mode=${plan.mode}${plan.detail ? ` — ${plan.detail}` : ''}`);
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) { /* nothing staged */ }
    sendUpdaterStatus('error', { message: plan.error, code: plan.code });
    dialog.showErrorBox('Update Not Installed', plan.error);
    return { ok: false, code: plan.code, error: plan.error };
  }

  log.info(
    `Manual update: gates passed (source=${plan.source}, team=${plan.teamId} via ${plan.signerSource}) — staging swap.`
  );

  // Sibling of the staging dir, not inside it: the script's own cleanup step
  // removes tempDir wholesale, and a script must not delete the file it is
  // still being read from.
  const scriptPath = `${tempDir}.sh`;
  try {
    fs.writeFileSync(scriptPath, plan.script, { mode: 0o700 });
  } catch (e) {
    log.error('Manual update: could not write the swap script:', e.message);
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    const error = 'The update could not be staged for install. Nothing was installed.';
    dialog.showErrorBox('Update Not Installed', error);
    return { ok: false, code: 'SCRIPT_WRITE_FAILED', error };
  }

  const logPath = path.join(app.getPath('logs'), 'updater.log');
  const logFd = fs.openSync(logPath, 'a');
  const child = spawn('bash', [scriptPath], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();

  // Quit the app so the script can replace it
  app.quit();
  return { ok: true, version: plan.version };
}

// --- Auto-updater ---

// Build info & signing detection -----------------------------------------

let _buildInfo = null;
function getBuildInfo() {
  if (!_buildInfo) {
    try {
      // Resolved relative to electron/main.js → build/build-info.json in project root.
      // In dev: the committed default { signed: false } is used.
      // In packaged builds: beforeBuild.js overwrites this with the real signing state.
      _buildInfo = require('../build/build-info.json');
    } catch (_) {
      _buildInfo = { signed: false, channel: 'latest', buildTime: 'unknown' };
    }
  }
  return _buildInfo;
}

function isSignedBuild()      { return updaterLogic.isSignedBuild(getBuildInfo()); }
function isNotarizedBuild()   { return updaterLogic.isNotarizedBuild(getBuildInfo()); }
function isPrivateFeedBuild() { return updaterLogic.isPrivateFeedBuild(getBuildInfo()); }

// Whether this build should use electron-updater at all for the check+download
// pass. Notarized Apple-signed builds use it end-to-end (Squirrel.Mac handles
// install). Unsigned internal builds with a bundled private-feed auth still
// use electron-updater for check+download but fall back to manualInstallUpdate
// for the final .app swap because Squirrel refuses unsigned bundles.
function shouldUseAutoUpdater() {
  return updaterLogic.shouldUseAutoUpdater(getBuildInfo());
}

// Resolve the private-feed updater token at RUNTIME from the environment OR the
// encrypted secret store — never from a file baked into the shipped asar
// (SECURITY §2.2). Priority: env var wins; then the secret store entry the user
// saved via Settings → Workspace → "Update token" (appkeys.updateToken.secret).
// owner/repo are public coordinates (not secret) sourced from build-info.json.
// Token material lives only in this closure: no renderer/preload/IPC/log exposure.
let _privateFeedAuthCache = undefined;
function getPrivateFeedAuth() {
  if (_privateFeedAuthCache !== undefined) return _privateFeedAuthCache;
  const info = getBuildInfo() || {};
  const owner = (typeof info.updaterOwner === 'string' && info.updaterOwner) || 'alecmari';
  const repo  = (typeof info.updaterRepo  === 'string' && info.updaterRepo)  || 'fanmetrics';

  // Env var wins (CI / developer builds with FANMETRICS_UPDATE_TOKEN set).
  // Fallback: read from the encrypted secret store (Settings → Workspace save).
  // This path requires safeStorage to be available (app.ready must have fired).
  const envToken = process.env.FANMETRICS_UPDATE_TOKEN;
  let storedToken = '';
  try {
    const secretStore = require('./store/secret-store');
    if (secretStore.isAvailable()) {
      const entry = secretStore.getEntry('appkeys', 'updateToken');
      storedToken = entry && typeof entry.secret === 'string' ? entry.secret : '';
    }
  } catch (_) {
    // Secret store unavailable (e.g. keychain locked) — fall through.
  }

  const resolvedToken = updaterLogic.resolveUpdateToken({ envToken, storedToken });
  if (resolvedToken) {
    _privateFeedAuthCache = { token: resolvedToken, owner, repo };
    return _privateFeedAuthCache;
  }

  _privateFeedAuthCache = null;
  return null;
}

// Called by the IPC handler after saving or clearing the update token so the
// cached auth is re-resolved and the updater feed reconfigured immediately.
function _invalidateUpdaterAuth() {
  _privateFeedAuthCache = undefined;
  setupUpdateMechanism();
  triggerUpdateCheck();
}

// ── UPDATER REGION START ──────────────────────────────────────────────────
// Everything between this marker and UPDATER REGION END is the updater surface
// that tests/updater-disabled-mode.test.js scans. Two rules hold inside it and
// the scan enforces both:
//
//   • No `autoUpdater.checkForUpdates|checkForUpdatesAndNotify|downloadUpdate|
//     quitAndInstall|setFeedURL` call appears anywhere in this FILE. Those live
//     in electron/updater-logic.js's createUpdaterEntryPoints, behind the
//     disabled gate, where a plain-node test can execute them against a stub.
//   • Every timer armed in this region is dominated by one of the canonical
//     gate forms below.
//
// Adding a new trigger here without a gate turns the suite red; that is the
// point, and it is the property the previous revision did not have.

// Updater shared state ----------------------------------------------------

// The gated side-effect surface. main.js supplies the real autoUpdater and
// logger; the gate, the triggers and the timers all live in updater-logic.js.
const updaterEntryPoints = updaterLogic.createUpdaterEntryPoints({
  autoUpdater,
  log,
  onWarn: (text) => log.warn(`[updater] ${text}`),
});

let _updaterMode = null;   // 'signed-auto' | 'private-auto-manual' | 'unsigned-manual'
// Listener/timer wiring must happen exactly once per process even though
// setupUpdateMechanism re-runs on token save/clear — autoUpdater.on and the
// 4 h poll would otherwise stack a duplicate set per invocation.
let _autoUpdaterWired = false;
let _legacyUpdaterWired = false;
let _updaterState = 'idle';
let _pendingQuitInstall = false;
let _updaterLatestVersion = null;
let _updaterDownloadUrl = null;
let _downloadedRelease = null; // { version, releasedAt } of the downloaded update (lane F2 ring)

function sendUpdaterStatus(state, extra = {}) {
  _updaterState = state;
  if (extra.version) _updaterLatestVersion = extra.version;
  if (extra.downloadUrl) _updaterDownloadUrl = extra.downloadUrl;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:status', {
      status: state,
      mode: _updaterMode,
      signed: isSignedBuild(),
      ...extra,
    });
  }
}

function _defaultUpdaterMode() {
  return updaterLogic.defaultUpdaterMode(getBuildInfo());
}

function getUpdaterStatusSnapshot() {
  // Report disabled honestly rather than leaving the UI showing a stale
  // 'idle'/'not-available' that implies a check happened. `updatesDisabled` is
  // its own field, not a value smuggled into `state`, so a consumer reading
  // `state` cannot mistake "switched off" for "checked, nothing found".
  const gate = updaterEntryPoints.status();
  const disabled = gate.disabled;
  return {
    updatesDisabled: disabled,
    disabledVia: disabled ? gate.via : null,
    mode: _updaterMode || _defaultUpdaterMode(),
    signed: isSignedBuild(),
    notarized: isNotarizedBuild(),
    privateFeed: isPrivateFeedBuild(),
    channel: getBuildInfo().channel || 'latest',
    currentVersion: app.getVersion(),
    latestVersion: _updaterLatestVersion,
    state: disabled ? 'disabled' : _updaterState,
    downloadUrl: disabled ? null : _updaterDownloadUrl,
    arch: process.arch,
  };
}

// Auto-updater path -------------------------------------------------------
// Uses electron-updater for the check + download pass. The feed source differs
// by build type:
//
//   • Signed + notarized builds — read the feed from the packaged
//     app-update.yml that electron-builder generates from build.publish, and
//     hand the install off to Squirrel.Mac via autoUpdater.quitAndInstall().
//
//   • Unsigned builds with a bundled private-feed auth — call setFeedURL()
//     with an authenticated GitHub provider so the app can pull release
//     metadata + .zip assets from the private release repo without the user
//     setting GH_TOKEN. Final .app swap is done by manualInstallUpdate()
//     because Squirrel.Mac refuses unsigned bundles.
//
// The token is injected at runtime: env FANMETRICS_UPDATE_TOKEN wins; else
// the encrypted secret store entry appkeys/updateToken is used. The token is
// never written to logs, the updater status payload, or any renderer-visible surface.

function setupAutoUpdater() {
  const privateAuth = getPrivateFeedAuth();
  const signed = isSignedBuild();
  // Squirrel.Mac only requires a valid Developer ID signature on the incoming
  // bundle, not notarization — so signed-but-not-notarized builds still use
  // the native install path. Notarization only affects Gatekeeper's
  // first-launch dialog and is tracked separately for UI/debug surfacing.
  // win32 has no manual .app swap: unsigned NSIS installs go through
  // electron-updater's quitAndInstall (latest.yml), i.e. the 'signed-auto' route.
  _updaterMode = signed ? 'signed-auto' : updaterLogic.defaultUpdaterMode({ signed: false, privateFeed: true });

  // electron-updater's own AppUpdater constructor wires an internal
  // `this.on('error', (error) => this._logger.error(...))` listener that logs
  // the FULL error (headers/cookies baked into HttpError#message/#stack — see
  // updater-logic.js's NO_UPDATE_FEED_404_FINGERPRINT comment) on every
  // updater error, including the expected 404 when the app is current or the
  // releases feed is private. That internal call is the source of the noisy
  // dump, not any call site in this file, so it can only be quieted at the
  // logger boundary: hand electron-updater a thin wrapper around `log` whose
  // .error() reclassifies via updaterLogic.classifyUpdaterError before
  // writing, and passes every other level straight through unchanged.
  autoUpdater.logger = {
    error: (...args) => {
      const classified = updaterLogic.classifyUpdaterError(args.length === 1 ? args[0] : args.join(' '));
      if (classified.quiet) {
        log.info(`[updater] ${classified.message}`);
        return;
      }
      log.error(...args);
    },
    warn:  (...args) => log.warn(...args),
    info:  (...args) => log.info(...args),
    debug: (...args) => log.debug(...args),
    silly: (...args) => log.silly(...args),
    transports: log.transports,
  };
  autoUpdater.logger.transports.file.level = 'info';
  // electron-updater refuses to check in unpackaged apps (isPackaged ||
  // forceDevUpdateConfig gate). SA_DEV_UPDATE_CHECK=1 opts a DEV run into live
  // feed checks so the update pipeline can be verified end to end without a
  // packaged build. No effect on packaged builds; feed config still comes from
  // the setFeedURL call below.
  if (!app.isPackaged && process.env.SA_DEV_UPDATE_CHECK === '1') {
    autoUpdater.forceDevUpdateConfig = true;
  }
  autoUpdater.autoDownload = true;
  // Never let electron-updater try to install on its own — we either call
  // quitAndInstall explicitly (signed+notarized) or route through the manual
  // installer (unsigned private feed). autoInstallOnAppQuit would cross-fire
  // on unsigned builds and surface a Squirrel failure dialog to the user.
  autoUpdater.autoInstallOnAppQuit = false;

  // Authenticate the private-GitHub feed when a token was baked in. This
  // overrides the app-update.yml feed for this process only.
  if (privateAuth) {
    try {
      // Gated in updater-logic: configuring a credentialled feed is already a
      // network target, so it is refused in its own right rather than relying
      // on setupUpdateMechanism having returned earlier.
      const feed = updaterEntryPoints.configureFeed({
        provider: 'github',
        owner:    privateAuth.owner,
        repo:     privateAuth.repo,
        private:  true,
        token:    privateAuth.token,
      });
      if (feed.ok) log.info(`Updater: private GitHub feed authenticated (${privateAuth.owner}/${privateAuth.repo}).`);
    } catch (err) {
      // Keep the error message short so no token fragment leaks via stack.
      log.error('Updater: failed to configure private GitHub feed.');
    }
  }

  if (_autoUpdaterWired) return;
  _autoUpdaterWired = true;

  autoUpdater.on('checking-for-update', () => sendUpdaterStatus('checking'));
  autoUpdater.on('update-available', (info) => sendUpdaterStatus('available', { version: info.version }));
  autoUpdater.on('update-not-available', () => sendUpdaterStatus('not-available'));
  autoUpdater.on('download-progress', (p) => sendUpdaterStatus('downloading', { percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => {
    updateDownloaded = true;
    downloadedZipPath = info.downloadedFile;
    // Record what the feed said this file hashes to. UpdateInfo carries the
    // same field names as latest-mac.yml (path / sha512 / files[].url|sha512),
    // so the same selector applies. Null when the feed named no hash for this
    // file — the install gate then relies on the on-disk metadata alone.
    _feedSha512 = null;
    try {
      const picked = updaterLogic.selectExpectedSha512({
        parsed: info,
        zipBasename: path.basename(downloadedZipPath || ''),
      });
      if (picked.ok) _feedSha512 = picked.sha512;
    } catch (_) { /* leave null; the yml gate still runs */ }
    // Release 18 lane F2: the team's update ring reads the release date and version.
    _downloadedRelease = { version: typeof info.version === 'string' ? info.version : null, releasedAt: updaterLogic.ringClockStart(info.releaseDate, Date.now()) };
    log.info('Update downloaded to:', downloadedZipPath);
    sendUpdaterStatus('downloaded', { version: info.version });
  });
  autoUpdater.on('error', (err) => {
    // Same classification as the logger wrapper above: the expected 404 (app
    // current, or a private/unconfigured feed) collapses to one quiet line
    // instead of the header/cookie dump; a genuinely unexpected error still
    // logs in full at error level.
    //
    // electron-updater's own AppUpdater constructor already wires
    // `this.on('error', (error) => this._logger.error(...))` (registered
    // before this listener, in the constructor — see AppUpdater.js), which
    // routes through the `autoUpdater.logger` wrapper above and — on the
    // quiet path — has ALREADY written the one quiet line by the time this
    // handler runs. Logging it again here would double it (live-qa bug 2:
    // the quiet line printed twice per check). So this handler only logs the
    // quiet case implicitly via that earlier call, and only emits its own
    // log line for the non-quiet (real-error) case, unchanged from before.
    // Non-logging work below (sendUpdaterStatus, the updateDownloaded guard)
    // runs identically on both paths — quiet or not, the renderer still needs
    // to hear about the failed check.
    const classified = updaterLogic.classifyUpdaterError(err);
    if (!classified.quiet) {
      log.error('Auto-updater error:', err && err.message ? err.message : String(err));
    }
    if (updateDownloaded) return; // zip downloaded; manual installer handles it
    // D1 (perf 1.5.2 review, privacy): `err.message` on an electron-updater
    // HttpError bakes in the full response headers (including any
    // Set-Cookie) for every http error, and this payload crosses the IPC
    // boundary to the renderer via sendUpdaterStatus. Never forward it
    // verbatim: on the quiet (expected-404) path send the classifier's own
    // header-free line, otherwise strip the header/cookie dump first.
    sendUpdaterStatus('error', {
      message: classified.quiet
        ? classified.message
        : updaterLogic.sanitizeUpdaterErrorMessage(err && err.message ? err.message : 'Update error'),
    });
  });

  // Initial check after 5 s, then re-poll every 4 h while the app stays open.
  // electron-updater itself does not schedule periodic checks; we own the cadence.
  // triggerUpdateCheck is mode-aware, so if the token is later cleared and the
  // process drops back to unsigned-manual these timers become no-ops.
  //
  // Armed through the gated entry point: an armed timer is a deferred network
  // request, so arming is what gets refused. There is no "armed but inert".
  updaterEntryPoints.armPolling({
    label: 'auto-updater',
    initialMs: 5000,
    intervalMs: 4 * 60 * 60 * 1000,
    run: () => triggerUpdateCheck(),
  });
}

// Unsigned build path -----------------------------------------------------
// URL to a public JSON file: { "version": "3.0.1", "url": "https://..." }
// Host at a GitHub Pages URL or public raw file URL before distributing.
// When null the legacy updater reports "Manual updates only" and does nothing else.
const LEGACY_UPDATE_METADATA_URL = null;

function setupLegacyManualUpdater() {
  _updaterMode = 'unsigned-manual';

  // The legacy path arms its own 10s + 4h timers and fetches a metadata URL, so
  // it needs the same gate — reaching it through setupUpdateMechanism is not the
  // only way in.
  const gate = updaterEntryPoints.beginMechanism('legacy manual checker');
  if (gate.skipped) return;

  if (!LEGACY_UPDATE_METADATA_URL) {
    log.info('Updater: unsigned build, no metadata URL configured — manual updates only');
    return;
  }

  async function checkLegacyUpdate() {
    try {
      const res = await fetch(LEGACY_UPDATE_METADATA_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const meta = await res.json();
      const latest = meta.version;
      if (!latest) return;
      const current = app.getVersion();
      if (latest !== current) {
        sendUpdaterStatus('available', { version: latest, downloadUrl: meta.url || null });
        log.info(`Updater: unsigned — v${latest} available`);
      } else {
        sendUpdaterStatus('not-available');
      }
    } catch (err) {
      log.warn('Legacy updater check failed:', err.message);
    }
  }

  // First check after 10 s, then every 4 h — armed through the same gated
  // entry point as the electron-updater cadence.
  if (_legacyUpdaterWired) return;
  _legacyUpdaterWired = true;
  updaterEntryPoints.armPolling({
    label: 'legacy manual',
    initialMs: 10000,
    intervalMs: 4 * 60 * 60 * 1000,
    run: () => checkLegacyUpdate(),
  });
}

function setupUpdateMechanism() {
  // GATE 0 — before feed configuration, before any listener, before any timer.
  // Everything downstream of this point either configures a feed URL or arms a
  // poll, so a guard placed any later would still leak a network request on a
  // machine that is not meant to receive releases.
  const gate = updaterEntryPoints.beginMechanism('update mechanism');
  if (gate.skipped) {
    sendUpdaterStatus('disabled', { message: gate.message, code: gate.code });
    return;
  }
  if (shouldUseAutoUpdater()) {
    if (isSignedBuild()) {
      log.info('Updater: signed build — electron-updater for check/download/install (Squirrel.Mac)');
    } else {
      log.info('Updater: private-feed build — electron-updater check/download, manual .app swap on install');
    }
    setupAutoUpdater();
  } else {
    log.info('Updater: unsigned build without private feed — using legacy manual updater');
    setupLegacyManualUpdater();
  }
}

/**
 * The manual "check now" path, also reached from _invalidateUpdaterAuth on
 * token save/clear and from the polling cadence. Neither goes through
 * setupUpdateMechanism, so the gate is applied here in its own right — inside
 * updaterEntryPoints.checkNow, where a test executes it.
 *
 * Resolves to a TYPED result that crosses IPC unchanged:
 *   { ok, skipped, checked, code, state, message?, version?, mode? }
 * A disabled run carries skipped:true and code UPDATES_DISABLED. This is what
 * lets the settings screen say "updates are off" instead of reporting a green
 * "Update check complete." for a check that never happened.
 */
function triggerUpdateCheck() {
  return updaterEntryPoints.checkNow({ mode: _updaterMode });
}

/**
 * Mode-aware install entry point used by the renderer's "Install & restart"
 * action.
 *
 *   • signed-auto           — Developer ID signed build; hand the install off
 *                             to autoUpdater.quitAndInstall via before-quit so
 *                             Squirrel.Mac applies the payload.
 *   • private-auto-manual   — electron-updater downloaded the zip, but the
 *                             final .app swap goes through manualInstallUpdate
 *                             because Squirrel refuses unsigned bundles.
 *   • unsigned-manual       — no electron-updater involvement; manualInstall-
 *                             Update only.
 *
 * Both manual modes run the identical gate chain in manualInstallUpdate: the
 * mode selects the ROUTE, never the level of checking.
 *
 * Returns:
 *   { ok: true, mode }                       — install was scheduled
 *   { ok: false, mode, error, code? }        — install was not scheduled
 */
/**
 * Release 18 lane F2: the team's update ring at the install decision. A no-op
 * (null) unless this Mac is in a team whose safety net is attached and a ring
 * applies; otherwise the refusal installUpdateNow answers.
 */
function _ringRefusal() {
  let inputs = null;
  try { inputs = require('./v2/sync/safety-wiring').ringInputs({ version: _downloadedRelease && _downloadedRelease.version }); } catch (_) { inputs = null; }
  if (!inputs) return null;
  const d = updaterLogic.ringDecision({ ...inputs, releasedAt: _downloadedRelease && _downloadedRelease.releasedAt, now: Date.now() });
  if (d.install) return null;
  log.info(`[updater] install waits for the team's update ring (${d.reason})`);
  return {
    ok: false, mode: _updaterMode, error: d.message,
    code: d.reason === 'paused' ? updaterLogic.RING_PAUSED_CODE : updaterLogic.RING_HOLD_CODE,
    waitUntil: d.waitUntil,
  };
}

function installUpdateNow() {
  // Last line of defence. Nothing should have downloaded anything with updates
  // disabled, but install is the irreversible step — it replaces the app bundle
  // — so it refuses on its own rather than trusting that the earlier gates held.
  const refusal = updaterEntryPoints.refuseInstallIfDisabled();
  if (refusal) return { ...refusal, mode: _updaterMode };
  if (updaterLogic.resolveInstallRoute(_updaterMode) === 'squirrel') {
    if (!updateDownloaded) {
      return { ok: false, mode: _updaterMode, error: 'No update has been downloaded yet.' };
    }
    const held = _ringRefusal();
    if (held) return held;
    if (_pendingQuitInstall) {
      return { ok: true, mode: _updaterMode, alreadyScheduled: true };
    }
    // before-quit handler will call autoUpdater.quitAndInstall once cleanup
    // drains. Marking _pendingQuitInstall here is informational; the handler
    // also guards against double-fire.
    log.info('Install requested — quitting to apply downloaded update via electron-updater.');
    setTimeout(() => app.quit(), 0);
    return { ok: true, mode: _updaterMode };
  }

  if (process.platform !== 'darwin') {
    return {
      ok: false,
      mode: _updaterMode,
      error: updaterLogic.ABORT_MESSAGES.UNSUPPORTED_PLATFORM,
      code: updaterLogic.ABORT_CODES.UNSUPPORTED_PLATFORM,
      platform: process.platform,
    };
  }
  if (!updateDownloaded && !downloadedZipPath) {
    return { ok: false, mode: _updaterMode, error: 'No update has been downloaded yet.' };
  }
  const ringHeld = _ringRefusal();
  if (ringHeld) return ringHeld;
  const res = manualInstallUpdate();
  return res.ok
    ? { ok: true, mode: _updaterMode, version: res.version || null }
    : { ok: false, mode: _updaterMode, error: res.error, code: res.code };
}

// ── UPDATER REGION END ────────────────────────────────────────────────────
// The before-quit hand-off to Squirrel.Mac is the one updater trigger outside
// this region; it is gated through updaterEntryPoints.installOnQuit and is
// covered by the same scan.

// --- Auto-scrape scheduler ---
const schedulerStatePath = path.join(app.getPath('userData'), 'scheduler-state.json');
let schedulerInterval = null;
// In-memory monotonic tick tracker for clock-jump detection. Not persisted —
// on cold boot the first tick always takes the normal path.
let _lastTickMs = 0;
const CLOCK_JUMP_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes

function getLocalTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
  catch (_) { return 'UTC'; }
}

function formatLocalDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}


function loadSchedulerState() {
  try {
    if (fs.existsSync(schedulerStatePath)) {
      const raw = JSON.parse(fs.readFileSync(schedulerStatePath, 'utf8'));
      // Prototype-pollution guard
      if (raw && typeof raw === 'object') {
        for (const dangerous of ['__proto__', 'prototype', 'constructor']) {
          if (Object.prototype.hasOwnProperty.call(raw, dangerous)) {
            delete raw[dangerous];
          }
        }
      }
      // Migrate old format: { lastAutoScrapeDate } → { lastAutoScrape }
      if (raw.lastAutoScrapeDate && !raw.lastAutoScrape) {
        raw.lastAutoScrape = { date: raw.lastAutoScrapeDate, status: 'completed' };
        delete raw.lastAutoScrapeDate;
      }
      return raw;
    }
  } catch (err) {
    // Silent fallback previously masked real corruption. Surface via the
    // same warning queue used for settings.json / accounts.json so the
    // renderer can alert the user and so we leave a backup for forensics.
    log.error(`Scheduler: failed to parse ${schedulerStatePath}: ${err.message}`);
    try {
      const { _backupCorrupt } = require('./store/shared/migration');
      _backupCorrupt(schedulerStatePath);
    } catch (backupErr) {
      log.error(`Scheduler: also failed to back up corrupt state: ${backupErr.message}`);
    }
  }
  return {};
}

function saveSchedulerState(state) {
  atomicWriteSync(schedulerStatePath, JSON.stringify(state, null, 2));
}

// ─────────────────────────────────────────────────────────────────────────────
// PERF-152 (4): durable completion markers for one-time boot passes.
// ─────────────────────────────────────────────────────────────────────────────
// Several passes in the whenReady block are "guarded one-shots": idempotent, so
// safe to re-run, and therefore re-run on every boot forever. Idempotent is not
// the same as free — the ST-13 comment-id reconcile selects every `syn:%` row
// and does a per-row occupant lookup each time, to conclude there is nothing
// left to do.
//
// So record that a pass finished, and skip it next boot. Keyed by a VERSION the
// pass itself owns: bumping that constant invalidates the marker and makes every
// profile run the pass exactly once more. The stored value is the version that
// completed, not a boolean, so a downgrade cannot be mistaken for an upgrade.
//
// Follows the scheduler-state file pattern directly above — userData JSON
// through atomicWriteSync (tmp + fsync + rename), so a crash mid-write can
// never leave a half-written marker that claims a pass finished when it did
// not. Missing, unreadable, or corrupt file = "not completed": the pass simply
// runs, which is the safe direction for a marker to fail in.
const bootPassStatePath = path.join(app.getPath('userData'), 'boot-pass-state.json');

function loadBootPassState() {
  try {
    if (fs.existsSync(bootPassStatePath)) {
      const raw = JSON.parse(fs.readFileSync(bootPassStatePath, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    }
  } catch (err) {
    // Never fail a boot over a marker file. Losing it costs one extra run of an
    // idempotent pass; refusing to boot costs the user the app.
    log.warn(`[main] boot-pass state unreadable (${err.message}) — treating every pass as not yet run`);
  }
  return {};
}

/** Has `key` already completed at exactly `version`? */
function isBootPassComplete(key, version) {
  const entry = loadBootPassState()[key];
  return !!entry && entry.version === version;
}

/** Record `key` as completed at `version`. Best-effort: a failed write means the
 *  pass runs again next boot, which is harmless for an idempotent pass. */
function markBootPassComplete(key, version, extra) {
  try {
    const state = loadBootPassState();
    state[key] = { version, completedAt: new Date().toISOString(), ...(extra || {}) };
    atomicWriteSync(bootPassStatePath, JSON.stringify(state, null, 2));
    return true;
  } catch (err) {
    log.warn(`[main] could not record boot-pass completion for ${key}: ${err.message}`);
    return false;
  }
}

/** Marker key for the ST-13 comment-id reconcile. */
const BOOT_PASS_COMMENT_ID_RECONCILE = 'st13-comment-id-reconcile';

// 154-1 / 1.8.4: the scheduler tick is one of the four collection choke points
// (electron/collection-switch.js). Since the 2026-11-20 ruling it is armed only
// on the team's collector Mac (or under the dev/test override). Logged once per
// boot, not per tick: a minute-by-minute "collection is off" line would be
// noise in every log file the app ever writes.
let _collectionDisabledLogged = false;

function runSchedulerCheck() {
  const store = require('./store');
  const settings = store.loadSettings();
  if (!settings.autoScrapeEnabled) return;
  if (!collectionSwitch.isCollectionEnabled()) {
    if (!_collectionDisabledLogged) {
      _collectionDisabledLogged = true;
      log.info('[scheduler] scheduled collection is off on this Mac — '
        + 'sweeps run on the team\'s collector Mac. No scheduled run will start.');
    }
    return;
  }

  const now = new Date();
  const nowMs = now.getTime();
  const todayStr = formatLocalDate(now);
  const { scheduledHour, tz, cadence, dayOfWeek, schedulingTz } = _scheduleParamsFrom(settings);

  // 'manual' cadence: never auto-trigger. Clear any stale nextScheduledAtMs so
  // the state file doesn't mislead on the next read, then return immediately.
  if (cadence === 'manual') {
    const state = loadSchedulerState();
    if (state.nextScheduledAtMs && state.nextScheduledAtMs !== Infinity) {
      state.nextScheduledAtMs = null;
      state.cadence = 'manual';
      saveSchedulerState(state);
    }
    return;
  }
  _runSchedulerDecision({ now, nowMs, todayStr, scheduledHour, tz, cadence, dayOfWeek, schedulingTz });
}

/** The schedule settings, clamped exactly as the scheduler always has. Pure. */
function _scheduleParamsFrom(settings) {
  // Defensive clamp — bad values (NaN, strings, >23) produce Invalid Date
  // and either freeze the scheduler or fire at the wrong hour.
  const rawHour = settings.autoScrapeHour;
  const parsedHour = typeof rawHour === 'number' ? rawHour : Number(rawHour);
  const scheduledHour = Number.isFinite(parsedHour)
    ? Math.min(23, Math.max(0, Math.floor(parsedHour)))
    : 9;
  const tz = getLocalTimezone();

  // W6 cadence settings. Defaults: weekly + Sunday — aligning the implementation
  // with the long-standing UI promise of "weekly · Sundays". The backend was
  // previously daily-only even though the UI always said "weekly"; this brings
  // the actual scheduler behavior into sync with what the UI has always shown.
  // 'manual' means the user controls scraping entirely — the scheduler never fires.
  const rawFrequency = settings.scrapingFrequency;
  const cadence = (rawFrequency === 'daily' || rawFrequency === 'weekly' || rawFrequency === 'manual')
    ? rawFrequency : 'weekly'; // default: weekly
  const rawDayOfWeek = settings.scrapingDayOfWeek;
  const dayOfWeek = (typeof rawDayOfWeek === 'string' && rawDayOfWeek.length >= 3)
    ? rawDayOfWeek : 'sun'; // default: Sunday
  // workspaceTimezone: use for tz-aware scheduling when set; otherwise host-local.
  // The host's local timezone (tz) is used for change-detection on the state object.
  const workspaceTz = (typeof settings.workspaceTimezone === 'string' && settings.workspaceTimezone.trim().length > 0)
    ? settings.workspaceTimezone.trim() : null;
  // The scheduling timezone: prefer workspace, fall back to host.
  const schedulingTz = workspaceTz || null;
  return { scheduledHour, tz, cadence, dayOfWeek, schedulingTz };
}

/**
 * Catch-up inputs from the scheduler state: the completion time of the last
 * COMPLETED sweep (a failed one does not count as having swept its period),
 * and when the schedule was last changed.
 */
function _catchupOpts(state) {
  const st = state || {};
  const done = st.lastAutoScrape && st.lastAutoScrape.status === 'completed' && Number.isFinite(Number(st.lastRunMs))
    ? Number(st.lastRunMs) : null;
  const changed = Number.isFinite(Number(st.scheduleChangedAtMs)) ? Number(st.scheduleChangedAtMs) : null;
  return { lastRunMs: done, notBeforeMs: changed };
}

function _runSchedulerDecision({ now, nowMs, todayStr, scheduledHour, tz, cadence, dayOfWeek, schedulingTz }) {
  const state = loadSchedulerState();
  const last = state.lastAutoScrape || {};

  // A success dated after now (the clock was set back) is pinned to now, once:
  // it still counts for the period the clock shows (no re-sweep), and ages out
  // at the next one instead of reading "already swept" until the date passes.
  // The same for the last-run marks (lastRunMs, lastRunDate, lastAutoScrape).
  // Round 5: a success whose own period starts at the very next scheduled time
  // (the clock went back across that time, e.g. a fast clock corrected by a
  // few minutes just after the sweep) is pinned to that period's start rather
  // than to now: it still counts for the period it was made in, so the next
  // occurrence does not sweep it again. lastRunMs is pinned to now as before,
  // so Status still flags the period as unconfirmed.
  const nextOcc = cadence === 'manual' ? null : computeNextScheduledAtMsForCadence(now, cadence, scheduledHour, dayOfWeek, schedulingTz);
  const pinOk = (v) => {
    if (!(Number.isFinite(v) && v > nowMs)) return v;
    const own = sweepPlan.periodStartMs({ nowMs: v, cadence, hour: scheduledHour, dayOfWeek, tz: schedulingTz, computeNext: computeNextScheduledAtMsForCadence });
    return own > nowMs && own === nextOcc ? own : nowMs;
  };
  const okIn = state.platformOk && typeof state.platformOk === 'object' ? state.platformOk : {};
  const okPinned = {};
  let okChanged = false;
  for (const [k, v] of Object.entries(okIn)) { okPinned[k] = pinOk(v); if (okPinned[k] !== v) okChanged = true; }
  const lastAhead = state.lastAutoScrape && typeof state.lastAutoScrape.date === 'string' && state.lastAutoScrape.date > todayStr;
  const runDateAhead = typeof state.lastRunDate === 'string' && state.lastRunDate > todayStr;
  if (okChanged || Number(state.lastRunMs) > nowMs || lastAhead || runDateAhead) {
    state.platformOk = okPinned;
    if (Number(state.lastRunMs) > nowMs) state.lastRunMs = nowMs;
    if (runDateAhead) state.lastRunDate = todayStr;
    if (lastAhead) state.lastAutoScrape = { ...state.lastAutoScrape, date: todayStr };
    saveSchedulerState(state);
    log.warn('Scheduler: success and run times dated in the future were pinned to now (the clock went back)');
  }

  // --- Schedule change (cadence / day / hour) — checked FIRST ---
  // Round 3: before any heal, because the heals rewrite state.cadence and
  // state.dayOfWeek and so hid the change from this check.
  const cadenceChanged = state.cadence && state.cadence !== cadence;
  const dowChanged = cadence === 'weekly' && state.dayOfWeek && state.dayOfWeek !== dayOfWeek;
  // Round 3: the hour is remembered too (older state files have none: it is
  // recorded below without a recompute).
  const hourChanged = Number.isFinite(state.hour) && state.hour !== scheduledHour;
  if (cadenceChanged || dowChanged || hourChanged) {
    // The owner changed the schedule. The next sweep is simply the next
    // scheduled time on the NEW schedule after now — no catch-up, so a change
    // never sweeps at the moment it is made. When it fires, the per-platform
    // owed plan (measured on the new schedule's period) decides what is owed;
    // a platform already swept in that period is skipped. The change time is
    // kept so later catch-ups (wake, clock jump, stale heals) do not catch up
    // a new-schedule time from before the change.
    log.warn(`Scheduler: schedule changed (cadence ${state.cadence}→${cadence}, day ${state.dayOfWeek}→${dayOfWeek}, hour ${state.hour}→${scheduledHour}) — next sweep at the next new occurrence, no catch-up`);
    state.nextScheduledAtMs = computeNextScheduledAtMsForCadence(now, cadence, scheduledHour, dayOfWeek, schedulingTz);
    state.scheduleChangedAtMs = nowMs;
    state.timezone = tz;
    state.cadence = cadence;
    state.dayOfWeek = dayOfWeek;
    state.hour = scheduledHour;
    saveSchedulerState(state);
  }

  // --- Heal poisoned nextScheduledAtMs from earlier buggy boots ---
  // A pre-fix boot may have persisted `tomorrow` into scheduler-state.json even
  // though today was never scraped. Detect that shape and recompute with catch-up
  // so the day isn't silently skipped on every subsequent boot.
  //
  // For the daily cadence: check against today's local window.
  // For weekly: if the stored target is >7 days in the future, something is stale.
  if (state.nextScheduledAtMs) {
    let isStateStale = false;
    if (cadence === 'daily') {
      const todayAtMs = new Date(
        now.getFullYear(), now.getMonth(), now.getDate(), scheduledHour, 0, 0, 0
      ).getTime();
      // `state.lastRunDate` is REQUIRED here. A device that has never completed
      // a scheduled run has no "missed day" to catch up on — its future target
      // is the SA-001 clean-enable seed, not a poisoned one.
      //
      // Without that clause this branch and the SA-001 upgrade heal below
      // deadlock on a first enable made after the configured hour (observed on
      // the mini, 2026-08-25, 11:38–12:04, two log lines ~20ms apart on every
      // 60s tick and no scrape ever): this heal saw "hour passed, not run
      // today, target in the future", recomputed WITH catch-up to ≈now; the
      // upgrade heal then saw a past-or-now target with lastRunDate=null and
      // recomputed WITHOUT catch-up to tomorrow; the next tick started over.
      // The run decision (targetMet && notYetToday) was never reached with a
      // met target. Requiring lastRunDate makes the two heals mutually
      // exclusive — this one owns "a device that runs, missed a day", the
      // upgrade heal owns "a device that has never run" — so SA-001's
      // no-immediate-sweep-on-clean-enable intent holds and the target rests
      // at tomorrow, stable. Vacation catch-up is untouched: a device WITH a
      // lastRunDate still heals with catch-up and fires.
      isStateStale = nowMs >= todayAtMs && Boolean(state.lastRunDate) &&
        state.lastRunDate !== todayStr && state.nextScheduledAtMs > nowMs &&
        // A nothing-owed settle today (_settleNothingOwed) already aimed the
        // target at the next period; healing it back to now looped every tick.
        !(state.lastSettled && state.lastSettled.date === todayStr);
    } else if (cadence === 'weekly') {
      // For weekly: stale if the stored target is more than 8 days away (impossible
      // under correct operation) or if a week was skipped.
      isStateStale = state.nextScheduledAtMs > nowMs + 8 * 24 * 60 * 60 * 1000;
    }
    // Round 3: a heal whose catch-up lands on the target already set is no heal
    // (a schedule change today, or a sweep already done by time) — skip it, so
    // it cannot rewrite the state file on every tick.
    if (isStateStale && computeNextScheduledAtMsForCadenceWithCatchup(
      now, cadence, scheduledHour, dayOfWeek, schedulingTz, state.lastRunDate, todayStr, _catchupOpts(state)
    ) === state.nextScheduledAtMs) {
      isStateStale = false;
    }
    if (isStateStale) {
      log.warn(
        `Scheduler: healing stale nextScheduledAtMs` +
        ` (target=${new Date(state.nextScheduledAtMs).toISOString()},` +
        ` cadence=${cadence}, todayStr=${todayStr}, lastRunDate=${state.lastRunDate ?? 'null'}) — recomputing with catch-up`
      );
      state.nextScheduledAtMs = computeNextScheduledAtMsForCadenceWithCatchup(
        now, cadence, scheduledHour, dayOfWeek, schedulingTz, state.lastRunDate, todayStr, _catchupOpts(state)
      );
      state.timezone = tz;
      state.cadence = cadence;
      state.dayOfWeek = dayOfWeek;
      saveSchedulerState(state);
    }
  }

  // --- Clock-jump detection (large forward/backward shift, suspend/resume) ---
  // Compare this tick's Date.now() against the prior tick. Intervals fire
  // every 60s; anything > 10 min implies suspend, manual time change, or DST.
  if (_lastTickMs > 0) {
    const tickDelta = Math.abs(nowMs - _lastTickMs);
    // Round 5: a target already in the past (the Mac slept through its
    // scheduled time) is kept, so the wake catches it up once — the run
    // decision and the owed plan, measured on the CURRENT period, decide what
    // is swept. Recomputing it here moved it to the next occurrence and
    // silently dropped the slept-through period. Only a future target is
    // recomputed (a clock set back, DST).
    const keepPastTarget = Number.isFinite(state.nextScheduledAtMs) && state.nextScheduledAtMs <= nowMs;
    if (tickDelta > CLOCK_JUMP_THRESHOLD_MS && keepPastTarget) {
      log.warn(`Scheduler: clock jump detected (delta=${Math.round(tickDelta/1000)}s) — the scheduled time ${new Date(state.nextScheduledAtMs).toISOString()} has passed; catching it up once`);
    } else if (tickDelta > CLOCK_JUMP_THRESHOLD_MS) {
      log.warn(`Scheduler: clock jump detected (delta=${Math.round(tickDelta/1000)}s) — recomputing nextScheduledAtMs and evaluating run conditions`);
      state.nextScheduledAtMs = computeNextScheduledAtMsForCadenceWithCatchup(
        now, cadence, scheduledHour, dayOfWeek, schedulingTz, state.lastRunDate, todayStr, _catchupOpts(state)
      );
      state.timezone = tz;
      state.cadence = cadence;
      state.dayOfWeek = dayOfWeek;
      saveSchedulerState(state);
      _lastTickMs = nowMs;
      // Fall through: evaluate run conditions so DST spring-forward that crosses
      // the scheduled hour still fires today.
    }
  }
  _lastTickMs = nowMs;

  // --- Cadence / day-of-week / timezone change detection ---
  // If the stored cadence, day-of-week (for weekly), or host-timezone differs
  // from the current setting, recompute the target so the new schedule takes
  // effect immediately on this cycle (not the next).
  //
  // day-of-week is only meaningful for the 'weekly' cadence — changing it
  // while cadence is 'daily' or 'manual' is a no-op on the schedule.
  const tzChanged = state.timezone && state.timezone !== tz;
  if (tzChanged) {
    log.warn(`Scheduler: timezone changed (${state.timezone} → ${tz}) — recomputing nextScheduledAtMs`);
    state.nextScheduledAtMs = computeNextScheduledAtMsForCadenceWithCatchup(
      now, cadence, scheduledHour, dayOfWeek, schedulingTz, state.lastRunDate, todayStr, _catchupOpts(state)
    );
    state.timezone = tz;
    state.cadence = cadence;
    state.dayOfWeek = dayOfWeek;
    saveSchedulerState(state);
    // Fall through: after recompute, still evaluate run conditions below.
  }

  // Remember the schedule hour (older state files have none) so a later hour
  // change is seen above. Recorded once, without a recompute.
  if (!Number.isFinite(state.hour)) {
    state.hour = scheduledHour;
    saveSchedulerState(state);
  }

  // --- First-ever boot: seed nextScheduledAtMs ---
  // SA-001: use the non-catch-up helper so enabling auto-scrape after the
  // configured hour advances to tomorrow instead of firing an immediate
  // sweep on the next tick. Catch-up is intentionally not applied on a
  // clean enable — adding one would require an explicit user opt-in.
  if (!state.nextScheduledAtMs) {
    if (!state.lastRunDate && last.date) state.lastRunDate = last.date;
    state.nextScheduledAtMs = computeNextScheduledAtMsForCadence(
      now, cadence, scheduledHour, dayOfWeek, schedulingTz
    );
    state.timezone = tz;
    state.cadence = cadence;
    state.dayOfWeek = dayOfWeek;
    saveSchedulerState(state);
  }

  // --- Upgrade heal: stale-past nextScheduledAtMs from buggy first-seed ---
  // A user who toggled auto-scrape on a prior (buggy) build, where the seed
  // wrote `now.getTime()`, and who quit before the first tick fired, will
  // boot the fix with a populated-but-already-past target on disk. Without
  // this guard the next tick would fire the same immediate sweep SA-001 is
  // meant to prevent.
  //
  // Scoped to `!state.lastRunDate` so we only heal the upgrade-from-buggy-
  // seed case (no successful run has ever occurred). Vacation users with a
  // legitimately missed day still hit the existing catch-up paths above —
  // those are a different invariant (the future-target heal at the top of
  // this function plus the basic targetMet check) and stay untouched.
  //
  // 2026-08-25, mini first-enable incident: `!state.lastRunDate` alone was too
  // wide. The SA-001 seed itself writes a target for a never-run device, and
  // the moment that legitimate target came due it satisfied this condition too
  // — so every arrival was pushed to the next occurrence and a device that had
  // never run could never run. The extra discriminator is whether the target
  // sits ON the schedule grid: the seed only ever writes an exact scheduled
  // occurrence, while the buggy build wrote a raw `now.getTime()`. Asking the
  // app's own cadence function what occurrence immediately follows the instant
  // before the target answers that without a second copy of the hour math, and
  // it stays correct under workspaceTimezone and the weekly day-of-week.
  //
  // This also makes the heal one-shot: its own output is on-grid by
  // construction, so it cannot re-enter on the next tick.
  const targetIsOnScheduleGrid = state.nextScheduledAtMs
    ? computeNextScheduledAtMsForCadence(
      new Date(state.nextScheduledAtMs - 1), cadence, scheduledHour, dayOfWeek, schedulingTz
    ) === state.nextScheduledAtMs
    : false;
  if (
    state.nextScheduledAtMs &&
    state.nextScheduledAtMs <= nowMs &&
    !state.lastRunDate &&
    !targetIsOnScheduleGrid
  ) {
    log.warn(
      `Scheduler: healing stale-past nextScheduledAtMs ` +
      `(target=${new Date(state.nextScheduledAtMs).toISOString()}, ` +
      `lastRunDate=null) — recomputing without catch-up`
    );
    state.nextScheduledAtMs = computeNextScheduledAtMsForCadence(
      now, cadence, scheduledHour, dayOfWeek, schedulingTz
    );
    state.timezone = tz;
    state.cadence = cadence;
    state.dayOfWeek = dayOfWeek;
    saveSchedulerState(state);
  }

  // Round 3: "done" is judged by schedule period, not by this Mac's calendar
  // day. With a workspace time zone (or an hour near midnight) the period and
  // the host day do not line up: a sweep late in one period carried the same
  // host date as the start of the next one, so the date guard held the next
  // period until host midnight — and a Mac that slept from then until the
  // period ended lost it while Status read OK. A completed sweep at or after
  // the start of the current period means this period is done; one before it
  // does not. The per-artist owed plan still skips anything already swept, so
  // this can never sweep a period twice. Falls back to the date when the state
  // carries no completion time (older state files, a failed last sweep).
  const doneMs = _catchupOpts(state).lastRunMs;
  let sweptThisPeriod = null;
  if (doneMs !== null && (cadence === 'daily' || cadence === 'weekly')) {
    const ps = sweepPlan.periodStartMs({ nowMs, cadence, hour: scheduledHour, dayOfWeek, tz: schedulingTz, computeNext: computeNextScheduledAtMsForCadence });
    if (Number.isFinite(ps)) sweptThisPeriod = doneMs >= ps;
  }

  // Already completed this period — skip.
  if (last.status === 'completed' && (sweptThisPeriod !== null ? sweptThisPeriod : last.date === todayStr)) return;
  // Currently running — skip (prevent duplicate), unless it's been stuck long
  // enough that we can safely assume the prior run crashed before finishing.
  // Round 4: not only "today" — a sweep that started before the Mac's midnight
  // is still running after it (the date test let a tick at 00:00 start a
  // second sweep beside it when the runner's busy flag was not consulted).
  if (last.status === 'running' && (last.date === todayStr || Number.isFinite(last.startedAtMs))) {
    const STALE_RUN_MS = 6 * 60 * 60 * 1000; // 6 h
    const startedAtMs = typeof last.startedAtMs === 'number' ? last.startedAtMs : 0;
    if (!startedAtMs || (nowMs - startedAtMs) < STALE_RUN_MS) return;
    log.warn('Scheduler: stale "running" state detected, resetting to failed to allow retry');
    state.lastAutoScrape = { date: todayStr, status: 'failed', failedAtMs: nowMs };
    saveSchedulerState(state);
    // Fall through — the failedRetryToday path below will honor the backoff.
  }

  // --- Monotonic run decision ---
  // Run iff we've reached the persisted wall-clock target AND today hasn't run.
  // Catch-up (failed earlier today): also honor on the same condition.
  const targetMet = nowMs >= state.nextScheduledAtMs;
  const notYetToday = sweptThisPeriod !== null ? !sweptThisPeriod : state.lastRunDate !== todayStr;
  // 1.8.4: the retry rule lives in electron/shared/sweep-plan.js — the same
  // 30-minute backoff as before for an ordinary failure; a sweep that failed
  // only because the network was down retries sooner once the Mac is back
  // online (the offline skip below holds it while it is not).
  //
  // A sweep that failed today waits out its backoff even though the target is
  // still past. Before 1.8.4 the `targetMet && notYetToday` arm fired again on
  // the very next tick (a failure never sets lastRunDate nor moves the target),
  // so the 30-minute backoff — and the stale-run comment above that relies on
  // it — never actually held. Subtracts only.
  const failedToday = last.date === todayStr && last.status === 'failed';
  const failedRetryToday = sweepPlan.failedRetryDue(last, { todayStr, nowMs });
  const shouldRun = failedToday ? failedRetryToday : (targetMet && notYetToday);

  if (!shouldRun) return;

  // --- SD-60: the evidence-writer gate --------------------------------------
  // Owner ruling SD-60 — exactly one evidence writer per org, and the
  // capture-topology ruling puts the EXISTING scheduled-scrape mechanism on the
  // mini rather than the laptop. So a device that IS enrolled in an org whose
  // designation names a different Mac stops here.
  //
  // It sits AFTER `shouldRun` and BEFORE the running marker on purpose. Nothing
  // below has run yet, so a skip consumes no day: `lastAutoScrape`,
  // `lastRunDate` and `nextScheduledAtMs` are all left exactly as they were, and
  // the still-past target means the very next tick after the designation moves
  // to this Mac fires immediately instead of waiting out a cadence.
  //
  // Every unresolved or pre-enrollment state ALLOWS — this can only ever make
  // fewer runs happen, never more. See electron/v2/sync/scheduled-capture-gate.js.
  //
  // fix16 w-capture: a CONFIRMED edition reader receives the team's data from
  // the writer Mac, so it never sweeps (and so never fires the after-scrape
  // sync). Only a clean, server-confirmed 'reader' skips; an unknown role
  // fires exactly as before, so the writer can never stop collecting by
  // mistake. Same skip bookkeeping as SD-60: no day is consumed.
  //
  // 1.8.4 (owner ruling 2026-11-20): a Mac switched to collector by the
  // persisted setting (not the dev/test override) must ALSO be the team's
  // server-confirmed writer. Subtracts only; same skip bookkeeping.
  // All three live in _sweepRoleGate, which the sweep re-checks per artist.
  const gate = _sweepRoleGate();
  // 1.8.4: two more skips with the same no-day-consumed bookkeeping. A sweep
  // never starts on top of another scrape (a capture the user started, or a
  // "Run sweep now" still going), and never while the Mac is offline — the
  // still-past target fires on the first tick after it reconnects (and a
  // wake from sleep re-checks promptly: see _armSchedulerWakeChecks).
  const runGate = gate.allow ? _sweepStartGate() : gate;
  if (!runGate.allow) {
    // LOUD, but bounded: the target never advances on a skip, so this branch
    // re-enters on EVERY tick while another Mac holds the designation. The
    // state file is written only when the record would actually change
    // (new day, or a different refusal code) — not ~1440 times a day.
    _recordSchedulerSkip(state, todayStr, nowMs, runGate);
    return;
  }
  // A run that proceeds clears any stale skip so the state file never claims a
  // refusal that no longer applies.
  if (state.lastSkippedRun) delete state.lastSkippedRun;

  _startScheduledSweep({
    trigger: 'schedule', state, todayStr, nowMs, tz, cadence, dayOfWeek, scheduledHour, schedulingTz,
  });
}

/**
 * The role gates in order — SD-60 evidence writer, confirmed reader, collector
 * writer (1.8.4). The scheduler tick, "Run sweep now" and the per-artist
 * re-check all use this one chain. Subtracts only.
 * @returns {{allow:boolean, code:string|null, reason:string}}
 */
function _sweepRoleGate() {
  const writerGate = (() => {
    try { return _scheduledCaptureWriterGate(); } catch (err) {
      log.error('Scheduler: evidence-writer gate threw — firing (unresolved fires):', err && err.message);
      return { allow: true, code: null, reason: 'the evidence-writer gate threw; an unresolved role fires rather than skips' };
    }
  })();
  const readerGate = writerGate.allow ? _scheduledEditionReaderGate() : writerGate;
  return readerGate.allow ? _collectorWriterGate() : readerGate;
}

/** Record a skipped scheduled run (bounded writes: new day or new code only). */
function _recordSchedulerSkip(state, todayStr, nowMs, gate) {
  log.warn(`Scheduler: skipping the scheduled run for ${todayStr} — ${gate.code}: ${gate.reason}`);
  const prior = state.lastSkippedRun;
  if (!prior || prior.date !== todayStr || prior.code !== gate.code) {
    state.lastSkippedRun = {
      date: todayStr,
      at: new Date(nowMs).toISOString(),
      code: gate.code,
      reason: gate.reason,
    };
    saveSchedulerState(state);
  }
}

/** Is the Mac online? Electron's own reading; unknown (no `net`, a throw) counts as online. */
function _isOnline() {
  try {
    const { net } = require('electron');
    if (net && typeof net.isOnline === 'function') return net.isOnline() !== false;
  } catch (_) { /* unknown → online, today's behaviour */ }
  return true;
}

/** Another scrape or sweep in flight? A throw reads as not busy (today's behaviour). */
function _scrapeBusy() {
  try {
    const runner = require('./scraper-runner');
    if (typeof runner.isScheduledSweepRunning === 'function' && runner.isScheduledSweepRunning()) return true;
    if (typeof runner.hasActiveScrapes === 'function' && runner.hasActiveScrapes()) return true;
  } catch (_) { /* fall through */ }
  return false;
}

/**
 * 1.8.4: may a sweep START right now? Subtracts only.
 * @returns {{allow:boolean, code:string|null, reason:string}}
 */
const MANUAL_SWEEP_BUSY_MS = 6 * 60 * 60 * 1000;
/** A "Run sweep now" top-up recorded running less than 6 h ago (it may still be taking its backup). */
function _manualSweepRunning(nowMs = Date.now()) {
  try {
    const m = loadSchedulerState().manualSweep;
    return !!(m && m.status === 'running' && (nowMs - (Number(m.startedAtMs) || 0)) < MANUAL_SWEEP_BUSY_MS);
  } catch (_) {
    return false;
  }
}

/** Is a backup being restored? The same reading as ipc-handlers _restoreRefusal; a throw reads as no. */
function _restoreInProgress() {
  try { return !!(require('./backup-service').getBackupService()._state() || {}).restoring; } catch (_) { return false; }
}

function _sweepStartGate() {
  // 1.8.4 fix: the restore gate "Run sweep now" already met at its IPC, now on
  // the timer too: no sweep starts while a backup is being restored (the app
  // restarts when it finishes). Subtracts only; consumes no day.
  if (_restoreInProgress()) {
    return { allow: false, code: 'E_RESTORE_IN_PROGRESS', reason: 'a backup is being restored; the sweep starts after the app restarts' };
  }
  // 1.8.4 fix: a top-up is not yet visible to the runner while it takes its
  // pre-sweep backup, so its own running marker counts as busy too.
  if (_scrapeBusy() || _manualSweepRunning()) {
    return { allow: false, code: 'E_SCHED_BUSY', reason: 'another collection is running on this Mac; the sweep starts when it finishes' };
  }
  if (!_isOnline()) {
    return { allow: false, code: 'E_SCHED_OFFLINE', reason: 'this Mac is offline; the sweep starts when it is back online' };
  }
  return { allow: true, code: null, reason: 'ready' };
}

/**
 * 1.8.4: the owed-work plan for the schedule period containing `nowMs`
 * (electron/shared/sweep-plan.js owedPlan). Never throws: an unreadable
 * accounts file reads as nothing owed.
 */
function _owedThisPeriod(state, settings, params, nowMs, { persist = false } = {}) {
  const sinceMs = sweepPlan.periodStartMs({
    nowMs, cadence: params.cadence, hour: params.scheduledHour, dayOfWeek: params.dayOfWeek, tz: params.schedulingTz,
    computeNext: computeNextScheduledAtMsForCadence,
  });
  let accounts = [];
  try { accounts = require('./store').loadAccounts().accounts || []; } catch (_) { accounts = []; }
  // scheduler-state.json may have lost some or all of its record (deleted,
  // damaged, an older copy restored, a crash before an artist's bookkeeping):
  // the run ledger still knows which platforms already succeeded, so the two
  // are always merged, per key, latest wins. An unreadable database gives {}
  // and the state file alone decides. Subtracts only.
  const platformOk = sweepPlan.mergeOk(state && state.platformOk, _platformOkFromLedger(), nowMs);
  // On the live sweep path the merged record is kept, so a ledger time pinned
  // to now stays pinned (it ages out next period like any other).
  if (persist && state && typeof state === 'object') state.platformOk = platformOk;
  const plan = sweepPlan.owedPlan({ accounts, settings, platformOk, sinceMs, nowMs });
  return { ...plan, sinceMs, platformOk };
}

let _ledgerDbForTests;
/** state.platformOk rebuilt from scrape_runs (scheduled, success). {} when unreadable. */
function _platformOkFromLedger() {
  try {
    const db = _ledgerDbForTests !== undefined ? _ledgerDbForTests : require('./v2/db/helpers/db-safe').tryDb();
    return require('./status-service').readScheduledPlatformOk(db);
  } catch (_) {
    return {};
  }
}

/**
 * 1.8.4: start one scheduled sweep (the timer's, or "Run sweep now"). The caller
 * has already passed every gate. Bookkeeping, per electron/shared/sweep-plan.js:
 *   · AT MOST ONE SUCCESSFUL SWEEP per artist and platform per schedule period:
 *     every platform that collects is recorded (state.platformOk) and is never
 *     swept again in the same period;
 *   · artists already settled for the scheduler's open period are skipped (a
 *     retry or catch-up never sweeps an artist twice), and each artist is
 *     recorded as it finishes;
 *   · a sweep where an artist failed only because the network was down is
 *     recorded failed with `network: true` and the period stays open, so the
 *     retry sweeps just the artists still owed once the Mac is online;
 *   · otherwise the period completes exactly as before (lastRunDate, target
 *     advanced by the cadence).
 *   topUp  "Run sweep now" between scheduled occurrences: sweeps only what is
 *          owed this period and touches NEITHER lastAutoScrape, lastRunDate nor
 *          the target, so the next period's sweep happens exactly as scheduled.
 * A verified copy of the database is taken first (item 6; never blocks).
 */
function _startScheduledSweep({ trigger = 'schedule', topUp = false, settings = null, state, todayStr, nowMs, tz, cadence, dayOfWeek, scheduledHour, schedulingTz }) {
  const periodKey = sweepPlan.periodKeyOf(state);
  let cfg = settings;
  if (!cfg) { try { cfg = require('./store').loadSettings(); } catch (_) { cfg = {}; } }
  const owed = _owedThisPeriod(state, cfg, { cadence, scheduledHour, dayOfWeek, schedulingTz }, nowMs, { persist: true });
  // A scheduled sweep that owes nothing (every included artist already succeeded
  // in the schedule period containing now) sweeps nothing and must NOT close a
  // period: closing it set lastRunDate to today and advanced the target past the
  // NEXT occurrence, so an early catch-up (a wake before the hour) silently
  // dropped a whole period while Status read OK. It only re-aims the target at
  // the next grid occurrence after this period's start. Subtracts only.
  if (!topUp && owed.included > 0 && owed.nothingOwed) {
    _settleNothingOwed({ state, owed, nowMs, todayStr, cadence, dayOfWeek, scheduledHour, schedulingTz });
    return;
  }
  const skipAccountIds = [...new Set([...(topUp ? [] : sweepPlan.doneForPeriod(state, periodKey)), ...owed.skipAccountIds])];
  const skipPlatforms = owed.skipPlatforms;

  // Mark as running (persist startedAtMs so a crashed run can be recovered).
  if (topUp) state.manualSweep = { status: 'running', startedAtMs: nowMs };
  else state.lastAutoScrape = { date: todayStr, status: 'running', startedAtMs: nowMs, ...(trigger === 'manual' ? { trigger: 'manual' } : {}) };
  state.lastRunMs = nowMs;
  state.timezone = tz;
  saveSchedulerState(state);

  log.info(`Auto-scrape triggered for ${todayStr} (trigger=${trigger}${topUp ? ', owed-only' : ''}, cadence=${cadence}, tz=${tz}, target=${state.nextScheduledAtMs ? new Date(state.nextScheduledAtMs).toISOString() : 'none'}, skipped artists=${skipAccountIds.length})`);

  // Token keep-warm backstop (TRACK-B §2.4 M6): fire on the SAME daily timer that
  // drives runScheduledScrapes. It walks the secret-store for Google/TikTok
  // tokens and refreshes any in the skew window so an idle artist's refresh token
  // never silently expires. It survives its own throws (runOnceSafe) so it can
  // NEVER abort the scrape run or the scheduler tick; it reschedules implicitly
  // via the next daily tick.
  try {
    const { runOnceSafe: runTokenKeepWarm } = require('./connections/refresh-job');
    runTokenKeepWarm().then((summary) => {
      log.info('Token keep-warm pass complete', {
        walked: summary.walked, refreshed: summary.refreshed,
        transient: summary.transient, revoked: summary.revoked, errored: summary.errored,
      });
    }).catch((err) => {
      // runOnceSafe never rejects, but guard anyway — never break the scheduler.
      log.error('Token keep-warm pass failed:', err && err.message);
    });
  } catch (err) {
    log.error('Token keep-warm registration failed:', err && err.message);
  }

  // U5: the runners take an injected emit(channel, payload) sink rather than a
  // BrowserWindow. makeWindowEmitter preserves the absent/destroyed-window
  // guard and forwards the exact channel names and payload shapes.
  const { runScheduledScrapes, makeWindowEmitter } = require('./scraper-runner');
  // Record each artist as it finishes, so a crash or a network drop part-way
  // never re-sweeps the artists already collected for this period.
  const onArtistDone = (accountId, entry) => {
    let cur = loadSchedulerState();
    const okPlatforms = Object.keys(entry && entry.results && typeof entry.results === 'object' ? entry.results : {});
    // Round 4: each platform at its own finish time (the runner reports it), so
    // a platform that finished before a period start counts for the period it
    // ran in, not the one its artist finished in. Oldest first (the helper
    // pins anything later than the time it records).
    const fin = entry && entry.okAt && typeof entry.okAt === 'object' ? entry.okAt : {};
    const endMs = Date.now();
    okPlatforms
      .map((p) => ({ p, at: Number.isFinite(fin[p]) && fin[p] <= endMs ? fin[p] : endMs }))
      .sort((a, b) => a.at - b.at)
      .forEach(({ p, at }) => { cur = sweepPlan.withPlatformsOk(cur, accountId, [p], at); });
    if (!topUp && sweepPlan.artistOutcome(entry, { online: _isOnline() }) === 'done') cur = sweepPlan.withArtistDone(cur, periodKey, accountId);
    saveSchedulerState(cur);
  };
  let gateStop = null;
  _takePreSweepBackup().then((backup) => {
    if (backup) {
      try {
        const cur = loadSchedulerState();
        cur.lastPreSweepBackup = { at: new Date().toISOString(), ok: backup.ok === true, ...(backup.ok ? {} : { code: backup.code || null }) };
        saveSchedulerState(cur);
      } catch (_) { /* bookkeeping only */ }
    }
    // Re-check the role gates before every artist: a Mac that stops being the
    // team's writer part-way through stops sweeping at the next artist.
    const beforeArtist = (accountId) => {
      const g = _sweepRoleGate();
      if (!g.allow) { gateStop = g; log.warn(`Scheduler: sweep stopped before the next artist — ${g.code}: ${g.reason}`); return false; }
      // Round 5: the schedule may have changed since the sweep started. The
      // owed plan is read again with the CURRENT settings, and any platform of
      // this artist already swept in the current period is skipped (the runner
      // reads skipPlatforms per artist). Adds skips only.
      try {
        const store = require('./store');
        const cur = store.loadSettings();
        const o = _owedThisPeriod(loadSchedulerState(), cur, _scheduleParamsFrom(cur), Date.now());
        let done = o.skipPlatforms[accountId] || [];
        if (o.skipAccountIds.includes(accountId)) {
          const acc = (store.loadAccounts().accounts || []).find((a) => a && a.id === accountId);
          done = acc ? sweepPlan.eligiblePlatforms(acc) : done;
        }
        if (done.length) skipPlatforms[accountId] = [...new Set([...(skipPlatforms[accountId] || []), ...done])];
      } catch (err) {
        log.warn(`Scheduler: could not re-read the owed plan before ${accountId}: ${err && err.message}`);
      }
      return true;
    };
    return runScheduledScrapes(makeWindowEmitter(mainWindow), null, { skipAccountIds, skipPlatforms, onArtistDone, beforeArtist });
  }).then((summary) => {
    const verdict = sweepPlan.sweepVerdict(summary, { online: _isOnline() });
    const done = loadSchedulerState();
    const stopped = Object.values(summary && typeof summary === 'object' ? summary : {})
      .some((e) => e && e.skipped === 'gate_closed');
    if (stopped) {
      // Fail closed and say why: the period stays open (no lastRunDate, target
      // unchanged), and the next tick's gate keeps refusing until it is fixed.
      const g = gateStop || { code: SCHED_COLLECTOR_NOT_WRITER, reason: 'the sweep was stopped by its gate' };
      if (topUp) {
        delete done.manualSweep;
        done.lastManualSweep = { at: new Date().toISOString(), status: 'failed', code: String(g.code) };
      } else {
        done.lastAutoScrape = { date: todayStr, status: 'failed', failedAtMs: Date.now(), code: String(g.code) };
        done.lastRunMs = Date.now();
      }
      done.lastSkippedRun = { date: todayStr, at: new Date().toISOString(), code: g.code, reason: g.reason };
      saveSchedulerState(done);
      return;
    }
    if (topUp) {
      // Owed-only: the schedule itself is untouched.
      delete done.manualSweep;
      done.lastManualSweep = { at: new Date().toISOString(), status: 'completed', ...(verdict.networkFailed.length ? { network: true } : {}) };
      saveSchedulerState(done);
      log.info('Run sweep now (owed artists only) completed — the schedule target is unchanged');
      return;
    }
    if (verdict.networkFailed.length > 0) {
      // Collected nothing for these artists because the network was down: the
      // period stays open and the target stays put, so the retry (once online)
      // sweeps only the artists still owed.
      done.lastAutoScrape = { date: todayStr, status: 'failed', failedAtMs: Date.now(), network: true, artists: verdict.networkFailed.slice(0, 50) };
      done.lastRunMs = Date.now();
      done.timezone = getLocalTimezone();
      saveSchedulerState(done);
      log.warn(`Auto-scrape: ${verdict.networkFailed.length} artist(s) not collected because the network was down — retrying once online`);
      return;
    }
    done.lastAutoScrape = { date: todayStr, status: 'completed', ...(trigger === 'manual' ? { trigger: 'manual' } : {}) };
    done.lastRunDate = todayStr;
    done.lastRunMs = Date.now();
    done.timezone = getLocalTimezone();
    // Round 5: the schedule as it is NOW (it may have changed during the sweep),
    // not as it was when the sweep started.
    let nowSched = { cadence, dayOfWeek, scheduledHour, schedulingTz };
    try { nowSched = _scheduleParamsFrom(require('./store').loadSettings()); } catch (_) { /* keep the sweep's own */ }
    done.cadence = nowSched.cadence;
    done.dayOfWeek = nowSched.dayOfWeek;
    done.hour = nowSched.scheduledHour;
    // A completed sweep closes the period.
    delete done.period;
    // Advance to the next occurrence according to the current cadence ('manual'
    // cadence — reachable only through "Run sweep now" — keeps no target).
    done.nextScheduledAtMs = nowSched.cadence === 'manual' ? null : computeNextScheduledAtMsForCadence(
      new Date(), nowSched.cadence, nowSched.scheduledHour, nowSched.dayOfWeek, nowSched.schedulingTz
    );
    saveSchedulerState(done);
    log.info(`Auto-scrape completed — next target ${done.nextScheduledAtMs ? new Date(done.nextScheduledAtMs).toISOString() : 'none (manual cadence)'}`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('auto-scrape:done', { date: todayStr });
    }
    // RETIRED 2026-08-27 (U7) — the post-scrape AI auto-analysis pass.
    //
    // `electron/ai/auto-analysis.js` recomputed `stats` + `stats_anomalies` into
    // the quick-access cache after every scheduled sweep and pushed
    // `ai:status {type:'auto-analysis-complete'}` at a renderer that never
    // subscribed to it (1.0.2 bug catalog FU-UX-16: all four `ai:*` push
    // channels had zero subscribers). Owner ruling, recorded at PROGRESS.md:143
    // and HANDOFF-TRIPLE-CAMPAIGN-20260825.md §2.7: it retires once engine
    // findings reach the Today feed. U7 landed that — the explore engine's
    // roster is published per account on every scrape (scraper-runner.js's
    // `runFindingsEvaluation` block) and now reads through `v2:findings:load`
    // into six Today widgets and the alarm rail's graded branch.
    //
    // NOTHING WAS ORPHANED BY THE REMOVAL. Anomalies are computed on demand —
    // since the 2026-08-31 LLM removal that happens in
    // `electron/insights/anomaly-detection.js` behind `insights:get-anomalies`
    // (the renamed, non-LLM successor to `ai:get-anomalies`).
  }).catch(err => {
    const failed = loadSchedulerState();
    if (topUp) {
      delete failed.manualSweep;
      failed.lastManualSweep = { at: new Date().toISOString(), status: 'failed', ...(err && err.code ? { code: String(err.code) } : {}) };
      saveSchedulerState(failed);
      log.error('Run sweep now failed:', err);
      return;
    }
    failed.lastAutoScrape = { date: todayStr, status: 'failed', failedAtMs: Date.now(), ...(err && err.code ? { code: String(err.code) } : {}) };
    failed.lastRunMs = Date.now();
    failed.timezone = getLocalTimezone();
    saveSchedulerState(failed);
    log.error('Auto-scrape failed:', err);
  }).finally(() => {
    // U2 scrape-run completion seam, on the TERMINAL path — the scheduled
    // daily sweep is a scrape completion exactly like RUN_ALL, and until now
    // it was the one completion the cadence never saw. `.finally` (not a call
    // inside `.then`) so ANY terminal outcome fires it exactly once: success,
    // failure, AND a throw from the bookkeeping above. It runs AFTER the
    // scheduler-state accounting in both branches and cannot reorder or
    // interact with it. Fire-and-forget, coalesced, gated on
    // settings.syncAutoAfterScrape inside _triggerSyncAfterScrapeCompletion,
    // which never throws — so it is safe as the tail of this chain.
    // fix16 w-capture: not on a Mac that became a confirmed reader mid-sweep.
    if (_scheduledEditionReaderGate().allow) {
      _triggerSyncAfterScrapeCompletion();
    }
  });
}

/**
 * A due scheduled sweep found nothing owed this period. Nothing runs, no backup
 * is taken, and `lastRunDate` is left alone (the period is not "closed" by a
 * sweep that collected nothing). The target moves to the next scheduled
 * occurrence after this period's start, so the next period still gets its one
 * sweep. A failed record from today whose owed work has since been done (by
 * "Run sweep now") is marked `settled`, so it neither retries every 30 minutes
 * nor shows on Status as a failure.
 */
function _settleNothingOwed({ state, owed, nowMs, todayStr, cadence, dayOfWeek, scheduledHour, schedulingTz }) {
  let next = null;
  if (cadence !== 'manual') {
    next = computeNextScheduledAtMsForCadence(new Date(owed.sinceMs), cadence, scheduledHour, dayOfWeek, schedulingTz);
    if (!Number.isFinite(next) || next <= nowMs) {
      next = computeNextScheduledAtMsForCadence(new Date(nowMs), cadence, scheduledHour, dayOfWeek, schedulingTz);
    }
  }
  state.nextScheduledAtMs = next;
  // The done-list is keyed on lastRunDate, which a settle leaves alone: kept,
  // it would make the NEXT period's sweep skip every artist listed and close
  // that period having collected nothing. Nothing is owed now, so every
  // included artist's platforms already succeeded in this period (platformOk),
  // and that per-period check is what keeps a re-run from sweeping them twice.
  delete state.period;
  // The daily stale-target heal reads "hour passed, lastRunDate is not today,
  // target in the future" as a missed day and pulls the target back to now;
  // the next tick settles again — a write every tick until midnight. This
  // stamp tells the heal today was already settled. It is only that: Status
  // never reads it (a settle is not a sweep), and a settle aims the target at
  // the next period's occurrence, which the run decision reaches on its own.
  state.lastSettled = { date: todayStr || formatLocalDate(new Date(nowMs)), atMs: nowMs };
  const last = state.lastAutoScrape || {};
  if (last.status === 'failed') {
    state.lastAutoScrape = { date: last.date, status: 'settled', settledAtMs: nowMs };
  }
  saveSchedulerState(state);
  log.info(`Scheduler: nothing owed this period — no sweep; next target ${next ? new Date(next).toISOString() : 'none'}`);
}

/** 1.8.4 item 6: a verified copy of the database before a sweep. Never blocks the sweep. */
function _takePreSweepBackup() {
  try {
    const svc = require('./backup-service').getBackupService();
    if (!svc || typeof svc.takePreSweepSnapshot !== 'function') return Promise.resolve(null);
    return Promise.resolve(svc.takePreSweepSnapshot()).catch((err) => {
      log.warn('[scheduler] pre-sweep backup failed — sweeping anyway:', err && err.message);
      return { ok: false, code: 'backup-failed' };
    });
  } catch (err) {
    log.warn('[scheduler] pre-sweep backup unavailable — sweeping anyway:', err && err.message);
    return Promise.resolve(null);
  }
}

/** Plain words for a "Run sweep now" refusal, keyed by code. */
const SWEEP_NOW_WORDS = Object.freeze({
  E_DB_READ_ONLY: 'Your data is open read-only, so no sweep can run. Open Status to see how to fix it.',
  COLLECTION_DISABLED: collectionSwitch.COLLECTION_DISABLED_MESSAGE,
  E_SCHED_BUSY: 'A sweep or capture is already running. Try again when it finishes.',
  E_RESTORE_IN_PROGRESS: 'A backup is being restored. Fanmetrics will restart in a moment; try again after that.',
  E_SCHED_OFFLINE: 'This Mac is offline. Try again when it is back online.',
  E_SWEEP_TOO_SOON: 'A sweep ran less than an hour ago. Try again later.',
  E_SWEEP_NO_ARTISTS: 'No artist is included in the sweep. Choose artists in Settings › Connections & keys › Schedule.',
  E_SCHED_COLLECTOR_NOT_WRITER: 'This Mac is not the team’s writer yet, so it cannot sweep. The owner sets the writer in Settings › Team.',
  E_SCHED_COLLECTOR_ROLE_STALE: 'This Mac has not heard from the team for over 10 days, so it no longer sweeps. Connect it to the internet and open Settings › Team to check it is still the writer.',
  E_SCHED_READER: 'This Mac reads the team’s data; the writer Mac sweeps.',
  E_SCHED_NOT_WRITER: 'Another Mac is the team’s writer; it runs the sweeps.',
});

function _sweepNowRefusal(code, fallback) {
  const error = SWEEP_NOW_WORDS[code] || fallback || 'The sweep could not start.';
  return { ok: false, success: false, code, error };
}

/** "Sun 23 Nov, 11:00" (local), or null. */
function _whenWords(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const W = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${W[d.getDay()]} ${d.getDate()} ${M[d.getMonth()]}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * The "Run sweep now" decision, without starting anything (Status asks it
 * whether to offer the action). → { ok:true, plan } | refusal
 *   plan  { topUp, owed, sinceMs, params, settings, state, todayStr, nowMs }
 */
function _sweepNowDecision() {
  if (_dbBootFailure) return _sweepNowRefusal('E_DB_READ_ONLY');
  if (!collectionSwitch.isCollectionEnabled()) return _sweepNowRefusal('COLLECTION_DISABLED');
  const gate = _sweepRoleGate();
  if (!gate.allow) return _sweepNowRefusal(gate.code, 'This Mac cannot sweep right now.');
  const startGate = _sweepStartGate();
  if (!startGate.allow) return _sweepNowRefusal(startGate.code);

  const settings = require('./store').loadSettings();
  const now = new Date();
  const nowMs = now.getTime();
  const todayStr = formatLocalDate(now);
  const state = loadSchedulerState();
  const STALE_RUN_MS = 6 * 60 * 60 * 1000;
  const last = state.lastAutoScrape || {};
  const manual = state.manualSweep || {};
  if ((last.status === 'running' && (nowMs - (Number(last.startedAtMs) || 0)) < STALE_RUN_MS)
    || (manual.status === 'running' && (nowMs - (Number(manual.startedAtMs) || 0)) < STALE_RUN_MS)) {
    return _sweepNowRefusal('E_SCHED_BUSY');
  }
  const params = _scheduleParamsFrom(settings);
  const owed = _owedThisPeriod(state, settings, params, nowMs);
  if (owed.included === 0) return _sweepNowRefusal('E_SWEEP_NO_ARTISTS');
  if (owed.nothingOwed) {
    const next = params.cadence === 'manual' ? null : _whenWords(Number(state.nextScheduledAtMs));
    return {
      ok: false, success: false, code: 'E_SWEEP_NOTHING_OWED',
      error: next
        ? `Every artist has already been swept this period. The next sweep is ${next}.`
        : 'Every artist has already been swept today.',
      nextAt: Number.isFinite(Number(state.nextScheduledAtMs)) ? new Date(Number(state.nextScheduledAtMs)).toISOString() : null,
    };
  }
  const floor = sweepPlan.runNowAllowed({ lastStartMs: state.lastRunMs, nowMs });
  if (!floor.ok) return _sweepNowRefusal(floor.code);
  // The scheduled sweep is due (its target has passed): run-now IS that sweep and
  // completes the period exactly as the timer would. Otherwise it is a top-up of
  // the owed artists that leaves the schedule untouched.
  const due = params.cadence !== 'manual' && Number.isFinite(Number(state.nextScheduledAtMs)) && nowMs >= Number(state.nextScheduledAtMs);
  return { ok: true, plan: { topUp: !due, owed, sinceMs: owed.sinceMs, params, settings, state, todayStr, nowMs } };
}

/**
 * 1.8.4 item 5: "Run sweep now" on the collector Mac (coordinator ruling
 * 2026-11-20). AT MOST ONE SUCCESSFUL SWEEP per included artist per schedule
 * period: allowed only while some included artist has no successful sweep this
 * period (never swept yet, or failed for any reason — an expired sign-in
 * included), and it sweeps only what is owed. Refused, with the next scheduled
 * time, when everything already succeeded this period. Same gates as the timer;
 * never on top of another scrape or sweep, never offline, never within an hour
 * of the last start; it never moves the target so as to add a sweep later.
 * @returns {{ok:true, success:true, started:true, artists:number} | {ok:false, success:false, code, error}}
 */
function requestSweepNow() {
  const d = _sweepNowDecision();
  if (!d.ok) return d;
  const { plan } = d;
  if (plan.state.lastSkippedRun && !plan.topUp) delete plan.state.lastSkippedRun;
  _startScheduledSweep({
    trigger: 'manual', topUp: plan.topUp, settings: plan.settings, state: plan.state,
    todayStr: plan.todayStr, nowMs: plan.nowMs, ...plan.params,
  });
  return { ok: true, success: true, started: true, artists: plan.owed.owed.length };
}

/**
 * For Status: would "Run sweep now" be allowed, and what is owed this period?
 * → { allowed, code, owed:[names], periodSwept }   never throws
 *   periodSwept  a sweep already ran in this period (so an owed artist is a
 *                failure to fix, not simply "not yet")
 */
const OWED_JUST_BEFORE_MS = 6 * 60 * 60 * 1000;
function sweepNowAvailability() {
  try {
    const d = _sweepNowDecision();
    const state = loadSchedulerState();
    let settings = {};
    try { settings = require('./store').loadSettings(); } catch (_) { settings = {}; }
    const params = _scheduleParamsFrom(settings);
    const owed = _owedThisPeriod(state, settings, params, Date.now());
    const lastDone = state.lastAutoScrape && state.lastAutoScrape.status === 'completed' ? Number(state.lastRunMs) : NaN;
    const lastManual = state.lastManualSweep ? Date.parse(state.lastManualSweep.at) : NaN;
    const periodSwept = (Number.isFinite(lastDone) && lastDone >= owed.sinceMs) || (Number.isFinite(lastManual) && lastManual >= owed.sinceMs);
    // Round 4: owed artists whose every owed platform last succeeded in the few
    // hours before this period began — swept by a sweep that straddled the
    // period start, not failing. Status words them as such (no extra sweep).
    const justBefore = owed.owed.filter((o) => Array.isArray(o.platforms) && o.platforms.length && o.platforms.every((p) => {
      const at = owed.platformOk && owed.platformOk[`${o.id}|${p}`];
      return Number.isFinite(at) && at < owed.sinceMs && owed.sinceMs - at <= OWED_JUST_BEFORE_MS;
    })).map((o) => o.name).slice(0, 50);
    // Round 4: the latest recorded platform success (state merged with the run
    // ledger), so Status still knows this Mac has swept when the state file
    // lost its lastRunMs.
    const okTimes = Object.values(owed.platformOk || {}).filter(Number.isFinite);
    const lastOkAt = okTimes.length ? new Date(Math.max(...okTimes)).toISOString() : null;
    return { allowed: d.ok === true, code: d.ok ? null : d.code, owed: owed.owed.map((o) => o.name).slice(0, 50), owedJustBefore: justBefore, periodSwept, periodStartAt: Number.isFinite(owed.sinceMs) ? new Date(owed.sinceMs).toISOString() : null, lastOkAt };
  } catch (_) {
    return { allowed: false, code: 'E_UNKNOWN', owed: [], periodSwept: false };
  }
}

/** After a wake or an unlock, re-check the schedule promptly (the tick also catches it). */
const WAKE_RECHECK_DELAY_MS = 15 * 1000;
let _wakeChecksArmed = false;
function _armSchedulerWakeChecks() {
  if (_wakeChecksArmed) return false;
  try {
    const { powerMonitor } = require('electron');
    if (!powerMonitor || typeof powerMonitor.on !== 'function') return false;
    const later = () => {
      const t = setTimeout(_runSchedulerCheckSafe, WAKE_RECHECK_DELAY_MS);
      if (t && typeof t.unref === 'function') t.unref();
    };
    powerMonitor.on('resume', later);
    powerMonitor.on('unlock-screen', later);
    _wakeChecksArmed = true;
    return true;
  } catch (err) {
    log.warn('[scheduler] wake re-check not armed:', err && err.message);
    return false;
  }
}

/**
 * fix16 w-capture: the scheduled sweep / after-scrape sync gate for a CONFIRMED
 * edition reader (electron/shared/edition-confirmed-role.js). Subtracts only:
 * no role file, a damaged file or a throw all ALLOW, as today.
 * @returns {{allow:boolean, code:string|null, reason:string}}
 */
function _scheduledEditionReaderGate() {
  try {
    const { isConfirmedReader } = require('./shared/edition-confirmed-role');
    if (isConfirmedReader({ userDataDir: app.getPath('userData') })) {
      return { allow: false, code: 'E_SCHED_READER', reason: 'this Mac is a confirmed reader; the writer Mac collects for the team' };
    }
  } catch (err) {
    log.warn('Scheduler: edition reader gate failed — firing (unknown role keeps today\'s behaviour):', err && err.message);
  }
  return { allow: true, code: null, reason: 'not a confirmed reader' };
}

/**
 * 1.8.4 (owner ruling 2026-11-20): the collector-mode gate. A Mac whose
 * collection comes from the persisted "collector" setting may run the
 * scheduled sweep only while its last server-confirmed edition role is
 * 'writer' (electron/shared/edition-confirmed-role.js: a clean, positive file
 * only). Unlike the SD-60 gate this one FAILS CLOSED: no role file, a damaged
 * file or a reader role all refuse, because the Owner's designation, not the
 * local switch, is the authority on which Mac sweeps. The dev/test override
 * (SA_ENABLE_COLLECTION=1) is untouched: it keeps today's behaviour exactly.
 * Subtracts only — it can never make a run happen.
 * @returns {{allow:boolean, code:string|null, reason:string}}
 */
const SCHED_COLLECTOR_NOT_WRITER = 'E_SCHED_COLLECTOR_NOT_WRITER';
const SCHED_COLLECTOR_ROLE_STALE = 'E_SCHED_COLLECTOR_ROLE_STALE';
function _collectorWriterGate() {
  let source = 'off';
  try { source = collectionSwitch.collectionSource(); } catch (_) { source = 'off'; }
  if (source !== 'setting') {
    return { allow: true, code: null, reason: source === 'env' ? 'the developer override is on' : 'collector mode is not in use' };
  }
  // 1.8.4 fix: a remembered 'writer' is trusted only while it is fresh (heard
  // from the team server within COLLECTOR_ROLE_MAX_AGE_MS) or confirmed live in
  // this launch — the owner may have moved the writer while this Mac was away.
  let v = { ok: false, role: null, why: 'none' };
  try {
    const { collectorWriterVerdict } = require('./shared/edition-confirmed-role');
    v = collectorWriterVerdict({ userDataDir: app.getPath('userData'), nowMs: Date.now() });
  } catch (err) {
    log.warn('Scheduler: collector gate could not read the confirmed role — not firing:', err && err.message);
    v = { ok: false, role: null, why: 'none' };
  }
  if (v.ok) return { allow: true, code: null, reason: 'this collector Mac is the team\'s confirmed writer' };
  return {
    allow: false,
    code: v.why === 'stale' ? SCHED_COLLECTOR_ROLE_STALE : SCHED_COLLECTOR_NOT_WRITER,
    reason: v.why === 'reader'
      ? 'this Mac is switched to collector, but the team\'s writer is another Mac; the owner designates the writer in Settings › Team'
      : v.why === 'stale'
        ? 'this Mac has not heard from the team server for over 10 days, so it no longer assumes it is the writer; it sweeps again once the server confirms it'
        : 'this Mac is switched to collector, but the team has not confirmed it as the writer yet; it sweeps once the server confirms the designation',
  };
}

function _runSchedulerCheckSafe() {
  try {
    runSchedulerCheck();
  } catch (err) {
    log.error('Scheduler tick threw unexpectedly:', err.message, err.stack);
  }
}

// PERF-152 (1): don't arm the 60s tick at all in a collection-disabled build.
//
// The tick's FIRST act was `store.loadSettings()` — a synchronous JSON read off
// disk, once a minute, forever — and only then did it discover collection is
// off and return. On a viewer build that read can never lead to a scheduled
// run, so the whole timer is dead weight: 1,440 pointless settings parses a day
// plus a wakeup that keeps the process off idle.
//
// The gate lives HERE rather than only inside runSchedulerCheck because the
// cheapest tick is the one that never fires. runSchedulerCheck keeps its own
// guard (defence in depth, and it is the seam tests drive directly).
//
// The env override is deliberately still honoured: SA_ENABLE_COLLECTION=1 is
// the test/dev switch (see electron/collection-switch.js), and the runner and
// scheduler suites depend on the scheduler actually starting under it.
//
// One info line per boot, not per tick — a minute-by-minute "collection is off"
// line would be noise in every log file the app ever writes.
// 1.6 B5 Tools: finish (or clear) a merge / move whose DB change committed but
// whose accounts.json write never landed (crash in between). Synchronous; the
// boot sequence calls it right after the DB opens, before edition sync,
// capture and the scheduler can touch either store. Never throws.
function _recoverArtistToolIntentAtBoot() {
  try {
    const rec = require('./v2/write-models/artist-merge').recoverArtistToolIntentAtBoot();
    if (rec && rec.outcome && rec.outcome !== 'none') log.warn(`[main] artist-tool intent recovery: ${rec.outcome}`);
    else if (rec && rec.ok === false) log.warn('[main] artist-tool intent recovery failed:', rec.code || '');
  } catch (e) {
    log.warn('[main] artist-tool intent recovery threw:', e && e.message);
  }
}

// fix16 w-ipc (backup-migrate r2-1): a database that could not be brought up
// to date must not be written. Before this, every failure other than a
// forward-version refusal was a log line, and the app went on WRITABLE over a
// half-migrated schema (each migration rolls back, but the ones before it
// stayed applied, and write models prepared against newer columns failed or
// wrote into the wrong shape). Now boot decides once, here:
//   - a forward-version database: quit (unrecoverable; the user updates the app);
//   - anything else: stay open READ-ONLY. The open handle gets PRAGMA query_only,
//     collection and the nightly copy do not start, and a dialog says what
//     happened, that the data is safe, and that Status → Backups can restore it.
// Restore still works read-only: its safety copy, checkpoint and file swap do
// not write through this connection (they read it, then replace the file).
let _dbBootFailure = null;

/**
 * Pure: the plan for a database boot failure. Unit-tested
 * (tests/fix16-wire-ipc-main-db-boot.test.js). Only bootstrapDb() (open,
 * migrations, data repairs) reaches this; later boot steps log and go on.
 *
 * `kind` picks the advice, because "restore the copy made before this update"
 * is only right when a migration actually ran and failed:
 *   'migration'  the database opened and a migration threw (a pre-update copy
 *                was taken just before): restore it, or reopen to retry;
 *   'settings'   the migration refused because settings.json could not be read
 *                or carried a bad marker (GATE-REP-SYNC, before any copy was
 *                taken): restoring the database would not help;
 *   'damaged'    the file is not a readable SQLite database (SQLITE_NOTADB /
 *                SQLITE_CORRUPT), whether or not the handle got pinned. Restore
 *                in the app cannot run here: it first takes a verified copy of
 *                the current data, and a damaged file fails that check. So the
 *                advice is to quit and put back the newest copy by hand;
 *   'disk'       the disk is full or failed a read or write (SQLITE_FULL /
 *                SQLITE_IOERR), whether or not a migration was running.
 *                Restore first writes a verified copy, which a full or failing
 *                disk refuses, so the advice is to free space, then reopen;
 *   'open'       the database file would not open (permissions, disk, a
 *                missing folder): Restore needs the database open, so the
 *                advice is to quit and reopen, then check the disk.
 * Every kind starts with "quit and reopen" where that can help.
 * `dataFile` and `backupsDir`, when known, name the files in the advice.
 */
const _SQLITE_DAMAGED_CODES = new Set([11, 26]); // SQLITE_CORRUPT, SQLITE_NOTADB (primary codes)
const _SQLITE_DISK_CODES = new Set([10, 13]); // SQLITE_IOERR, SQLITE_FULL (primary codes)
function _isDiskDbError(err) {
  if (!err) return false;
  const n = Number(err.errcode);
  if (Number.isInteger(n) && _SQLITE_DISK_CODES.has(n & 0xff)) return true;
  const c = typeof err.code === 'string' ? err.code : '';
  if (/^SQLITE_(FULL|IOERR)/.test(c) || c === 'ENOSPC') return true;
  const m = `${err.errstr || ''} ${err.message || ''}`;
  return /database or disk is full|disk I\/O error|ENOSPC/i.test(m);
}
function _isDamagedDbError(err) {
  if (!err) return false;
  const n = Number(err.errcode);
  if (Number.isInteger(n) && _SQLITE_DAMAGED_CODES.has(n & 0xff)) return true;
  const c = typeof err.code === 'string' ? err.code : '';
  if (/^SQLITE_(CORRUPT|NOTADB)/.test(c)) return true;
  const m = `${err.errstr || ''} ${err.message || ''}`;
  return /file is not a database|database disk image is malformed|malformed database schema/i.test(m);
}
function decideDbBootFailure(err, { dbOpen = false, dataFile = null, backupsDir = null } = {}) {
  const code = (err && typeof err.code === 'string' && err.code) || null;
  const detail = (err && err.message) ? String(err.message).slice(0, 500) : 'Unknown error';
  if (code === 'E_DB_FORWARD_VERSION') {
    return { action: 'quit', code, title: 'This Workspace Needs a Newer App Version', message: detail };
  }
  let kind;
  if (code && code.startsWith('E_REP_SYNC_SETTINGS')) kind = 'settings';
  else if (_isDamagedDbError(err)) kind = 'damaged';
  else if (_isDiskDbError(err)) kind = 'disk';
  else kind = dbOpen === true ? 'migration' : 'open';
  const READ_ONLY = 'you can look at everything, but nothing new is saved and no collection runs until this is fixed.';
  let title;
  let body;
  if (kind === 'settings') {
    title = 'Fanmetrics Could Not Read Its Settings';
    body = [
      `Your data is safe. Fanmetrics could not read its settings file, so it did not update your data and has opened it read-only: ${READ_ONLY}`,
      'Your data does not need restoring. Quit and reopen the app to try again; if this keeps happening, the settings file needs repair.',
    ];
  } else if (kind === 'damaged') {
    title = 'Your Data File Is Damaged';
    const where = typeof backupsDir === 'string' && backupsDir ? ` Your backups are in: ${backupsDir}` : '';
    const file = typeof dataFile === 'string' && dataFile ? ` (${dataFile})` : '';
    body = [
      'Fanmetrics left your data file untouched, but the file is damaged and cannot be read, so nothing is shown or saved and no collection runs until this is fixed.',
      'Quit and reopen the app first, in case the file was only busy. If it is still damaged, Restore inside the app cannot fix it, because it first copies your current data and a damaged file cannot be copied.',
      // FU-BOOT rev1 (critic C2): SQLite's -wal / -shm files beside the data
      // file belong to the damaged copy. Left behind, they replay onto the
      // backup and can damage it again (the in-app restore removes them too).
      `To put back a copy: quit the app, then move the damaged data file${file} somewhere safe, together with any files beside it with the same name ending in -wal or -shm. Copy the newest backup into the data folder, name it like the data file, then open the app again.${where}`,
    ];
  } else if (kind === 'disk') {
    title = 'Your Disk Is Full or Could Not Be Written';
    body = [
      'Your data file was left untouched. The disk ran out of space or could not be read or written, so nothing is shown or saved and no collection runs until this is fixed.',
      'Free some disk space, then quit and reopen the app. Restore inside the app cannot help until there is space, because it first saves a copy of your current data.',
    ];
  } else if (kind === 'open') {
    title = 'Fanmetrics Could Not Open Your Data';
    body = [
      'Your data file was left untouched. Fanmetrics could not open it, so nothing is shown or saved and no collection runs until this is fixed.',
      'Quit and reopen the app to try again. If it still cannot open, check that the disk has free space and that the data folder is still there and readable. Restore inside the app cannot help here, because it needs your data open.',
    ];
  } else {
    title = 'Fanmetrics Could Not Finish Updating Your Data';
    body = [
      `Your data is safe. The update stopped part-way, so Fanmetrics has opened your data read-only: ${READ_ONLY}`,
      'To fix it, open Status, then Backups, and restore the copy made before this update. Or quit and reopen the app to try the update again.',
    ];
  }
  return {
    action: 'read-only',
    kind,
    code: code || 'E_DB_BOOT_FAILED',
    lockHandle: dbOpen === true,
    startScheduler: false,
    startNightlyBackup: false,
    title,
    message: [...body, `Details: ${detail}`].join('\n\n'),
  };
}

/** Carries out a read-only plan. Never throws. */
function _enterDbReadOnly(plan, err) {
  _dbBootFailure = { code: plan.code, kind: plan.kind || null, at: new Date().toISOString(), message: (err && err.message) || null };
  // Owner-data writes (JSON stores too) refuse with E_DB_READ_ONLY, edition sync
  // stays off, and status:load carries the state for a banner.
  try { setDbBootFailure(_dbBootFailure); } catch (e) { log.warn('[main] could not mark the IPC layer read-only:', e && e.message); }
  log.error('[main] database boot failed; continuing READ-ONLY:', (err && err.message) || err);
  if (plan.lockHandle) {
    try {
      getSqliteDb().exec('PRAGMA query_only = ON');
    } catch (e) {
      // Could not lock the handle: closing it is the read-only state left.
      log.warn('[main] could not set query_only; closing the database handle:', e && e.message);
      try { closeSqliteDb(); } catch (_) { /* already closed */ }
    }
  }
  try {
    dialog.showErrorBox(plan.title, plan.message);
  } catch (e) {
    log.warn('[main] could not show the read-only dialog:', e && e.message);
  }
}

/**
 * The bootstrapDb() failure path (forward version: quit; anything else:
 * read-only). Returns 'quit' or 'read-only'.
 */
function _handleDbBootError(err) {
  // A forward-version refusal is UNRECOVERABLE, not a degraded mode. Swallowing
  // it into a log line was strictly worse than either alternative: initDatabase()
  // has already pinned the `_db` singleton by the time runMigrations() throws, so
  // the app went on to boot fully WRITABLE against the OLD schema — no
  // pre-migration backup was taken, write models prepared against post-migration
  // columns threw into ingest/mirror.js's swallow (comment capture silently
  // stopped writing to the read-canonical store), and _recoverPersistedPause never
  // ran. Follow the app's existing fatal-boot pattern (the singleton-lock loss at
  // the top of this file): name the problem in a dialog, then quit. Close the
  // pinned handle FIRST so nothing can write to the mismatched schema on the way
  // out.
  let dbOpen = false;
  try { dbOpen = !!getSqliteDb(); } catch (_) { dbOpen = false; }
  let dataFile = null;
  try { dataFile = require('./v2/db/connection').getDatabasePath() || path.join(app.getPath('userData'), 'fanmetrics.sqlite'); } catch (_) { dataFile = null; }
  const backupsDir = dataFile ? path.join(path.dirname(dataFile), 'backups') : null;
  const plan = decideDbBootFailure(err, { dbOpen, dataFile, backupsDir });
  if (plan.action === 'quit') {
    log.error('[main] FATAL: refusing to open a forward-version database:', err.message);
    try { closeSqliteDb(); } catch (e) { log.warn('[main] could not close the refused DB handle:', e && e.message); }
    try {
      const { dialog } = require('electron');
      dialog.showErrorBox(plan.title, plan.message);
    } catch (e) {
      log.warn('[main] could not show the forward-version dialog:', e && e.message);
    }
    app.quit();
    return 'quit';
  }
  // fix16 w-ipc (backup-migrate r2-1): any other failure (a migration that
  // threw, a database that would not open) is read-only, never writable.
  _enterDbReadOnly(plan, err);
  return 'read-only';
}

/** Null when the database booted normally; else { code, kind, at, message } (read-only). */
function getDbBootFailure() { return _dbBootFailure; }

function startScheduler() {
  if (_dbBootFailure) {
    log.warn('[scheduler] not started — the database is read-only after a failed update.');
    return false;
  }
  if (!collectionSwitch.isCollectionEnabled()) {
    log.info('[scheduler] not started — this Mac is not the team\'s collector. '
      + 'Sweeps run on the collector Mac; no scheduled run can occur here, so the '
      + 'once-a-minute check is not armed.');
    return false;
  }
  _clearRunningMarkersAtBoot();
  _runSchedulerCheckSafe();
  schedulerInterval = setInterval(_runSchedulerCheckSafe, 60000);
  _armSchedulerWakeChecks();
  return true;
}

/**
 * 1.8.4 fix: nothing can be sweeping when the scheduler starts, so a persisted
 * "running" marker is a sweep the app quit or crashed in. Left as it was, it
 * held the scheduler back for up to 6 hours and kept Status from showing a
 * missed sweep. It becomes a failure with an `interrupted` code: the period
 * stays open, and the normal 30-minute retry sweeps only the artists still
 * owed (the ones already recorded are skipped). Never throws.
 */
function _clearRunningMarkersAtBoot() {
  try {
    const state = loadSchedulerState();
    let changed = false;
    const nowMs = Date.now();
    const last = state.lastAutoScrape;
    if (last && typeof last === 'object' && last.status === 'running') {
      state.lastAutoScrape = { date: last.date, status: 'failed', failedAtMs: nowMs, code: 'E_SWEEP_INTERRUPTED' };
      changed = true;
    }
    if (state.manualSweep && typeof state.manualSweep === 'object' && state.manualSweep.status === 'running') {
      delete state.manualSweep;
      state.lastManualSweep = { at: new Date(nowMs).toISOString(), status: 'failed', code: 'E_SWEEP_INTERRUPTED' };
      changed = true;
    }
    if (changed) {
      saveSchedulerState(state);
      log.warn('[scheduler] a sweep was interrupted when the app last quit — recorded as failed');
    }
    return changed;
  } catch (err) {
    log.warn('[scheduler] could not check for an interrupted sweep:', err && err.message);
    return false;
  }
}

/** Test seam: stop the tick so a test process can exit. No production caller —
 *  the app clears the interval in its own before-quit handler. */
function _stopSchedulerForTests() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

// Enforce single-instance: focus existing window if a second launch is attempted
if (!app.requestSingleInstanceLock()) {
  log.warn('[main] another instance holds the singleton lock — exiting');
  // F-01: a lost lock used to be a silent exit — the app just never appeared.
  // Say WHICH build is already running (read from the winner's own marker in
  // the contended profile) instead of vanishing. dialog.showErrorBox is one of
  // the few dialog APIs documented as safe before the `ready` event, which is
  // exactly the stage this branch runs at.
  try {
    const { dialog } = require('electron');
    runtimeIdentity.reportSingletonLoss({
      identity: RUNTIME_IDENTITY,
      userDataDir: app.getPath('userData'),
      shortSha: runtimeIdentity.readShortSha(REPO_ROOT),
      showErrorBox: (title, message) => dialog.showErrorBox(title, message),
    });
  } catch (err) {
    // Never let the explanation itself keep a doomed process alive.
    log.warn('[main] could not show singleton-conflict dialog:', err && err.message);
  }
  app.quit();
} else {
  // Winner (dev only): leave a marker naming this build so the NEXT launch
  // that loses the lock can name us. Best-effort — a failed write never blocks
  // the launch, and a packaged profile gains no new file.
  if (!RUNTIME_IDENTITY.packaged) {
    try {
      runtimeIdentity.writeRunningBuildMarker(app.getPath('userData'), RUNTIME_IDENTITY, {
        shortSha: runtimeIdentity.readShortSha(REPO_ROOT),
      });
    } catch (_) { /* marker is a courtesy, not a dependency */ }
  }
  app.on('second-instance', () => {
    if (UNATTENDED) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// One-time migration from the pre-rebrand updater cache (`green-door-analytics-updater`)
// to the current `fanmetrics-updater` location. Idempotent and
// non-destructive in the happy path: if the new dir is absent we rename the
// old dir over; if both exist we leave the old one in place so nothing
// in-flight is torn out from under the user. Any subsequent boot after the
// new dir is populated will clean up the lingering old dir.
function migrateLegacyUpdaterCache() {
  try {
    const home = app.getPath('home');
    const legacy = path.join(home, 'Library', 'Caches', 'green-door-analytics-updater');
    const current = path.join(home, 'Library', 'Caches', 'fanmetrics-updater');
    if (!fs.existsSync(legacy)) return;
    if (!fs.existsSync(current)) {
      fs.renameSync(legacy, current);
      log.info(`[updater] migrated cache dir: ${legacy} → ${current}`);
      return;
    }
    // Both exist — the new dir has already been populated. Drop the legacy
    // copy so it doesn't accumulate stale zips forever.
    fs.rmSync(legacy, { recursive: true, force: true });
    log.info(`[updater] removed legacy cache dir (new cache already present): ${legacy}`);
  } catch (err) {
    log.warn('[updater] legacy cache migration failed:', err.message);
  }
}

app.whenReady().then(() => {
  // SA-004: install the storage-health listener BEFORE any FS op in the boot
  // sequence so ENOSPC / EMFILE / ENOMEM emitted during early migrations,
  // session cleanup, or sweepStaleTmp are forwarded to every renderer via
  // 'storage:health' instead of being silently dropped.
  // NOTE: preload.js wiring for the renderer listener is deferred — Stream 2C
  // owns the preload reshape. Until then the event is still emitted on
  // webContents (harmless if the renderer doesn't subscribe).
  storageEvents.on('health', (payload) => {
    try {
      log.warn('storage:health', payload);
      BrowserWindow.getAllWindows().forEach(w => {
        // Per-window send() can legitimately fail when the window is being
        // destroyed or its webContents is already detached; keep the loop
        // going so the event reaches all live windows, but log at debug so
        // we can diagnose a silent renderer that never gets the banner.
        try { w.webContents.send('storage:health', payload); }
        catch (err) { log.debug('[storage:health] webContents.send failed:', err.message); }
      });
    } catch (err) {
      log.error('[storage:health] dispatch failed:', err.message);
    }
  });

  // 154-6 A1: the read-only cover reader. Installed before the first window so
  // the very first paint can already resolve `sa-cover://` references.
  try {
    const installed = coverProtocol.installCoverProtocol({ log });
    if (!installed) log.warn('[sa-cover] protocol not installed — covers will not paint');
  } catch (err) { log.warn('[sa-cover] protocol install failed:', err && err.message); }

  migrateLegacyUpdaterCache();
  // SEC-1: move any plaintext API secrets in settings.json into the encrypted
  // secret-store (no-op when already migrated or encryption is unavailable).
  try {
    require('./store/settings-store').migratePlaintextSecrets()
      .then((r) => { if (r && r.migrated > 0) log.info(`[SEC-1] migrated ${r.migrated} plaintext secret(s) to the secret-store`); })
      .catch((e) => log.warn('[SEC-1] secret migration skipped:', e && e.message));
  } catch (e) { log.warn('[SEC-1] secret migration unavailable:', e && e.message); }
  // 2026-09-27 owner-approved held settings writes (D16 exactness on, D17 Elias's
  // Apple scope, D20 orphan schedule key) — once per settings file, marker-gated.
  try {
    require('./store/held-settings-writes').applyHeldSettingsWrites()
      .then((r) => { if (r && r.applied) log.info(`[held-settings] applied ${JSON.stringify(r.changes)}`); })
      .catch((e) => log.warn('[held-settings] skipped:', e && e.message));
  } catch (e) { log.warn('[held-settings] unavailable:', e && e.message); }
  registerIpcHandlers();
  // 1.7 M4: hold the Mac awake while the app is open when the owner turned
  // "Stay awake" on (settings.keepAwake; absent = off, see app-presence.js).
  try { require('./ipc-handlers').getAppPresence().startAtBoot(); } catch (e) { log.warn('[presence] boot hook skipped:', e && e.message); }

  // H4: recover any workspace interrupted by a hard KILL mid-import. Must run
  // BEFORE bootstrapDb() so the DB is opened against a fully-restored workspace.
  try {
    const workspaceTransfer = require('./workspace-transfer');
    const userData = app.getPath('userData');
    const recovery = workspaceTransfer.recoverInterruptedImport(userData);
    if (recovery.recovered) {
      log.warn('[main] H4: interrupted workspace import recovered — workspace restored from rollback zip');
    } else if (recovery.error) {
      log.error('[main] H4: boot recovery failed:', recovery.reason || '', recovery.error);
    }
  } catch (err) {
    log.error('[main] H4: recoverInterruptedImport threw unexpectedly:', err.message);
  }

  // SQLite foundation — Stage 1. DB is initialized here but JSON stores remain
  // the active source of truth until later migration stages cut over.
  // fix16 w-ipc (critic F4): only bootstrapDb() (open, migrations, data
  // repairs) can make the app read-only (_handleDbBootError). The boot steps
  // after it log their own failure; the database itself is fine then.
  try {
    bootstrapDb();
    log.info('[main] SQLite foundation ready');
  } catch (err) {
    if (_handleDbBootError(err) === 'quit') return;
  }
  if (!_dbBootFailure) try {
    // 1.6 B5: finish/clear an interrupted merge or move (before sync/capture).
    _recoverArtistToolIntentAtBoot();
    // 1.7 edition sync: a no-op unless editionSync, relay config and a session.
    void reconcileEditionSync();
    // PLAN-TEAM-SYNC U7: the team capture lock. A no-op unless SA_TEAM_CAPTURE=1
    // with SA_SERVICE_EDITIONS=1. Runs synchronously, so it is installed before
    // the (async) edition reconcile above can start the service and connect the
    // lease manager (ipc-handlers team-capture wiring), which takes the blocker.
    try {
      require('./capture/team-capture').installTeamCapture({
        powerSaveBlocker: require('electron').powerSaveBlocker,
        log,
        attachQuitRelease: require('./team/capture-lease').attachQuitRelease,
      });
    } catch (e) { log.warn('[main] team capture lock not installed:', e && e.message); }
    // Reconcile any scrape_runs left as `running` from a prior crash/quit.
    // Without this pass the activity surface would show phantom in-flight rows
    // forever because nothing alive is tracking them any more.
    try {
      const { reconcileStaleRuns } = require('./v2/write-models/scrape-runs');
      const reconciled = reconcileStaleRuns();
      if (reconciled > 0) log.info(`[main] reconciled ${reconciled} stale scrape_runs from prior session`);
    } catch (e) {
      log.warn('[main] stale-run reconciliation failed:', e.message);
    }
    // Retention pruning — remove scrape_runs and health_events rows older than
    // analyticsRetentionDays (if set).  Failure is non-fatal: the app must boot
    // even if pruning fails (disk full, lock contention, etc.).
    try {
      const retentionSettings = require('./store/settings-store').loadSettings();
      const retentionDays = retentionSettings && retentionSettings.analyticsRetentionDays;
      if (typeof retentionDays === 'number' && retentionDays > 0) {
        const { pruneOldRuns } = require('./v2/write-models/scrape-runs');
        const { pruneOldHealthEvents } = require('./v2/write-models/health-events');
        const runsResult = pruneOldRuns ? pruneOldRuns({ retentionDays }) : null;
        const eventsResult = pruneOldHealthEvents({ retentionDays });
        const runsRemoved = (runsResult && runsResult.removed) || 0;
        const eventsRemoved = (eventsResult && eventsResult.removed) || 0;
        log.info(`[main] retention prune (${retentionDays}d): removed ${runsRemoved} scrape_runs, ${eventsRemoved} health_events`);
      }
    } catch (e) {
      log.warn('[main] retention pruning failed:', e.message);
    }
    // Owner approval 2026-09-27 ("approve B") — automatic release cover-art
    // chain. Debounced 8s past boot so it never competes with the migration/
    // backfill passes above for the DB, and gated to the writer Mac via the
    // SAME SD-60 evidence-writer check the scheduled-capture path uses. Every
    // release missing art gets at most one lookup attempt per launch sweep;
    // offline/errors are silent — they simply retry on the next launch.
    setTimeout(() => {
      (async () => {
        try {
          const writerGate = _scheduledCaptureWriterGate();
          const gate = writerGate.allow ? _scheduledEditionReaderGate() : writerGate;
          if (!gate.allow) { log.info(`[main] auto-cover: skipped — ${gate.code || 'not-writer'}`); return; }
          const { getDbSafe } = require('./v2/db/helpers/db-safe');
          const db = getDbSafe();
          if (!db) return;
          const { runAutoCoverQueue } = require('./covers/auto-cover');
          const result = await runAutoCoverQueue({ db, userDataDir: app.getPath('userData') });
          if (result && result.attempted) {
            log.info(`[main] auto-cover: attempted ${result.attempted}, applied ${result.applied}, suggested ${result.suggested}`);
          }
        } catch (err) {
          log.warn('[main] auto-cover launch sweep failed (non-fatal, retries next launch):', err && err.message);
        }
      })();
    }, 8000);

    // 3.5: assign every existing account a primary persona and link its platform
    // accounts to it. Guarded one-shot (skips accounts that already have a primary
    // persona; only assigns NULL persona_id), so re-running every boot is a no-op.
    // Must run AFTER migrations so the personas table exists.
    try {
      const { backfillPersonas } = require('./v2/write-models/personas');
      const r = backfillPersonas();
      if (r && (r.createdPersonas > 0 || r.assignedPlatforms > 0)) {
        log.info(`[main] persona backfill: +${r.createdPersonas} personas, ${r.assignedPlatforms} platforms assigned`);
      }
    } catch (e) {
      log.warn('[main] persona backfill failed:', e.message);
    }
    // ST-13: re-key comment rows still carrying a POSITIONAL synthesized
    // external_comment_id onto the content-derived identity, collapsing the
    // exact duplicates the old capturedAt-in-the-id shape minted. Guarded
    // one-shot (a row already on the canonical identity is skipped), so
    // re-running every boot is a no-op. Must run AFTER migrations so 049's
    // account-scoped UNIQUE key is the one being reconciled against.
    //
    // PERF-152 (4): now marker-gated. The pass is still idempotent and the
    // reconcile logic is untouched — what changed is that a COMPLETED pass is
    // not re-run. Only a clean completion writes the marker: a throw leaves it
    // unwritten, so the next boot retries, exactly as before.
    try {
      const {
        reconcileSynthesizedCommentIds,
        SYNTHESIZED_ID_RECONCILE_VERSION,
      } = require('./v2/write-models/comments');
      if (isBootPassComplete(BOOT_PASS_COMMENT_ID_RECONCILE, SYNTHESIZED_ID_RECONCILE_VERSION)) {
        log.info(`[main] ST-13 comment-id reconcile: already completed at v${SYNTHESIZED_ID_RECONCILE_VERSION} — skipped`);
      } else {
        const r = reconcileSynthesizedCommentIds();
        if (r && (r.rekeyed > 0 || r.merged > 0 || r.refused > 0)) {
          log.info(
            `[main] ST-13 comment-id reconcile: ${r.rekeyed} re-keyed, ${r.merged} duplicate(s) collapsed, `
            + `${r.refused} refused, ${r.contentFree} content-free left positional (of ${r.examined} synthesized rows)`
          );
        }
        // `null` means the database was not available (getDbSafe returned
        // nothing) — the pass did not run, so nothing is marked complete.
        if (r) markBootPassComplete(BOOT_PASS_COMMENT_ID_RECONCILE, SYNTHESIZED_ID_RECONCILE_VERSION, { examined: r.examined });
      }
    } catch (e) {
      log.warn('[main] ST-13 comment-id reconciliation failed:', e.message);
    }
    // Same pass for creative-analysis jobs — a crash mid-analyze would leave
    // `queued`/`running` rows that otherwise spin forever in the drawer.
    try {
      const creative = require('./creative-analysis').service;
      creative.reconcileOnBoot();
    } catch (e) {
      log.warn('[main] creative-analysis reconciliation failed:', e.message);
    }
    // Stage 2A: one-time JSON→SQLite backfill. Async via setImmediate so it never
    // blocks window creation. Per-account progress tracked in sqlite-import-state.json.
    bootstrapImport.init(app.getPath('userData'));
    // ONB-12: forward bootstrapImport's start/finish to every renderer. Same
    // bridge shape as the storageEvents → 'storage:health' listener above —
    // bootstrap-import.js stays Electron-agnostic (its own module.exports
    // comment) and only emits on a bare EventEmitter; main.js is the one place
    // that knows about BrowserWindow, so it subscribes and fans the payload
    // out. Without this, a read model queried mid-backfill has no way to know
    // more data is about to land, and nothing ever tells it to look again.
    bootstrapImport.bootstrapEvents.on('start', (payload) => {
      BrowserWindow.getAllWindows().forEach(w => {
        try { w.webContents.send('import:bootstrap:update', payload); }
        catch (err) { log.debug('[import:bootstrap:update] webContents.send failed:', err.message); }
      });
    });
    bootstrapImport.bootstrapEvents.on('finish', (payload) => {
      BrowserWindow.getAllWindows().forEach(w => {
        try { w.webContents.send('import:bootstrap:update', payload); }
        catch (err) { log.debug('[import:bootstrap:update] webContents.send failed:', err.message); }
      });
    });
    // THE BOOT-TIME FINDINGS PASS — seat a findings roster WITHOUT a capture.
    //
    // `runFindingsEvaluation` used to have exactly one caller: the post-scrape
    // hook in scraper-runner.js. An account that has not captured since the
    // 051/053 merge therefore held no live roster and no publication record, so
    // every findings widget on Today rendered an absence over a dataset that,
    // when evaluated, yields hundreds of findings. This pass asks the question
    // the app was only ever asking mid-scrape.
    //
    // It COMPLEMENTS the scrape hook and does not replace it: a capture must
    // re-evaluate immediately, not at the next boot. The pass is written to be
    // a no-op whenever that hook has already run (`boot-pass.js`'s staleness
    // rule), and re-running it is idempotent.
    //
    // NO COLLECTION. This is local recomputation over evidence already on disk
    // — the same pure function of the same rows — so it reaches no network and
    // leaves the capture contract untouched.
    //
    // CHAINED AFTER THE BACKFILL, DELIBERATELY. Stage 2A's JSON→SQLite import
    // is what puts the rows on disk for a workspace that has not migrated yet;
    // evaluating over a half-imported store would publish a roster computed
    // from part of the evidence and then look "current" to the staleness rule.
    // `.finally` rather than `.then`: a failed import still leaves whatever it
    // did import worth evaluating.
    //
    // Deferred via the SAME setImmediate as the backfill so neither one is on
    // the window-creation critical path.
    setImmediate(() => bootstrapImport.runBootstrapImport()
      .catch(e => log.error('[import] failed:', e.message))
      .finally(() => {
        try {
          const { runFindingsBootPass } = require('./v2/findings/boot-pass');
          // Never rejects; the catch is for the require/seam, not for it.
          runFindingsBootPass().catch(e => log.warn('[findings-boot] pass failed:', e && e.message));
        } catch (e) {
          log.warn('[findings-boot] boot pass unavailable:', e && e.message);
        }
      }));
  } catch (err) {
    log.error('[main] a boot step after the database opened failed (the database itself is fine):', err && err.message);
  }
  // 1.7 U4: the Files engine (start: clean in-flight copies, settle waiting
  // rows; idle purge on an unref'd timer) and the calendar service (no timers,
  // reads only when asked). Files work on reader Macs too (owner 2026-10-01);
  // a read-only database makes the engine refuse writes and skip idle work.
  try {
    v17Services.initV17Services({
      userData: app.getPath('userData'),
      readOnly: !!_dbBootFailure,
      log,
    });
  } catch (e) { log.warn('[main] 1.7 services not started:', e && e.message); }

  // One-shot migration: promote the newest *valid* legacy per-handle
  // storage.json into the shared per-platform slot so existing users aren't
  // forced to re-login after upgrading to platform-scoped sessions. Invalid
  // candidates (unparseable JSON, empty cookie array, zero-byte files from a
  // crash mid-logout) are skipped newest-first; if nothing is promotable we
  // leave the shared slot empty and let the renderer surface "reconnect" per
  // platform on demand.
  try {
    const { migrateLegacyToShared } = require('./sessions');
    const userData = app.getPath('userData');
    const summary = migrateLegacyToShared(userData);
    for (const [platform, info] of Object.entries(summary)) {
      if (info.action === 'promoted') {
        log.info(`[main] sessions: promoted ${platform} from legacy handle "${info.promotedFrom}" to shared slot`);
        if (info.skipped && info.skipped.length) {
          log.info(`[main] sessions: skipped ${info.skipped.length} newer-but-invalid ${platform} candidate(s) before landing on "${info.promotedFrom}"`);
        }
      } else if (info.action === 'no-valid-legacy') {
        log.warn(`[main] sessions: ${platform} has legacy handle dirs but none are valid (user will need to reconnect). Skipped: ${JSON.stringify(info.skipped || [])}`);
      } else if (info.action === 'error') {
        log.error(`[main] sessions: ${platform} promotion from "${info.promotedFrom}" failed: ${info.error}`);
      }
    }
  } catch (e) {
    log.error('[main] session migration failed:', e.message);
  }

  // Clean up any stale Playwright singleton lock files left by a previous crash.
  // Swallowing silently here used to mask "lock dir missing" or disk-perm errors
  // that ship as first-launch failures in the next browser-launch attempt —
  // surface the failure so the packaged-build logs point at the real cause.
  try {
    const { cleanAllStaleLocks: cleanIgLocks } = require('./instagram-browser');
    const { cleanAllStaleLocks: cleanTtLocks } = require('./tiktok-browser');
    const { cleanAllStaleLocks: cleanFbLocks } = require('./facebook-browser');
    const userData = app.getPath('userData');
    cleanIgLocks(path.join(userData, 'ig-sessions'));
    cleanTtLocks(path.join(userData, 'tt-sessions'));
    cleanFbLocks(path.join(userData, 'fb-sessions'));
  } catch (err) {
    log.warn('[startup] stale-lock cleanup failed:', err.message);
  }

  // w2c — the native application menu (replaces Electron's default, which
  // showed Reload / Toggle DevTools in every build). Installed before the
  // window so createWindow() hooks Text size on the first window too.
  _appMenu = require('./app-menu').initAppMenu({
    getMainWindow: () => mainWindow,
    openWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
      return mainWindow;
    },
    // release-18: File › Close Window asks before stopping a sweep.
    isRunActive: () => {
      try { return require('./scraper-runner').hasActiveScrapes(); } catch (_) { return false; }
    },
  });

  createWindow();

  // U20 (1.6) — menu-bar headline + Mac notifications. Guarded: a failure here
  // costs the menu-bar item, never the boot. The module defers its own first
  // read, so nothing is added to the window-creation critical path.
  try {
    _menuBar = require('./menubar').initMenuBar({
      getMainWindow: () => mainWindow,
      openWindow: () => {
        if (!mainWindow || mainWindow.isDestroyed()) createWindow();
        return mainWindow;
      },
    });
  } catch (e) {
    log.warn('[menubar] unavailable:', e && e.message);
  }

  // BOOT-PERF: the cache/debug prunes and stale-tmp sweep below used to run
  // synchronously BEFORE createWindow(), delaying first paint behind filesystem
  // walks. Both are best-effort cleanups with no ordering dependency on the
  // window, so they're deferred via setImmediate — mirroring the deferred
  // bootstrapImport pattern above. Internals unchanged.
  setImmediate(() => {
    // DEEP-009: non-destructive boot-time bounding of regeneratable caches /
    // debug output dirs. This deletes NO distinct historical data — only
    // re-fetchable thumbnails and stale diagnostic artifacts — so it runs
    // unconditionally (independent of analyticsRetentionDays). Each prune is
    // best-effort and never throws. (DB-row retention stays opt-in.)
    try {
      sweepCoverCache();
      try { require('./creative-analysis/local-lab-provider').pruneCreativeAnalysisCaches({ maxAgeDays: 30 }); } catch (_) { /* optional */ }
      try { require('./tiktok-debug-capture').pruneTiktokDebug({ maxAgeDays: 14 }); } catch (_) { /* optional */ }
    } catch (e) {
      log.warn('[main] cache/debug prune failed:', e.message);
    }
    // Sweep stale tmp files left by a prior crash. Errors here flow through
    // the storage-health listener installed at the top of whenReady.
    try {
      const userData = app.getPath('userData');
      // Flat sweep of userData root (settings/accounts/scheduler tmp siblings).
      const a = sweepStaleTmp([userData], { recursive: false });
      // Recursive sweep of analytics-data subtree (per-account + comments dirs).
      const b = sweepStaleTmp([path.join(userData, 'analytics-data')]);
      const swept = a.swept + b.swept;
      const failed = a.failed + b.failed;
      if (swept || failed) log.info(`sweepStaleTmp: removed=${swept} failed=${failed}`);
    } catch (e) { log.warn('sweepStaleTmp failed:', e.message); }
  });

  setupUpdateMechanism();
  startScheduler();
  // 1.6 B5 (owner 2026-09-30) — nightly automatic database backup, keep 14.
  // Independent of the collection switch: a reader Mac's data is worth a
  // backup too. Unref'd timers; all work in electron/backup-service.js.
  // Not while read-only after a failed update: a nightly copy of the
  // half-updated file would rotate out the good copies Restore needs.
  if (!_dbBootFailure) {
    try { require('./backup-service').getBackupService().start(); }
    catch (e) { log.warn('[backup] nightly schedule not started:', e && e.message); }
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

async function cleanupPlaywrightAndLocks() {
  await Promise.allSettled([
    (async () => {
      try {
        // instagram-browser does not export closeAllSessions; use cleanAllStaleLocks only
        const { cleanAllStaleLocks: cleanIgLocks } = require('./instagram-browser');
        const userData = app.getPath('userData');
        cleanIgLocks(path.join(userData, 'ig-sessions'));
      } catch (err) {
        log.warn('[shutdown] ig lock cleanup failed:', err.message);
      }
    })(),
    (async () => {
      try {
        const { cleanAllStaleLocks: cleanTtLocks } = require('./tiktok-browser');
        const userData = app.getPath('userData');
        cleanTtLocks(path.join(userData, 'tt-sessions'));
      } catch (err) {
        log.warn('[shutdown] tt lock cleanup failed:', err.message);
      }
    })(),
    (async () => {
      try {
        const { cleanAllStaleLocks: cleanFbLocks } = require('./facebook-browser');
        const userData = app.getPath('userData');
        cleanFbLocks(path.join(userData, 'fb-sessions'));
      } catch (err) {
        log.warn('[shutdown] fb lock cleanup failed:', err.message);
      }
    })(),
  ]);
}

let _isQuitting = false;
app.on('before-quit', (e) => {
  if (_isQuitting) return; // already in cleanup, let the quit proceed
  e.preventDefault();
  _isQuitting = true;

  // U20 — drop the menu-bar item and its timers first; it holds no work.
  try { if (_menuBar) _menuBar.stop(); } catch (_) { /* already gone */ }
  _menuBar = null;
  try { require('./backup-service').getBackupService().stop(); } catch (_) { /* never started */ }
  try { stopEditionSync(); } catch (_) { /* never started */ }

  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }

  // Cancel all in-flight scrapes and AI work, drain Playwright, then actually quit
  Promise.resolve()
    .then(async () => {
      // release-18: one last bounded read of the appearance for the next
      // launch's window ground (an appearance change followed by ⌘Q never blurs).
      try { await require('./window-ground').captureGround(getMainWindow(), app.getPath('userData'), { timeoutMs: 300 }); } catch (_) { /* best effort */ }
      // PLAN-TEAM-SYNC U7: let a capture commit in flight land, then release
      // the service lease (bounded). Resolves at once with no lease held.
      try { await require('./capture/team-capture').releaseForQuit(); } catch (_) { /* best effort */ }
      // Cancel scrapers
      try {
        const { cancelAllScrapes } = require('./scraper-runner');
        cancelAllScrapes();
      } catch (err) {
        log.warn('[shutdown] cancelAllScrapes failed:', err.message);
      }
      // Drain Playwright + locks (with 8s timeout)
      await Promise.race([
        cleanupPlaywrightAndLocks(),
        new Promise(r => setTimeout(r, 8000)),
      ]);
      // Stop the embedded creative-analysis inference sidecar (llama-server).
      // SIGTERM-then-SIGKILL with a small grace window so we don't leave an
      // orphan process holding the model in memory after Electron exits.
      try {
        const llamaServer = require('./creative-analysis/llama-server');
        if (llamaServer.isRunning()) await llamaServer.stop();
      } catch (e) {
        log.warn('[shutdown] llama-server stop failed:', e.message);
      }
      // 1.7 U4: stop the files idle timer and let a running copy finish
      // (bounded; an unfinished .part is deleted at the next launch).
      try { await v17Services.stopV17Services({ timeoutMs: 5000 }); } catch (e) { log.warn('[shutdown] files engine stop failed:', e && e.message); }
      // Close SQLite
      try { closeSqliteDb(); } catch (err) { log.warn('[shutdown] closeSqliteDb failed:', err.message); }
    })
    .finally(() => {
      // Only call Squirrel.Mac's quitAndInstall when the build is signed AND
      // notarized. For unsigned private-feed builds the install was already
      // routed through manualInstallUpdate() via installUpdateNow(), which
      // spawned a detached shell script before calling app.quit().
      //
      // This is reachable on ANY quit after a download lands — it does not pass
      // through installUpdateNow — so it carries the disabled gate itself. It
      // used to be guarded only by updateDownloaded/_updaterMode/
      // _pendingQuitInstall, which is how it stayed the one ungated trigger.
      // The eligibility conditions moved into installOnQuit alongside the gate;
      // it returns installed:false without touching autoUpdater in every case
      // the old condition rejected.
      // Release 18 lane F2: an update the team's ring holds back is not installed on quit
      // (an install the person already scheduled through installUpdateNow passed the ring there).
      const ringHoldsQuit = !_pendingQuitInstall && updateDownloaded && !!_ringRefusal();
      const quitInstall = updaterEntryPoints.installOnQuit({
        updateDownloaded: updateDownloaded && !ringHoldsQuit,
        mode: _updaterMode,
        pendingQuitInstall: _pendingQuitInstall,
      });
      if (quitInstall.installed) {
        // Squirrel.Mac owns the process from here. The flag stops a second fire
        // if before-quit is somehow re-entered before the swap lands.
        _pendingQuitInstall = true;
      } else {
        app.quit(); // triggers before-quit again; _isQuitting guard lets it through
      }
    });
});

app.on('window-all-closed', async () => {
  try {
    const { cancelAllScrapes } = require('./scraper-runner');
    cancelAllScrapes();
  } catch (err) {
    log.warn('[window-all-closed] cancelAllScrapes failed:', err.message);
  }
  if (process.platform !== 'darwin') app.quit();
});

function getMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const wins = BrowserWindow.getAllWindows();
  return wins.find(w => !w.isDestroyed()) || null;
}

module.exports = {
  // fix16 w-ipc: the database boot-failure decision (pure) and the read-only state.
  decideDbBootFailure,
  getDbBootFailure,
  // F-01: read by the app:buildIdentity handler so the renderer can say the
  // same thing the log says. No new channel — an additive field on a payload
  // the renderer already fetches at boot.
  getLegacyProfileNotice,
  installUpdateNow,
  getUpdaterStatusSnapshot,
  triggerUpdateCheck,
  _invalidateUpdaterAuth,
  getMainWindow,
  // Exported for unit tests so tests/main-window-open.test.js can drive the
  // window-open gate directly without standing up a real BrowserWindow.
  _openExternalIfAllowed,
  // Exported for unit tests so tests/runner-scheduler-call-site.test.js can
  // drive the scheduled-scrape runner call site. It is the one runner call site
  // no renderer IPC can reach — it fires off the daily timer — so without a
  // seam it is only ever covered by reading the source. `_setMainWindowForTests`
  // installs the window that call site threads into the runner's event sink;
  // nothing in the app calls either of these.
  _runSchedulerCheck: runSchedulerCheck,
  // 1.8.4 collector mode: the setting-enabled collector must be the confirmed writer.
  _collectorWriterGate,
  SCHED_COLLECTOR_NOT_WRITER,
  SCHED_COLLECTOR_ROLE_STALE,
  // 1.8.4 item 5: "Run sweep now" (ipc-handlers SCRAPE.RUN_SWEEP_NOW) and
  // whether Status offers it (status-service).
  requestSweepNow,
  sweepNowAvailability,
  _setMainWindowForTests: (win) => { mainWindow = win; },
  // PERF-152 test seams. None of these have a production caller.
  // (1) the collection gate on the 60s tick: `_startScheduler` returns whether
  //     the interval was armed; `_stopSchedulerForTests` lets a test process exit.
  _startScheduler: startScheduler,
  _stopSchedulerForTests,
  _clearRunningMarkersAtBoot,
  _setLedgerDbForTests: (db) => { _ledgerDbForTests = db; },
  // (3) the bounded renderer-crash recovery, driven directly so a test can
  //     exhaust the bound without standing up real renderers. Takes an explicit
  //     `now` so the five-minute sliding window is testable without waiting.
  _recoverMainWindowAfterCrash,
  _resetRendererRecoveryForTests: () => {
    _rendererRecoveryTimes = [];
    _rendererRecoveryGaveUp = false;
  },
  // (4) the durable one-time-boot-pass marker.
  _bootPassStatePath: bootPassStatePath,
  _isBootPassComplete: isBootPassComplete,
  _markBootPassComplete: markBootPassComplete,
  _BOOT_PASS_COMMENT_ID_RECONCILE: BOOT_PASS_COMMENT_ID_RECONCILE,
};
