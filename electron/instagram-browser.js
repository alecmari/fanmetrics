const fs = require('fs');
const {
  ensureChromium,
  launchEphemeralContext,
  cleanAllStaleLocks,
} = require('./browser-launch');

// Iteration 14 (deep audit, dead code): `path` and `SESSIONS_DIR` were
// pre-shared-session-helper holdovers. All path resolution now goes
// through ./sessions, so they only lived as unused-var warnings.
const { sessionDirPath, sessionStoragePath, isSharedSessionDir } = require('./sessions');

function sessionDir(username, userData) {
  // Delegates to the central helper so any malformed handle throws here too,
  // never lands on disk, and always matches the session inventory path.
  return sessionDirPath('instagram', username, userData);
}

function storagePath(username, userData) {
  return sessionStoragePath('instagram', username, userData);
}

/**
 * Launches a Playwright browser + context for the given Instagram account.
 * Session state is loaded from (and saved back to) storage.json on close.
 *
 * Returns { context, page }. Calling context.close() also closes the owning browser.
 */
async function createContext(username, userData, { headless = true } = {}) {
  const executablePath = await ensureChromium(userData);
  const storage = storagePath(username, userData);
  const { context, page } = await launchEphemeralContext({
    storagePath: storage,
    executablePath,
    headless,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
  });
  return { context, page };
}

/**
 * Opens a headed browser window and lets the user log into Instagram manually.
 * Polls until login succeeds or the window is closed.
 * Returns { success: true } or { success: false, reason: 'cancelled' | 'timeout' }.
 */
async function openLoginWindow(username, userData) {
  const executablePath = await ensureChromium(userData);
  const storage = storagePath(username, userData);
  const { context, page, saveStorage } = await launchEphemeralContext({
    storagePath: storage,
    executablePath,
    headless: false,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
  });

  try {
    await page.goto('https://www.instagram.com/accounts/login/', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      if (page.isClosed()) {
        return { success: false, reason: 'cancelled' };
      }

      const url = page.url();
      const cookies = await context.cookies('https://www.instagram.com');
      const hasSession = cookies.some(c => c.name === 'sessionid' && c.value);

      if (hasSession && !url.includes('/accounts/login') && !url.includes('/challenge')) {
        await saveStorage();
        await context.close();
        return { success: true };
      }

      await new Promise(r => setTimeout(r, 2000));
    }

    await context.close();
    return { success: false, reason: 'timeout' };
  } catch (err) {
    if (
      err.message?.includes('Target page, context or browser has been closed') ||
      err.message?.includes('context was destroyed')
    ) {
      try { await context.close(); } catch (_) {}
      return { success: false, reason: 'cancelled' };
    }
    try { await context.close(); } catch (_) {}
    throw err;
  }
}

/**
 * Checks whether the saved session for a username is still valid.
 * Returns { valid: true } or { valid: false }.
 */
async function checkSession(username, userData) {
  const storage = storagePath(username, userData);
  if (!fs.existsSync(storage)) {
    return { valid: false };
  }

  let context;
  try {
    const ctx = await createContext(username, userData, { headless: true });
    context = ctx.context;
    const page = ctx.page;

    await page.goto('https://www.instagram.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });

    const url = page.url();
    const cookies = await context.cookies('https://www.instagram.com');
    const hasSession = cookies.some(c => c.name === 'sessionid' && c.value);

    const onLoginPage = url.includes('/accounts/login') || url.includes('/challenge');
    return { valid: hasSession && !onLoginPage };
  } catch (_) {
    return { valid: false };
  } finally {
    if (context) {
      try { await context.close(); } catch (_) {}
    }
  }
}

/**
 * Deletes the saved session directory for a username.
 *
 * IG-3: under the platform-scoped model, `sessionDir()` always resolves to
 * the ONE shared `.shared` session every artist on Instagram depends on —
 * the `username` argument is accepted but ignored for storage path
 * resolution (see sessions.js). A caller acting on a single account's
 * "reconnect" advice must not silently wipe that shared login out from
 * under every other artist. Unless the caller explicitly opts in via
 * `opts.confirmShared`, a shared-dir target is refused with a typed,
 * honest response instead of deleted. Legacy non-shared per-handle dirs
 * (pre-refactor installs) are still cleared exactly as before.
 */
function clearSession(username, userData, opts) {
  const profile = sessionDir(username, userData);
  const confirmShared = !!(opts && opts.confirmShared === true);
  if (isSharedSessionDir('instagram', profile, userData) && !confirmShared) {
    return {
      success: false,
      shared: true,
      message: 'This Instagram login is shared by every artist on this platform. Clearing it would sign everyone out, not just this artist.',
    };
  }
  if (fs.existsSync(profile)) {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return { success: true };
}

module.exports = { ensureChromium, createContext, openLoginWindow, checkSession, clearSession, cleanAllStaleLocks };
