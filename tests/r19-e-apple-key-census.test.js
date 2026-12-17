'use strict';

// Task 12 Step 1: the Apple key census reads a database copy and writes
// nothing. One agreeing pair and one disagreeing pair on daily_snapshots'
// UNIQUE (account_id, platform_key, snapshot_date) after the apple -> applemusic
// rename; an apple_2 row with no partner is counted but not paired.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'r19-e-apple-key-census.js');

function buildFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-apple-census-'));
  const file = path.join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(file);
  applyPragmas(db);
  runMigrations(db);
  const now = '2026-11-01T12:00:00.000Z';
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('acct-1', 'Fixture artist', now, now);
  const snap = db.prepare(`INSERT INTO daily_snapshots
    (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, payload_json)
    VALUES ('acct-1', ?, 'applemusic', ?, ?, ?, ?, '{}')`);
  // Agreeing pair: the apple row only lacks a value the applemusic row has.
  snap.run('apple', '2026-11-01', now, 10, null);
  snap.run('applemusic', '2026-11-01', now, 10, 900);
  // Disagreeing pair: followers differ, both non-null.
  snap.run('apple', '2026-11-02', now, 11, null);
  snap.run('applemusic', '2026-11-02', now, 12, 900);
  // No partner: apple_2 would become applemusic_2, which has no row that day.
  snap.run('apple_2', '2026-11-03', now, 5, null);
  snap.run('applemusic', '2026-11-04', now, null, 950);
  db.close();
  return { dir, file };
}

test('the census counts an agreeing pair and a disagreeing pair and writes nothing', () => {
  const { dir, file } = buildFixture();
  try {
    const before = fs.statSync(file);
    const siblingsBefore = fs.readdirSync(dir).sort();

    const out = execFileSync(process.execPath, [SCRIPT, file, '--json'], { encoding: 'utf8' });
    const results = JSON.parse(out);
    const snaps = results.find((r) => r.table === 'daily_snapshots' && r.keyColumn === 'platform_key');
    assert.ok(snaps, 'daily_snapshots is found from the schema');
    assert.equal(snaps.apple, 2);
    assert.equal(snaps.appleNumbered, 1);
    assert.equal(snaps.applemusic, 3);
    assert.equal(snaps.applemusicNumbered, 0);
    const key = snaps.uniqueKeys.find((u) => u.columns.join(',') === 'account_id,platform_key,snapshot_date');
    assert.ok(key, 'the UNIQUE key is discovered');
    assert.equal(key.pairs, 2);
    assert.equal(key.disagreeingPairs, 1);
    assert.deepEqual(key.disagreeByColumn, { followers: 1 });
    assert.deepEqual(key.ignoredColumns, ['id']);

    // The text output holds counts and column names, never a row value.
    const text = execFileSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
    assert.match(text, /daily_snapshots \(platform_key\): apple 2, apple_N 1, applemusic 3, applemusic_N 0/);
    assert.match(text, /pairs 2, disagreeing 1 \(followers 1\)/);
    assert.doesNotMatch(text, /Fixture artist|acct-1|900|950/);

    const after = fs.statSync(file);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.deepEqual(fs.readdirSync(dir).sort(), siblingsBefore, 'no -wal or -shm is created');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the census refuses a path it cannot open read-only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-apple-census-bad-'));
  try {
    const missing = spawnSync(process.execPath, [SCRIPT, path.join(dir, 'nope.sqlite')], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /^Refusing /);
    assert.deepEqual(fs.readdirSync(dir), [], 'a missing path is not created');

    const notDb = path.join(dir, 'not-a-db.sqlite');
    fs.writeFileSync(notDb, 'plain text, not SQLite');
    const bad = spawnSync(process.execPath, [SCRIPT, notDb], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^Refusing /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
