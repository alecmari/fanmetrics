'use strict';

// Migration 029 schema test — goals (the flagship table).
// Asserts the upgrade path (table + indexes), and the reconciliation fix:
// window_unit is part of the UNIQUE key, so two same-day cadence goals on the same
// platform that differ only by week-vs-month do NOT collide.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-029-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

const A = 'aaaaaaaa-0000-0000-0000-0000000goal1';
const NOW = '2026-06-01T00:00:00Z';
let _n = 0;

function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `goal-${++_n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  return db;
}

function insertGoal(db, { type, windowUnit, platform = '', metricKey = '', windowAnchor = '2026-06-01', target = 3 }) {
  db.prepare(`INSERT INTO goals
    (account_id, type, title, target, window_unit, window_anchor, marker, platform, metric_key, status, created_at, payload_json)
    VALUES (?,?,?,?,?,?,'',?,?, 'active', ?, '{}')`)
    .run(A, type, 'T', target, windowUnit, windowAnchor, platform, metricKey, NOW);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('029: goals table + indexes exist after bootstrap', () => {
  freshDb();
  const db = getDb();
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goals'").get(), 'goals table');
  for (const idx of ['idx_goals_account_status', 'idx_goals_account_type']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(idx), `${idx} present`);
  }
});

test('029: window_unit is in the UNIQUE key — week vs month on the same platform do NOT collide', () => {
  const db = freshDb();
  insertGoal(db, { type: 'content_cadence', windowUnit: 'week', platform: 'tiktok' });
  // Same account/type/platform/metric_key=''/window_anchor — differ only by window_unit.
  assert.doesNotThrow(() => insertGoal(db, { type: 'content_cadence', windowUnit: 'month', platform: 'tiktok' }),
    'month goal coexists with the week goal');
  const n = db.prepare('SELECT COUNT(*) c FROM goals').get().c;
  assert.equal(n, 2, 'both cadence goals stored');
});

test('029: a fully-identical goal (incl window_unit) DOES collide', () => {
  const db = freshDb();
  insertGoal(db, { type: 'content_cadence', windowUnit: 'week', platform: 'tiktok' });
  assert.throws(() => insertGoal(db, { type: 'content_cadence', windowUnit: 'week', platform: 'tiktok' }),
    /UNIQUE/i, 'identical goal violates the unique key');
});

test('029: additive — does not drop prior tables', () => {
  freshDb();
  const names = new Set(getDb().prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  for (const t of ['accounts', 'posts', 'pitch_submissions', 'daily_snapshots', 'releases', 'post_release_links']) {
    assert.ok(names.has(t), `${t} still present`);
  }
});
