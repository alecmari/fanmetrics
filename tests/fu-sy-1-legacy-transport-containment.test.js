'use strict';

// FU-SY-1 — legacy team transport containment.
//
// The retired snapshot relay must be inert at the controller chokepoint shared
// by ambient sync and TEAM.SYNC_NOW. These tests deliberately spy below that
// chokepoint: a gated request must refuse before snapshot construction, JSON
// serialization, encryption, or any relay operation can begin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const TERMINAL_CODE = 'E_SYNC_LEGACY_PROTOCOL';
const T1 = '2026-06-28T11:00:00.000Z';

// FU-SY-4 fixture plumbing.
//
// These tests used to spy BENEATH electron/team/snapshot-sync.js by swapping
// electron/mesh/merge.js and electron/mesh/crypto.js in the require cache, so a
// gated request could be proven to refuse before buildSnapshot / JSON
// serialization / encryption / any relay op. Those modules no longer exist:
// FU-SY-4 deleted the engine outright, and the controller now requires an
// injected transport that no production path can supply.
//
// The observation point moved DOWN, not away. The instrumented transport below
// increments the same four counters at the same four moments, and the
// assertions are unchanged — they are strictly stronger now, because the work
// they forbid has no implementation left in the product tree at all.
const { createLegacySyncTransport } = require('./helpers/legacy-sync-transport');
const { createTeamController } = require('../electron/team/controller');

const work = {
  buildSnapshot: 0,
  jsonSerialize: 0,
  encryptBlob: 0,
  relay: 0,
};

function resetWork() {
  for (const key of Object.keys(work)) work[key] = 0;
}

const instrumentedTransport = createLegacySyncTransport({
  onBuildSnapshot() { work.buildSnapshot += 1; },
  onSerialize() { work.jsonSerialize += 1; },
  onEncrypt() { work.encryptBlob += 1; },
});

const { CHANNELS } = require('../electron/ipc-contract');
const { registerTeamHandlers } = require('../electron/team/ipc-handlers');
const { createAmbientSync } = require('../electron/team/ambient-sync');

function seedPairedDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE schema_migrations (name TEXT PRIMARY KEY);
    INSERT INTO schema_migrations (name) VALUES ('034_mesh_freshness.sql');
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY, owner_peer_id TEXT, epoch INTEGER,
      created_at TEXT, updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY, peer_id TEXT, org_id TEXT,
      device_label TEXT, paired_at TEXT
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY, org_id TEXT, device_label TEXT,
      last_seen_at TEXT, first_seen_at TEXT, is_current_member INTEGER,
      revoked_at TEXT, payload_json TEXT
    );
    INSERT INTO mesh_org VALUES (
      'org-legacy', 'peer-local', 1,
      '${T1}', '${T1}', '{"orgName":"Legacy Org"}'
    );
    INSERT INTO sync_local_identity VALUES (
      'self', 'peer-local', 'org-legacy', 'Owner Mac', '${T1}'
    );
    INSERT INTO sync_peers VALUES (
      'peer-local', 'org-legacy', 'Owner Mac', '${T1}', '${T1}', 1, NULL, '{}'
    );
  `);
  return db;
}

function makePairedController({ teamSyncEnabled = true, teamAutoSyncEnabled = true } = {}) {
  const db = seedPairedDb();
  const settings = { teamSyncEnabled, teamAutoSyncEnabled };
  const relay = {
    async publishDelta() {
      work.relay += 1;
      return { deltaId: 'legacy-delta', storagePath: 'org/org-legacy/delta/legacy.staging' };
    },
    async listPendingDeltas() {
      work.relay += 1;
      return [];
    },
    async downloadDelta() {
      work.relay += 1;
      return null;
    },
    async ackDelta() {
      work.relay += 1;
    },
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ({ deviceId: 'peer-local', deviceLabel: 'Owner Mac' }),
    getActiveEpoch: () => 1,
    getDek: () => crypto.randomBytes(32),
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace !== 'team') return null;
      if (key === 'session') return { orgId: 'org-legacy', orgPeerId: 'peer-local' };
      if (key === 'authSession') {
        return { userId: 'owner-user', access_token: 'fixture-at', refresh_token: 'fixture-rt' };
      }
      return null;
    },
  };
  const store = {
    loadSettings: () => ({ ...settings }),
    savePartialSettings: async (patch) => {
      Object.assign(settings, patch);
      return { success: true };
    },
  };
  const controller = createTeamController({
    app: {},
    secretStore,
    deps: {
      store,
      getDbSafe: () => db,
      deviceKeyStore,
      relay,
      legacySyncTransport: instrumentedTransport,
      now: () => Date.parse(T1),
    },
  });
  return { controller, db, settings };
}

function counts(db) {
  const result = {};
  for (const table of ['mesh_org', 'sync_local_identity', 'sync_peers']) {
    result[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  }
  return result;
}

function workSnapshot() {
  return { ...work };
}

async function drainDetachedPromise() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

test('FU-SY-1: ambient-timer entry refuses terminally before snapshot, JSON, encryption, or relay work', async () => {
  resetWork();
  const { controller, db } = makePairedController();
  const events = [];
  const timers = [];
  controller.onEvent((event) => events.push(event));
  const ambient = createAmbientSync({
    controller,
    getSettings: () => ({ teamAutoSyncEnabled: true, observationDrain: true }),
    setTimeoutFn: (fn, delay) => {
      const timer = { fn, delay, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: () => {},
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {},
  });

  try {
    ambient.start();
    timers[0].fn();
    await drainDetachedPromise();

    const errorEvent = events.find((event) => event.type === 'error');
    assert.deepEqual(
      { terminalCode: errorEvent && errorEvent.code, work: workSnapshot() },
      {
        terminalCode: TERMINAL_CODE,
        work: { buildSnapshot: 0, jsonSerialize: 0, encryptBlob: 0, relay: 0 },
      },
      'gated ambient sync must refuse with E_SYNC_LEGACY_PROTOCOL before doing snapshot or relay work',
    );
  } finally {
    ambient.stop();
    db.close();
  }
});

test('FU-SY-1: TEAM.SYNC_NOW refuses even when both documented settings kill switches are false', async () => {
  resetWork();
  const { controller, db } = makePairedController({
    teamSyncEnabled: false,
    teamAutoSyncEnabled: false,
  });
  const handlers = new Map();
  registerTeamHandlers({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    CHANNELS,
    validateSender: () => {},
    teamController: controller,
    BrowserWindow: { getAllWindows: () => [] },
  });

  try {
    assert.equal(controller.getStatus().enabled, false, 'fixture has teamSyncEnabled=false');
    const response = await handlers.get(CHANNELS.TEAM.SYNC_NOW)({}, null);
    assert.deepEqual(
      { error: response.error || null, ok: response.ok === true, work: workSnapshot() },
      {
        error: TERMINAL_CODE,
        ok: false,
        work: { buildSnapshot: 0, jsonSerialize: 0, encryptBlob: 0, relay: 0 },
      },
      'TEAM.SYNC_NOW must not bypass the disabled settings or reach the retired relay',
    );
  } finally {
    db.close();
  }
});

test('FU-SY-1: Electron IPC registration does not start legacy ambient-sync timers', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const call = source.split(/\r?\n/).find((line) => /\bambientSync\.start\s*\(/.test(line));
  assert.equal(
    call,
    undefined,
    `gated build must not invoke ambientSync.start() from ipc-handlers wiring; found: ${String(call || '').trim()}`,
  );
});

test('FU-SY-1: IPC startup invokes the one-time legacy-team settings migration before ambient setup', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const start = source.indexOf('function registerIpcHandlers()');
  const end = source.indexOf('// Escape a value for CSV', start);
  const registration = source.slice(start, end);
  const migrationCall = registration.search(/\bmigrateLegacyTeamSyncSettings\s*\(/);
  const ambientSetup = registration.search(/\bcreateAmbientSync\s*\(/);

  assert.ok(
    migrationCall >= 0,
    'registerIpcHandlers startup must invoke settings-store.migrateLegacyTeamSyncSettings()',
  );
  assert.ok(
    ambientSetup < 0 || migrationCall < ambientSetup,
    'legacy-team settings must be pinned before any ambient-sync object is constructed',
  );
});

test('FU-SY-1: containment gates legacy sync without deleting the only local team identity', async () => {
  resetWork();
  const { controller, db } = makePairedController({
    teamSyncEnabled: false,
    teamAutoSyncEnabled: false,
  });
  const before = counts(db);
  try {
    try { await controller.syncNow(); } catch (_) { /* expected after containment lands */ }
    assert.deepEqual(counts(db), before, 'gate, do not unpair or delete local team identity rows');
  } finally {
    db.close();
  }
});

test('FU-SY-1: explicit settings migration pins legacy installs once, preserves owner changes, and skips fresh installs', async () => {
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-1-settings-legacy-'));
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-1-settings-fresh-'));
  const legacySettingsPath = path.join(legacyDir, 'settings.json');
  const freshSettingsPath = path.join(freshDir, 'settings.json');
  const electronPath = require.resolve('electron');
  const previousElectronCache = require.cache[electronPath];
  const pathsPath = require.resolve('../electron/store/shared/paths');
  const previousPathsCache = require.cache[pathsPath];
  const settingsStorePath = require.resolve('../electron/store/settings-store');
  const previousSettingsStoreCache = require.cache[settingsStorePath];
  const atomicWritePath = require.resolve('../electron/atomic-write');
  const realAtomicWrite = require(atomicWritePath);
  const previousAtomicWriteCache = require.cache[atomicWritePath];
  const secretStorePath = require.resolve('../electron/store/secret-store');
  const previousSecretStoreCache = require.cache[secretStorePath];
  let atomicWrites = 0;

  function loadFreshSettingsStore(userDataDir) {
    require.cache[electronPath] = {
      id: electronPath,
      filename: electronPath,
      loaded: true,
      exports: { app: { getPath: () => userDataDir } },
    };
    require.cache[atomicWritePath] = {
      id: atomicWritePath,
      filename: atomicWritePath,
      loaded: true,
      exports: {
        ...realAtomicWrite,
        atomicWriteSync(...args) {
          atomicWrites += 1;
          return realAtomicWrite.atomicWriteSync(...args);
        },
      },
    };
    delete require.cache[pathsPath];
    delete require.cache[settingsStorePath];
    return require(settingsStorePath);
  }

  function requireMigration(settingsStore) {
    assert.equal(
      typeof settingsStore.migrateLegacyTeamSyncSettings,
      'function',
      'settings-store must export the narrow migrateLegacyTeamSyncSettings() startup helper',
    );
    return settingsStore.migrateLegacyTeamSyncSettings;
  }

  try {
    const legacyBefore = {
      schemaVersion: 4,
      teamSyncEnabled: true,
      teamAutoSyncEnabled: true,
      ownerLabel: 'preserve-me',
    };
    fs.writeFileSync(legacySettingsPath, JSON.stringify(legacyBefore));
    let settingsStore = loadFreshSettingsStore(legacyDir);

    await requireMigration(settingsStore)();
    const firstPersistedText = fs.readFileSync(legacySettingsPath, 'utf8');
    const firstPersisted = JSON.parse(firstPersistedText);
    const markerKeys = Object.keys(firstPersisted).filter((key) => {
      if (['teamSyncEnabled', 'teamAutoSyncEnabled', '_revision', 'ownerLabel'].includes(key)) return false;
      return JSON.stringify(firstPersisted[key]) !== JSON.stringify(legacyBefore[key]);
    });
    assert.deepEqual(
      {
        teamSyncEnabled: firstPersisted.teamSyncEnabled,
        teamAutoSyncEnabled: firstPersisted.teamAutoSyncEnabled,
        atomicWrites,
      },
      { teamSyncEnabled: false, teamAutoSyncEnabled: false, atomicWrites: 1 },
      'first legacy migration must atomically force-write both sync settings false exactly once',
    );
    assert.ok(
      markerKeys.length > 0,
      'first legacy migration must persist a durable marker distinct from the two pinned flags and _revision',
    );
    const durableMarker = Object.fromEntries(markerKeys.map((key) => [key, firstPersisted[key]]));

    // A genuinely new process must observe the durable one-time marker and
    // leave the already-pinned file byte-for-byte alone.
    settingsStore = loadFreshSettingsStore(legacyDir);
    await requireMigration(settingsStore)();
    assert.equal(
      fs.readFileSync(legacySettingsPath, 'utf8'),
      firstPersistedText,
      'second invocation after a fresh module load must not rewrite settings.json',
    );
    assert.equal(atomicWrites, 1, 'second invocation must not call atomicWriteSync again');

    await settingsStore.savePartialSettings({
      teamSyncEnabled: true,
      teamAutoSyncEnabled: true,
    });
    const writesAfterOwnerChange = atomicWrites;
    settingsStore = loadFreshSettingsStore(legacyDir);
    await requireMigration(settingsStore)();
    const laterBoot = settingsStore.loadSettings();

    assert.deepEqual(
      {
        teamSyncEnabled: laterBoot.teamSyncEnabled,
        teamAutoSyncEnabled: laterBoot.teamAutoSyncEnabled,
        ownerLabel: laterBoot.ownerLabel,
        marker: Object.fromEntries(markerKeys.map((key) => [key, laterBoot[key]])),
        migrationRewroteOwnerChoice: atomicWrites !== writesAfterOwnerChange,
      },
      {
        teamSyncEnabled: true,
        teamAutoSyncEnabled: true,
        ownerLabel: 'preserve-me',
        marker: durableMarker,
        migrationRewroteOwnerChoice: false,
      },
      'durable marker must prevent a later startup from clobbering the owner’s deliberate setting change',
    );

    // A fresh install has no legacy true flags to contain. The helper must not
    // manufacture settings.json or consume a revision merely to mark itself.
    atomicWrites = 0;
    settingsStore = loadFreshSettingsStore(freshDir);
    await requireMigration(settingsStore)();
    assert.deepEqual(
      {
        settingsFileExists: fs.existsSync(freshSettingsPath),
        atomicWrites,
        revision: settingsStore.loadSettingsRevision(),
      },
      { settingsFileExists: false, atomicWrites: 0, revision: 0 },
      'fresh install must not create settings.json or bump its revision for the legacy-only containment migration',
    );
  } finally {
    if (previousSettingsStoreCache) require.cache[settingsStorePath] = previousSettingsStoreCache;
    else delete require.cache[settingsStorePath];
    if (previousPathsCache) require.cache[pathsPath] = previousPathsCache;
    else delete require.cache[pathsPath];
    if (previousAtomicWriteCache) require.cache[atomicWritePath] = previousAtomicWriteCache;
    else delete require.cache[atomicWritePath];
    if (previousSecretStoreCache) require.cache[secretStorePath] = previousSecretStoreCache;
    else delete require.cache[secretStorePath];
    if (previousElectronCache) require.cache[electronPath] = previousElectronCache;
    else delete require.cache[electronPath];
    fs.rmSync(legacyDir, { recursive: true, force: true });
    fs.rmSync(freshDir, { recursive: true, force: true });
  }
});
