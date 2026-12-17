const fs = require('fs');
const {
  ensureChromium,
  launchEphemeralContext,
  cleanAllStaleLocks,
} = require('./browser-launch');

// Iteration 14 (deep audit, dead code): `path` import + `SESSIONS_DIR`
// const were pre-shared-session-helper holdovers, only kept as
// unused-var warnings. `FB_AUTH_COOKIE` is still in use below.
const FB_AUTH_COOKIE = 'c_user';

// Facebook Lite Web requires an iPhone UA — desktop/Android UAs trigger the
// "unsupported browser" interstitial with no usable content. This UA causes
// FB to render its mcomponent/aria-label based interface that the scraper reads.
const FB_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const { sessionDirPath, sessionStoragePath, isSharedSessionDir } = require('./sessions');

function sessionDir(pageId, userData) {
  return sessionDirPath('facebook', pageId, userData);
}

function storagePath(pageId, userData) {
  return sessionStoragePath('facebook', pageId, userData);
}

/**
 * Launches a Playwright browser + context for the given Facebook page/account.
 * Session stored as JSON at userData/fb-sessions/<pageId>/storage.json.
 * Returns { context, page }. Calling context.close() also closes the owning browser.
 */
async function createContext(pageId, userData, { headless = true } = {}) {
  const executablePath = await ensureChromium(userData);
  const storage = storagePath(pageId, userData);
  const { context, page } = await launchEphemeralContext({
    storagePath: storage,
    executablePath,
    headless,
    viewport: { width: 390, height: 844 },
    locale: 'en-US',
    userAgent: FB_USER_AGENT,
  });
  return { context, page };
}

async function openLoginWindow(pageId, userData) {
  const executablePath = await ensureChromium(userData);
  const storage = storagePath(pageId, userData);
  const { context, page, saveStorage } = await launchEphemeralContext({
    storagePath: storage,
    executablePath,
    headless: false,
    viewport: { width: 390, height: 844 },
    locale: 'en-US',
    userAgent: FB_USER_AGENT,
  });

  try {
    await page.goto('https://www.facebook.com/login/', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      if (page.isClosed()) {
        return { success: false, reason: 'cancelled' };
      }

      const url = page.url();
      const cookies = await context.cookies('https://www.facebook.com');
      const hasSession = cookies.some(c => c.name === FB_AUTH_COOKIE && c.value);

      if (hasSession && !url.includes('/login') && !url.includes('/checkpoint')) {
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

async function checkSession(pageId, userData) {
  const storage = storagePath(pageId, userData);
  if (!fs.existsSync(storage)) {
    return { valid: false };
  }

  let context;
  try {
    const ctx = await createContext(pageId, userData, { headless: true });
    context = ctx.context;
    const page = ctx.page;

    await page.goto('https://www.facebook.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });

    const url = page.url();
    const cookies = await context.cookies('https://www.facebook.com');
    const hasSession = cookies.some(c => c.name === FB_AUTH_COOKIE && c.value);
    const onLoginPage = url.includes('/login') || url.includes('/checkpoint');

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
// resolves to the ONE shared `.shared` session every Facebook page shares.
// A single-account "reconnect" must not silently clear it for everyone
// unless the caller explicitly opts in via `opts.confirmShared`. Legacy
// non-shared per-handle dirs are still cleared exactly as before.
function clearSession(pageId, userData, opts) {
  const profile = sessionDir(pageId, userData);
  const confirmShared = !!(opts && opts.confirmShared === true);
  if (isSharedSessionDir('facebook', profile, userData) && !confirmShared) {
    return {
      success: false,
      shared: true,
      message: 'This Facebook login is shared by every page on this platform. Clearing it would sign everyone out, not just this page.',
    };
  }
  if (fs.existsSync(profile)) {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return { success: true };
}

module.exports = { ensureChromium, createContext, openLoginWindow, checkSession, clearSession, cleanAllStaleLocks };
