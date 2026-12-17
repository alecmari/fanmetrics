'use strict';

// Migration 005 schema test: asserts the new tables/columns exist after
// bootstrap() and that the migration is recorded exactly once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-005-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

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

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
}

test('005: new tables exist after bootstrap', () => {
  freshDb();
  const db = getDb();
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'"
  ).all().map(r => r.name);
  for (const t of ['personas', 'releases', 'release_metric_points', 'release_tracks', 'stream_imports']) {
    assert.ok(names.includes(t), `expected table ${t} to exist`);
  }
});

test('005: account_platforms gains persona_id column', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'account_platforms');
  assert.ok(cols.includes('persona_id'), 'account_platforms should have persona_id');
});

test('005: daily_snapshots gains followers provenance columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'daily_snapshots');
  for (const c of ['followers_source', 'followers_displayed', 'followers_manual_override', 'followers_override_at']) {
    assert.ok(cols.includes(c), `daily_snapshots should have ${c}`);
  }
});

test('005: legacy daily_snapshots rows read with NULL followers_source', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run('acc-leg', 'Legacy', now, now);
  // Insert WITHOUT the new columns — simulates a legacy writer.
  db.prepare(`
    INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('acc-leg', 'instagram', 'instagram', '2025-01-01', now, 1000, '{"followers_source":"rounded"}');
  const row = db.prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').get('acc-leg');
  assert.equal(row.followers_source, null, 'legacy row has NULL column (no badge), provenance still in payload_json');
  assert.ok(row.payload_json.includes('rounded'));
});

test('005: release_metric_points UNIQUE makes same captured_at a no-op (DO NOTHING)', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-r', 'A', now, now);
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
              VALUES (?,?,?,?,?,?)`).run('rel-1', 'acc-r', 'EP', 'title:ep', now, now);
  const ins = db.prepare(`
    INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(release_id, platform_key, captured_at) DO NOTHING
  `);
  ins.run('rel-1', 'spotify', '2026-05-18T00:00:00.000Z', 100);
  ins.run('rel-1', 'spotify', '2026-05-18T00:00:00.000Z', 999); // same key -> ignored
  const rows = db.prepare('SELECT * FROM release_metric_points WHERE release_id = ?').all('rel-1');
  assert.equal(rows.length, 1, 'duplicate captured_at must not double-insert');
  assert.equal(rows[0].streams, 100, 'first write wins, never overwritten');
});

test('005: deleting a persona SET NULLs account_platforms.persona_id and releases.persona_id', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-p', 'A', now, now);
  db.prepare('INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('per-1', 'acc-p', 'Elias', 1, now, now);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, persona_id, created_at, updated_at)
              VALUES (?,?,?,?,?,?)`).run('acc-p', 'tiktok', 'tiktok', 'per-1', now, now);
  db.prepare(`INSERT INTO releases (id, account_id, persona_id, title, canonical_key, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?)`).run('rel-p', 'acc-p', 'per-1', 'EP', 'title:ep', now, now);

  db.prepare('DELETE FROM personas WHERE id = ?').run('per-1');

  const plat = db.prepare('SELECT persona_id FROM account_platforms WHERE account_id = ?').get('acc-p');
  const rel = db.prepare('SELECT persona_id FROM releases WHERE id = ?').get('rel-p');
  assert.equal(plat.persona_id, null, 'platform survives persona delete, persona_id nulled');
  assert.equal(rel.persona_id, null, 'release survives persona delete, persona_id nulled');
});

test('005: deleting an account CASCADES personas/releases/points/tracks/imports', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-c', 'A', now, now);
  db.prepare('INSERT INTO personas (id, account_id, name, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run('per-c', 'acc-c', 'Elias', now, now);
  db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('rel-c', 'acc-c', 'EP', 'title:ep', now, now);
  db.prepare('INSERT INTO release_tracks (id, release_id, title, isrc, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('trk-c', 'rel-c', 'Track 1', 'ISRC1', now, now);
  db.prepare('INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams) VALUES (?,?,?,?)')
    .run('rel-c', 'spotify', now, 5);
  db.prepare('INSERT INTO stream_imports (id, account_id, service, created_at) VALUES (?,?,?,?)')
    .run('imp-c', 'acc-c', 'spotify', now);

  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-c');

  assert.equal(db.prepare('SELECT COUNT(*) n FROM personas WHERE account_id = ?').get('acc-c').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE account_id = ?').get('acc-c').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM release_tracks WHERE release_id = ?').get('rel-c').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM release_metric_points WHERE release_id = ?').get('rel-c').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM stream_imports WHERE account_id = ?').get('acc-c').n, 0);
});

test('005: migration recorded once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('005_personas_releases_imports.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file
  rows = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('005_personas_releases_imports.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (no duplicate ALTER)');
});
