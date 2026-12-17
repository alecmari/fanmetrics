/**
 * Shared Playwright persistent-context launcher for Instagram / TikTok / Facebook.
 *
 * Why this exists: on macOS ARM64 with Chrome-for-Testing, back-to-back browser
 * launches intermittently die with:
 *   - "Target page, context or browser has been closed"
 *   - crashpad logs "value -634136515 out of range" / "Mach rendezvous failed"
 *   - child SIGTRAPs before Playwright can connect via --remote-debugging-pipe
 *
 * Per-profile retry-once was not enough. This helper adds:
 *   1. A global launch mutex — only one Chromium boots at a time, across all profiles,
 *      eliminating the concurrent-fork Mach races.
 *   2. A minimum inter-launch gap so the OS can reclaim fds/mach ports.
 *   3. Exponential-backoff retries (3 attempts) with crashpad state cleanup between
 *      attempts. The crashpad database in the profile is the most common carrier of
 *      state that makes successive launches crash.
 *   4. A conservative arg set — no `--no-zygote` (Playwright already handles that),
 *      and explicit crash-reporter/breakpad disables.
 */

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');
const { withLock } = require('./file-lock');
const { atomicWriteSync } = require('./atomic-write');

const GLOBAL_LAUNCH_KEY = 'pw-global-launch';
const MIN_INTER_LAUNCH_MS = 1500;
const LOCK_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
const CRASHPAD_DIRS = ['Crashpad', 'ShaderCache', 'GrShaderCache', 'GraphiteDawnCache'];

// Diagnostic override: when FANMETRICS_HEADED=1, force every scraper
// browser launch to run with a visible window so a human can watch the
// scrape happen end-to-end. Overrides any caller-passed `headless: true`
// (login flows still get a window either way).
const FORCE_HEADED = process.env.FANMETRICS_HEADED === '1';

let _lastLaunchAt = 0;

// Per-storage-path write mutex. All writes to a given shared storage.json
// funnel through a tail promise so two simultaneous `context.close()` calls
// cannot interleave reads/writes and truncate the file. The scrape queue
// (electron/scraper-runner.js) already serializes browser launches per base
// platform, but this adds defense-in-depth for the case where a Connect flow
// (usage-debug UI) runs concurrently with an in-flight scrape.
const _storageWriteLocks = new Map();
function _withStorageWriteLock(storagePath, fn) {
  const previous = _storageWriteLocks.get(storagePath) || Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  _storageWriteLocks.set(storagePath, next);
  const clear = () => {
    if (_storageWriteLocks.get(storagePath) === next) {
      _storageWriteLocks.delete(storagePath);
    }
  };
  next.then(clear, clear);
  return next;
}

// Atomic write of Playwright storage state. We pull the raw state via the
// no-path overload, then route through atomicWriteSync (tmp file → fsync →
// rename) so a mid-write crash can never leave a torn/empty storage.json on
// disk. Any JSON serialization failure aborts before the rename, leaving the
// prior-known-good file in place.
async function saveStorageAtomic(context, storagePath) {
  const state = await context.storageState();
  if (!state || typeof state !== 'object') {
    throw new Error('saveStorageAtomic: storageState() returned non-object');
  }
  const payload = JSON.stringify(state);
  // Validate by parsing our own output before hitting disk. If the state
  // contains non-serializable content (circular references, BigInt), we
  // want to fail before clobbering the existing file.
  JSON.parse(payload);
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  // The state holds live session cookies: owner-only (0600), like the other
  // secret-bearing files. Mode only — what is saved is unchanged.
  atomicWriteSync(storagePath, payload, { mode: 0o600 });
}

function _isLockOwnedByLiveProcess(lockPath) {
  try {
    const target = fs.readlinkSync(lockPath);
    const m = /-(\d+)$/.exec(target);
    if (!m) return false;
    const pid = parseInt(m[1], 10);
    if (!Number.isFinite(pid)) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e && e.code === 'EPERM';
    }
  } catch {
    return false;
  }
}

function cleanStaleLockFiles(dir) {
  const singletonLock = path.join(dir, 'SingletonLock');
  if (fs.existsSync(singletonLock) && _isLockOwnedByLiveProcess(singletonLock)) {
    return false;
  }
  for (const f of LOCK_FILES) {
    try { fs.rmSync(path.join(dir, f), { force: true }); } catch (_) {}
  }
  return true;
}

function cleanAllStaleLocks(sessionsBase) {
  if (!fs.existsSync(sessionsBase)) return;
  try {
    for (const user of fs.readdirSync(sessionsBase)) {
      cleanStaleLockFiles(path.join(sessionsBase, user));
    }
  } catch (_) {}
}

function cleanCrashpadState(profileDir) {
  for (const d of CRASHPAD_DIRS) {
    try { fs.rmSync(path.join(profileDir, d), { recursive: true, force: true }); } catch (_) {}
  }
  const defaultDir = path.join(profileDir, 'Default');
  for (const d of CRASHPAD_DIRS) {
    try { fs.rmSync(path.join(defaultDir, d), { recursive: true, force: true }); } catch (_) {}
  }
}

const CRASH_PATTERNS = [
  /Target page.*closed/i,
  /context or browser has been closed/i,
  /Browser closed/i,
  /crashpad/i,
  /SIGTRAP/i,
  /Mach rendezvous/i,
  /shared_memory_switch/i,
];

function _isLaunchCrash(err) {
  const msg = err?.message || '';
  return CRASH_PATTERNS.some(re => re.test(msg));
}

function _isProfileLockError(err) {
  const msg = err?.message || '';
  return /lock|profile|in.?use|singleton/i.test(msg);
}

async function _waitForInterLaunchGap() {
  const elapsed = Date.now() - _lastLaunchAt;
  if (elapsed < MIN_INTER_LAUNCH_MS) {
    await new Promise(r => setTimeout(r, MIN_INTER_LAUNCH_MS - elapsed));
  }
}

/**
 * Launch an ephemeral browser + context, hydrated from storageState JSON if present.
 *
 * Persistent contexts are broken on macOS 26 (Tahoe) + arm64 Chrome-for-Testing —
 * every launch SIGTRAPs before Playwright can connect. launch() + newContext() works.
 * Sessions are persisted as a storageState JSON file instead of a full profile dir.
 *
 * `context.close()` is patched to also close the owning browser, so existing callers
 * that only await `context.close()` still tear down cleanly.
 *
 * @param {object} opts
 * @param {string} opts.storagePath — absolute path to storage.json (may not yet exist)
 * @param {string} opts.executablePath
 * @param {boolean} [opts.headless=true]
 * @param {object} [opts.viewport]
 * @param {string} [opts.locale]
 * @param {string} [opts.userAgent]
 * @param {string[]} [opts.extraArgs=[]]
 * @param {boolean} [opts.persistOnClose=true] — save storageState back to storagePath on close
 * @returns {Promise<{browser, context, page, saveStorage: () => Promise<void>}>}
 */
async function launchEphemeralContext(opts) {
  if (FORCE_HEADED) opts = { ...opts, headless: false };
  const {
    storagePath,
    executablePath,
    headless = true,
    viewport,
    locale,
    userAgent,
    extraArgs = [],
    persistOnClose = true,
  } = opts;

  if (!storagePath) throw new Error('launchEphemeralContext: storagePath is required');
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });

  const launchArgs = [
    '--disable-blink-features=AutomationControlled',
    '--disable-crash-reporter',
    '--disable-breakpad',
    ...(headless ? ['--disable-gpu'] : []),
    ...extraArgs,
  ];

  const contextOptions = {
    ...(viewport ? { viewport } : {}),
    ...(locale ? { locale } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
  if (fs.existsSync(storagePath)) {
    try {
      JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      contextOptions.storageState = storagePath;
    } catch (_) {
      // Corrupt storage file — start fresh.
      try { fs.rmSync(storagePath, { force: true }); } catch (_) {}
    }
  }

  const { browser, context } = await withLock(GLOBAL_LAUNCH_KEY, async () => {
    let lastErr = null;
    const delays = [0, 2500, 6000];
    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) {
        await new Promise(r => setTimeout(r, delays[attempt]));
      }
      await _waitForInterLaunchGap();
      let br = null;
      try {
        br = await chromium.launch({ headless, executablePath, args: launchArgs });
        const ctx = await br.newContext(contextOptions);
        _lastLaunchAt = Date.now();
        return { browser: br, context: ctx };
      } catch (e) {
        lastErr = e;
        _lastLaunchAt = Date.now();
        if (br) { try { await br.close(); } catch (_) {} }
        if (_isLaunchCrash(e)) continue;
        throw e;
      }
    }
    throw lastErr || new Error('launchEphemeralContext failed after retries');
  });

  const saveStorage = async () => {
    return _withStorageWriteLock(storagePath, async () => {
      try {
        await saveStorageAtomic(context, storagePath);
      } catch (err) {
        // Storage write failures must not crash the calling teardown path —
        // but they are important enough to surface. The scrape has already
        // completed by the time we get here; a failure here means the NEXT
        // scrape may need to re-login.
        const log = (() => { try { return require('electron-log'); } catch (_) { return console; } })();
        log.warn(`[browser-launch] storage save failed for ${storagePath}: ${err.message}`);
      }
    });
  };

  const origClose = context.close.bind(context);
  context.close = async (...args) => {
    if (persistOnClose) await saveStorage();
    try { await origClose(...args); } catch (_) {}
    try { await browser.close(); } catch (_) {}
  };

  const page = context.pages()[0] || await context.newPage();
  return { browser, context, page, saveStorage };
}

/**
 * Launch a persistent context with hardening.
 * All launches across the process are serialized through a global mutex.
 *
 * @param {object} opts
 * @param {string} opts.profileDir — absolute path to the persistent profile dir
 * @param {string} opts.executablePath — Chromium executable
 * @param {boolean} [opts.headless=true]
 * @param {object} [opts.viewport]
 * @param {string} [opts.locale]
 * @param {string} [opts.userAgent]
 * @param {string[]} [opts.extraArgs=[]]
 * @returns {Promise<{context, page}>}
 */
async function launchPersistentContext(opts) {
  if (FORCE_HEADED) opts = { ...opts, headless: false };
  const {
    profileDir,
    executablePath,
    headless = true,
    viewport,
    locale,
    userAgent,
    extraArgs = [],
  } = opts;

  if (!profileDir) throw new Error('launchPersistentContext: profileDir is required');
  fs.mkdirSync(profileDir, { recursive: true });

  const launchOptions = {
    headless,
    executablePath,
    ...(viewport ? { viewport } : {}),
    ...(locale ? { locale } : {}),
    ...(userAgent ? { userAgent } : {}),
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-crash-reporter',
      '--disable-breakpad',
      ...(headless ? ['--disable-gpu'] : []),
      ...extraArgs,
    ],
  };

  const context = await withLock(GLOBAL_LAUNCH_KEY, async () => {
    let lastErr = null;
    const delays = [0, 2500, 6000];
    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) {
        await new Promise(r => setTimeout(r, delays[attempt]));
      }
      await _waitForInterLaunchGap();
      try {
        const ctx = await chromium.launchPersistentContext(profileDir, launchOptions);
        _lastLaunchAt = Date.now();
        return ctx;
      } catch (e) {
        lastErr = e;
        _lastLaunchAt = Date.now();
        if (_isProfileLockError(e)) {
          const cleaned = cleanStaleLockFiles(profileDir);
          if (!cleaned) {
            throw new Error(`Profile ${profileDir} is locked by a live browser process`);
          }
          continue;
        }
        if (_isLaunchCrash(e)) {
          cleanStaleLockFiles(profileDir);
          // Crashpad/shader cache state can carry a crash forward across
          // launches; blow it away before the next attempt.
          if (attempt >= 1) cleanCrashpadState(profileDir);
          continue;
        }
        throw e;
      }
    }
    throw lastErr || new Error('launchPersistentContext failed after retries');
  });

  const page = context.pages()[0] || await context.newPage();
  return { context, page };
}

/**
 * Ensures Chromium is installed in userData/playwright-browsers/.
 * Shared across IG/TT/FB — no-ops if already present.
 * Returns the executable path.
 */
async function ensureChromium(userData) {
  const bPath = path.join(userData, 'playwright-browsers');
  if (!fs.existsSync(bPath)) {
    fs.mkdirSync(bPath, { recursive: true });
  }
  process.env.PLAYWRIGHT_BROWSERS_PATH = bPath;

  const execPath = chromium.executablePath();
  if (execPath && fs.existsSync(execPath)) {
    return execPath;
  }

  const { installBrowsersForNpmInstall } = require('playwright-core/lib/server');
  await installBrowsersForNpmInstall(['chromium']);

  const newExecPath = chromium.executablePath();
  if (!newExecPath || !fs.existsSync(newExecPath)) {
    throw new Error('Chromium install failed — executable not found after install');
  }
  return newExecPath;
}

module.exports = {
  ensureChromium,
  launchEphemeralContext,
  launchPersistentContext,
  cleanStaleLockFiles,
  cleanAllStaleLocks,
  cleanCrashpadState,
  saveStorageAtomic,
};
