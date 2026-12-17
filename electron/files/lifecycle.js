'use strict';

// Files on disk over time (PLAN-1.7 §11.2 / §11.5). 1.7 Files engine
// 2026-10-01. The intake engine runs every function here on its one-per-Mac
// queue, so no drop lands between a purge's confirm and its unlink.
//
// purgeAtIdle(env, { idle })            -> { ok, reason?, purgedItems, purgedVersions, unlinked, kept }
// sweepOrphans(env, { olderThanMs? })   -> { ok, removedBlobs, removedTemp, removedStaged, unknown }
// diskIntegrity(env)                    -> { ok, missing: [{ sha256, storedPath }], orphans: [relPath], unknown: [relPath] }
//                                          (a symlink in the blob tree is unknown, and a row it stands in for is missing)
// cleanTemp(env)                        -> number   (every in-flight copy left by a quit; only safe at launch)
//
// env = { db, filesRoot, intakeRoot, now() }
//
// RULES
//   * Recently Deleted: only items deleted more than 30 days ago (the
//     boundary is owner decision F9), only at idle.
//     The refcount and row deletes are one transaction (write model purgeDue
//     + confirmUnlinked); the unlink happens only after that commit. A crash
//     in between leaves an orphan blob, never a row without its bytes.
//   * The orphan sweep removes only blobs with NO files row AND older than
//     24 h by the real clock (an in-flight add renames its blob in before its
//     row commits).
//     A file whose name is not a fingerprint is never touched (someone put it
//     there by hand): it is reported as unknown.
//   * A row whose blob is missing is reported, never deleted.

const fs = require('fs');
const path = require('path');
const W = require('../v2/write-models/files');

const ORPHAN_AGE_MS = 24 * 3600e3;
const SHA_NAME = /^[0-9a-f]{64}$/;

function inside(root, rel) {
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(path.resolve(root) + path.sep)) throw new Error('Path escapes the app folder.');
  return abs;
}

/**
 * inside(), plus every folder between `root` and the file must be a real
 * folder (not a symlink): a swapped files/<aa>/<bb> or files-intake/staged
 * can't redirect a rename or an unlink outside userData. Folders not made
 * yet are fine (mkdir makes real ones).
 */
async function insideReal(root, rel) {
  const abs = inside(root, rel);
  let dir = path.resolve(root);
  for (const part of path.relative(dir, path.dirname(abs)).split(path.sep).filter(Boolean)) {
    dir = path.join(dir, part);
    let st;
    try { st = await fs.promises.lstat(dir); } catch (e) { if (e.code === 'ENOENT') break; throw e; }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Path escapes the app folder.');
  }
  return abs;
}

async function _unlinkQuiet(abs) {
  try { await fs.promises.unlink(abs); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

async function _ls(dir) {
  try { return await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

/** Every blob path under filesRoot/<aa>/<bb>/ (relative); anything there that isn't a regular file goes in `odd`. */
async function _blobs(filesRoot, odd = []) {
  const out = [];
  for (const a of await _ls(filesRoot)) {
    if (!a.isDirectory() || !/^[0-9a-f]{2}$/.test(a.name)) continue;
    for (const b of await _ls(path.join(filesRoot, a.name))) {
      if (!b.isDirectory() || !/^[0-9a-f]{2}$/.test(b.name)) continue;
      for (const f of await _ls(path.join(filesRoot, a.name, b.name))) {
        if (f.isFile()) out.push({ rel: `${a.name}/${b.name}/${f.name}`, name: f.name, prefix: `${a.name}${b.name}` });
        else odd.push(`${a.name}/${b.name}/${f.name}`); // a symlink or folder: never "present", never touched
      }
    }
  }
  return out;
}

async function purgeAtIdle(env, { idle } = {}) {
  const ctx = { db: env.db, now: env.now() };
  const r = W.purgeRecentlyDeleted({ idle }, ctx);
  if (!r.ok) return { ok: false, reason: r.reason, purgedItems: 0, purgedVersions: 0, unlinked: 0, kept: 0 };
  let unlinked = 0;
  let kept = 0;
  for (const b of r.blobs) {
    const c = W.confirmUnlinked({ sha256: b.sha256 }, ctx); // commits the row delete first
    if (!c.unlink) { kept += 1; continue; }
    if (await _unlinkQuiet(await insideReal(env.filesRoot, c.storedPath))) unlinked += 1;
  }
  return { ok: true, purgedItems: r.purgedItems, purgedVersions: r.purgedVersions, unlinked, kept };
}

async function _oldEnough(abs, nowMs, olderThanMs) {
  try { return nowMs - (await fs.promises.lstat(abs)).mtimeMs >= olderThanMs; } catch (_) { return false; }
}

async function sweepOrphans(env, { olderThanMs = ORPHAN_AGE_MS } = {}) {
  // File times are on the real clock, so the age is too (never the injected
  // now(): a caller's future now() must not make a seconds-old blob look old).
  const nowMs = Date.now();
  const known = env.db.prepare('SELECT 1 FROM files WHERE sha256 = ?');
  let removedBlobs = 0;
  const unknown = [];
  for (const b of await _blobs(env.filesRoot, unknown)) {
    if (!SHA_NAME.test(b.name) || !b.name.startsWith(b.prefix)) { unknown.push(b.rel); continue; }
    if (known.get(b.name)) continue;
    const abs = inside(env.filesRoot, b.rel);
    if (await _oldEnough(abs, nowMs, olderThanMs) && await _unlinkQuiet(abs)) removedBlobs += 1;
  }
  // Leftover copies and staged files nobody is waiting for, past the same age.
  let removedTemp = 0;
  for (const f of await _ls(path.join(env.intakeRoot, 'tmp'))) {
    const abs = path.join(env.intakeRoot, 'tmp', f.name);
    if (f.isFile() && await _oldEnough(abs, nowMs, olderThanMs) && await _unlinkQuiet(abs)) removedTemp += 1;
  }
  const waiting = new Set(env.db.prepare("SELECT staged_path FROM intake_queue WHERE status IN ('pending', 'not_added')").all().map((r) => r.staged_path));
  let removedStaged = 0;
  for (const f of await _ls(path.join(env.intakeRoot, 'staged'))) {
    const rel = `staged/${f.name}`;
    const abs = path.join(env.intakeRoot, 'staged', f.name);
    if (f.isFile() && !waiting.has(rel) && await _oldEnough(abs, nowMs, olderThanMs) && await _unlinkQuiet(abs)) removedStaged += 1;
  }
  return { ok: true, removedBlobs, removedTemp, removedStaged, unknown };
}

async function diskIntegrity(env) {
  const unknown = [];
  const onDisk = new Set((await _blobs(env.filesRoot, unknown)).map((b) => b.rel));
  const missing = [];
  const rows = env.db.prepare('SELECT sha256, stored_path FROM files WHERE purge_pending_at IS NULL').all();
  const known = new Set();
  for (const r of rows) {
    known.add(r.stored_path);
    if (!onDisk.has(r.stored_path)) {
      // A row outside the <aa>/<bb> layout: present only as a regular file
      // reached through real folders (a symlink anywhere is not the bytes).
      try { if ((await fs.promises.lstat(await insideReal(env.filesRoot, r.stored_path))).isFile()) continue; } catch (_) { /* missing */ }
      missing.push({ sha256: r.sha256, storedPath: r.stored_path });
    }
  }
  const pending = new Set(env.db.prepare('SELECT stored_path FROM files WHERE purge_pending_at IS NOT NULL').all().map((r) => r.stored_path));
  const orphans = [];
  for (const rel of onDisk) {
    if (known.has(rel) || pending.has(rel)) continue;
    (SHA_NAME.test(path.basename(rel)) ? orphans : unknown).push(rel);
  }
  return { ok: missing.length === 0 && orphans.length === 0 && unknown.length === 0, missing, orphans, unknown };
}

/** At launch, before the queue runs: every .part is a copy a quit interrupted. */
async function cleanTemp(env) {
  let n = 0;
  for (const f of await _ls(path.join(env.intakeRoot, 'tmp'))) {
    if (f.isFile() && await _unlinkQuiet(path.join(env.intakeRoot, 'tmp', f.name))) n += 1;
  }
  return n;
}

module.exports = { purgeAtIdle, sweepOrphans, diskIntegrity, cleanTemp, inside, insideReal, ORPHAN_AGE_MS };
