const fs = require('fs');
const {
  ensureChromium,
  launchEphemeralContext,
  cleanAllStaleLocks,
} = require('./browser-launch');

// Iteration 14 (deep audit, dead code): `path` import + `SESSIONS_DIR`
// const were pre-shared-session-helper holdovers; only kept as
// unused-var warnings.
const TT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const { sessionDirPath, sessionStoragePath, isSharedSessionDir } = require('./sessions');

function sessionDir(username, userData) {
  return sessionDirPath('tiktok', username, userData);
}

function storagePath(username, userData) {
  return sessionStoragePath('tiktok', username, userData);
}

/**
 * Launches a Playwright browser + context for the given TikTok account.
 * TikTok does NOT require a logged-in session for public profiles — the ephemeral
 * context is used for cookie/fingerprint consistency and anti-detection.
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
    userAgent: TT_USER_AGENT,
  });
  return { context, page };
}

async function openLoginWindow(username, userData) {
  const executablePath = await ensureChromium(userData);
  const storage = storagePath(username, userData);
  const { context, page, saveStorage } = await launchEphemeralContext({
    storagePath: storage,
    executablePath,
    headless: false,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    userAgent: TT_USER_AGENT,
  });

  try {
    await page.goto('https://www.tiktok.com/login', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      if (page.isClosed()) {
        return { success: false, reason: 'cancelled' };
      }

      const url = page.url();
      const cookies = await context.cookies('https://www.tiktok.com');
      const hasSession = cookies.some(
        c => (c.name === 'sessionid' || c.name === 'sid_tt') && c.value
      );

      if (hasSession && !url.includes('/login')) {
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

    await page.goto('https://www.tiktok.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });

    const url = page.url();
    const cookies = await context.cookies('https://www.tiktok.com');
    const hasSession = cookies.some(
      c => (c.name === 'sessionid' || c.name === 'sid_tt') && c.value
    );

    const onLoginPage = url.includes('/login');
    return { valid: hasSession && !onLoginPage };
  } catch (_) {
    return { valid: false };
  } finally {
    if (context) {
      try { await context.close(); } catch (_) {}
    }
  }
}

// IG-3 parity: under the platform-scoped model `sessionDir()` always
// resolves to the ONE shared `.shared` session every TikTok account shares.
// A single-account "reconnect" must not silently clear it for everyone
// unless the caller explicitly opts in via `opts.confirmShared`. Legacy
// non-shared per-handle dirs are still cleared exactly as before.
function clearSession(username, userData, opts) {
  const profile = sessionDir(username, userData);
  const confirmShared = !!(opts && opts.confirmShared === true);
  if (isSharedSessionDir('tiktok', profile, userData) && !confirmShared) {
    return {
      success: false,
      shared: true,
      message: 'This TikTok login is shared by every account on this platform. Clearing it would sign everyone out, not just this account.',
    };
  }
  if (fs.existsSync(profile)) {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return { success: true };
}

module.exports = { ensureChromium, createContext, openLoginWindow, checkSession, clearSession, cleanAllStaleLocks };
