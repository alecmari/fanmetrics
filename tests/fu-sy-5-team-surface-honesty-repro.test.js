'use strict';

// FU-SY-5 — failing reproductions only.
//
// These tests drive the team controller's public revoke/unpair behaviour. (The
// retired renderer adapter/handlers cases were removed in the 1.6 W3 cleanup.) They do not contact a relay or touch the live database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { CHANNELS } = require('../electron/ipc-contract');
const { createTeamController } = require('../electron/team/controller');
const { registerTeamHandlers } = require('../electron/team/ipc-handlers');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeConfirmNode(tag = 'div') {
  const attributes = new Map();
  const handlers = new Map();
  const children = [];
  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    parentNode: null,
    children,
    classList: {
      add: (...names) => {
        const current = new Set(node.className.split(/\s+/).filter(Boolean));
        names.forEach((name) => current.add(name));
        node.className = [...current].join(' ');
      },
      remove: (...names) => {
        const removed = new Set(names);
        node.className = node.className.split(/\s+/).filter((name) => name && !removed.has(name)).join(' ');
      },
    },
    setAttribute: (name, value) => attributes.set(name, String(value)),
    getAttribute: (name) => attributes.has(name) ? attributes.get(name) : null,
    appendChild(child) {
      child.parentNode = node;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const index = children.indexOf(child);
      if (index >= 0) children.splice(index, 1);
      child.parentNode = null;
    },
    addEventListener(type, fn) {
      const list = handlers.get(type) || [];
      list.push(fn);
      handlers.set(type, list);
    },
    removeEventListener(type, fn) {
      handlers.set(type, (handlers.get(type) || []).filter((candidate) => candidate !== fn));
    },
    closest(selector) {
      if (selector !== '[data-action]') return null;
      let current = node;
      while (current) {
        if (current.getAttribute && current.getAttribute('data-action') !== null) return current;
        current = current.parentNode;
      }
      return null;
    },
    focus() {},
  };
  return node;
}

function installConfirmDom() {
  const body = makeConfirmNode('body');
  const nodesById = new Map();
  const keydown = [];
  const documentStub = {
    body,
    activeElement: null,
    getElementById: (id) => nodesById.get(id) || null,
    createElement(tag) {
      const node = makeConfirmNode(tag);
      // U1.1-era confirm modal (F-31 fix) accepts Enter only while focus is on the
      // confirm button, so the stub's focus() must actually move activeElement.
      node.focus = () => { documentStub.activeElement = node; };
      let id = '';
      Object.defineProperty(node, 'id', {
        get: () => id,
        set(value) {
          if (id) nodesById.delete(id);
          id = String(value || '');
          if (id) nodesById.set(id, node);
        },
      });
      return node;
    },
    addEventListener(type, fn) {
      if (type === 'keydown') keydown.push(fn);
    },
    removeEventListener(type, fn) {
      if (type !== 'keydown') return;
      const index = keydown.indexOf(fn);
      if (index >= 0) keydown.splice(index, 1);
    },
    dispatchKey(key) {
      keydown.slice().forEach((fn) => fn({ key, preventDefault() {} }));
    },
  };
  globalThis.document = documentStub;
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  return documentStub;
}

function pairedControllerForCopyProbe() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY,
      owner_peer_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    INSERT INTO mesh_org (org_id, owner_peer_id, epoch, payload_json)
    VALUES ('org-fixture', 'device-self', 1, '{"orgName":"Fixture workspace"}');
  `);

  const identity = {
    deviceId: 'device-self',
    deviceLabel: 'This Mac',
    signPub: 'fixture-sign-public-key',
    sealPub: 'fixture-seal-public-key',
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace === 'team' && key === 'session') {
        return { orgId: 'org-fixture', orgPeerId: 'peer-self' };
      }
      return null;
    },
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => identity,
    getActiveEpoch: () => 1,
  };
  const controller = createTeamController({
    secretStore,
    deps: {
      store: { loadSettings: () => ({ teamSyncEnabled: false }) },
      getDbSafe: () => db,
      deviceKeyStore,
      describeRelayConfig: () => ({ ok: false, reason: 'missing', message: 'fixture' }),
    },
  });
  return { controller, db, identity };
}

function controllerWithFailingUnpairCleanup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY,
      owner_peer_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      paired_at TEXT NOT NULL
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      last_seen_at TEXT,
      first_seen_at TEXT NOT NULL,
      is_current_member INTEGER NOT NULL,
      revoked_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    INSERT INTO mesh_org (org_id, owner_peer_id, epoch, payload_json)
    VALUES ('org-fixture', 'device-self', 1, '{"orgName":"Fixture workspace"}');
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', 'device-self', 'org-fixture', 'This Mac', '2026-08-09T00:00:00.000Z');
    INSERT INTO sync_peers
      (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at, payload_json)
    VALUES
      ('device-self', 'org-fixture', 'This Mac', NULL, '2026-08-09T00:00:00.000Z', 1, NULL, '{}');
    CREATE TRIGGER reject_mesh_org_delete BEFORE DELETE ON mesh_org
      BEGIN SELECT RAISE(ABORT, 'fixture mesh cleanup failure'); END;
    CREATE TRIGGER reject_identity_delete BEFORE DELETE ON sync_local_identity
      BEGIN SELECT RAISE(ABORT, 'fixture identity cleanup failure'); END;
    CREATE TRIGGER reject_peer_delete BEFORE DELETE ON sync_peers
      BEGIN SELECT RAISE(ABORT, 'fixture peer cleanup failure'); END;
  `);

  const identity = {
    deviceId: 'device-self',
    deviceLabel: 'This Mac',
    signPub: 'fixture-sign-public-key',
    sealPub: 'fixture-seal-public-key',
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace === 'team' && key === 'session') {
        return { orgId: 'org-fixture', orgPeerId: 'peer-self' };
      }
      return null;
    },
    deleteEntry: async () => { throw new Error('fixture secret cleanup failure'); },
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => identity,
    getActiveEpoch: () => 1,
    clearAll: async () => { throw new Error('fixture key cleanup failure'); },
  };
  const controller = createTeamController({
    secretStore,
    deps: {
      store: {
        loadSettings: () => ({ teamSyncEnabled: false }),
        savePartialSettings: async () => ({ success: true, revision: 1 }),
      },
      getDbSafe: () => db,
      deviceKeyStore,
      describeRelayConfig: () => ({ ok: false, reason: 'missing', message: 'fixture' }),
    },
  });
  return { controller, db };
}

function controllerForUnpairOrdering({ failSecrets = false, failKeys = false, failDb = false, failSettings = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY,
      owner_peer_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      paired_at TEXT NOT NULL
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      last_seen_at TEXT,
      first_seen_at TEXT NOT NULL,
      is_current_member INTEGER NOT NULL,
      revoked_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    INSERT INTO mesh_org (org_id, owner_peer_id, epoch, payload_json)
    VALUES ('org-fixture', 'device-self', 1, '{"orgName":"Fixture workspace"}');
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', 'device-self', 'org-fixture', 'This Mac', '2026-08-09T00:00:00.000Z');
    INSERT INTO sync_peers
      (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at, payload_json)
    VALUES
      ('device-self', 'org-fixture', 'This Mac', NULL, '2026-08-09T00:00:00.000Z', 1, NULL, '{}');
  `);
  if (failDb) {
    db.exec(`
      CREATE TRIGGER reject_mesh_org_delete BEFORE DELETE ON mesh_org
        BEGIN SELECT RAISE(ABORT, 'fixture mesh cleanup failure'); END;
    `);
  }

  const secrets = new Map([
    ['team:session', { orgId: 'org-fixture', orgPeerId: 'peer-self' }],
    ['team:authSession', { access_token: 'fixture-access', refresh_token: 'fixture-refresh' }],
  ]);
  const secretStore = {
    isAvailable: () => true,
    getEntry: (namespace, key) => secrets.get(`${namespace}:${key}`) || null,
    async deleteEntry(namespace, key) {
      if (failSecrets) throw new Error('fixture secret cleanup failure');
      secrets.delete(`${namespace}:${key}`);
    },
  };
  let identity = {
    deviceId: 'device-self',
    deviceLabel: 'This Mac',
    signPub: 'fixture-sign-public-key',
    sealPub: 'fixture-seal-public-key',
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => identity,
    getActiveEpoch: () => identity ? 1 : null,
    async clearAll() {
      if (failKeys) throw new Error('fixture key cleanup failure');
      identity = null;
    },
  };
  const settings = { teamSyncEnabled: true, teamAutoSyncEnabled: false, teamLastSyncAt: 1 };
  const store = {
    loadSettings: () => ({ ...settings }),
    async savePartialSettings(patch) {
      if (failSettings) return { success: false, revision: 1 };
      Object.assign(settings, patch);
      return { success: true, revision: 2 };
    },
  };
  const makeController = () => createTeamController({
    secretStore,
    deps: {
      store,
      getDbSafe: () => db,
      deviceKeyStore,
      describeRelayConfig: () => ({ ok: false, reason: 'missing', message: 'fixture' }),
    },
  });
  const controller = makeController();
  return {
    controller,
    db,
    restart: makeController,
    inspect() {
      const meshRows = ['sync_local_identity', 'sync_peers', 'mesh_org']
        .reduce((total, table) => total + Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n), 0);
      return {
        residualIdentity: identity !== null,
        residualSecrets: secrets.size,
        meshRows,
        residualEnabledSetting: settings.teamSyncEnabled === true,
      };
    },
  };
}

test('FU-SY-5 / SYNC-22: revoke guidance never names a Leave team action that the current screen does not provide', async () => {
  const { controller, db, identity } = pairedControllerForCopyProbe();
  try {
    let observed = null;
    try {
      await controller.revokeMember(identity.deviceId);
    } catch (err) {
      observed = err;
    }
    assert.ok(observed, 'self-revoke must refuse with user-facing guidance');
    assert.doesNotMatch(
      String(observed.message || ''),
      /leave team/i,
      'revoke guidance may reference only a reachable action on the current Team screen',
    );
  } finally {
    db.close();
  }
});

test('FU-SY-5 store hostile / SYNC-22: a failed key wipe cannot strand residual identity behind an unpaired screen with no retry', async () => {
  const fixture = controllerForUnpairOrdering({ failKeys: true });
  try {
    await assert.rejects(
      () => fixture.controller.unpair(),
      (err) => err && err.code === 'E_TEAM_UNPAIR_PARTIAL',
      'the controller must surface the partial cleanup before the renderer refreshes',
    );
    // A fresh controller loses the in-memory lastError. The retry contract must
    // therefore be discoverable from durable residual state, not only from the
    // controller instance that observed the failure.
    const restartedController = fixture.restart();
    const state = fixture.inspect();
    assert.deepEqual(
      {
        paired: restartedController.getStatus().paired,
        residualIdentity: state.residualIdentity,
        meshRows: state.meshRows,
      },
      { paired: false, residualIdentity: true, meshRows: 0 },
      'a partial leave must keep an enabled retry/leave action reachable until the residual device identity is actually cleared',
    );
  } finally {
    fixture.db.close();
    delete globalThis.window;
  }
});

test('FU-SY-5 store hostile / SYNC-22: every partial cleanup ordering retains retry reachability; full cleanup alone removes it', async () => {
  const cases = [
    { name: 'secret deletion fails after keys and SQLite clear', options: { failSecrets: true } },
    { name: 'SQLite identity transaction fails after secrets and keys clear', options: { failDb: true } },
    { name: 'settings persistence fails after secrets, keys, and SQLite clear', options: { failSettings: true } },
    { name: 'all cleanup invariants clear', options: {}, success: true },
  ];
  const observed = [];
  try {
    for (const entry of cases) {
      const fixture = controllerForUnpairOrdering(entry.options);
      let error = null;
      try {
        await fixture.controller.unpair();
      } catch (err) {
        error = err;
      }
      const restartedController = fixture.restart();
      const state = fixture.inspect();
      const residualCleanup = state.residualIdentity
        || state.residualSecrets > 0
        || state.meshRows > 0
        || state.residualEnabledSetting;
      observed.push({
        name: entry.name,
        error: error && error.code,
        residualCleanup,
      });
      fixture.db.close();
    }
  } finally {
    delete globalThis.window;
  }

  assert.deepEqual(
    observed,
    [
      {
        name: 'secret deletion fails after keys and SQLite clear',
        error: 'E_TEAM_UNPAIR_PARTIAL',
        residualCleanup: true,
      },
      {
        name: 'SQLite identity transaction fails after secrets and keys clear',
        error: 'E_TEAM_UNPAIR_PARTIAL',
        residualCleanup: true,
      },
      {
        name: 'settings persistence fails after secrets, keys, and SQLite clear',
        error: 'E_TEAM_UNPAIR_PARTIAL',
        residualCleanup: true,
      },
      {
        name: 'all cleanup invariants clear',
        error: null,
        residualCleanup: false,
      },
    ],
    'each cross-store partial failure needs a reachable retry; only verified total cleanup may remove the leave action',
  );
});

test('FU-SY-5 retry status / SYNC-22: a successful unpair retry clears the prior partial-cleanup error from returned, fresh, and emitted status', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY,
      owner_peer_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      paired_at TEXT NOT NULL
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      last_seen_at TEXT,
      first_seen_at TEXT NOT NULL,
      is_current_member INTEGER NOT NULL,
      revoked_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    INSERT INTO mesh_org (org_id, owner_peer_id, epoch, payload_json)
    VALUES ('org-fixture', 'device-self', 1, '{"orgName":"Fixture workspace"}');
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', 'device-self', 'org-fixture', 'This Mac', '2026-08-09T00:00:00.000Z');
    INSERT INTO sync_peers
      (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at, payload_json)
    VALUES
      ('device-self', 'org-fixture', 'This Mac', NULL, '2026-08-09T00:00:00.000Z', 1, NULL, '{}');
  `);

  const secrets = new Map([
    ['team:session', { orgId: 'org-fixture', orgPeerId: 'peer-self' }],
    ['team:authSession', { access_token: 'fixture-access', refresh_token: 'fixture-refresh' }],
  ]);
  const secretStore = {
    isAvailable: () => true,
    getEntry: (namespace, key) => secrets.get(`${namespace}:${key}`) || null,
    async deleteEntry(namespace, key) {
      secrets.delete(`${namespace}:${key}`);
    },
  };
  let identity = {
    deviceId: 'device-self',
    deviceLabel: 'This Mac',
    signPub: 'fixture-sign-public-key',
    sealPub: 'fixture-seal-public-key',
  };
  let clearAttempts = 0;
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => identity,
    getActiveEpoch: () => identity ? 1 : null,
    async clearAll() {
      clearAttempts += 1;
      if (clearAttempts === 1) throw new Error('fixture transient key cleanup failure');
      identity = null;
    },
  };
  const settings = {
    teamSyncEnabled: true,
    teamAutoSyncEnabled: true,
    teamLastSyncAt: 1,
  };
  const store = {
    loadSettings: () => ({ ...settings }),
    async savePartialSettings(patch) {
      Object.assign(settings, patch);
      return { success: true, revision: clearAttempts + 1 };
    },
  };
  const controller = createTeamController({
    secretStore,
    deps: {
      store,
      getDbSafe: () => db,
      deviceKeyStore,
      describeRelayConfig: () => ({ ok: false, reason: 'missing', message: 'fixture' }),
    },
  });
  const emitted = [];
  controller.onEvent((event) => emitted.push(event));

  try {
    await assert.rejects(
      () => controller.unpair(),
      (err) => err && err.code === 'E_TEAM_UNPAIR_PARTIAL',
      'the first public unpair attempt must report its transient key-store failure',
    );
    assert.equal(controller.getStatus().lastError, 'E_TEAM_UNPAIR_PARTIAL');
    emitted.length = 0;

    const returned = await controller.unpair();
    const fresh = controller.getStatus();
    const finalStatusEvent = emitted.filter((event) => event.type === 'status').at(-1);
    const meshRows = ['sync_local_identity', 'sync_peers', 'mesh_org']
      .reduce((total, table) => total + Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n), 0);

    assert.deepEqual(
      {
        stores: {
          secrets: secrets.size,
          identity: identity !== null,
          meshRows,
          cleanupMarker: settings.teamUnpairCleanupPending,
        },
        returned: {
          paired: returned.paired,
          cleanupPending: returned.cleanupPending,
          lastError: returned.lastError,
        },
        fresh: {
          paired: fresh.paired,
          cleanupPending: fresh.cleanupPending,
          lastError: fresh.lastError,
        },
        emitted: finalStatusEvent && {
          paired: finalStatusEvent.status.paired,
          cleanupPending: finalStatusEvent.status.cleanupPending,
          lastError: finalStatusEvent.status.lastError,
        },
      },
      {
        stores: { secrets: 0, identity: false, meshRows: 0, cleanupMarker: false },
        returned: { paired: false, cleanupPending: false, lastError: null },
        fresh: { paired: false, cleanupPending: false, lastError: null },
        emitted: { paired: false, cleanupPending: false, lastError: null },
      },
      'verified retry success must not retain or emit the stale E_TEAM_UNPAIR_PARTIAL status',
    );
  } finally {
    db.close();
  }
});
