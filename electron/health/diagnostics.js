'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Health-check diagnostics — 15 probes for the "Run health check" button.
//
// runHealthCheck({ userDataPath, settings, opts }) →
//   { startedAt, finishedAt, probes: [{ id, label, status, codes, message, detailJson }] }
//
// Design principles:
//   - Every probe is individually try/caught. One crashed probe never kills the sweep.
//   - All electron singletons (app, safeStorage, BrowserWindow, etc.) are lazy-required
//     INSIDE each probe function so the module loads cleanly in headless test environments.
//   - Injectable deps for every probe family so tests can supply fakes.
//   - Return raw canonical code strings — never import electron/shared/error-codes.js
//     (that module is being written by a concurrent agent).
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');
const { CONNECTABLE_API_PLATFORMS } = require('../shared/platform-roster');

// ── Probe result builder ──────────────────────────────────────────────────────

/**
 * @typedef {{ id:string, label:string, status:'pass'|'warn'|'fail'|'skip',
 *             codes:string[], message:string, detailJson:object|null }} ProbeResult
 */

function _probe(id, label, status, codes, message, detailJson) {
  return { id, label, status, codes: codes || [], message: message || '', detailJson: detailJson || null };
}

// ── Probe 1: Instagram session validity ───────────────────────────────────────

function _loadStorageJson(storagePath) {
  try {
    const raw = fs.readFileSync(storagePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function _findCookie(cookies, nameOrPredicate) {
  if (!Array.isArray(cookies)) return null;
  if (typeof nameOrPredicate === 'function') return cookies.find(nameOrPredicate) || null;
  return cookies.find((c) => c && c.name === nameOrPredicate) || null;
}

function _cookieExpired(cookie) {
  if (!cookie) return true;
  // expires can be a Unix timestamp (seconds) or absent/session cookie
  const exp = cookie.expires;
  if (typeof exp !== 'number' || exp <= 0) return false; // session cookie — treat as valid
  return exp * 1000 < Date.now();
}

function probeInstagramSession(userDataPath, _deps) {
  const id = 'instagram_session';
  const label = 'Instagram session validity';
  try {
    const storagePath = path.join(userDataPath, 'ig-sessions', '.shared', 'storage.json');
    if (!fs.existsSync(storagePath)) {
      return _probe(id, label, 'fail', ['E_SESSION_MISSING'],
        'No saved Instagram session — click Connect in Settings > Browser Sessions.',
        { storagePath });
    }
    const data = _loadStorageJson(storagePath);
    const cookies = data && data.cookies;
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return _probe(id, label, 'fail', ['E_SESSION_MISSING'],
        'Instagram storage.json exists but contains no cookies.',
        { storagePath });
    }
    const sessionCookie = _findCookie(cookies, 'sessionid');
    if (!sessionCookie) {
      return _probe(id, label, 'fail', ['INSTAGRAM_AUTH_REQUIRED'],
        'Instagram sessionid cookie is missing — reconnect Instagram.',
        { storagePath, cookieCount: cookies.length });
    }
    if (_cookieExpired(sessionCookie)) {
      return _probe(id, label, 'fail', ['INSTAGRAM_AUTH_REQUIRED'],
        'Instagram sessionid cookie is expired — reconnect Instagram.',
        { storagePath, expiresAt: sessionCookie.expires });
    }
    return _probe(id, label, 'pass', [], 'Instagram session is present and not expired.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 2: Facebook session validity ────────────────────────────────────────

function probeFacebookSession(userDataPath, _deps) {
  const id = 'facebook_session';
  const label = 'Facebook session validity';
  try {
    const storagePath = path.join(userDataPath, 'fb-sessions', '.shared', 'storage.json');
    if (!fs.existsSync(storagePath)) {
      return _probe(id, label, 'fail', ['E_SESSION_MISSING'],
        'No saved Facebook session — click Connect in Settings > Browser Sessions.',
        { storagePath });
    }
    const data = _loadStorageJson(storagePath);
    const cookies = data && data.cookies;
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return _probe(id, label, 'fail', ['E_SESSION_MISSING'],
        'Facebook storage.json exists but contains no cookies.',
        { storagePath });
    }
    const cUserCookie = _findCookie(cookies, 'c_user');
    if (!cUserCookie) {
      return _probe(id, label, 'fail', ['FACEBOOK_AUTH_REQUIRED'],
        'Facebook c_user cookie is missing — reconnect Facebook.',
        { storagePath, cookieCount: cookies.length });
    }
    if (_cookieExpired(cUserCookie)) {
      return _probe(id, label, 'fail', ['FACEBOOK_AUTH_REQUIRED'],
        'Facebook c_user cookie is expired — reconnect Facebook.',
        { storagePath, expiresAt: cUserCookie.expires });
    }
    return _probe(id, label, 'pass', [], 'Facebook session is present and not expired.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 3: TikTok persistent profile directory ──────────────────────────────
//
// TikTok scrapes public profiles (follower counts, recent posts, view/like/
// comment metrics) WITHOUT requiring a logged-in session. The session directory
// (tt-sessions/.shared) is only needed when collecting comment threads from
// signing-gated endpoints. Its absence is NOT a failure — it simply means the
// scraper runs in public mode, which is the default and works fine for
// followers, posts, and engagement metrics.
//
// Tier policy (mirrors Spotify/SoundCloud "setup nudge" pattern):
//   • Session dir absent → warn  (informational; public mode is the normal path)
//   • Session dir present, locked by live PID → fail  (real blockage)
//   • Session dir present, not locked → pass

function _pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

function probeTikTokSession(userDataPath, _deps) {
  const id = 'tiktok_session';
  const label = 'TikTok session';
  try {
    const profileDir = path.join(userDataPath, 'tt-sessions', '.shared');
    if (!fs.existsSync(profileDir)) {
      // No session directory = public mode. Followers, posts, and engagement
      // metrics collect normally. A logged-in session is only needed for
      // comment threads (which require signing — without it the API throttles
      // or blocks that specific endpoint). This is informational, not a failure.
      return _probe(id, label, 'warn', ['TIKTOK_PUBLIC_MODE'],
        'TikTok is running in public mode (no login). Followers and posts collect normally. A logged-in session is only needed for comment threads.',
        { profileDir });
    }
    const lockFile = path.join(profileDir, 'SingletonLock');
    if (fs.existsSync(lockFile)) {
      // The SingletonLock may be a stale file from a previous crash, or it may
      // be held by a live PID. On Linux the symlink target is "hostname-PID".
      let pidHeld = false;
      try {
        const target = fs.readlinkSync(lockFile);
        const match = target.match(/-(\d+)$/);
        if (match) {
          const pid = parseInt(match[1], 10);
          pidHeld = _pidAlive(pid);
        }
      } catch (_) {
        // readlink fails on non-symlink (Windows-style). Treat as held — caller can retry.
        pidHeld = true;
      }
      if (pidHeld) {
        return _probe(id, label, 'fail', ['E_BROWSER_PROFILE_LOCKED'],
          'TikTok browser profile is locked by a live process — wait for in-progress scrape to finish.',
          { lockFile });
      }
    }
    return _probe(id, label, 'pass', [], 'TikTok session directory exists and is not locked.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 4: Spotify connector credential check ───────────────────────────────
//
// TIER POLICY: an optional connector that is simply NOT CONFIGURED reports
// 'warn' (setup nudge), never 'fail' — 'fail' is reserved for broken states
// (corrupt secret store, probe crash, expired sessions).

function probeSpotifyConnector(settings, secretStore) {
  const id = 'spotify_connector';
  const label = 'Spotify connector credentials';
  try {
    // Spotify uses client_credentials from the secret store (soundcloud-parallel layout).
    // The ipc-handlers _spotifyStatus checks: secretStore.getNamespace('spotify').client
    // has clientId AND clientSecret.
    let configured = false;
    if (secretStore) {
      try {
        const ns = secretStore.getNamespace('spotify');
        const client = (ns && ns.client) || {};
        configured = Boolean(client.clientId && client.clientSecret);
      } catch (_) { /* store unavailable */ }
    }
    if (!configured) {
      return _probe(id, label, 'warn', ['SPOTIFY_NOT_CONFIGURED'],
        'Spotify client credentials are not configured — add Client ID and Secret in Settings.', null);
    }
    return _probe(id, label, 'pass', [], 'Spotify client credentials are configured.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 5: SoundCloud connector credential check ────────────────────────────

function probeSoundCloudConnector(settings, secretStore) {
  const id = 'soundcloud_connector';
  const label = 'SoundCloud connector credentials';
  try {
    let configured = false;
    let corrupt = false;
    if (secretStore) {
      try {
        const ns = secretStore.getNamespace('soundcloud');
        const client = (ns && ns.client) || {};
        configured = Boolean(client.clientId && client.clientSecret);
      } catch (e) {
        if (e && e.code === 'E_SECRETS_CORRUPT') {
          corrupt = true;
        }
      }
    }
    if (corrupt) {
      return _probe(id, label, 'fail', ['E_SECRETS_CORRUPT'],
        'SoundCloud credentials file is corrupt or from another machine — delete secrets.enc and reconnect.', null);
    }
    if (!configured) {
      return _probe(id, label, 'warn', ['SOUNDCLOUD_NOT_CONFIGURED'],
        'SoundCloud client credentials are not configured — add Client ID and Secret in Settings.', null);
    }
    return _probe(id, label, 'pass', [], 'SoundCloud client credentials are configured.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 6: Twitch credential check ─────────────────────────────────────────

function probeTwitchConnector(settings) {
  const id = 'twitch_connector';
  const label = 'Twitch connector credentials';
  try {
    const secret = settings && settings.twitchClientSecret;
    if (!secret || typeof secret !== 'string' || !secret.trim()) {
      return _probe(id, label, 'warn', ['TWITCH_NOT_CONFIGURED'],
        'Twitch client secret is not set — add it in Settings.', null);
    }
    return _probe(id, label, 'pass', [], 'Twitch client secret is configured.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 7: YouTube API key ──────────────────────────────────────────────────

function probeYouTubeApiKey(settings) {
  const id = 'youtube_api_key';
  const label = 'YouTube API key';
  try {
    const key = settings && settings.youtubeApiKey;
    if (!key || typeof key !== 'string' || !key.trim()) {
      return _probe(id, label, 'fail', ['E_YOUTUBE_API_KEY_MISSING'],
        'YouTube Data API key is not configured — add it in Settings.', null);
    }
    return _probe(id, label, 'pass', [], 'YouTube Data API key is configured.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 8: Capture window reachability (Chromium executable) ────────────────
//
// We do NOT launch anything. Strategy:
//   1. Try to require.resolve('playwright-core') to confirm the dependency exists.
//   2. If PLAYWRIGHT_BROWSERS_PATH is set (or the standard userData path exists),
//      call chromium.executablePath() from playwright-core and stat() that path.
//   3. If the path cannot be resolved without launching (some playwright-core
//      versions need a live browser install), downgrade to a 'warn' with an
//      honest message rather than launching.

function probeCaptureReachability(userDataPath, _deps) {
  const id = 'capture_reachability';
  const label = 'Capture window reachability (Chromium)';
  try {
    // Confirm playwright-core is present.
    let playwrightCorePath;
    try {
      playwrightCorePath = require.resolve('playwright-core');
    } catch (_) {
      return _probe(id, label, 'fail', ['E_CHROMIUM_INSTALL_FAILED'],
        'playwright-core is not installed — Chromium-based collection is unavailable.', null);
    }

    // Attempt to locate the executablePath. Set the PLAYWRIGHT_BROWSERS_PATH env
    // var to where we install Chromium (matching browser-launch.js: ensureChromium).
    const bPath = path.join(userDataPath, 'playwright-browsers');
    const prevEnv = process.env.PLAYWRIGHT_BROWSERS_PATH;
    if (fs.existsSync(bPath)) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = bPath;
    }

    let execPath = null;
    let pathError = null;
    try {
      const { chromium } = require('playwright-core');
      execPath = chromium.executablePath();
    } catch (e) {
      pathError = e.message;
    } finally {
      // Restore env — do not pollute the process for other code.
      if (prevEnv === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      else process.env.PLAYWRIGHT_BROWSERS_PATH = prevEnv;
    }

    if (pathError) {
      return _probe(id, label, 'warn', ['E_CHROMIUM_INSTALL_FAILED'],
        `playwright-core is present but executablePath() threw: ${pathError}. Chromium may not be installed.`,
        { playwrightCorePath, pathError });
    }

    if (!execPath) {
      return _probe(id, label, 'warn', ['E_CHROMIUM_INSTALL_FAILED'],
        'playwright-core is present but chromium.executablePath() returned empty. Run a scrape to trigger Chromium install.',
        { playwrightCorePath });
    }

    // stat() the path — no launch needed.
    try {
      fs.statSync(execPath);
    } catch (_) {
      return _probe(id, label, 'fail', ['E_CHROMIUM_INSTALL_FAILED'],
        `Chromium executable not found at ${execPath}. Run a scrape to trigger install.`,
        { execPath });
    }

    return _probe(id, label, 'pass', [], `Chromium executable found at ${execPath}.`, { execPath });
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 9: Database writable ────────────────────────────────────────────────

function probeDbWritable(dbDeps) {
  const id = 'db_writable';
  const label = 'Database writable';
  try {
    // Accept injected db for tests; otherwise fall back to the live getDbSafe.
    let db;
    if (dbDeps && typeof dbDeps.getDb === 'function') {
      db = dbDeps.getDb();
    } else {
      try {
        const { getDbSafe } = require('../v2/db/helpers/db-safe');
        db = getDbSafe();
      } catch (_) { db = null; }
    }

    if (!db) {
      return _probe(id, label, 'fail', ['E_SQLITE_OPEN_FAILED'],
        'App database could not be opened — check disk space and permissions.', null);
    }

    // Use integrity_check (quick variant for speed — same semantics but stops
    // at first error rather than enumerating all pages).
    let result;
    try {
      result = db.prepare('PRAGMA quick_check').get();
    } catch (e) {
      return _probe(id, label, 'fail', ['E_SQLITE_OPEN_FAILED'],
        `Database integrity check failed: ${e.message}`, { error: e.message });
    }

    const integrity = result && (result.quick_check || result.integrity_check);
    if (integrity !== 'ok') {
      return _probe(id, label, 'fail', ['E_SQLITE_OPEN_FAILED'],
        `Database integrity check returned: ${integrity}`,
        { integrityResult: integrity });
    }

    return _probe(id, label, 'pass', [], 'Database is open and integrity check passed.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 10: Migrations current ──────────────────────────────────────────────
//
// Compare applied migration filenames in schema_migrations against the .sql
// files in electron/v2/db/schema/. Any .sql file not recorded in
// schema_migrations means migrations are behind (fail).

function probeMigrationsCurrent(dbDeps) {
  const id = 'migrations_current';
  const label = 'Database migrations current';
  try {
    // Accept injected db + schemaDir for tests.
    let db;
    let schemaDir;
    if (dbDeps && typeof dbDeps.getDb === 'function') {
      db = dbDeps.getDb();
    } else {
      try {
        const { getDbSafe } = require('../v2/db/helpers/db-safe');
        db = getDbSafe();
      } catch (_) { db = null; }
    }

    if (dbDeps && dbDeps.schemaDir) {
      schemaDir = dbDeps.schemaDir;
    } else {
      schemaDir = path.join(__dirname, '..', 'v2', 'db', 'schema');
    }

    if (!db) {
      return _probe(id, label, 'fail', ['E_SQLITE_MIGRATION_FAILED'],
        'Cannot check migrations — database is not open.', null);
    }

    // List .sql files on disk.
    let sqlFiles;
    try {
      sqlFiles = fs.readdirSync(schemaDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
    } catch (e) {
      return _probe(id, label, 'fail', ['E_SQLITE_MIGRATION_FAILED'],
        `Cannot read schema directory: ${e.message}`, { schemaDir });
    }

    // List applied migrations from DB.
    let appliedNames;
    try {
      const rows = db.prepare('SELECT name FROM schema_migrations ORDER BY id').all();
      appliedNames = new Set(rows.map((r) => r.name));
    } catch (e) {
      return _probe(id, label, 'fail', ['E_SQLITE_MIGRATION_FAILED'],
        `Cannot read schema_migrations table: ${e.message}`, { error: e.message });
    }

    const missing = sqlFiles.filter((f) => !appliedNames.has(f));
    if (missing.length > 0) {
      return _probe(id, label, 'fail', ['E_SQLITE_MIGRATION_FAILED'],
        `${missing.length} migration(s) not yet applied: ${missing.join(', ')}`,
        { missing, totalOnDisk: sqlFiles.length, totalApplied: appliedNames.size });
    }

    return _probe(id, label, 'pass', [],
      `All ${sqlFiles.length} migration(s) applied.`,
      { totalOnDisk: sqlFiles.length });
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 11: Disk space ──────────────────────────────────────────────────────

const DISK_WARN_BYTES = 500 * 1024 * 1024; // 500 MB

async function probeDiskSpace(userDataPath, _deps) {
  const id = 'disk_space';
  const label = 'Disk space';
  try {
    if (typeof fs.statfs !== 'function') {
      return _probe(id, label, 'skip', [],
        'Disk space check requires Node >=18.15 with fs.statfs — skipped on this runtime.', null);
    }
    const stats = await new Promise((resolve, reject) => {
      fs.statfs(userDataPath, (err, st) => (err ? reject(err) : resolve(st)));
    });
    const freeBytes = stats.bfree * stats.bsize;
    const freeMB = Math.round(freeBytes / (1024 * 1024));
    if (freeBytes < DISK_WARN_BYTES) {
      return _probe(id, label, 'warn', ['ENOSPC_WRITE'],
        `Only ${freeMB} MB free on the app data volume — consider freeing disk space (warn threshold: 500 MB).`,
        { freeBytes, freeMB, warnThresholdBytes: DISK_WARN_BYTES });
    }
    return _probe(id, label, 'pass', [],
      `${freeMB} MB free on the app data volume.`,
      { freeBytes, freeMB });
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 12: Google Sheets auth ──────────────────────────────────────────────

async function probeGoogleSheets(settings, sheetsDeps) {
  const id = 'google_sheets';
  const label = 'Google Sheets auth';
  try {
    const serviceAccountJsonPath = settings && settings.sheetsServiceAccountPath;
    const spreadsheetId = settings && settings.sheetsSpreadsheetId;

    if (!serviceAccountJsonPath || !spreadsheetId) {
      return _probe(id, label, 'skip', [],
        'Google Sheets is not configured — skipped (not a failure).', null);
    }

    let testConnection;
    if (sheetsDeps && typeof sheetsDeps.testConnection === 'function') {
      testConnection = sheetsDeps.testConnection;
    } else {
      try {
        const writer = require('../sheets-writer');
        testConnection = writer.testConnection;
      } catch (_) {
        return _probe(id, label, 'skip', [],
          'sheets-writer module unavailable — skipped.', null);
      }
    }

    let result;
    try {
      result = await testConnection({ serviceAccountJsonPath, spreadsheetId });
    } catch (e) {
      // Classify by message heuristic (the writer throws typed messages).
      const msg = (e && e.message) || String(e);
      let codes = ['E_SHEETS_AUTH_FAILURE'];
      if (/not found|404|forbidden|403|does not exist/i.test(msg)) codes = ['E_SHEETS_NOT_FOUND'];
      else if (/quota|429|503/i.test(msg)) codes = ['E_SHEETS_QUOTA'];
      else if (/network|ENOTFOUND|ETIMEDOUT|socket/i.test(msg)) codes = ['E_SHEETS_NETWORK'];
      return _probe(id, label, 'fail', codes,
        `Google Sheets connection failed: ${msg}`, { error: msg });
    }

    if (result && result.ok) {
      return _probe(id, label, 'pass', [],
        `Google Sheets connection OK — spreadsheet "${result.title || spreadsheetId}".`,
        { spreadsheetId, title: result.title || null });
    }
    return _probe(id, label, 'fail', ['E_SHEETS_AUTH_FAILURE'],
      'Google Sheets testConnection returned a non-ok response.', { result });
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 14: Secret-store encryption availability ────────────────────────────

function probeSecretStore(safeStorageDeps) {
  const id = 'secret_store';
  const label = 'Secret-store encryption';
  try {
    let safeStorage;
    if (safeStorageDeps && safeStorageDeps.safeStorage) {
      safeStorage = safeStorageDeps.safeStorage;
    } else {
      try {
        const electron = require('electron');
        safeStorage = electron.safeStorage;
      } catch (_) {
        return _probe(id, label, 'fail', ['E_SECRETS_UNAVAILABLE'],
          'Electron is not available in this environment.', null);
      }
    }

    if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function'
        || !safeStorage.isEncryptionAvailable()) {
      return _probe(id, label, 'fail', ['E_SECRETS_UNAVAILABLE'],
        'OS encryption (safeStorage) is not available — credentials cannot be saved. Reconnect once the OS secure store is reachable.', null);
    }

    if (typeof safeStorage.getSelectedStorageBackend === 'function'
        && safeStorage.getSelectedStorageBackend() === 'basic_text') {
      return _probe(id, label, 'warn', ['E_SECRETS_WEAK_BACKEND'],
        'Linux keyring backend is "basic_text" (reversible obfuscation) — install gnome-keyring or kwallet for real encryption.', null);
    }

    return _probe(id, label, 'pass', [], 'OS encryption is available and using a strong backend.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ── Probe 15: Connector token freshness ───────────────────────────────────────
//
// For each OAuth-connected platform (TikTok, Meta/IG, Meta/FB, SoundCloud,
// Spotify), check whether the cached token is within 10 minutes of expiry or
// already expired.
//
// Platforms with null expiresAt (System User tokens, Bluesky) → skip that entry.
// YouTube is excluded per the taxonomy note (emits yt_reauth_required internally).

const TOKEN_WARN_MS = 10 * 60 * 1000; // 10 minutes

const PLATFORM_AUTH_CODES = {
  tiktok: 'TIKTOK_AUTH_REQUIRED',
  instagram: 'INSTAGRAM_AUTH_REQUIRED',
  facebook: 'FACEBOOK_AUTH_REQUIRED',
  soundcloud: 'SOUNDCLOUD_AUTH_REQUIRED',
};

function probeConnectorTokenFreshness(secretStore, settings) {
  const id = 'connector_token_freshness';
  const label = 'Connector token freshness';
  try {
    if (!secretStore) {
      return _probe(id, label, 'skip', [],
        'No secret store available — token freshness check skipped.', null);
    }

    const { listAllStatuses } = require('../connections/ipc-handlers');
    let statuses;
    try {
      statuses = listAllStatuses(secretStore);
    } catch (e) {
      return _probe(id, label, 'fail', ['E_PROBE_CRASHED'],
        `Could not read connection statuses: ${e.message}`, null);
    }

    const now = Date.now();
    const expired = [];
    const nearExpiry = [];

    for (const dto of statuses) {
      if (!dto.connected) continue;
      // YouTube excluded per taxonomy; bluesky is keyless (always ok).
      if (dto.platform === 'youtube' || dto.platform === 'bluesky') continue;
      if (dto.expiresAt === null || dto.expiresAt === undefined) continue;

      const msRemaining = dto.expiresAt - now;
      const code = PLATFORM_AUTH_CODES[dto.platform] || 'E_REFRESH_JOB_REVOKED';

      if (msRemaining <= 0) {
        expired.push({ platform: dto.platform, accountId: dto.accountId, msRemaining, code });
      } else if (msRemaining < TOKEN_WARN_MS) {
        nearExpiry.push({ platform: dto.platform, accountId: dto.accountId, msRemaining, code });
      }
    }

    if (expired.length > 0) {
      const codes = [...new Set(expired.map((e) => e.code))];
      const names = expired.map((e) => `${e.platform}/${e.accountId}`).join(', ');
      return _probe(id, label, 'fail', codes,
        `Token(s) expired for: ${names}. Reconnect the affected platform(s).`,
        { expired, nearExpiry });
    }
    if (nearExpiry.length > 0) {
      const codes = [...new Set(nearExpiry.map((e) => e.code))];
      const names = nearExpiry.map((e) => `${e.platform}/${e.accountId}`).join(', ');
      return _probe(id, label, 'warn', codes,
        `Token(s) expiring within 10 minutes for: ${names}.`,
        { nearExpiry });
    }

    return _probe(id, label, 'pass', [], 'All connected platform tokens are fresh.', null);
  } catch (err) {
    return _probe(id, label, 'fail', ['E_PROBE_CRASHED'], err.message, null);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// runHealthCheck — orchestrator
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Run all health probes.
 *
 * @param {object} options
 * @param {string} options.userDataPath  — absolute path to the Electron userData directory
 * @param {object} [options.settings]   — loaded settings object (plain JS object)
 * @param {object} [options.opts]       — injectable deps for tests:
 *   {
 *     secretStore,         // secret-store instance (probe 4,5,14,15)
 *     dbDeps,              // { getDb(), schemaDir? } for probes 9+10
 *     sheetsDeps,          // { testConnection } for probe 12
 *     safeStorageDeps,     // { safeStorage } for probe 14
 *   }
 * @returns {Promise<{ startedAt:string, finishedAt:string, probes:ProbeResult[] }>}
 */
async function runHealthCheck({ userDataPath, settings = {}, opts = {} }) {
  const startedAt = new Date().toISOString();

  const {
    secretStore,
    dbDeps,
    sheetsDeps,
    safeStorageDeps,
  } = opts;

  // Each probe is wrapped in an outer catch so a thrown probe can never kill the
  // sweep. The individual probe functions already catch internally; this is the
  // belt-and-suspenders fallback.
  async function safe(fn) {
    try {
      return await fn();
    } catch (err) {
      return _probe('unknown', 'Unknown probe', 'fail', ['E_PROBE_CRASHED'], err.message, null);
    }
  }

  const probes = await Promise.all([
    safe(() => probeInstagramSession(userDataPath)),
    safe(() => probeFacebookSession(userDataPath)),
    safe(() => probeTikTokSession(userDataPath)),
    safe(() => probeSpotifyConnector(settings, secretStore)),
    safe(() => probeSoundCloudConnector(settings, secretStore)),
    safe(() => probeTwitchConnector(settings)),
    safe(() => probeYouTubeApiKey(settings)),
    safe(() => probeCaptureReachability(userDataPath)),
    safe(() => probeDbWritable(dbDeps)),
    safe(() => probeMigrationsCurrent(dbDeps)),
    safe(() => probeDiskSpace(userDataPath)),
    safe(() => probeGoogleSheets(settings, sheetsDeps)),
    safe(() => probeSecretStore(safeStorageDeps)),
    safe(() => probeConnectorTokenFreshness(secretStore, settings)),
  ]);

  const finishedAt = new Date().toISOString();
  return { startedAt, finishedAt, probes };
}

// ── Cheap live probe helpers for the v2:health:load handler ──────────────────
//
// The IPC handler for v2:health:load needs to run ONLY the session-cookie probes
// (file reads, no network) and the connector-status check so it can build the
// `sessions` and `connections` fragments of HealthVM cheaply. These two helpers
// avoid running the full 15-probe suite just to populate the scard row data.

/**
 * Run the three session-cookie probes (Instagram/Facebook/TikTok) and return
 * the shape expected by buildHealthVM: { checkedAt, platforms: [{platform, ok, code}] }.
 *
 * @param {string} userDataPath  — absolute path to Electron userData dir
 * @returns {{ checkedAt: string, platforms: Array<{platform:string, ok:boolean, code:string|null}> }}
 */
function runSessionProbes(userDataPath) {
  const checkedAt = new Date().toISOString();
  const probeResults = [
    probeInstagramSession(userDataPath),
    probeFacebookSession(userDataPath),
    probeTikTokSession(userDataPath),
  ];
  const platforms = probeResults.map((p) => {
    // TikTok public mode (TIKTOK_PUBLIC_MODE) is a warn, not a failure:
    // the scraper collects followers and posts without a login. Treat it as
    // ok=true so the Sessions scard does not say "TikTok needs a re-login".
    const isTikTokPublicMode = p.codes && p.codes.includes('TIKTOK_PUBLIC_MODE');
    return {
      platform: p.id.replace('_session', ''),
      ok: p.status === 'pass' || isTikTokPublicMode,
      code: (p.codes && p.codes[0]) || null,
    };
  });
  return { checkedAt, platforms };
}

/**
 * Run the connector-token-freshness probe and shape it for buildHealthVM:
 * { total, ok, worst: { platform, code, plain } | null }.
 *
 * `plain` is the catalog-resolved plain-language cause — the Health screen's
 * Connections scard shows THAT, never the raw code (codes belong in tech
 * blocks only, per HEALTH-SCREEN-DESIGN.md).
 *
 * @param {object} secretStore  — secret-store instance
 * @param {object} settings     — settings object
 * @returns {{ total:number, ok:number, worst:{ platform:string, code:string|null, plain:string|null }|null }}
 */
function runConnectionProbes(secretStore, settings) {
  const { listAllStatuses } = require('../connections/ipc-handlers');
  let statuses = [];
  try {
    statuses = listAllStatuses(secretStore);
  } catch (_) { /* store unavailable */ }

  // Use the canonical roster count as the denominator so Health scard and
  // Connections screen agree on "N of M configured" (platform-roster.js).
  const total = CONNECTABLE_API_PLATFORMS.length;
  let okCount = 0;
  let worst = null;

  for (const dto of statuses) {
    if (dto.connected) {
      okCount++;
    } else if (!worst) {
      // First disconnected entry becomes the "worst" for the scard sub-line.
      const code = dto.lastError || null;
      worst = { platform: dto.platform, code, plain: _connectorPlain(code, dto.platform) };
    }
  }

  return { total, ok: okCount, worst };
}

// Connector ConnectionStatus.lastError codes are INTERNAL (lowercase, per
// electron/connections/) and deliberately not part of the canonical catalog —
// the scard sub-line still needs plain language, so map the stable set here.
// Unknown/absent code → null (the view falls back to '<Name> not connected').
const _CONNECTOR_PLAIN = {
  meta_token_invalid: 'Meta token expired or revoked — reconnect Facebook/Instagram',
  yt_reauth_required: 'YouTube needs to be reconnected',
  yt_not_configured: 'YouTube connection is not set up yet',
  tt_not_configured: 'TikTok connection is not set up yet',
  sc_not_configured: 'SoundCloud connection is not set up yet',
  spotify_not_configured: 'Spotify connection is not set up yet',
  meta_not_configured: 'Facebook/Instagram connection is not set up yet',
  twitch_not_configured: 'Twitch connection is not set up yet',
};

function _connectorPlain(code, _platform) {
  if (!code) return null;
  return _CONNECTOR_PLAIN[String(code)] || null;
}

module.exports = {
  runHealthCheck,
  runSessionProbes,
  runConnectionProbes,
  // Export individual probes for fine-grained testing.
  probeInstagramSession,
  probeFacebookSession,
  probeTikTokSession,
  probeSpotifyConnector,
  probeSoundCloudConnector,
  probeTwitchConnector,
  probeYouTubeApiKey,
  probeCaptureReachability,
  probeDbWritable,
  probeMigrationsCurrent,
  probeDiskSpace,
  probeGoogleSheets,
  probeSecretStore,
  probeConnectorTokenFreshness,
};
