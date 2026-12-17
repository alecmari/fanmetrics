'use strict';

// Shared harness for the U1 handler tests (tests/v17-ipc-{calendar,events,tasks}.test.js):
// a fresh migrated DB on disk under the OS temp dir, a fake ipcMain, an
// in-memory secret store and settings store, and an invoke() that calls a
// registered handler the way Electron would (event first, ONE payload).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../../electron/v2/db/migrate');
const { applyPragmas } = require('../../electron/v2/db/pragmas');
const { CHANNELS } = require('../../electron/ipc-contract');
const { registerCalendarHandlers } = require('../../electron/ipc/calendar-handlers');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-ipc-cal-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const NOW = '2026-10-01T15:00:00.000Z';
let n = 0;

function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(BASE, `ipc-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-10-01T00:00:00.000Z';
  for (const [id, name] of [['acc-mel', 'Elias Thorne'], ['acc-delia', 'Delia Marsh']]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, t, t);
  }
  return db;
}

function memSecrets() {
  const ns = {};
  return {
    data: ns,
    getEntry(namespace, key) { return ns[namespace] && ns[namespace][key] ? JSON.parse(JSON.stringify(ns[namespace][key])) : null; },
    async setEntry(namespace, key, entry) { ns[namespace] = ns[namespace] || {}; ns[namespace][key] = JSON.parse(JSON.stringify(entry)); },
    async deleteEntry(namespace, key) { if (ns[namespace]) delete ns[namespace][key]; },
  };
}

function memSettings(initial = {}) {
  let s = { ...initial };
  return {
    get value() { return s; },
    loadSettings() { return JSON.parse(JSON.stringify(s)); },
    async savePartialSettings(patch) { s = { ...s, ...patch }; return { success: true }; },
  };
}

/**
 * @param {object} [opts]
 *   validateSender, deps (merged over the defaults), db
 */
function harness(opts = {}) {
  const db = opts.db || freshDb();
  const handle = new Map();
  const ipcMain = {
    handle(ch, fn) { if (handle.has(ch)) throw new Error(`twice: ${ch}`); handle.set(ch, fn); },
    on() { throw new Error('calendar handlers register no ipcMain.on'); },
  };
  const secretStore = memSecrets();
  const settingsStore = memSettings(opts.settings);
  const deps = { db, now: () => NOW, secretStore, settingsStore, writeRefusal: () => null, ...(opts.deps || {}) };
  registerCalendarHandlers({ ipcMain, CHANNELS, validateSender: opts.validateSender || (() => {}), deps });
  const invoke = (ch, payload, event = { senderFrame: {}, sender: {} }) => {
    const fn = handle.get(ch);
    if (!fn) throw new Error(`no handler for ${ch}`);
    return fn(event, payload);
  };
  return { db, handle, invoke, deps, secretStore, settingsStore, CHANNELS };
}

module.exports = { harness, freshDb, memSecrets, memSettings, NOW, CHANNELS };
