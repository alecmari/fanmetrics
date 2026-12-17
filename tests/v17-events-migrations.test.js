'use strict';

// 066 events + 068 calendar sync: additive, re-runnable, and they land on a
// real (fixture) database without touching existing rows.
//
// The fixture case copies the 310 MB frozen clone with VACUUM INTO, so it only
// runs when SA_V17_FIXTURE=1 (the shared full-suite gate stays light); it
// skips cleanly when the fixture is absent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { CLONE_FIXTURE } = require('./_clone-fixture.cjs');

const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const OWN = ['066_events.sql', '068_calendar_sync.sql'];
const OWN_TABLES = ['events', 'event_contacts', 'event_links', 'event_listings', 'calendar_sources', 'calendar_sync_state', 'calendar_raw_events'];
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-mig-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const schemaOf = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()
  .map((r) => `${r.type}:${r.name}:${r.sql}`).join('\n');

function reapplyOwn(db) {
  for (const f of OWN) {
    db.exec('BEGIN');
    try { db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8')); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}

test('fresh DB: 066 and 068 apply, re-run without change, and are recorded', () => {
  const db = new DatabaseSync(path.join(TEST_BASE, 'fresh.sqlite'));
  applyPragmas(db);
  runMigrations(db);
  for (const t of OWN_TABLES) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), `${t} missing`);
  for (const f of OWN) assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(f), `${f} not recorded`);
  const before = schemaOf(db);
  reapplyOwn(db);
  runMigrations(db);
  assert.equal(schemaOf(db), before, 're-running changes nothing');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  db.close();
});

// Always runs (the fixture case below is opt-in for disk): a database built up
// to 065 by the same files, holding real rows, upgrades through 066-070 without
// touching them, and the new tables take events at once.
test('synthetic pre-066 database with rows upgrades additively', () => {
  const db = new DatabaseSync(path.join(TEST_BASE, 'pre066.sqlite'));
  applyPragmas(db);
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  const older = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql') && f < '066').sort();
  for (const f of older) {
    db.exec('BEGIN');
    try {
      db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(f, '2026-09-30T00:00:00.000Z');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'events'").get(), undefined, 'starts before 066');
  const t = '2026-09-30T00:00:00.000Z';
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('acc-mel', 'Elias', t, t);
  const before = db.prepare('SELECT * FROM accounts ORDER BY id').all();
  runMigrations(db);
  for (const t2 of OWN_TABLES) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t2), `${t2} missing`);
  assert.deepEqual(db.prepare('SELECT * FROM accounts ORDER BY id').all(), before, 'existing rows untouched');
  const ev = require('../electron/v2/write-models/events');
  const e = ev.createEvent({ title: 'Knuckleheads', type: 'show', accountId: 'acc-mel', localStart: '2026-10-18T20:00' }, { db, now: t }).event;
  assert.equal(e.central_day, '2026-10-18');
  const schema = schemaOf(db);
  reapplyOwn(db);
  runMigrations(db);
  assert.equal(schemaOf(db), schema, 're-running changes nothing');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  db.close();
});

const FIXTURE_ON = process.env.SA_V17_FIXTURE === '1' && fs.existsSync(CLONE_FIXTURE);
test('fixture copy (VACUUM INTO): migrations land additively and re-run cleanly', { skip: FIXTURE_ON ? false : 'set SA_V17_FIXTURE=1 with the frozen fixture present' }, () => {
  const copy = path.join(TEST_BASE, 'fixture-copy.sqlite');
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { src.close(); }
  try {
    const db = new DatabaseSync(copy);
    applyPragmas(db);
    const userTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    const counts = Object.fromEntries(['accounts', 'posts', 'releases', 'daily_snapshots'].filter((t) => userTables.includes(t))
      .map((t) => [t, db.prepare(`SELECT count(*) AS c FROM ${t}`).get().c]));
    runMigrations(db);
    for (const t of OWN_TABLES) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), `${t} missing`);
    for (const [t, c] of Object.entries(counts)) assert.equal(db.prepare(`SELECT count(*) AS c FROM ${t}`).get().c, c, `${t} rows changed`);
    const before = schemaOf(db);
    reapplyOwn(db);
    runMigrations(db);
    assert.equal(schemaOf(db), before);
    assert.equal(db.prepare('SELECT count(*) AS c FROM events').get().c, 0);
    db.close();
  } finally {
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(copy + ext, { force: true });
  }
});
