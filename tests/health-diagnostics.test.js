'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── Test harness ──────────────────────────────────────────────────────────────
// Mirrors the pattern in tests/v2-scrape-runs.test.js:
//   mkdtemp scratch dir + electron mock in require.cache + real DB bootstrap.

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'health-diag-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'keychain',
    },
  },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `health-test-${_counter}.sqlite`));
}

function makeDbDeps(db) {
  return {
    getDb: () => db,
    schemaDir: SCHEMA_DIR,
  };
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const {
  runHealthCheck,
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
  runSessionProbes,
} = require('../electron/health/diagnostics');

// ── Helpers ───────────────────────────────────────────────────────────────────

function writeStorage(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'storage.json'), JSON.stringify(data), 'utf8');
}

function futureExpiry() {
  return Math.floor(Date.now() / 1000) + 7 * 24 * 3600; // 7 days from now
}

function pastExpiry() {
  return Math.floor(Date.now() / 1000) - 3600; // 1 hour ago
}

// ── Probe 1: Instagram session ────────────────────────────────────────────────

test('probe 1 – Instagram: missing storage file → fail E_SESSION_MISSING', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'ig-miss-'));
  const result = probeInstagramSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SESSION_MISSING'));
});

test('probe 1 – Instagram: empty cookies → fail E_SESSION_MISSING', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'ig-empty-'));
  writeStorage(path.join(dir, 'ig-sessions', '.shared'), { cookies: [] });
  const result = probeInstagramSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SESSION_MISSING'));
});

test('probe 1 – Instagram: missing sessionid cookie → fail INSTAGRAM_AUTH_REQUIRED', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'ig-nosessid-'));
  writeStorage(path.join(dir, 'ig-sessions', '.shared'), {
    cookies: [{ name: 'csrftoken', value: 'abc' }],
  });
  const result = probeInstagramSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('INSTAGRAM_AUTH_REQUIRED'));
});

test('probe 1 – Instagram: expired sessionid → fail INSTAGRAM_AUTH_REQUIRED', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'ig-expired-'));
  writeStorage(path.join(dir, 'ig-sessions', '.shared'), {
    cookies: [{ name: 'sessionid', value: 'x', expires: pastExpiry() }],
  });
  const result = probeInstagramSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('INSTAGRAM_AUTH_REQUIRED'));
});

test('probe 1 – Instagram: valid sessionid → pass', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'ig-ok-'));
  writeStorage(path.join(dir, 'ig-sessions', '.shared'), {
    cookies: [{ name: 'sessionid', value: 'valid', expires: futureExpiry() }],
  });
  const result = probeInstagramSession(dir);
  assert.equal(result.status, 'pass');
  assert.equal(result.codes.length, 0);
});

test('probe 1 – Instagram: session cookie (no expires) → pass (session cookie)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'ig-sessonly-'));
  writeStorage(path.join(dir, 'ig-sessions', '.shared'), {
    cookies: [{ name: 'sessionid', value: 'valid' }],
  });
  const result = probeInstagramSession(dir);
  assert.equal(result.status, 'pass');
});

// ── Probe 2: Facebook session ─────────────────────────────────────────────────

test('probe 2 – Facebook: missing file → fail E_SESSION_MISSING', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'fb-miss-'));
  const result = probeFacebookSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SESSION_MISSING'));
});

test('probe 2 – Facebook: missing c_user → fail FACEBOOK_AUTH_REQUIRED', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'fb-nocuser-'));
  writeStorage(path.join(dir, 'fb-sessions', '.shared'), {
    cookies: [{ name: 'xs', value: 'abc' }],
  });
  const result = probeFacebookSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('FACEBOOK_AUTH_REQUIRED'));
});

test('probe 2 – Facebook: valid c_user → pass', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'fb-ok-'));
  writeStorage(path.join(dir, 'fb-sessions', '.shared'), {
    cookies: [{ name: 'c_user', value: '123456', expires: futureExpiry() }],
  });
  const result = probeFacebookSession(dir);
  assert.equal(result.status, 'pass');
});

test('probe 2 – Facebook: expired c_user → fail FACEBOOK_AUTH_REQUIRED', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'fb-exp-'));
  writeStorage(path.join(dir, 'fb-sessions', '.shared'), {
    cookies: [{ name: 'c_user', value: '123', expires: pastExpiry() }],
  });
  const result = probeFacebookSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('FACEBOOK_AUTH_REQUIRED'));
});

// ── Probe 3: TikTok profile dir ────────────────────────────────────────────────
// TikTok scrapes public profiles without a login. A missing session directory
// means the scraper runs in public mode — this is normal and NOT a failure.
// Tier policy: absent dir → warn (informational); locked dir → fail.

test('probe 3 – TikTok: missing profile dir → warn TIKTOK_PUBLIC_MODE (not a failure)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'tt-miss-'));
  const result = probeTikTokSession(dir);
  assert.equal(result.status, 'warn');
  assert.ok(result.codes.includes('TIKTOK_PUBLIC_MODE'));
});

test('probe 3 – TikTok: missing profile dir message mentions public mode and comments', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'tt-pubmsg-'));
  const result = probeTikTokSession(dir);
  assert.ok(result.message.toLowerCase().includes('public mode'), `Expected "public mode" in: ${result.message}`);
  assert.ok(result.message.toLowerCase().includes('comment'), `Expected "comment" in: ${result.message}`);
});

test('probe 3 – TikTok: dir exists, no lock → pass', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'tt-ok-'));
  const profileDir = path.join(dir, 'tt-sessions', '.shared');
  fs.mkdirSync(profileDir, { recursive: true });
  const result = probeTikTokSession(dir);
  assert.equal(result.status, 'pass');
});

test('probe 3 – TikTok: stale lock file (non-symlink, no pid) → warns about lock', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'tt-stale-'));
  const profileDir = path.join(dir, 'tt-sessions', '.shared');
  fs.mkdirSync(profileDir, { recursive: true });
  // Write a regular file (not a symlink) — readlinkSync will throw, probe treats as "held"
  fs.writeFileSync(path.join(profileDir, 'SingletonLock'), 'stale');
  const result = probeTikTokSession(dir);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_BROWSER_PROFILE_LOCKED'));
});

// ── runSessionProbes: TikTok public-mode → ok:true ────────────────────────────
// Ensure the Sessions scard does not say "TikTok needs a re-login" when the
// scraper is running in public mode (no login needed for followers/posts).

test('runSessionProbes: TikTok missing session dir → ok:true (public mode)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'rs-pubmode-'));
  // No tt-sessions dir — public mode. TikTok platform must be ok:true.
  const result = runSessionProbes(dir);
  assert.ok(typeof result.checkedAt === 'string', 'checkedAt must be string');
  assert.ok(Array.isArray(result.platforms), 'platforms must be array');
  const tt = result.platforms.find((p) => p.platform === 'tiktok');
  assert.ok(tt, 'tiktok platform entry must be present');
  assert.equal(tt.ok, true, 'TikTok public mode must be ok:true so Sessions scard does not show re-login prompt');
  assert.equal(tt.code, 'TIKTOK_PUBLIC_MODE', 'code must be TIKTOK_PUBLIC_MODE');
});

test('runSessionProbes: TikTok session dir present → ok:true (pass)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'rs-ttsess-'));
  fs.mkdirSync(path.join(dir, 'tt-sessions', '.shared'), { recursive: true });
  const result = runSessionProbes(dir);
  const tt = result.platforms.find((p) => p.platform === 'tiktok');
  assert.ok(tt, 'tiktok platform entry must be present');
  assert.equal(tt.ok, true, 'TikTok with session dir must be ok:true');
});

// ── Probe 4: Spotify connector ────────────────────────────────────────────────

test('probe 4 – Spotify: no secret store → warn SPOTIFY_NOT_CONFIGURED (setup nudge, not failure)', () => {
  const result = probeSpotifyConnector({}, null);
  assert.equal(result.status, 'warn');
  assert.ok(result.codes.includes('SPOTIFY_NOT_CONFIGURED'));
});

test('probe 4 – Spotify: store has credentials → pass', () => {
  const fakeStore = {
    getNamespace: (ns) => ns === 'spotify'
      ? { client: { clientId: 'id', clientSecret: 'sec' } }
      : {},
  };
  const result = probeSpotifyConnector({}, fakeStore);
  assert.equal(result.status, 'pass');
});

test('probe 4 – Spotify: store has partial credentials → warn', () => {
  const fakeStore = {
    getNamespace: (ns) => ns === 'spotify'
      ? { client: { clientId: 'id' } } // missing clientSecret
      : {},
  };
  const result = probeSpotifyConnector({}, fakeStore);
  assert.equal(result.status, 'warn');
  assert.ok(result.codes.includes('SPOTIFY_NOT_CONFIGURED'));
});

// ── Probe 5: SoundCloud connector ─────────────────────────────────────────────

test('probe 5 – SoundCloud: no store → warn SOUNDCLOUD_NOT_CONFIGURED (setup nudge, not failure)', () => {
  const result = probeSoundCloudConnector({}, null);
  assert.equal(result.status, 'warn');
  assert.ok(result.codes.includes('SOUNDCLOUD_NOT_CONFIGURED'));
});

test('probe 5 – SoundCloud: corrupt store → fail E_SECRETS_CORRUPT', () => {
  const fakeStore = {
    getNamespace: () => { const e = new Error('corrupt'); e.code = 'E_SECRETS_CORRUPT'; throw e; },
  };
  const result = probeSoundCloudConnector({}, fakeStore);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SECRETS_CORRUPT'));
});

test('probe 5 – SoundCloud: configured → pass', () => {
  const fakeStore = {
    getNamespace: (ns) => ns === 'soundcloud'
      ? { client: { clientId: 'cid', clientSecret: 'sec' } }
      : {},
  };
  const result = probeSoundCloudConnector({}, fakeStore);
  assert.equal(result.status, 'pass');
});

// ── Probe 6: Twitch connector ─────────────────────────────────────────────────

test('probe 6 – Twitch: missing secret → warn TWITCH_NOT_CONFIGURED (setup nudge, not failure)', () => {
  const result = probeTwitchConnector({});
  assert.equal(result.status, 'warn');
  assert.ok(result.codes.includes('TWITCH_NOT_CONFIGURED'));
});

test('probe 6 – Twitch: empty string secret → warn TWITCH_NOT_CONFIGURED', () => {
  const result = probeTwitchConnector({ twitchClientSecret: '   ' });
  assert.equal(result.status, 'warn');
});

test('probe 6 – Twitch: configured → pass', () => {
  const result = probeTwitchConnector({ twitchClientSecret: 'abc123' });
  assert.equal(result.status, 'pass');
});

// ── Probe 7: YouTube API key ──────────────────────────────────────────────────

test('probe 7 – YouTube: no key → fail E_YOUTUBE_API_KEY_MISSING', () => {
  const result = probeYouTubeApiKey({});
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_YOUTUBE_API_KEY_MISSING'));
});

test('probe 7 – YouTube: key configured → pass', () => {
  const result = probeYouTubeApiKey({ youtubeApiKey: 'AIzaSy...' });
  assert.equal(result.status, 'pass');
});

// ── Probe 9: DB writable ──────────────────────────────────────────────────────

test('probe 9 – DB writable: null db → fail E_SQLITE_OPEN_FAILED', () => {
  const result = probeDbWritable({ getDb: () => null });
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SQLITE_OPEN_FAILED'));
});

test('probe 9 – DB writable: real DB passes integrity_check', () => {
  const db = freshDb();
  const result = probeDbWritable(makeDbDeps(db));
  assert.equal(result.status, 'pass');
});

test('probe 9 – DB writable: db that throws on prepare → fail', () => {
  const fakeDb = {
    prepare: () => { throw new Error('simulated integrity failure'); },
  };
  const result = probeDbWritable({ getDb: () => fakeDb });
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SQLITE_OPEN_FAILED'));
});

// ── Probe 10: Migrations current ─────────────────────────────────────────────

test('probe 10 – migrations: all applied → pass', () => {
  const db = freshDb();
  const result = probeMigrationsCurrent(makeDbDeps(db));
  assert.equal(result.status, 'pass', `Expected pass, got ${result.status}: ${result.message}`);
});

test('probe 10 – migrations: null db → fail E_SQLITE_MIGRATION_FAILED', () => {
  const result = probeMigrationsCurrent({ getDb: () => null, schemaDir: SCHEMA_DIR });
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SQLITE_MIGRATION_FAILED'));
});

test('probe 10 – migrations: extra .sql file on disk not in DB → fail', () => {
  const db = freshDb();
  // Temporarily add an extra file to a fake schemaDir.
  const fakeSchemaDir = fs.mkdtempSync(path.join(TEST_BASE, 'fake-schema-'));
  // Copy the real schema files into fakeSchemaDir.
  const realFiles = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of realFiles) {
    fs.copyFileSync(path.join(SCHEMA_DIR, f), path.join(fakeSchemaDir, f));
  }
  // Add a "future" migration file that is NOT in schema_migrations.
  const futureFile = '999_future.sql';
  fs.writeFileSync(path.join(fakeSchemaDir, futureFile), '-- future migration');

  const result = probeMigrationsCurrent({ getDb: () => db, schemaDir: fakeSchemaDir });
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SQLITE_MIGRATION_FAILED'));
  assert.ok(result.detailJson && result.detailJson.missing && result.detailJson.missing.includes(futureFile));
});

test('probe 10 – migrations: DB missing schema_migrations table → fail', () => {
  // Use an in-memory DB (via bootstrap on a fresh path) then drop the table.
  const db = freshDb();
  db.exec('DROP TABLE schema_migrations');
  const result = probeMigrationsCurrent({ getDb: () => db, schemaDir: SCHEMA_DIR });
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SQLITE_MIGRATION_FAILED'));
});

// ── Probe 11: Disk space ──────────────────────────────────────────────────────

test('probe 11 – disk space: returns pass or warn on real path (no crash)', async () => {
  const result = await probeDiskSpace(TEST_BASE);
  assert.ok(['pass', 'warn', 'skip'].includes(result.status),
    `Unexpected status: ${result.status}`);
});

// ── Probe 12: Google Sheets ───────────────────────────────────────────────────

test('probe 12 – sheets: not configured → skip', async () => {
  const result = await probeGoogleSheets({}, null);
  assert.equal(result.status, 'skip');
  assert.equal(result.codes.length, 0);
});

test('probe 12 – sheets: configured, testConnection passes → pass', async () => {
  const settings = { sheetsServiceAccountPath: '/fake/sa.json', sheetsSpreadsheetId: 'sheet-id' };
  const fakeSheets = {
    testConnection: async () => ({ ok: true, title: 'Test Sheet' }),
  };
  const result = await probeGoogleSheets(settings, fakeSheets);
  assert.equal(result.status, 'pass');
});

test('probe 12 – sheets: configured, testConnection throws auth error → fail E_SHEETS_AUTH_FAILURE', async () => {
  const settings = { sheetsServiceAccountPath: '/fake/sa.json', sheetsSpreadsheetId: 'sheet-id' };
  const fakeSheets = {
    testConnection: async () => { throw new Error('credentials rejected'); },
  };
  const result = await probeGoogleSheets(settings, fakeSheets);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SHEETS_AUTH_FAILURE'));
});

test('probe 12 – sheets: configured, testConnection throws 404 → fail E_SHEETS_NOT_FOUND', async () => {
  const settings = { sheetsServiceAccountPath: '/fake/sa.json', sheetsSpreadsheetId: 'sheet-id' };
  const fakeSheets = {
    testConnection: async () => { throw new Error('Spreadsheet not found 404'); },
  };
  const result = await probeGoogleSheets(settings, fakeSheets);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SHEETS_NOT_FOUND'));
});

test('probe 12 – sheets: configured, testConnection throws quota error → fail E_SHEETS_QUOTA', async () => {
  const settings = { sheetsServiceAccountPath: '/fake/sa.json', sheetsSpreadsheetId: 'sheet-id' };
  const fakeSheets = {
    testConnection: async () => { throw new Error('API quota exceeded 429'); },
  };
  const result = await probeGoogleSheets(settings, fakeSheets);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SHEETS_QUOTA'));
});

// ── Probe 14: Secret store ────────────────────────────────────────────────────

test('probe 14 – secret store: encryption available → pass', () => {
  const fakeSS = {
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'keychain',
    },
  };
  const result = probeSecretStore(fakeSS);
  assert.equal(result.status, 'pass');
});

test('probe 14 – secret store: encryption unavailable → fail E_SECRETS_UNAVAILABLE', () => {
  const fakeSS = {
    safeStorage: { isEncryptionAvailable: () => false },
  };
  const result = probeSecretStore(fakeSS);
  assert.equal(result.status, 'fail');
  assert.ok(result.codes.includes('E_SECRETS_UNAVAILABLE'));
});

test('probe 14 – secret store: basic_text backend → warn E_SECRETS_WEAK_BACKEND', () => {
  const fakeSS = {
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'basic_text',
    },
  };
  const result = probeSecretStore(fakeSS);
  assert.equal(result.status, 'warn');
  assert.ok(result.codes.includes('E_SECRETS_WEAK_BACKEND'));
});

// ── Probe 15: Connector token freshness ───────────────────────────────────────

test('probe 15 – token freshness: no store → skip', () => {
  const result = probeConnectorTokenFreshness(null, {});
  assert.equal(result.status, 'skip');
});

test('probe 15 – token freshness: all tokens fresh → pass', () => {
  // Build a fake store whose listAllStatuses returns no expired tokens.
  // We inject the listAllStatuses dependency by mocking the ipc-handlers result.
  // Since probeConnectorTokenFreshness calls require('../connections/ipc-handlers'),
  // we need to stub via require.cache.
  const fakeHandlerPath = require.resolve('../electron/connections/ipc-handlers');
  const originalExports = require.cache[fakeHandlerPath] && require.cache[fakeHandlerPath].exports;
  require.cache[fakeHandlerPath] = {
    id: fakeHandlerPath,
    filename: fakeHandlerPath,
    loaded: true,
    exports: {
      listAllStatuses: () => [
        { platform: 'tiktok', accountId: 'acc1', connected: true, expiresAt: Date.now() + 60 * 60 * 1000 },
        { platform: 'spotify', accountId: 'app', connected: true, expiresAt: null },
      ],
    },
  };
  try {
    const result = probeConnectorTokenFreshness({}, {});
    assert.equal(result.status, 'pass');
  } finally {
    if (originalExports) {
      require.cache[fakeHandlerPath] = { id: fakeHandlerPath, filename: fakeHandlerPath, loaded: true, exports: originalExports };
    } else {
      delete require.cache[fakeHandlerPath];
    }
  }
});

test('probe 15 – token freshness: expired token → fail with platform auth code', () => {
  const fakeHandlerPath = require.resolve('../electron/connections/ipc-handlers');
  const originalExports = require.cache[fakeHandlerPath] && require.cache[fakeHandlerPath].exports;
  require.cache[fakeHandlerPath] = {
    id: fakeHandlerPath, filename: fakeHandlerPath, loaded: true,
    exports: {
      listAllStatuses: () => [
        { platform: 'tiktok', accountId: 'acc1', connected: true, expiresAt: Date.now() - 1000 },
      ],
    },
  };
  try {
    const result = probeConnectorTokenFreshness({}, {});
    assert.equal(result.status, 'fail');
    assert.ok(result.codes.includes('TIKTOK_AUTH_REQUIRED'));
  } finally {
    if (originalExports) {
      require.cache[fakeHandlerPath] = { id: fakeHandlerPath, filename: fakeHandlerPath, loaded: true, exports: originalExports };
    } else {
      delete require.cache[fakeHandlerPath];
    }
  }
});

test('probe 15 – token freshness: near-expiry token → warn', () => {
  const fakeHandlerPath = require.resolve('../electron/connections/ipc-handlers');
  const originalExports = require.cache[fakeHandlerPath] && require.cache[fakeHandlerPath].exports;
  require.cache[fakeHandlerPath] = {
    id: fakeHandlerPath, filename: fakeHandlerPath, loaded: true,
    exports: {
      listAllStatuses: () => [
        { platform: 'tiktok', accountId: 'acc1', connected: true, expiresAt: Date.now() + 5 * 60 * 1000 }, // 5 min
      ],
    },
  };
  try {
    const result = probeConnectorTokenFreshness({}, {});
    assert.equal(result.status, 'warn');
    assert.ok(result.codes.includes('TIKTOK_AUTH_REQUIRED'));
  } finally {
    if (originalExports) {
      require.cache[fakeHandlerPath] = { id: fakeHandlerPath, filename: fakeHandlerPath, loaded: true, exports: originalExports };
    } else {
      delete require.cache[fakeHandlerPath];
    }
  }
});

// ── One-probe crash isolation ─────────────────────────────────────────────────

test('one crashing probe does not kill the sweep', async () => {
  // Pass a userDataPath that exists but an opts with a crashy dbDeps so
  // probe 9 crashes — other probes should still run.
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'crash-isolation-'));
  const crashyDbDeps = {
    getDb: () => { throw new Error('intentional crash for isolation test'); },
    schemaDir: SCHEMA_DIR,
  };
  const result = await runHealthCheck({
    userDataPath: dir,
    settings: {},
    opts: { dbDeps: crashyDbDeps },
  });
  assert.ok(result.probes, 'probes array present');
  assert.equal(result.probes.length, 14, 'all 14 probes returned despite crash');
  // The db_writable probe should be fail/crashed.
  const dbProbe = result.probes.find((p) => p.id === 'db_writable');
  assert.ok(dbProbe, 'db_writable probe present');
  assert.equal(dbProbe.status, 'fail');
  // At least some other probes ran without crashing.
  const passed = result.probes.filter((p) => p.status === 'pass');
  assert.ok(passed.length > 0, 'at least one other probe passed');
});

// ── Full sweep sanity ─────────────────────────────────────────────────────────

test('runHealthCheck returns startedAt, finishedAt, 14 probes', async () => {
  const db = freshDb();
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'full-sweep-'));

  const result = await runHealthCheck({
    userDataPath: dir,
    settings: {},
    opts: {
      dbDeps: makeDbDeps(db),
      safeStorageDeps: {
        safeStorage: {
          isEncryptionAvailable: () => true,
          getSelectedStorageBackend: () => 'keychain',
        },
      },
    },
  });

  assert.ok(result.startedAt, 'startedAt present');
  assert.ok(result.finishedAt, 'finishedAt present');
  assert.ok(new Date(result.startedAt).getTime() <= new Date(result.finishedAt).getTime(),
    'startedAt <= finishedAt');
  assert.equal(result.probes.length, 14, '14 probes returned');

  // Every probe has the required shape.
  for (const probe of result.probes) {
    assert.ok(typeof probe.id === 'string' && probe.id.length > 0, `probe.id is non-empty string: ${JSON.stringify(probe)}`);
    assert.ok(typeof probe.label === 'string', `probe.label is string: ${probe.id}`);
    assert.ok(['pass', 'warn', 'fail', 'skip'].includes(probe.status),
      `probe.status is valid: ${probe.id} = ${probe.status}`);
    assert.ok(Array.isArray(probe.codes), `probe.codes is array: ${probe.id}`);
    assert.ok(typeof probe.message === 'string', `probe.message is string: ${probe.id}`);
  }
});
