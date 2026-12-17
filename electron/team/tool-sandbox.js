'use strict';

// PLAN-TEAM-SYNC §5.3b (server first, 2026-10-19): the context an owner tool
// runs in when team/bundle-run runs it.
//
//   run({ db, dbPath, filesDir, pin, skipBackup }, fn)
//     fn and EVERYTHING it awaits (AsyncLocalStorage: other work in this
//     process -- a capture, a sweep, the publishers -- keeps its own context)
//     sees:
//       db / dbPath   v2/db getDb() / getDatabasePath() return the PRIVATE
//                     working copy instead of the live database;
//       filesDir      accounts.json, tombstones.json and the artist-tool
//                     intent marker are read and written in this folder (the
//                     working copies), never the live files;
//       pin           { at, token }: nowIso() returns `at` and a tool's undo
//                     token is `token`, so the same tool run twice (on the
//                     working copy, then on the live database once the server
//                     accepted the bundle) writes byte-identical rows;
//       skipBackup    the tool's 'pre-fix' database backup is skipped (the
//                     working copy is disposable; the live re-run backs up);
//       replay        the live re-run of a change the server accepted: a
//                     preview's plan key is not re-checked (rows written since
//                     the preview go with the change, as they would have).
//   With only `pin` set (the live re-run) the live database and files are used.
//
// Outside run() every accessor returns null and nothing changes.

const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

function run(ctx, fn) { return als.run(Object.freeze({ ...(ctx || {}) }), fn); }
function current() { return als.getStore() || null; }

/** The working-copy connection, or null (live). */
function db() { const c = current(); return c && c.db ? c.db : null; }
/** The working-copy file, or null (live). */
function dbPath() { const c = current(); return c && c.dbPath ? c.dbPath : null; }
/** `livePath` (accounts.json, tombstones.json, the intent marker) inside the working folder, or itself. */
function file(livePath) {
  const c = current();
  return c && c.filesDir ? path.join(c.filesDir, path.basename(livePath)) : livePath;
}
/** The pinned tool time, or null. */
function pinnedAt() { const c = current(); return c && c.pin && typeof c.pin.at === 'string' ? c.pin.at : null; }
/** The pinned undo token, or null. */
function pinnedToken() { const c = current(); return c && c.pin && typeof c.pin.token === 'string' ? c.pin.token : null; }
function skipBackup() { const c = current(); return !!(c && c.skipBackup); }
/** True on the live re-run of a change the server already accepted (the preview's counts are not re-checked). */
function replaying() { const c = current(); return !!(c && c.replay); }

module.exports = { run, current, db, dbPath, file, pinnedAt, pinnedToken, skipBackup, replaying };
