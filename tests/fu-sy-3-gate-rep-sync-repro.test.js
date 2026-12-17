'use strict';

// FU-SY-3 / GATE-REP-SYNC pre-fix reproduction.
//
// The production helper and its REP-* runner seam intentionally do not exist at
// the time this test is introduced. These tests pin the adjudicated boundary:
// a bootstrapped workspace's SELF rows are safe, while every independently
// named inbound/foreign-origin signal must throw and roll a REP migration back.
// No live database, settings file, capture, or network resource is used.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { atomicWriteSync } = require('../electron/atomic-write');

const GATE_MODULE = path.join(__dirname, '..', 'electron', 'v2', 'db', 'gate-rep-sync.js');
const MIGRATE_MODULE = path.join(__dirname, '..', 'electron', 'v2', 'db', 'migrate.js');
const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const BACKUP_MODULE = path.join(__dirname, '..', 'electron', 'v2', 'db', 'backup.js');
const REP_SETTINGS_MARKER = 'repSyncMigrationPause102';

const PROVENANCE_TABLES = [
  'personas',
  'releases',
  'release_tracks',
  'pitch_submissions',
  'pitch_status_events',
  'goals',
];

function freshGateDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT NOT NULL);
    CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY);
    CREATE TABLE org_members (peer_id TEXT PRIMARY KEY);
    CREATE TABLE sync_applied_blobs (id INTEGER PRIMARY KEY);
    CREATE TABLE sync_pull_quarantine (id INTEGER PRIMARY KEY);
    CREATE TABLE sync_pull_cursor (id INTEGER PRIMARY KEY);
    CREATE TABLE sync_local_receipts (id INTEGER PRIMARY KEY);
    CREATE TABLE personas (id INTEGER PRIMARY KEY, origin_peer_id TEXT);
    CREATE TABLE releases (id INTEGER PRIMARY KEY, origin_peer_id TEXT);
    CREATE TABLE release_tracks (id INTEGER PRIMARY KEY, origin_peer_id TEXT);
    CREATE TABLE pitch_submissions (id INTEGER PRIMARY KEY, origin_peer_id TEXT);
    CREATE TABLE pitch_status_events (id INTEGER PRIMARY KEY, origin_peer_id TEXT);
    CREATE TABLE goals (id INTEGER PRIMARY KEY, origin_peer_id TEXT);

    INSERT INTO sync_local_identity (id, peer_id) VALUES ('self', 'peer-self');
    INSERT INTO sync_peers (peer_id) VALUES ('peer-self');
    INSERT INTO org_members (peer_id) VALUES ('peer-self');
  `);
  return db;
}

function loadGateAssertion() {
  assert.ok(
    fs.existsSync(GATE_MODULE),
    'FU-SY-3 requires a shared electron/v2/db/gate-rep-sync.js assertion helper; it does not exist'
  );

  delete require.cache[GATE_MODULE];
  const gateModule = require(GATE_MODULE);
  const assertion = typeof gateModule === 'function'
    ? gateModule
    : gateModule.assertRepSyncPreconditions || gateModule.assertGateRepSync;

  assert.equal(
    typeof assertion,
    'function',
    'GATE-REP-SYNC must export assertRepSyncPreconditions (or assertGateRepSync)'
  );
  return assertion;
}

function callGate(
  db,
  settings = { teamLastSyncAt: null, teamAutoSyncEnabled: false },
  assertion = loadGateAssertion()
) {
  return assertion(db, { settings });
}

function captureGateError(db, label) {
  // Resolve the production helper before entering the catch below. Otherwise
  // this reproduction could falsely treat its own "helper missing" assertion
  // as the requested fail-closed production abort.
  const assertion = loadGateAssertion();
  let error = null;
  try {
    callGate(db, undefined, assertion);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `GATE-REP-SYNC must abort on non-zero ${label}; it returned normally`);
  assert.equal(typeof error.code, 'string', `${label} abort must carry a distinct error code`);
  assert.match(error.code, /REP.*SYNC|SYNC.*REP/i, `${label} error code must identify the REP sync gate`);
  return error;
}

test('FU-SY-3: exactly one SELF peer/member row passes; a non-self peer fails', () => {
  const db = freshGateDb();
  try {
    assert.doesNotThrow(
      () => callGate(db),
      'the normal bootstrap SELF row must not be mistaken for a remote peer'
    );

    db.prepare('INSERT INTO sync_peers (peer_id) VALUES (?)').run('peer-remote');
    captureGateError(db, 'non-self sync_peers');
  } finally {
    db.close();
  }
});

test('FU-SY-3: all seven hazardous counts independently abort with distinct codes', () => {
  const hazards = [
    {
      label: 'non-self sync_peers',
      seed: (db) => db.prepare('INSERT INTO sync_peers (peer_id) VALUES (?)').run('peer-remote'),
    },
    {
      label: 'non-self org_members',
      seed: (db) => db.prepare('INSERT INTO org_members (peer_id) VALUES (?)').run('peer-remote'),
    },
    {
      label: 'sync_applied_blobs',
      seed: (db) => db.prepare('INSERT INTO sync_applied_blobs (id) VALUES (1)').run(),
    },
    {
      label: 'sync_pull_quarantine',
      seed: (db) => db.prepare('INSERT INTO sync_pull_quarantine (id) VALUES (1)').run(),
    },
    {
      label: 'sync_pull_cursor',
      seed: (db) => db.prepare('INSERT INTO sync_pull_cursor (id) VALUES (1)').run(),
    },
    {
      label: 'sync_local_receipts',
      seed: (db) => db.prepare('INSERT INTO sync_local_receipts (id) VALUES (1)').run(),
    },
    {
      label: 'foreign origin_peer_id',
      seed: (db) => db.prepare('INSERT INTO personas (id, origin_peer_id) VALUES (1, ?)').run('peer-remote'),
    },
  ];

  const codes = [];
  for (const hazard of hazards) {
    const db = freshGateDb();
    try {
      hazard.seed(db);
      codes.push(captureGateError(db, hazard.label).code);
    } finally {
      db.close();
    }
  }

  assert.equal(
    new Set(codes).size,
    hazards.length,
    `each hazardous count needs its own error code; received ${JSON.stringify(codes)}`
  );
});

test('FU-SY-3: every provenance table participates in the foreign-origin count', () => {
  const codes = [];
  for (const table of PROVENANCE_TABLES) {
    const db = freshGateDb();
    try {
      db.prepare(`INSERT INTO ${table} (id, origin_peer_id) VALUES (1, ?)`).run('peer-remote');
      codes.push(captureGateError(db, `${table}.origin_peer_id`).code);
    } finally {
      db.close();
    }
  }

  assert.equal(
    new Set(codes).size,
    1,
    `the six provenance scans are one independently named hazard; received ${JSON.stringify(codes)}`
  );
});

test('FU-SY-3: self/null provenance is safe and teamLastSyncAt is advisory', () => {
  const db = freshGateDb();
  const settings = {
    teamLastSyncAt: Date.parse('2026-08-08T00:00:00.000Z'),
    teamAutoSyncEnabled: false,
  };
  try {
    for (const [index, table] of PROVENANCE_TABLES.entries()) {
      db.prepare(`INSERT INTO ${table} (id, origin_peer_id) VALUES (?, ?)`).run(index * 2 + 1, null);
      db.prepare(`INSERT INTO ${table} (id, origin_peer_id) VALUES (?, ?)`).run(index * 2 + 2, 'peer-self');
    }

    assert.doesNotThrow(
      () => callGate(db, settings),
      'a non-null teamLastSyncAt is advisory and self/null provenance is not foreign'
    );
    assert.equal(
      settings.teamAutoSyncEnabled,
      false,
      'the REP gate must leave teamAutoSyncEnabled in the false state pinned by FU-SY-1'
    );
  } finally {
    db.close();
  }
});

test('FU-SY-3: a hazardous gate result aborts and rolls back instead of warning', () => {
  const db = freshGateDb();
  try {
    db.exec('CREATE TABLE repair_probe (id INTEGER PRIMARY KEY, repaired INTEGER NOT NULL);');
    db.exec('INSERT INTO repair_probe (id, repaired) VALUES (1, 0);');
    db.exec("INSERT INTO sync_peers (peer_id) VALUES ('peer-remote');");
    const assertion = loadGateAssertion();

    let error = null;
    db.exec('BEGIN');
    try {
      callGate(db, undefined, assertion);
      db.exec('UPDATE repair_probe SET repaired = 1 WHERE id = 1;');
      db.exec('COMMIT');
    } catch (caught) {
      error = caught;
      db.exec('ROLLBACK');
    }

    assert.ok(error, 'hazardous GATE-REP-SYNC must throw; logging a warning is not containment');
    assert.equal(
      db.prepare('SELECT repaired FROM repair_probe WHERE id = 1').get().repaired,
      0,
      'the repair mutation must be rolled back after a gate abort'
    );
  } finally {
    db.close();
  }
});

test('FU-SY-3: the REP migration runner invokes the gate before SQL and ledger write', () => {
  const db = freshGateDb();
  const fakeMigration = '045_REP_gate_probe.sql';
  const fakeMigrationPath = path.join(SCHEMA_DIR, fakeMigration);
  const originalReaddirSync = fs.readdirSync;
  const originalReadFileSync = fs.readFileSync;
  const originalMigrateCache = require.cache[MIGRATE_MODULE];
  const originalBackupCache = require.cache[BACKUP_MODULE];

  db.exec('CREATE TABLE repair_probe (id INTEGER PRIMARY KEY, repaired INTEGER NOT NULL);');
  db.exec('INSERT INTO repair_probe (id, repaired) VALUES (1, 0);');
  db.exec("INSERT INTO sync_peers (peer_id) VALUES ('peer-remote');");

  try {
    fs.readdirSync = function patchedReaddirSync(target, ...args) {
      if (path.resolve(target) === path.resolve(SCHEMA_DIR)) return [fakeMigration];
      return originalReaddirSync.call(this, target, ...args);
    };
    fs.readFileSync = function patchedReadFileSync(target, ...args) {
      if (path.resolve(target) === path.resolve(fakeMigrationPath)) {
        return 'UPDATE repair_probe SET repaired = 1 WHERE id = 1;';
      }
      return originalReadFileSync.call(this, target, ...args);
    };
    require.cache[BACKUP_MODULE] = {
      id: BACKUP_MODULE,
      filename: BACKUP_MODULE,
      loaded: true,
      exports: { backupDatabase: async () => ({ ok: true, path: ':memory:' }) },
    };
    delete require.cache[MIGRATE_MODULE];

    const { runMigrations } = require(MIGRATE_MODULE);
    let error = null;
    try {
      runMigrations(db);
    } catch (caught) {
      error = caught;
    }

    const repaired = db.prepare('SELECT repaired FROM repair_probe WHERE id = 1').get().repaired;
    const recorded = db.prepare(
      'SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?'
    ).get(fakeMigration).n;

    assert.ok(
      error,
      `REP migration runner must abort before hazardous repair SQL; observed repaired=${repaired}, ledger_rows=${recorded}`
    );
    assert.equal(repaired, 0, 'gate must run before the REP migration body');
    assert.equal(recorded, 0, 'an aborted REP migration must not be recorded as applied');
    assert.match(error.code || '', /REP.*SYNC|SYNC.*REP/i, 'runner must surface the gate error code');
  } finally {
    fs.readdirSync = originalReaddirSync;
    fs.readFileSync = originalReadFileSync;
    delete require.cache[MIGRATE_MODULE];
    if (originalMigrateCache) require.cache[MIGRATE_MODULE] = originalMigrateCache;
    if (originalBackupCache) require.cache[BACKUP_MODULE] = originalBackupCache;
    else delete require.cache[BACKUP_MODULE];
    db.close();
  }
});

function runSyntheticSettingsMigration({
  file,
  sql,
  initialAutoSyncEnabled,
  seed,
  injectSettings = true,
}) {
  const db = freshGateDb();
  const fakeMigrationPath = path.join(SCHEMA_DIR, file);
  const originalReaddirSync = fs.readdirSync;
  const originalReadFileSync = fs.readFileSync;
  const originalMigrateCache = require.cache[MIGRATE_MODULE];
  const originalBackupCache = require.cache[BACKUP_MODULE];
  const transitions = [];
  const insideValues = [];
  const settings = new Proxy(
    { teamLastSyncAt: null, teamAutoSyncEnabled: initialAutoSyncEnabled },
    {
      set(target, property, value) {
        if (property === 'teamAutoSyncEnabled') transitions.push(value);
        target[property] = value;
        return true;
      },
    }
  );

  db.exec('CREATE TABLE repair_probe (id INTEGER PRIMARY KEY, repaired INTEGER NOT NULL);');
  db.exec('INSERT INTO repair_probe (id, repaired) VALUES (1, 0);');
  db.function('observe_team_auto_sync_enabled', () => {
    insideValues.push(settings.teamAutoSyncEnabled);
    return settings.teamAutoSyncEnabled ? 1 : 0;
  });
  if (seed) seed(db);

  let error = null;
  let ledgerRows = null;
  let repaired = null;
  try {
    fs.readdirSync = function patchedReaddirSync(target, ...args) {
      if (path.resolve(target) === path.resolve(SCHEMA_DIR)) return [file];
      return originalReaddirSync.call(this, target, ...args);
    };
    fs.readFileSync = function patchedReadFileSync(target, ...args) {
      if (path.resolve(target) === path.resolve(fakeMigrationPath)) return sql;
      return originalReadFileSync.call(this, target, ...args);
    };
    require.cache[BACKUP_MODULE] = {
      id: BACKUP_MODULE,
      filename: BACKUP_MODULE,
      loaded: true,
      exports: { backupDatabase: async () => ({ ok: true, path: ':memory:' }) },
    };
    delete require.cache[MIGRATE_MODULE];

    const { runMigrations } = require(MIGRATE_MODULE);
    try {
      if (injectSettings) runMigrations(db, { settings });
      else runMigrations(db);
    } catch (caught) {
      error = caught;
    }

    ledgerRows = db.prepare(
      'SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?'
    ).get(file).n;
    repaired = db.prepare('SELECT repaired FROM repair_probe WHERE id = 1').get().repaired;
  } finally {
    fs.readdirSync = originalReaddirSync;
    fs.readFileSync = originalReadFileSync;
    delete require.cache[MIGRATE_MODULE];
    if (originalMigrateCache) require.cache[MIGRATE_MODULE] = originalMigrateCache;
    if (originalBackupCache) require.cache[BACKUP_MODULE] = originalBackupCache;
    else delete require.cache[BACKUP_MODULE];
    db.close();
  }

  return {
    insideValues,
    transitions,
    finalValue: settings.teamAutoSyncEnabled,
    error,
    ledgerRows,
    repaired,
  };
}

test('FU-SY-3: REP migrations scope the auto-sync pause and restore to REP work only', async (t) => {
  const scenarios = [
    {
      name: 'successful REP SQL sees false and restores the captured true owner value',
      file: '045_REP_settings_success.sql',
      sql: 'SELECT observe_team_auto_sync_enabled();',
      initialAutoSyncEnabled: true,
      expected: { insideValues: [false], transitions: [false, true], finalValue: true, didThrow: false, ledgerRows: 1 },
      assertion: 'REP SQL must run with teamAutoSyncEnabled=false, then finally restore the captured true owner value',
    },
    {
      name: 'a gate failure restores true without reaching REP SQL',
      file: '045_REP_settings_gate_failure.sql',
      sql: 'SELECT observe_team_auto_sync_enabled();',
      initialAutoSyncEnabled: true,
      seed: (db) => db.prepare('INSERT INTO sync_peers (peer_id) VALUES (?)').run('peer-remote'),
      expected: { insideValues: [], transitions: [false, true], finalValue: true, didThrow: true, ledgerRows: 0 },
      expectedErrorCode: 'E_REP_SYNC_NON_SELF_PEERS',
      assertion: 'a REP gate abort must still restore the captured true owner value in finally',
    },
    {
      name: 'a SQL failure observes false and restores true in finally',
      file: '045_REP_settings_sql_failure.sql',
      sql: 'SELECT observe_team_auto_sync_enabled(); INSERT INTO table_that_does_not_exist (id) VALUES (1);',
      initialAutoSyncEnabled: true,
      expected: { insideValues: [false], transitions: [false, true], finalValue: true, didThrow: true, ledgerRows: 0 },
      assertion: 'failed REP SQL must execute under the false pause and restore true in finally',
    },
    {
      name: 'an already-pinned false value stays false during and after REP SQL',
      file: '045_REP_settings_pinned_false.sql',
      sql: 'SELECT observe_team_auto_sync_enabled();',
      initialAutoSyncEnabled: false,
      expected: { insideValues: [false], finalValue: false, didThrow: false, ledgerRows: 1 },
      assertion: 'FU-SY-1-pinned false must remain false across a REP migration',
    },
    {
      name: 'a non-REP migration neither pauses nor restores the setting',
      file: '045_settings_non_rep.sql',
      sql: 'SELECT observe_team_auto_sync_enabled();',
      initialAutoSyncEnabled: true,
      expected: { insideValues: [true], transitions: [], finalValue: true, didThrow: false, ledgerRows: 1 },
      assertion: 'non-REP migrations must not toggle teamAutoSyncEnabled',
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, () => {
      const result = runSyntheticSettingsMigration(scenario);
      const actual = {
        insideValues: result.insideValues,
        ...(Object.hasOwn(scenario.expected, 'transitions') ? { transitions: result.transitions } : {}),
        finalValue: result.finalValue,
        didThrow: Boolean(result.error),
        ledgerRows: result.ledgerRows,
      };
      assert.deepEqual(actual, scenario.expected, scenario.assertion);
      if (scenario.expectedErrorCode) {
        assert.equal(result.error.code, scenario.expectedErrorCode, 'the gate error remains authoritative');
      }
    });
  }
});

function runPersistedSettingsMigration({ initialSettings, file, sql, seed }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-3-settings-'));
  const persistedPath = path.join(tempDir, 'settings.json');
  const db = freshGateDb();
  const fakeMigrationPath = path.join(SCHEMA_DIR, file);
  const originalReaddirSync = fs.readdirSync;
  const originalReadFileSync = fs.readFileSync;
  const originalMigrateCache = require.cache[MIGRATE_MODULE];
  const originalBackupCache = require.cache[BACKUP_MODULE];
  const insideSettings = [];
  let atomicWrites = 0;

  if (initialSettings !== undefined) {
    fs.writeFileSync(persistedPath, JSON.stringify(initialSettings));
  }
  db.function('observe_persisted_team_auto_sync', () => {
    insideSettings.push(JSON.parse(fs.readFileSync(persistedPath, 'utf8')));
    return 0;
  });
  if (seed) seed(db);

  let error = null;
  let ledgerRows = null;
  let finalSettings = null;
  let finalExists = false;
  try {
    fs.readdirSync = function patchedReaddirSync(target, ...args) {
      if (path.resolve(target) === path.resolve(SCHEMA_DIR)) return [file];
      return originalReaddirSync.call(this, target, ...args);
    };
    fs.readFileSync = function patchedReadFileSync(target, ...args) {
      if (path.resolve(target) === path.resolve(fakeMigrationPath)) return sql;
      return originalReadFileSync.call(this, target, ...args);
    };
    require.cache[BACKUP_MODULE] = {
      id: BACKUP_MODULE,
      filename: BACKUP_MODULE,
      loaded: true,
      exports: { backupDatabase: async () => ({ ok: true, path: ':memory:' }) },
    };
    delete require.cache[MIGRATE_MODULE];

    const { runMigrations } = require(MIGRATE_MODULE);
    try {
      runMigrations(db, {
        settingsPersistence: {
          path: persistedPath,
          atomicWriteSync(target, data) {
            atomicWrites += 1;
            return atomicWriteSync(target, data);
          },
        },
      });
    } catch (caught) {
      error = caught;
    }

    ledgerRows = db.prepare(
      'SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?'
    ).get(file).n;
    finalExists = fs.existsSync(persistedPath);
    if (finalExists) finalSettings = JSON.parse(fs.readFileSync(persistedPath, 'utf8'));
  } finally {
    fs.readdirSync = originalReaddirSync;
    fs.readFileSync = originalReadFileSync;
    delete require.cache[MIGRATE_MODULE];
    if (originalMigrateCache) require.cache[MIGRATE_MODULE] = originalMigrateCache;
    if (originalBackupCache) require.cache[BACKUP_MODULE] = originalBackupCache;
    else delete require.cache[BACKUP_MODULE];
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return { insideSettings, atomicWrites, error, ledgerRows, finalExists, finalSettings };
}

test('FU-SY-3: production-default REP pause is authoritative on settings.json', async (t) => {
  await t.test('persisted true is false during SQL, then restored with unrelated keys intact', () => {
    const result = runPersistedSettingsMigration({
      initialSettings: {
        schemaVersion: 4,
        teamAutoSyncEnabled: true,
        ownerLabel: 'preserve-me',
        _revision: 7,
      },
      file: '045_REP_persisted_success.sql',
      sql: 'SELECT observe_persisted_team_auto_sync();',
    });

    assert.equal(result.error, null);
    assert.equal(result.ledgerRows, 1);
    assert.equal(result.atomicWrites, 2, 'pause and restore must each be atomic writes');
    assert.equal(result.insideSettings.length, 1);
    assert.equal(result.insideSettings[0].teamAutoSyncEnabled, false);
    assert.equal(result.insideSettings[0].ownerLabel, 'preserve-me');
    assert.equal(result.insideSettings[0]._revision, 8);
    assert.equal(result.insideSettings[0][REP_SETTINGS_MARKER].version, 1);
    assert.deepEqual(result.finalSettings, {
      schemaVersion: 4,
      teamAutoSyncEnabled: true,
      ownerLabel: 'preserve-me',
      _revision: 9,
    });
  });

  await t.test('SQL abort restores persisted true and leaves no repair ledger row', () => {
    const result = runPersistedSettingsMigration({
      initialSettings: { teamAutoSyncEnabled: true, ownerLabel: 'preserve-me', _revision: 2 },
      file: '045_REP_persisted_failure.sql',
      sql: 'SELECT observe_persisted_team_auto_sync(); INSERT INTO missing_table (id) VALUES (1);',
    });

    assert.ok(result.error);
    assert.equal(result.ledgerRows, 0);
    assert.equal(result.insideSettings[0].teamAutoSyncEnabled, false);
    assert.deepEqual(result.finalSettings, {
      teamAutoSyncEnabled: true,
      ownerLabel: 'preserve-me',
      _revision: 4,
    });
  });

  await t.test('missing settings.json stays fileless because fresh default is already false', () => {
    const result = runPersistedSettingsMigration({
      initialSettings: undefined,
      file: '045_REP_fresh_fileless.sql',
      sql: 'SELECT 1;',
    });

    assert.equal(result.error, null);
    assert.equal(result.ledgerRows, 1);
    assert.equal(result.atomicWrites, 0);
    assert.equal(result.finalExists, false);
  });
});

test('FU-SY-3: production-default startup recovers a valid crashed REP pause marker', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-3-recovery-'));
  const persistedPath = path.join(tempDir, 'settings.json');
  const db = new DatabaseSync(':memory:');
  const originalReaddirSync = fs.readdirSync;
  const originalMigrateCache = require.cache[MIGRATE_MODULE];

  fs.writeFileSync(persistedPath, JSON.stringify({
    teamAutoSyncEnabled: false,
    ownerLabel: 'preserve-me',
    _revision: 8,
    [REP_SETTINGS_MARKER]: {
      version: 1,
      token: '123e4567-e89b-42d3-a456-426614174000',
      migration: '045_REP_crashed.sql',
      previous: { hadKey: true, value: true },
      previousRevision: 7,
      pausedRevision: 8,
    },
  }));

  try {
    fs.readdirSync = function patchedReaddirSync(target, ...args) {
      if (path.resolve(target) === path.resolve(SCHEMA_DIR)) return [];
      return originalReaddirSync.call(this, target, ...args);
    };
    delete require.cache[MIGRATE_MODULE];
    const { runMigrations } = require(MIGRATE_MODULE);
    runMigrations(db, {
      settingsPersistence: { path: persistedPath, atomicWriteSync },
    });

    assert.deepEqual(JSON.parse(fs.readFileSync(persistedPath, 'utf8')), {
      teamAutoSyncEnabled: true,
      ownerLabel: 'preserve-me',
      _revision: 9,
    });
  } finally {
    fs.readdirSync = originalReaddirSync;
    delete require.cache[MIGRATE_MODULE];
    if (originalMigrateCache) require.cache[MIGRATE_MODULE] = originalMigrateCache;
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

function snapshotSettingsPath(settingsPath) {
  try {
    const stat = fs.lstatSync(settingsPath);
    if (stat.isSymbolicLink()) {
      return { kind: 'symlink', target: fs.readlinkSync(settingsPath) };
    }
    return { kind: 'file', contents: fs.readFileSync(settingsPath, 'utf8') };
  } catch (error) {
    if (error && error.code === 'ENOENT') return { kind: 'missing' };
    throw error;
  }
}

function runHostilePersistedSettingsCase(prepareSettings) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-3-hostile-settings-'));
  const persistedPath = path.join(tempDir, 'settings.json');
  const fakeMigration = '046_REP_hostile_settings_probe.sql';
  const fakeMigrationPath = path.join(SCHEMA_DIR, fakeMigration);
  const db = freshGateDb();
  const originalReaddirSync = fs.readdirSync;
  const originalReadFileSync = fs.readFileSync;
  const originalMigrateCache = require.cache[MIGRATE_MODULE];
  const originalBackupCache = require.cache[BACKUP_MODULE];

  db.exec('CREATE TABLE repair_probe (id INTEGER PRIMARY KEY, repaired INTEGER NOT NULL);');
  db.exec('INSERT INTO repair_probe (id, repaired) VALUES (1, 0);');
  prepareSettings({ tempDir, persistedPath });
  const beforeSettings = snapshotSettingsPath(persistedPath);

  let error = null;
  let repaired = null;
  let ledgerRows = null;
  let afterSettings = null;
  try {
    fs.readdirSync = function patchedReaddirSync(target, ...args) {
      if (path.resolve(target) === path.resolve(SCHEMA_DIR)) return [fakeMigration];
      return originalReaddirSync.call(this, target, ...args);
    };
    fs.readFileSync = function patchedReadFileSync(target, ...args) {
      if (path.resolve(target) === path.resolve(fakeMigrationPath)) {
        return 'UPDATE repair_probe SET repaired = 1 WHERE id = 1;';
      }
      return originalReadFileSync.call(this, target, ...args);
    };
    require.cache[BACKUP_MODULE] = {
      id: BACKUP_MODULE,
      filename: BACKUP_MODULE,
      loaded: true,
      exports: { backupDatabase: async () => ({ ok: true, path: ':memory:' }) },
    };
    delete require.cache[MIGRATE_MODULE];

    const { runMigrations } = require(MIGRATE_MODULE);
    try {
      runMigrations(db, {
        settingsPersistence: { path: persistedPath, atomicWriteSync },
      });
    } catch (caught) {
      error = caught;
    }

    repaired = db.prepare('SELECT repaired FROM repair_probe WHERE id = 1').get().repaired;
    ledgerRows = db.prepare(
      'SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?'
    ).get(fakeMigration).n;
    afterSettings = snapshotSettingsPath(persistedPath);
  } finally {
    fs.readdirSync = originalReaddirSync;
    fs.readFileSync = originalReadFileSync;
    delete require.cache[MIGRATE_MODULE];
    if (originalMigrateCache) require.cache[MIGRATE_MODULE] = originalMigrateCache;
    if (originalBackupCache) require.cache[BACKUP_MODULE] = originalBackupCache;
    else delete require.cache[BACKUP_MODULE];
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return { error, repaired, ledgerRows, beforeSettings, afterSettings };
}

test('FU-SY-3: a dangling settings symlink is unreadable, not a missing-file default', () => {
  const result = runHostilePersistedSettingsCase(({ tempDir, persistedPath }) => {
    fs.symlinkSync(path.join(tempDir, 'missing-settings-target.json'), persistedPath);
  });

  assert.ok(
    result.error,
    `lstat-existing unreadable settings.json must abort before REP SQL and ledger; observed repaired=${result.repaired}, ledger_rows=${result.ledgerRows}`
  );
  assert.equal(
    result.error.code,
    'E_REP_SYNC_SETTINGS_UNREADABLE',
    'a dangling authoritative settings path must carry the settings-unreadable refusal code'
  );
  assert.equal(result.repaired, 0, 'unverifiable settings must abort before repair SQL');
  assert.equal(result.ledgerRows, 0, 'unverifiable settings must abort before the migration ledger');
  assert.deepEqual(
    result.afterSettings,
    result.beforeSettings,
    'refusal must leave the dangling settings symlink unchanged'
  );
});

test('FU-SY-3: strict crash recovery rejects structurally shaped forged pause markers', async (t) => {
  const validToken = '123e4567-e89b-42d3-a456-426614174000';
  const validMarker = {
    version: 1,
    token: validToken,
    migration: '045_REP_crashed.sql',
    previous: { hadKey: true, value: true },
    previousRevision: 7,
    pausedRevision: 8,
  };
  const scenarios = [
    {
      name: 'non-UUID token',
      marker: { ...validMarker, token: 'forged-token' },
      currentRevision: 8,
    },
    {
      name: 'non-REP migration name',
      marker: { ...validMarker, migration: '045_settings_crashed.sql' },
      currentRevision: 8,
    },
    {
      name: 'pausedRevision is not next(previousRevision)',
      marker: { ...validMarker, pausedRevision: 9 },
      currentRevision: 9,
    },
    {
      name: 'pausedRevision is outside the bounded revision range',
      marker: {
        ...validMarker,
        previousRevision: 2_147_483_647,
        pausedRevision: 2_147_483_648,
      },
      currentRevision: 2_147_483_648,
    },
    {
      name: 'hadKey true carries a non-boolean previous value',
      marker: {
        ...validMarker,
        previous: { hadKey: true, value: 'true' },
      },
      currentRevision: 8,
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, () => {
      const result = runHostilePersistedSettingsCase(({ persistedPath }) => {
        fs.writeFileSync(persistedPath, JSON.stringify({
          teamAutoSyncEnabled: false,
          ownerLabel: 'must-not-change',
          _revision: scenario.currentRevision,
          [REP_SETTINGS_MARKER]: scenario.marker,
        }));
      });

      assert.ok(
        result.error,
        `strict recovery must reject ${scenario.name} before REP SQL and ledger; observed repaired=${result.repaired}, ledger_rows=${result.ledgerRows}, settings_changed=${JSON.stringify(result.afterSettings) !== JSON.stringify(result.beforeSettings)}`
      );
      assert.equal(
        result.error.code,
        'E_REP_SYNC_SETTINGS_MARKER_INVALID',
        `${scenario.name} must carry the invalid-marker refusal code`
      );
      assert.equal(result.repaired, 0, `${scenario.name} must abort before repair SQL`);
      assert.equal(result.ledgerRows, 0, `${scenario.name} must abort before the migration ledger`);
      assert.deepEqual(
        result.afterSettings,
        result.beforeSettings,
        `${scenario.name} refusal must not mutate settings.json`
      );
    });
  }
});

test('FU-SY-3: plain-Node pending REP without a settings capability fails closed', () => {
  const result = runSyntheticSettingsMigration({
    file: '047_REP_plain_node_settings_probe.sql',
    sql: 'UPDATE repair_probe SET repaired = 1 WHERE id = 1;',
    initialAutoSyncEnabled: false,
    injectSettings: false,
  });

  assert.ok(
    result.error,
    `plain-Node REP migration without authoritative settings must fail closed before SQL and ledger; observed error=none, repaired=${result.repaired}, ledger_rows=${result.ledgerRows}`
  );
  assert.equal(
    result.error.code,
    'E_REP_SYNC_SETTINGS_UNAVAILABLE',
    'the missing settings capability must carry the settings-unavailable refusal code'
  );
  assert.equal(result.repaired, 0, 'missing authoritative settings must abort before repair SQL');
  assert.equal(result.ledgerRows, 0, 'missing authoritative settings must abort before the migration ledger');
});
