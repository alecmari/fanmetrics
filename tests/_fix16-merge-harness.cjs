'use strict';

// Shared harness for tests/fix16-merge-*.test.js: a FRESH, tiny bootstrapped
// database (no clone fixture) with a few hand-seeded artists, so each merge /
// move / undo scenario runs in milliseconds and names exactly what it needs.

const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-merge-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const tools = require('../electron/v2/write-models/artist-merge');
const store = require('../electron/store/accounts-store');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NAMES = { [A]: 'Dup Artist', [B]: 'Real Artist', [C]: 'Third Artist' };
const ACCOUNTS_PATH = path.join(TEST_BASE, 'accounts.json');
const INTENT_PATH = path.join(TEST_BASE, tools.INTENT_FILE);

let _n = 0;
let db = null;
const now = '2026-09-01T00:00:00.000Z';

/**
 * fresh({ [id]: { instagram: 'handle', tiktok: 'h2', ... } }) — a new DB and
 * roster with these artists and platform accounts (username = the handle).
 */
function fresh(spec) {
  closeDatabase();
  _n++;
  const dir = path.join(TEST_BASE, `db-${_n}`);
  fs.mkdirSync(dir, { recursive: true });
  db = bootstrap(path.join(dir, 'fanmetrics.sqlite'));
  fs.rmSync(path.join(TEST_BASE, 'tombstones.json'), { force: true });
  fs.rmSync(INTENT_PATH, { force: true });
  const accounts = [];
  for (const [id, plats] of Object.entries(spec)) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, NAMES[id], now, now);
    const platforms = {};
    for (const [key, handle] of Object.entries(plats)) {
      const base = key.replace(/_\d+$/, '');
      db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at, enabled, username)
                  VALUES (?, ?, ?, ?, ?, 1, ?)`).run(id, key, base, now, now, handle);
      platforms[key] = { username: handle };
    }
    accounts.push({ id, name: NAMES[id], platforms });
  }
  fs.writeFileSync(ACCOUNTS_PATH, JSON.stringify({ accounts, revision: 1 }, null, 2));
  return db;
}

function snap(id, key, day, followers) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source)
              VALUES (?, ?, ?, ?, ?, ?, 'exact')`).run(id, key, key.replace(/_\d+$/, ''), day, `${day}T10:00:00Z`, followers);
}
function post(id, key, ext) {
  return Number(db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at)
              VALUES (?, ?, ?, ?, ?, ?)`).run(id, key, key.replace(/_\d+$/, ''), ext, `${key}\u0000${ext}`, now).lastInsertRowid);
}

const roster = () => JSON.parse(fs.readFileSync(ACCOUNTS_PATH, 'utf8')).accounts;
const artist = (id) => roster().find((a) => a.id === id) || null;
const rows = (sql, ...b) => db.prepare(sql).all(...b).map((r) => ({ ...r }));
const count = (table, id) => db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE account_id = ?`).get(id).n;

async function merge(fromId, toId, extra = {}) {
  const pv = tools.previewMergeArtists({ fromId, toId, ...extra });
  if (!pv.ok) return pv;
  return tools.mergeArtists({ fromId, toId, planKey: pv.planKey, ...extra });
}
async function move(fromId, toId, platformKey) {
  const pv = tools.previewMoveAccount({ fromId, toId, platformKey });
  if (!pv.ok) return pv;
  return tools.moveAccount({ fromId, toId, platformKey, planKey: pv.planKey });
}

module.exports = {
  TEST_BASE, A, B, C, ACCOUNTS_PATH, INTENT_PATH, tools, store,
  fresh, snap, post, roster, artist, rows, count, merge, move,
  get db() { return db; },
};
