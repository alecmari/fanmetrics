'use strict';

// PLAN-TEAM-SYNC §5.3b: the durable JOURNAL of the one owner-tool bundle in
// flight on this computer (merge artists, move an account, move pitches, and
// the Undo of those).
//
// Written (atomic rename, file AND directory fsync'd) BEFORE the tool runs and
// updated before the one bundle_commit, so a quit, crash or power cut at any
// point resumes from it (team/bundle-run resumeBundle):
//   { version, changeId, tool, args, label, by, phase, accountIds, artistOf,
//     services, held: [local partitions], pin: { at, token }, work: { dir, dbFile },
//     heads: [the heads sent], built: [what was built], tried, createdAt, updatedAt }
// Server first (2026-10-19): the tool runs on a PRIVATE working copy (work.dir)
// and the live database is changed only once the server accepted the bundle.
// phase: 'prepared'   the working copy may hold the tool's change; nothing was
//                     sent and the live database is untouched: delete the copy
//        'committing' the bundle was (or is being) sent: ask the server
//        'unknown'    sent, the answer never came: ask the server when online
//        'applying'   the server accepted it; the live database is being changed
//
// While a journal exists every partition it lists is HELD on this Mac: own
// captures, the base publisher and the service receiver leave it alone.
// A journal that exists but cannot be read is NEVER treated as empty: read()
// throws E_BUNDLE_JOURNAL_CORRUPT, nothing is overwritten, and every partition
// counts as held (covers() is true).

const fs = require('fs');
const path = require('path');

const VERSION = 1;
const PHASES = Object.freeze(['prepared', 'committing', 'unknown', 'applying']);

function corrupt(what, err) {
  const e = new Error(`${what} could not be read (${err && err.message ? err.message : 'unreadable'}); nothing was changed`);
  e.code = 'E_BUNDLE_JOURNAL_CORRUPT';
  return e;
}

function durableWrite(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try {
    const dfd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch (_) { /* a directory fsync is not available everywhere; the rename stands */ }
}

function validDoc(o) {
  return !!(o && typeof o === 'object' && o.version === VERSION && typeof o.changeId === 'string' && o.changeId
    && PHASES.includes(o.phase) && Array.isArray(o.held));
}

/**
 * createBundleJournal({ file?, now? }) -> {
 *   read()  -> doc | null    (throws E_BUNDLE_JOURNAL_CORRUPT)
 *   write(doc), update(patch | fn) -> doc, clear()
 *   covers(localPartition) -> bool, file }
 * file null: kept in memory (tests and a Mac without userData only).
 */
function createBundleJournal({ file = null, now = () => Date.now() } = {}) {
  let memDoc = null;

  function read() {
    if (!file) return memDoc ? JSON.parse(JSON.stringify(memDoc)) : null;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw corrupt('The record of the reorganisation being shared', err);
    }
    let o;
    try { o = JSON.parse(text); } catch (err) { throw corrupt('The record of the reorganisation being shared', err); }
    if (!validDoc(o)) throw corrupt('The record of the reorganisation being shared', new Error('unexpected contents'));
    return o;
  }

  function write(doc) {
    const o = { ...doc, version: VERSION, updatedAt: new Date(now()).toISOString() };
    if (!o.createdAt) o.createdAt = o.updatedAt;
    if (!validDoc(o)) throw Object.assign(new Error('refusing to write an invalid bundle journal'), { code: 'E_BUNDLE_JOURNAL_INVALID' });
    if (!file) { memDoc = JSON.parse(JSON.stringify(o)); return o; }
    durableWrite(file, JSON.stringify(o, null, 2));
    return o;
  }

  function update(patch) {
    const cur = read();
    if (!cur) throw Object.assign(new Error('no bundle in flight'), { code: 'E_BUNDLE_NONE' });
    const next = typeof patch === 'function' ? patch(JSON.parse(JSON.stringify(cur))) : { ...cur, ...patch };
    return write(next);
  }

  function clear() {
    memDoc = null;
    if (!file) return;
    fs.rmSync(file, { force: true });
    try {
      const dfd = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    } catch (_) { /* best effort */ }
  }

  function covers(localPartition) {
    let doc;
    try { doc = read(); } catch (_) { return true; } // unreadable: everything stays held
    if (!doc) return false;
    return doc.held.includes(localPartition);
  }

  return Object.freeze({ read, write, update, clear, covers, file });
}

let _default = null;
function defaultJournal() {
  if (_default) return _default;
  let file = null;
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') file = path.join(app.getPath('userData'), 'team', 'bundle-journal.json');
  } catch (_) { file = null; }
  _default = createBundleJournal({ file });
  return _default;
}
// Tests only.
function _setDefaultJournal(j) { _default = j || null; }

module.exports = { createBundleJournal, defaultJournal, _setDefaultJournal, durableWrite, PHASES };
