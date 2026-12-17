'use strict';

// FIX-154: the bootstrap import gate used to be one-shot per account — once
// sqlite-import-state.json said 'complete', dated JSON written into the profile
// afterwards (a scrape run by an older build) was skipped forever. These tests
// pin the freshness-aware gate AND the safety properties it must not break:
// no implicit full re-import for legacy state files, and the untouched
// "all accounts up to date" skip path.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'import-freshness-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const bootstrapImport = require('../electron/v2/import/bootstrap-import');
const importState = require('../electron/v2/import/import-state');
const { localDateKey } = require('../electron/store/shared/local-date');
const log = require('electron-log');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const STATE_PATH = path.join(TEST_BASE, 'sqlite-import-state.json');

function _resetProfile() {
  if (fs.existsSync(STATE_PATH)) fs.unlinkSync(STATE_PATH);
  fs.rmSync(path.join(TEST_BASE, 'analytics-data'), { recursive: true, force: true });
  bootstrapImport.init(TEST_BASE);
  importState.init(TEST_BASE);
}

function _seedAccountsJson(accounts) {
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts }));
}

function _seedAnalyticsFile(accountId, platform, date, snapshot, mtimeMs) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId);
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${platform}-${date}.json`);
  fs.writeFileSync(p, JSON.stringify(snapshot));
  if (mtimeMs) fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
}

function _seedComments(accountId, platform, date, snapshot, mtimeMs) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId, 'comments');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${platform}-${date}.json`);
  fs.writeFileSync(p, JSON.stringify(snapshot));
  if (mtimeMs) fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
}

function _seedPostIndex(accountId, index) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'post-index.json'), JSON.stringify(index));
}

function _readState() {
  return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
}

// Capture log.info so the "all accounts up to date" contract can be asserted
// on the real log line rather than inferred.
function captureInfo(fn) {
  const lines = [];
  const original = log.info;
  log.info = (...args) => { lines.push(args.join(' ')); };
  return Promise.resolve()
    .then(fn)
    .then(() => { log.info = original; return lines; },
      (e) => { log.info = original; throw e; });
}

test('(a) complete + no new files → still skipped, up-to-date log preserved', async () => {
  freshDb();
  _resetProfile();
  _seedAccountsJson([
    { id: 'fg-a', name: 'A', platforms: { instagram: { enabled: true, username: 'a' } } },
  ]);
  _seedAnalyticsFile('fg-a', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z', followers: 100, recent_posts: [],
  });

  await bootstrapImport.runBootstrapImport();
  assert.equal(_readState().accounts['fg-a'].last_imported_through, '2025-03-01');

  const lines = await captureInfo(() => bootstrapImport.runBootstrapImport());
  assert.ok(
    lines.some(l => l.includes('[import] skipped: all accounts up to date')),
    `expected up-to-date skip line, got: ${JSON.stringify(lines)}`
  );
  const snaps = getDb().prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').all('fg-a');
  assert.equal(snaps.length, 1);
});

test('(b) complete + one newer dated file → account re-opens, watermark advances, row lands', async () => {
  freshDb();
  _resetProfile();
  _seedAccountsJson([
    { id: 'fg-b', name: 'B', platforms: { instagram: { enabled: true, username: 'b' } } },
  ]);
  _seedAnalyticsFile('fg-b', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z', followers: 100, recent_posts: [],
  });
  await bootstrapImport.runBootstrapImport();
  assert.equal(_readState().accounts['fg-b'].last_imported_through, '2025-03-01');

  // Old app writes a fresh dated snapshot into the profile.
  _seedAnalyticsFile('fg-b', 'instagram', '2025-03-05', {
    scraped_at: '2025-03-05T12:00:00.000Z', followers: 175, recent_posts: [],
  });

  await bootstrapImport.runBootstrapImport();

  const row = getDb()
    .prepare('SELECT followers FROM daily_snapshots WHERE account_id = ? AND snapshot_date = ?')
    .get('fg-b', '2025-03-05');
  assert.ok(row, 'newly-arrived dated snapshot should be imported');
  assert.equal(row.followers, 175);
  assert.equal(_readState().accounts['fg-b'].last_imported_through, '2025-03-05',
    'watermark advances to the newest dated file');

  // Date floor honoured: the pre-existing 2025-03-01 row is untouched and no
  // duplicate rows appear.
  const all = getDb()
    .prepare('SELECT snapshot_date FROM daily_snapshots WHERE account_id = ? ORDER BY snapshot_date')
    .all('fg-b');
  assert.deepEqual(all.map(r => r.snapshot_date), ['2025-03-01', '2025-03-05']);

  // And it settles: a third run has nothing to do.
  const lines = await captureInfo(() => bootstrapImport.runBootstrapImport());
  assert.ok(lines.some(l => l.includes('all accounts up to date')));
});

test('(b2) date floor: files older than the watermark are not re-read on a re-open', async () => {
  freshDb();
  _resetProfile();
  _seedAccountsJson([
    { id: 'fg-floor', name: 'F', platforms: { instagram: { enabled: true, username: 'f' } } },
  ]);
  _seedAnalyticsFile('fg-floor', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z', followers: 10, recent_posts: [],
  });
  await bootstrapImport.runBootstrapImport();

  // Corrupt the OLD file. If the re-open re-read everything, this file would be
  // parsed again (and warn); with the floor it is never opened, and the run must
  // still succeed and import only the new date.
  const oldFile = path.join(TEST_BASE, 'analytics-data', 'fg-floor', 'instagram-2025-03-01.json');
  fs.writeFileSync(oldFile, '{ not json');
  // Restore its original mtime: this test is about the DATE floor, not the
  // boundary-day rewrite rule (which is covered in the unit test below).
  const past = Date.parse('2025-03-01T12:00:00.000Z') / 1000;
  fs.utimesSync(oldFile, past, past);
  _seedAnalyticsFile('fg-floor', 'instagram', '2025-03-06', {
    scraped_at: '2025-03-06T12:00:00.000Z', followers: 20, recent_posts: [],
  });

  await bootstrapImport.runBootstrapImport();

  const counts = _readState().accounts['fg-floor'].counts;
  assert.equal(counts.snapshots, 1, 'exactly one snapshot file read on the re-open');
  const old = getDb()
    .prepare('SELECT followers FROM daily_snapshots WHERE account_id = ? AND snapshot_date = ?')
    .get('fg-floor', '2025-03-01');
  assert.equal(old.followers, 10, 'pre-existing row untouched by the re-open');
});

test('(c) legacy state file without a watermark → no implicit full re-import', async () => {
  freshDb();
  _resetProfile();
  _seedAccountsJson([
    { id: 'fg-c', name: 'C', platforms: { instagram: { enabled: true, username: 'c' } } },
  ]);
  // Files predate the recorded completion — exactly what an old build left behind.
  _seedAnalyticsFile('fg-c', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z', followers: 100, recent_posts: [],
  }, Date.parse('2025-03-01T12:00:00.000Z'));
  _seedAnalyticsFile('fg-c', 'instagram', '2025-03-02', {
    scraped_at: '2025-03-02T12:00:00.000Z', followers: 110, recent_posts: [],
  }, Date.parse('2025-03-02T12:00:00.000Z'));

  // The account row must exist (the ONB-9 escape is a separate, unchanged path).
  getDb().prepare(
    'INSERT OR IGNORE INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('fg-c', 'C', '2025-03-03T00:00:00.000Z', '2025-03-03T00:00:00.000Z');

  // Legacy state shape: status + last_attempt_at + counts, NO watermark keys.
  fs.writeFileSync(STATE_PATH, JSON.stringify({
    bootstrap_started_at: '2025-03-03T00:00:00.000Z',
    accounts: {
      'fg-c': {
        status: 'complete',
        last_attempt_at: '2025-03-03T00:00:00.000Z',
        counts: { snapshots: 2, posts: 0, comments: 0 },
      },
    },
  }, null, 2));

  const lines = await captureInfo(() => bootstrapImport.runBootstrapImport());
  assert.ok(lines.some(l => l.includes('all accounts up to date')),
    `legacy complete state must not re-import; got: ${JSON.stringify(lines)}`);
  const snaps = getDb().prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').all('fg-c');
  assert.equal(snaps.length, 0, 'no rows rewritten by an implicit full re-import');

  // ...but a file dated after the inferred baseline still re-opens it.
  _seedAnalyticsFile('fg-c', 'instagram', '2025-03-09', {
    scraped_at: '2025-03-09T12:00:00.000Z', followers: 130, recent_posts: [],
  });
  await bootstrapImport.runBootstrapImport();
  const after = getDb()
    .prepare('SELECT snapshot_date FROM daily_snapshots WHERE account_id = ?')
    .all('fg-c');
  assert.deepEqual(after.map(r => r.snapshot_date), ['2025-03-09'],
    'only the post-baseline file is imported');
});

test('(d) newer comments file re-opens the account and comments land', async () => {
  freshDb();
  _resetProfile();
  _seedAccountsJson([
    { id: 'fg-d', name: 'D', platforms: { instagram: { enabled: true, username: 'd' } } },
  ]);
  _seedPostIndex('fg-d', {
    'instagram\x00sc-1': { id: 'sc-1', likes: 5, lastRefreshed: '2025-03-01T09:00:00.000Z', indexedAt: '2025-03-01T09:00:00.000Z' },
  });
  _seedAnalyticsFile('fg-d', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z', followers: 50, recent_posts: [],
  });
  await bootstrapImport.runBootstrapImport();
  assert.equal(
    getDb().prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?').get('fg-d').n, 0
  );

  _seedComments('fg-d', 'instagram', '2025-03-04', {
    saved_at: '2025-03-04T12:00:00.000Z',
    posts: [{ shortcode: 'sc-1', id: 'sc-1', comments: [
      { id: 'c1', user: 'u1', text: 'yes' },
      { id: 'c2', user: 'u2', text: 'nice' },
    ] }],
  });

  await bootstrapImport.runBootstrapImport();

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('fg-d');
  assert.equal(rows.length, 2, 'comments from the newer dated file should be imported');
  assert.equal(_readState().accounts['fg-d'].last_imported_through, '2025-03-04',
    'a comments file participates in the watermark');
});

test('(e) absent state file → full import (unchanged); corrupt state file → unchanged reset behaviour', async () => {
  // Absent
  freshDb();
  _resetProfile();
  _seedAccountsJson([
    { id: 'fg-e', name: 'E', platforms: { instagram: { enabled: true, username: 'e' } } },
  ]);
  _seedAnalyticsFile('fg-e', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z', followers: 100, recent_posts: [],
  });
  assert.equal(fs.existsSync(STATE_PATH), false);
  await bootstrapImport.runBootstrapImport();
  assert.equal(
    getDb().prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get('fg-e').n,
    1, 'absent state imports everything'
  );

  // Corrupt: _read() resets to empty, so every account is pending → full import.
  fs.writeFileSync(STATE_PATH, '{{{ not json');
  _seedAnalyticsFile('fg-e', 'instagram', '2025-03-02', {
    scraped_at: '2025-03-02T12:00:00.000Z', followers: 120, recent_posts: [],
  });
  await bootstrapImport.runBootstrapImport();
  const dates = getDb()
    .prepare('SELECT snapshot_date FROM daily_snapshots WHERE account_id = ? ORDER BY snapshot_date')
    .all('fg-e').map(r => r.snapshot_date);
  assert.deepEqual(dates, ['2025-03-01', '2025-03-02'],
    'corrupt state falls back to a full import, as before');
  assert.equal(_readState().accounts['fg-e'].status, 'complete');
});

test('watermark inference unit: recorded watermark wins, legacy falls back to completion date', () => {
  const w1 = bootstrapImport._watermarkFor({
    status: 'complete',
    last_attempt_at: '2026-08-30T10:00:00.000Z',
    last_imported_through: '2025-03-01',
    last_imported_at: '2026-08-30T10:00:00.000Z',
  });
  assert.equal(w1.through, '2025-03-01');

  // FIX-154: the legacy baseline is the LOCAL date of the completion stamp, not
  // its UTC date — dated filenames are stamped with the local date, so the two
  // must share a calendar. Asserted against the writers' own helper so this
  // stays true in every TZ (tests/import-freshness-tz.test.js pins the actual
  // TZ-varying behaviour in child processes).
  const w2 = bootstrapImport._watermarkFor({
    status: 'complete', last_attempt_at: '2026-08-30T10:00:00.000Z', counts: {},
  });
  assert.equal(w2.through, localDateKey(new Date('2026-08-30T10:00:00.000Z')),
    'legacy baseline = LOCAL date of the completion stamp');

  // A recorded-but-null watermark is its own documented branch (an account
  // completed with zero dated files): no watermark floor, baseline on the
  // local date of that run's own start stamp.
  const w2n = bootstrapImport._watermarkFor({
    status: 'complete',
    last_attempt_at: '2026-08-30T10:00:05.000Z',
    last_imported_through: null,
    last_imported_at: '2026-08-30T10:00:00.000Z',
    counts: {},
  });
  assert.equal(w2n.through, localDateKey(new Date('2026-08-30T10:00:00.000Z')),
    'null watermark baselines on the local date of last_imported_at (the run START)');
  assert.equal(w2n.at, Date.parse('2026-08-30T10:00:00.000Z'),
    'and carries the run-start instant, so the boundary-day mtime rule is strict');

  const w3 = bootstrapImport._watermarkFor({ status: 'complete' });
  assert.equal(w3.through, null, 'no inferable baseline → no freshness signal');
  assert.equal(bootstrapImport._freshnessFloor({ status: 'complete' },
    [{ date: '2030-01-01', mtimeMs: Date.now() }]), null,
  'an uninferable baseline must never trigger a full re-import');

  // Boundary-day rewrite: same date, mtime after the recorded run.
  const entry = {
    status: 'complete',
    last_attempt_at: '2026-08-30T10:00:00.000Z',
    last_imported_through: '2026-08-30',
    last_imported_at: '2026-08-30T10:00:00.000Z',
  };
  assert.equal(
    bootstrapImport._freshnessFloor(entry, [{ date: '2026-08-30', mtimeMs: Date.parse('2026-08-30T09:00:00.000Z') }]),
    null, 'file older than the run does not re-open'
  );
  assert.equal(
    bootstrapImport._freshnessFloor(entry, [{ date: '2026-08-30', mtimeMs: Date.parse('2026-08-30T11:00:00.000Z') }]),
    '2026-08-30', 'same-day rewrite re-opens, floored at that day only'
  );
});
