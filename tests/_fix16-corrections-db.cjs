'use strict';

// Shared fixture for tests/fix16-corrections-*.test.js: a fresh migrated v2
// database in a temp dir (electron's app.getPath stubbed to it), one artist,
// and helpers to seed daily readings. Each test file gets its own process.

const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-corr-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => BASE, getName: () => 'sa-test', getVersion: () => '1.6.0', isPackaged: false } },
};
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) {}
});

const A = '11111111-1111-4111-8111-111111111111';
const day = (k) => new Date(Date.now() - k * 86400000).toISOString().slice(0, 10);

function freshDb(name = 'fanmetrics.sqlite') {
  closeDatabase();
  const dir = fs.mkdtempSync(path.join(BASE, 'db-'));
  return bootstrap(path.join(dir, name));
}

function seedArtist(db, { id = A, name = 'Test Artist', platformKey = 'instagram', base = 'instagram', username = 'testartist' } = {}) {
  const now = new Date().toISOString();
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, now, now);
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at, enabled, username) VALUES (?,?,?,?,?,1,?)')
    .run(id, platformKey, base, now, now, username);
}

function seedReading(db, { id = A, platformKey = 'instagram', base = 'instagram', date, followers, scrapedAt = null, source = 'exact' }) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, platformKey, base, date, scrapedAt || `${date}T12:00:00.000Z`, followers, source);
}

module.exports = { BASE, A, day, freshDb, seedArtist, seedReading };
