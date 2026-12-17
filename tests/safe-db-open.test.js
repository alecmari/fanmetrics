'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { assertSafeDatabasePath, openSafeDatabase } = require('../scripts/lib/safe-db-open.cjs');

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'safe-db-open-'));
}

function liveDbPath(homeDir) {
  const profile = path.join(homeDir, 'Library', 'Application Support', 'fanmetrics');
  fs.mkdirSync(profile, { recursive: true });
  return path.join(profile, 'fanmetrics.sqlite');
}

test('refuses a live database when SQLite is older than 3.51.3', () => {
  const homeDir = tempHome();
  const dbPath = liveDbPath(homeDir);

  assert.throws(
    () => assertSafeDatabasePath(dbPath, {
      homeDir,
      sqliteVersion: '3.51.2',
      processIsAlive: () => false,
    }),
    (error) => {
      assert.match(error.message, /SQLite 3\.51\.3 or newer is required/);
      assert.match(error.message, /ELECTRON_RUN_AS_NODE=1/);
      assert.match(error.message, /checkpointed copy/);
      return true;
    },
  );

  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('opens an explicit checkpoint copy despite an older SQLite version', () => {
  const homeDir = tempHome();
  const dbPath = path.join(homeDir, 'checkpoint.sqlite');
  const seed = new DatabaseSync(dbPath);
  seed.exec('CREATE TABLE marker (value TEXT); INSERT INTO marker VALUES (\'ok\');');
  seed.close();

  const db = openSafeDatabase(dbPath, {
    homeDir,
    sqliteVersion: '3.51.2',
    processIsAlive: () => false,
  });
  assert.equal(db.prepare('SELECT value FROM marker').get().value, 'ok');
  db.close();

  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('recognises the PACKAGED profile name ("Fanmetrics") as live', () => {
  // build.productName gives the packaged app a space-named userData dir that
  // case-folding does not bridge to the dev "fanmetrics" — a single
  // literal silently no-ops the guard on production (2026-08-31 audit finding).
  const homeDir = tempHome();
  const profile = path.join(homeDir, 'Library', 'Application Support', 'Fanmetrics');
  fs.mkdirSync(profile, { recursive: true });
  const dbPath = path.join(profile, 'fanmetrics.sqlite');

  assert.throws(
    () => assertSafeDatabasePath(dbPath, {
      homeDir,
      sqliteVersion: '3.51.2',
      processIsAlive: () => false,
    }),
    /SQLite 3\.51\.3 or newer is required/,
  );

  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('refuses a live database when the existing running-build marker has a live PID', () => {
  const homeDir = tempHome();
  const dbPath = liveDbPath(homeDir);
  fs.writeFileSync(
    path.join(path.dirname(dbPath), 'running-build.json'),
    JSON.stringify({ pid: 4242 }),
  );

  assert.throws(
    () => assertSafeDatabasePath(dbPath, {
      homeDir,
      sqliteVersion: '3.51.3',
      processIsAlive: (pid) => pid === 4242,
    }),
    /app appears to be running.*PID 4242/,
  );

  fs.rmSync(homeDir, { recursive: true, force: true });
});
