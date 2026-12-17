'use strict';

// electron/v2/db/backup.js
//
// Database backup helper for the Health screen's "Fix bad data" flow.
//
// Design note — backup mechanism:
//   The spec references better-sqlite3's db.backup(dest), which returns an async
//   Promise. This project uses the Node.js built-in `node:sqlite` (DatabaseSync),
//   which does NOT expose a .backup() method. Instead we use SQLite's
//   `VACUUM INTO <dest>` statement, which is the canonical way to produce a
//   clean, defragmented point-in-time copy of a live SQLite database from within
//   node:sqlite. The function wraps this in a resolved Promise to fulfill the
//   async contract the spec requires, keeping callers agnostic of the driver.
//
// Prune policy:
//   After each successful backup we prune to the newest 10 backups in the
//   directory. Pruning errors are logged but never propagate — keeping old backups
//   is better than failing a mutation due to a filesystem hiccup.
//
// Retention policy (pre-migration):
//   Every app boot with ≥1 pending migration writes one `<stamp>-pre-migration.sqlite`
//   snapshot. Each snapshot is a full VACUUM INTO copy of the database, so ten of
//   them is ten whole databases on disk (2.0 GB on the owner's machine). The generic
//   10-file cap above does not help: a run of ordinary backups pushes nothing out
//   until the directory itself has 10 entries, and pre-migration copies are the
//   largest and least individually useful of them — only the most recent handful
//   are plausible restore targets.
//
//   So, immediately after a NEW pre-migration backup has been written and verified,
//   we keep the newest MAX_PRE_MIGRATION_BACKUPS (3) files whose names match the
//   exact pattern this module itself writes for that tag, and delete the rest.
//   Everything about the pass is deliberately narrow:
//     - it runs only on the pre-migration tag, and only after `ok:true`, so a run
//       that failed to produce a replacement never removes an existing snapshot;
//     - it only ever considers entries inside the app-owned <dbDir>/backups/
//       directory that match /^\d{8}-\d{6}-pre-migration(-\d{4})?\.sqlite$/ —
//       manual/data-fix backups, any other .sqlite, and hand-made files (e.g.
//       *.bak) are structurally out of reach;
//     - it never follows symlinks: directory entries are read with file types
//       (lstat semantics) and anything that is not a regular file is skipped;
//     - every failure is caught and logged. Retention must never abort or fail a
//       migration — an undeleted file costs disk, an aborted migration costs data.
//
// Never throws: all exported functions return result objects and catch internally.

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { getDbSafe } = require('./helpers/db-safe');

const MAX_BACKUPS = 10;

// How many `<stamp>-pre-migration.sqlite` snapshots to keep. Mirrors the
// MAX_BACKUPS module-constant convention above (no setting, no UI).
const MAX_PRE_MIGRATION_BACKUPS = 3;

const PRE_MIGRATION_TAG = 'pre-migration';

// Exactly the shape backupDatabase() writes for the pre-migration tag:
// <YYYYMMDD>-<HHmmss>-pre-migration.sqlite, optionally with the -NNNN
// same-second sequence suffix. Anything else is not ours and is never touched.
const PRE_MIGRATION_FILE_RE = /^\d{8}-\d{6}-pre-migration(-\d{4})?\.sqlite$/;

// 1.6 B5 (owner 2026-09-30): nightly automatic backups, keep the newest 14.
// The keep rule only ever matches this exact nightly shape; pre-migration,
// manual, data-fix and pre-restore copies are structurally out of its reach.
const NIGHTLY_TAG = 'nightly';
const MAX_NIGHTLY_BACKUPS = 14;
const NIGHTLY_FILE_RE = /^\d{8}-\d{6}-nightly(-\d{4})?\.sqlite$/;
// The safety copy Restore makes of the current database before swapping. Its
// own keep rule: every copy younger than PRE_RESTORE_KEEP_DAYS is kept, and of
// the older ones the newest MAX_PRE_RESTORE_BACKUPS; the one just made is never
// a candidate (fix16 critic C5: the class had no rule and grew without bound).
// Age, not count, governs the recent window: hunting for the right restore
// point (restore, relaunch, restore another) makes a safety copy per try, and
// each of those after the first only duplicates an old copy. A count-only rule
// let those duplicates evict the FIRST safety copy, the only one holding the
// data that was live before the hunt began (fix16 critic C5b).
const PRE_RESTORE_TAG = 'pre-restore';
const PRE_RESTORE_FILE_RE = /^(\d{8}-\d{6})-pre-restore(-\d{4})?\.sqlite$/;
const MAX_PRE_RESTORE_BACKUPS = 3;
const PRE_RESTORE_KEEP_DAYS = 14;
// The copy every self-service fix tool (correct a number, merge, move, delete
// pitch rows) takes before it writes. Undo of those tools can refuse and point
// the owner at this copy, so it is governed by its OWN keep rule and is never
// evicted by the generic 10-file cap: keep the newest MIN_PRE_FIX_BACKUPS, or
// every one younger than PRE_FIX_KEEP_DAYS, whichever keeps more — and never
// one an un-undone tool journal entry still names (data_change_log '@backup').
const PRE_FIX_TAG = 'pre-fix';
const PRE_FIX_FILE_RE = /^(\d{8}-\d{6})-pre-fix(-\d{4})?\.sqlite$/;
const MIN_PRE_FIX_BACKUPS = 30;
const PRE_FIX_KEEP_DAYS = 90;
// The copy runDataRepairs() takes before a pending one-shot data repair. A
// repair that keeps failing retries (and copies) on every boot, so this class
// has its own small keep rule and never touches the generic slots (fix16
// backup-migrate-r2-5).
const PRE_REPAIR_TAG = 'pre-repair';
const PRE_REPAIR_FILE_RE = /^\d{8}-\d{6}-pre-repair(-\d{4})?\.sqlite$/;
const MAX_PRE_REPAIR_BACKUPS = 3;
// 1.8 sync safety net: the copy taken right before the app applies a team
// update ("Before team update" in the Restore sheet). Its own keep rule — the
// newest MAX_PRE_APPLY_BACKUPS — and never the generic cap's to evict. Each
// copy carries a JSON sidecar `<name>.json` naming the team heads it preceded
// ({ heads:[{ serverKey, localPartition, seq, sha256 }], role, appVersion, at }),
// so restoring it can remember which team update was undone. The sidecar is
// removed together with its copy.
const PRE_APPLY_TAG = 'pre-apply';
const PRE_APPLY_FILE_RE = /^\d{8}-\d{6}-pre-apply(-\d{4})?\.sqlite$/;
const PRE_APPLY_SIDECAR_SUFFIX = '.json';
const MAX_PRE_APPLY_BACKUPS = 10;
// 1.8.4 collector mode: the copy taken right before a scheduled sweep on the
// collector Mac ("Before a sweep" in the Restore sheet). Its own keep rule —
// the newest MAX_PRE_SWEEP_BACKUPS — and never the generic cap's to evict.
// A database-only verified copy, like every other kind here.
const PRE_SWEEP_TAG = 'pre-sweep';
const PRE_SWEEP_FILE_RE = /^\d{8}-\d{6}-pre-sweep(-\d{4})?\.sqlite$/;
const MAX_PRE_SWEEP_BACKUPS = 7;
// Plain-English names the UI shows for a backup kind (where the kind needs one).
const BACKUP_KIND_LABELS = Object.freeze({ [PRE_APPLY_TAG]: 'Before team update', [PRE_SWEEP_TAG]: 'Before a sweep' });
// backupDatabase() writes under this suffix and renames into place only once
// the copy is a whole SQLite file, so a crash mid-VACUUM never leaves a
// truncated copy under a name the Restore sheet lists (fix16 r1-3).
const PARTIAL_FILE_RE = /^\d{8}-\d{6}-.+\.sqlite\.partial$/;
const STALE_PARTIAL_MS = 60 * 60 * 1000;

// Sidecars SQLite may leave beside a database file. VACUUM INTO produces a
// single closed, checkpointed file, so in practice these never exist for a
// backup — but if a crash ever leaves one behind we remove it together with the
// snapshot it belongs to, and only ever by exact base-name match.
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'];

// ── Internal helpers ──────────────────────────────────────────────────────────

// Return <dbDir>/backups — does NOT create it.
function _backupDir(db) {
  // db.name is the absolute path to the open SQLite file when using node:sqlite
  // DatabaseSync. Use getDatabasePath() from the connection module as fallback.
  let dbFile = null;
  try {
    const { getDatabasePath } = require('./index');
    dbFile = getDatabasePath();
  } catch (_) {}
  // node:sqlite's DatabaseSync exposes the path via db.open (undocumented) or we
  // fall back to parsing db.prepare('PRAGMA database_list').get().file.
  if (!dbFile) {
    try {
      const row = db.prepare('PRAGMA database_list').get();
      dbFile = row && row.file ? row.file : null;
    } catch (_) {}
  }
  if (!dbFile) return null;
  return path.join(path.dirname(dbFile), 'backups');
}

// ISO-like timestamp without colons (filesystem-safe): YYYYMMDD-HHmmss
function _timestamp(nowMs) {
  const now = Number.isFinite(nowMs) ? new Date(nowMs) : new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    now.getFullYear() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    '-' +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds())
  );
}

// Monotonic counter appended to the filename when two backups happen within the
// same second — prevents VACUUM INTO "output file already exists" errors.
let _backupSeq = 0;

// Every backup filename this module writes: <YYYYMMDD>-<HHmmss>-<tag>[-NNNN].sqlite.
// The optional -NNNN is the same-second sequence suffix backupDatabase() appends;
// an absent suffix means the first write of that second.
const BACKUP_FILE_RE = /^(\d{8}-\d{6})-(.+?)(?:-(\d{4}))?\.sqlite$/;

// The edition host's safety copies, kept in <userData>/editions/demotion-backups
// (written by edition-sync-service backupBeforeReader). Name shape:
// before-<reader|rejoin|org-switch>-<ISO stamp with : and . as ->[-label].sqlite
const DEMOTION_FILE_RE = /^before-(reader|rejoin|org-switch)-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-[^\\/]*)?\.sqlite$/;

// The demotion-backups folder that sits beside a backups folder.
function demotionBackupDir(backupDir) {
  return backupDir ? path.join(path.dirname(path.resolve(backupDir)), 'editions', 'demotion-backups') : null;
}

// Order backup filenames newest-first by their PARSED components rather than
// lexicographically. The zero-padded YYYYMMDD-HHmmss prefix is chronological,
// but a plain string sort ranks "<stamp>-<tag>.sqlite" AFTER
// "<stamp>-<tag>-0002.sqlite" (because '-' < '.') — i.e. it calls the FIRST
// write of a second the newest, so a cap-driven prune evicts the NEWER of two
// same-second snapshots. Single definition, shared by both prune passes below.
//
// A name that does not parse keeps its raw name as the ordering key, which
// reproduces the previous lexicographic placement for anything that is not
// ours (the stamp is a fixed-width prefix, so stamp-vs-name comparisons agree
// with full-name comparisons).
function _orderBackupsNewestFirst(names) {
  return names
    .map((name) => {
      const m = BACKUP_FILE_RE.exec(name);
      return { name, stamp: m ? m[1] : name, seq: m && m[3] ? parseInt(m[3], 10) : 1 };
    })
    .sort((a, b) => {
      if (a.stamp !== b.stamp) return a.stamp < b.stamp ? 1 : -1;
      if (a.seq !== b.seq) return b.seq - a.seq;
      // Same stamp and sequence (different tags): keep the lexicographic
      // tie-break the callers had before.
      if (a.name === b.name) return 0;
      return a.name < b.name ? 1 : -1;
    })
    .map((e) => e.name);
}

// Newest candidate by on-disk mtime. Uses lstat and skips anything that is not
// a regular file, so a symlink is never followed. Returns null when nothing can
// be statted. Ties resolve to the caller's FIRST entry, so passing an
// already-newest-first list makes an all-equal-mtimes filesystem a no-op.
function _newestByMtime(backupDir, names) {
  let bestName = null;
  let bestMs = -Infinity;
  for (const name of names) {
    try {
      const st = fs.lstatSync(path.join(backupDir, name));
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (st.mtimeMs > bestMs) {
        bestMs = st.mtimeMs;
        bestName = name;
      }
    } catch (_) {
      // Unreadable: we cannot prove this is the newest, so it stays a candidate.
    }
  }
  return bestName;
}

// Every class with its own keep rule is out of the generic cap's reach, so one
// class can never evict another (fix16 backup-migrate-r1-1 / r2-5: ten manual
// or pre-repair copies used to delete every pre-migration copy).
function _isExemptFromGenericCap(name) {
  return NIGHTLY_FILE_RE.test(name) || PRE_RESTORE_FILE_RE.test(name) || PRE_FIX_FILE_RE.test(name)
    || PRE_MIGRATION_FILE_RE.test(name) || PRE_REPAIR_FILE_RE.test(name) || PRE_APPLY_FILE_RE.test(name)
    || PRE_SWEEP_FILE_RE.test(name);
}

// Local-time ms of a "<YYYYMMDD>-<HHmmss>" stamp; NaN when it does not parse.
function _stampMs(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(String(stamp || ''));
  if (!m) return NaN;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

// Basenames of pre-fix backups that a tool journal entry which has NOT been
// undone still names. Fail-safe: any error returns null, and a null set means
// "cannot prove anything is unreferenced", so the caller deletes nothing.
function _referencedBackupNames(db) {
  if (!db) return new Set();
  try {
    const ready = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'data_change_log'").get();
    if (!ready) return new Set();
    const rows = db.prepare(`SELECT l.new_value AS v FROM data_change_log l
      WHERE l.row_id = '@backup' AND l.column_name = 'backup'
        AND NOT EXISTS (SELECT 1 FROM data_change_log u WHERE u.change = l.change || '_undo')`).all();
    return new Set(rows.map((r) => path.basename(String(r.v || ''))).filter(Boolean));
  } catch (err) {
    log.warn('[backup] could not read backup references:', err && err.message);
    return null;
  }
}

/**
 * Pre-fix keep rule: the newest MIN_PRE_FIX_BACKUPS, plus every pre-fix copy
 * younger than PRE_FIX_KEEP_DAYS, plus every copy an un-undone tool journal
 * entry names, plus the one just written. Everything else of exactly the
 * pre-fix shape is removed. Never throws.
 */
function applyPreFixRetention(backupDir, { db = null, nowMs = Date.now(), justWrittenPath = null } = {}) {
  const out = { deleted: 0, kept: 0 };
  try {
    const referenced = _referencedBackupNames(db);
    if (referenced === null) return out;
    const justWritten = justWrittenPath ? path.basename(justWrittenPath) : null;
    const files = _orderBackupsNewestFirst(fs.readdirSync(backupDir, { withFileTypes: true })
      .filter((e) => e.isFile() && PRE_FIX_FILE_RE.test(e.name)).map((e) => e.name));
    const cutoff = nowMs - PRE_FIX_KEEP_DAYS * 86400000;
    files.forEach((name, i) => {
      const ms = _stampMs(PRE_FIX_FILE_RE.exec(name)[1]);
      const keep = i < MIN_PRE_FIX_BACKUPS || !(ms < cutoff) || referenced.has(name) || name === justWritten;
      if (keep) { out.kept += 1; return; }
      try {
        fs.unlinkSync(path.join(backupDir, name));
        out.deleted += 1;
      } catch (err) {
        log.warn('[backup] could not delete old pre-fix backup:', name, err.message);
      }
    });
  } catch (err) {
    log.warn('[backup] pre-fix retention pass failed:', err && err.message);
  }
  return out;
}

// Prune: keep only the newest MAX_BACKUPS files in backupDir, ranked by the
// parsed (stamp, sequence) ordering above rather than by raw name.
//
// `justWrittenPath`, when given, is the snapshot backupDatabase() just wrote and
// verified for THIS run; its basename is unconditionally excluded from deletion,
// exactly the way _applyPreMigrationRetention honours the same anchor. Without
// it a backwards clock step (DST fall-back, timezone change, NTP step) ranks the
// fresh snapshot oldest, so the generic cap could delete the very file the call
// is about — and backupDatabase() would still return { ok:true, path } naming a
// file that no longer exists, which migrate.js only logs. If excluding it means
// MAX_BACKUPS+1 files remain, that is fine and correct.
function _pruneBackups(backupDir, justWrittenPath = null) {
  const justWrittenName = justWrittenPath ? path.basename(justWrittenPath) : null;
  try {
    const files = _orderBackupsNewestFirst(
      fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite'))
    );

    // 1.6 B5: nightly copies are governed by their own keep-14 rule, pre-fix
    // copies by applyPreFixRetention, and pre-restore safety copies are never
    // capped here, so none of them counts toward (or can be evicted by) the
    // generic cap.
    let toDelete = files.filter((f) => !_isExemptFromGenericCap(f)).slice(MAX_BACKUPS);
    if (justWrittenName) {
      toDelete = toDelete.filter((f) => f !== justWrittenName);
    }
    for (const f of toDelete) {
      try {
        fs.unlinkSync(path.join(backupDir, f));
      } catch (unlinkErr) {
        log.warn('[backup] could not delete old backup:', f, unlinkErr.message);
      }
    }
  } catch (pruneErr) {
    log.warn('[backup] prune pass failed:', pruneErr.message);
  }
}

// SQLite database files begin with this exact 16-byte magic header. Reading it
// is cheap (one open + one 16-byte read) and lets retention tell a real
// snapshot apart from a truncated one left behind by a crash mid-VACUUM.
const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';

// Fail-safe validity check: true only when the file opens, reads a full
// 16-byte header, and that header is the exact SQLite magic. Any error
// (missing file, permission denied, short read, mid-write file, etc.) is
// treated as "cannot prove this is a valid snapshot" and returns false —
// never throws, and false never triggers a delete on its own.
function _looksLikeValidSqlite(filePath) {
  let fd;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return false;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    if (bytesRead < 16) return false;
    return buf.toString('latin1') === SQLITE_HEADER_MAGIC;
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

// Retention: keep only the newest `keep` pre-migration snapshots in backupDir.
//
// Only files matching PRE_MIGRATION_FILE_RE are candidates, and only regular
// files (symlinks and directories are skipped without being read or followed).
//
// `justWrittenPath`, when given, is the snapshot backupDatabase() just wrote
// and verified for THIS run. Its basename is unconditionally excluded from
// deletion — ranking is purely by parsed local-time stamp, so a backwards
// clock step (DST fall-back, timezone change, NTP step) could otherwise rank
// the just-written file oldest and delete the one snapshot this run's caller
// (e.g. a migration about to run) actually needs. If excluding it means
// keep+1 files remain, that is fine and correct.
//
// When `justWrittenPath` is NULL — the on-demand storage:pruneBackups pass,
// which is not paired with a fresh backup — there is no anchor, so the same
// backwards clock step would let a manual prune delete the snapshot that is
// ACTUALLY newest simply because its name-stamp ranks oldest. The candidate
// with the newest on-disk mtime is therefore exempted from deletion instead.
// Stamp ranking still orders everything else, so at most one extra file
// survives, and only when disk order and name order actually disagree.
//
// Every OTHER candidate must pass a SQLite header check before it may consume
// a keep slot — see _looksLikeValidSqlite above. A candidate that fails the
// check (e.g. truncated by a crash mid-VACUUM) is never deleted and never
// counted toward the keep budget: it is left in place and logged at warn,
// because the safe direction on "can't prove it's ours-and-garbage" is to
// leave it, not delete it.
//
// Returns a small summary for logging/tests; never throws.
function _applyPreMigrationRetention(backupDir, keep = MAX_PRE_MIGRATION_BACKUPS, justWrittenPath = null, { dryRun = false } = {}) {
  const summary = { scanned: 0, kept: 0, deleted: 0, skipped: 0, failed: 0, invalid: 0 };
  const limit = Number.isInteger(keep) && keep >= 0 ? keep : MAX_PRE_MIGRATION_BACKUPS;
  const justWrittenName = justWrittenPath ? path.basename(justWrittenPath) : null;

  let entries;
  try {
    entries = fs.readdirSync(backupDir, { withFileTypes: true });
  } catch (readErr) {
    log.warn('[backup] pre-migration retention: could not read backups dir:', readErr.message);
    return summary;
  }

  const candidates = [];
  for (const entry of entries) {
    if (!PRE_MIGRATION_FILE_RE.test(entry.name)) continue;
    summary.scanned++;
    // withFileTypes uses lstat semantics: a symlink reports isSymbolicLink(),
    // never isFile(). Skipping non-regular files means we never follow a link
    // out of the app-owned backups directory.
    if (!entry.isFile() || entry.isSymbolicLink()) {
      summary.skipped++;
      continue;
    }
    candidates.push(entry.name);
  }

  // Only candidates that can be proven to be an intact SQLite snapshot may
  // consume a keep slot. The just-written file was already verified
  // (non-empty, statted) by backupDatabase() immediately before this call, so
  // it is trusted without re-reading it here and is always countable.
  const countable = [];
  for (const name of candidates) {
    if (name === justWrittenName) {
      countable.push(name);
      continue;
    }
    if (_looksLikeValidSqlite(path.join(backupDir, name))) {
      countable.push(name);
    } else {
      summary.invalid++;
      if (!dryRun) {
        log.warn(
        '[backup] pre-migration retention: candidate failed SQLite header check, leaving in place and not counting it toward the keep budget:',
        name
        );
      }
    }
  }

  // Order by the name's own parsed (stamp, sequence) components rather than
  // lexicographically — see _orderBackupsNewestFirst above for why a plain
  // string sort inverts same-second writes.
  const newestFirst = _orderBackupsNewestFirst(countable);
  // The keep budget counts schema HEADS, not files (fix16 backup-migrate-r2-1).
  // A migration that keeps failing takes a copy at the same head on every
  // boot; counting files would rotate the one copy from before the upgrade
  // out after three launches. Only the newest copy of each head is kept (an
  // older copy at the same head holds the same schema and older data), for the
  // newest `limit` heads. A copy whose head cannot be read (truncated by a
  // crash in an older version, unreadable) is ranked AFTER every healthy head:
  // it may only fill a slot the healthy copies leave free, so it can never
  // evict a readable restore point (fix16 critic C2).
  const heads = new Set();
  const unreadable = [];
  let toDelete = [];
  for (const name of newestFirst) {
    const peek = peekBackupFile(path.join(backupDir, name));
    if (!(peek && peek.ok && peek.head !== null)) { unreadable.push(name); continue; }
    const key = `head:${peek.head}`;
    if (heads.has(key) || heads.size >= limit) { toDelete.push(name); continue; }
    heads.add(key);
  }
  toDelete = toDelete.concat(unreadable.slice(Math.max(0, limit - heads.size)));
  // The just-written snapshot is never a deletion candidate, regardless of
  // where a backwards clock step ranked it — see doc comment above.
  if (justWrittenName) {
    toDelete = toDelete.filter((name) => name !== justWrittenName);
  } else if (toDelete.length > 0) {
    // No just-written anchor: fall back to the disk's own clock and exempt the
    // mtime-newest candidate, so a backwards clock step cannot make an
    // on-demand prune delete the file that is actually newest.
    let mtimeNewest = null;
    try {
      mtimeNewest = _newestByMtime(backupDir, newestFirst);
    } catch (_) { /* stat trouble: fall through, stamp ranking stands alone */ }
    if (mtimeNewest) {
      toDelete = toDelete.filter((name) => name !== mtimeNewest);
    }
  }
  summary.kept = newestFirst.length - toDelete.length;
  // Dry run: name what the prune would delete, touch nothing (storage census).
  if (dryRun) { summary.wouldDelete = toDelete.slice(); return summary; }

  for (const name of toDelete) {
    try {
      fs.unlinkSync(path.join(backupDir, name));
      summary.deleted++;
    } catch (unlinkErr) {
      summary.failed++;
      log.warn('[backup] pre-migration retention: could not delete', name, unlinkErr.message);
      continue;
    }
    // Remove any sidecar that belongs to exactly this snapshot. Missing
    // sidecars (the normal case) are not an error.
    for (const suffix of SIDECAR_SUFFIXES) {
      const sidecar = path.join(backupDir, name + suffix);
      try {
        const st = fs.lstatSync(sidecar);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        fs.unlinkSync(sidecar);
      } catch (_) {
        // ENOENT is expected; anything else is non-fatal by design.
      }
    }
  }

  if (summary.deleted > 0 || summary.failed > 0 || summary.invalid > 0) {
    log.info(
      `[backup] pre-migration retention: kept ${summary.kept}, deleted ${summary.deleted}` +
        (summary.failed ? `, ${summary.failed} could not be deleted` : '') +
        (summary.invalid ? `, ${summary.invalid} left in place (failed SQLite header check)` : '')
    );
  }
  return summary;
}

// ── 1.6 B5: verified online copies, nightly retention, read-only peeks ───────

function _sqliteModule() {
  try { return require('node:sqlite'); } catch (_) { return null; }
}

// Header bytes 18/19 are 2 for a WAL-mode file. A read-only open of a WAL file
// creates -wal/-shm sidecars beside it, so peeks skip such files and every copy
// this module writes is switched to rollback (DELETE) mode first.
function _isWalHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(20);
    if (fs.readSync(fd, buf, 0, 20, 0) < 20) return false;
    return buf[18] === 2 || buf[19] === 2;
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
  }
}

// The header's own page count (bytes 28-31, trusted only when the
// version-valid-for number at 92-95 equals the change counter at 24-27) times
// the page size must fit inside the file: a copy cut short is refused even
// before it is opened. A header without a trusted count passes (quick_check
// still runs). Never throws; false only on proof of truncation or a read error.
function _headerSizeOk(filePath) {
  let fd;
  try {
    const size = fs.statSync(filePath).size;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(100);
    if (fs.readSync(fd, buf, 0, 100, 0) < 100) return false;
    const raw = buf.readUInt16BE(16);
    const pageSize = raw === 1 ? 65536 : raw;
    const pages = buf.readUInt32BE(28);
    if (pages === 0 || buf.readUInt32BE(92) !== buf.readUInt32BE(24)) return true;
    return size >= pages * pageSize;
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
  }
}

// Remove `.partial` leftovers of a crashed backupDatabase() VACUUM INTO (and
// their sidecars). Only exact `<stamp>-<tag>.sqlite.partial` regular files
// untouched for an hour are candidates, so a copy being written right now is
// never one. Never throws.
function _sweepStalePartials(backupDir, nowMs = Date.now()) {
  let entries;
  try { entries = fs.readdirSync(backupDir, { withFileTypes: true }); } catch (_) { return 0; }
  let removed = 0;
  for (const e of entries) {
    if (!PARTIAL_FILE_RE.test(e.name) || !e.isFile() || e.isSymbolicLink()) continue;
    const p = path.join(backupDir, e.name);
    try {
      if (nowMs - fs.statSync(p).mtimeMs < STALE_PARTIAL_MS) continue;
    } catch (_) { continue; }
    _removeWithSidecars(p);
    removed += 1;
  }
  if (removed) log.info(`[backup] removed ${removed} unfinished backup file(s) left by an interrupted copy`);
  return removed;
}

function _removeWithSidecars(filePath) {
  for (const p of [filePath, ...SIDECAR_SUFFIXES.map((s) => filePath + s)]) {
    try {
      const st = fs.lstatSync(p);
      if (st.isFile() && !st.isSymbolicLink()) fs.unlinkSync(p);
    } catch (_) { /* ENOENT is the normal case */ }
  }
}

/**
 * onlineCopy(db, destPath) — a consistent copy of a LIVE (WAL) database.
 * Uses node:sqlite's online backup API when this runtime has it, else the
 * existing VACUUM INTO. Never a raw file copy. The copy is then switched to
 * rollback-journal mode so later read-only opens leave no sidecars.
 * Throws on failure (callers wrap). → { method }
 */
async function onlineCopy(db, destPath) {
  const sqlite = _sqliteModule();
  let method;
  if (sqlite && typeof sqlite.backup === 'function') {
    await sqlite.backup(db, destPath);
    method = 'backup-api';
  } else {
    db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
    method = 'vacuum-into';
  }
  normalizeToRollbackMode(destPath);
  return { method };
}

/** Open a copy read-write once and switch it to journal_mode=DELETE. Throws. */
function normalizeToRollbackMode(filePath) {
  const sqlite = _sqliteModule();
  if (!sqlite) throw new Error('node:sqlite unavailable');
  const c = new sqlite.DatabaseSync(filePath);
  try {
    c.exec('PRAGMA journal_mode=DELETE');
  } finally {
    c.close();
  }
  // A WAL file opened read-write leaves its sidecars until checkpointed; after
  // the switch they are empty and safe to drop.
  for (const s of ['-wal', '-shm']) {
    try { fs.unlinkSync(filePath + s); } catch (_) {}
  }
}

/** PRAGMA quick_check on a copy opened READ-ONLY. → { ok, detail } — never throws. */
function quickCheckFile(filePath) {
  const sqlite = _sqliteModule();
  if (!sqlite) return { ok: false, detail: 'node:sqlite unavailable' };
  if (!_looksLikeValidSqlite(filePath)) return { ok: false, detail: 'not a SQLite file' };
  if (_isWalHeader(filePath)) return { ok: false, detail: 'wal-mode file' };
  if (!_headerSizeOk(filePath)) return { ok: false, detail: 'file shorter than its header says (truncated)' };
  let c;
  try {
    c = new sqlite.DatabaseSync(filePath, { readOnly: true });
    const rows = c.prepare('PRAGMA quick_check').all();
    const ok = rows.length === 1 && rows[0].quick_check === 'ok';
    return { ok, detail: ok ? 'ok' : String(rows[0] && rows[0].quick_check || 'failed').slice(0, 200) };
  } catch (err) {
    return { ok: false, detail: err && err.message ? err.message.slice(0, 200) : 'open failed' };
  } finally {
    if (c) { try { c.close(); } catch (_) {} }
  }
}

function _ordinalOf(name) {
  const m = /^(\d+)/.exec(String(name || ''));
  return m ? Number(m[1]) : null;
}

/** The app's own migration head: the highest ordinal among the schema files. */
function appSchemaHead(schemaDir = path.join(__dirname, 'schema')) {
  try {
    let head = null;
    for (const f of fs.readdirSync(schemaDir)) {
      if (!f.endsWith('.sql')) continue;
      const n = _ordinalOf(f);
      if (n !== null && (head === null || n > head)) head = n;
    }
    return head;
  } catch (_) {
    return null;
  }
}

/**
 * peekBackupFile(filePath) — a READ-ONLY look inside a copy:
 *   { ok, head, dataThrough } — head is the highest applied migration ordinal,
 *   dataThrough the newest collection instant it holds (ISO) or null.
 * Never writes, never throws. A WAL-mode file is not opened (it would grow
 * sidecars) and answers { ok:false, reason:'wal' }.
 */
function peekBackupFile(filePath) {
  const sqlite = _sqliteModule();
  if (!sqlite) return { ok: false, reason: 'unavailable' };
  if (!_looksLikeValidSqlite(filePath)) return { ok: false, reason: 'not-sqlite' };
  if (_isWalHeader(filePath)) return { ok: false, reason: 'wal' };
  let c;
  try {
    c = new sqlite.DatabaseSync(filePath, { readOnly: true });
    let head = null;
    try {
      for (const r of c.prepare('SELECT name FROM schema_migrations').all()) {
        const n = _ordinalOf(r.name);
        if (n !== null && (head === null || n > head)) head = n;
      }
    } catch (_) {
      return { ok: false, reason: 'no-schema' };
    }
    let newest = null;
    for (const sql of [
      'SELECT MAX(scraped_at) AS t FROM daily_snapshots',
      'SELECT MAX(started_at) AS t FROM scrape_runs',
    ]) {
      try {
        const t = c.prepare(sql).get();
        const ms = t && t.t ? Date.parse(t.t) : NaN;
        if (Number.isFinite(ms) && (newest === null || ms > newest)) newest = ms;
      } catch (_) { /* table absent in an old copy: not an error */ }
    }
    return { ok: true, head, dataThrough: newest === null ? null : new Date(newest).toISOString() };
  } catch (err) {
    return { ok: false, reason: 'unreadable' };
  } finally {
    if (c) { try { c.close(); } catch (_) {} }
  }
}

/**
 * createVerifiedCopy({ db, backupDir, tag, nowMs }) — the nightly and
 * pre-restore path: an online copy written under a `.partial` name, verified
 * with quick_check (read-only), and only then renamed to its final
 * `<stamp>-<tag>.sqlite`. A copy that fails verification is deleted and the
 * failure reported. → { ok:true, path, bytes, method } | { ok:false, code, detail? }
 */
async function createVerifiedCopy({ db, backupDir, tag, nowMs, verify = quickCheckFile } = {}) {
  if (!db) return { ok: false, code: 'no-db' };
  if (!backupDir) return { ok: false, code: 'backup-failed' };
  try { fs.mkdirSync(backupDir, { recursive: true }); } catch (_) { return { ok: false, code: 'backup-failed' }; }
  const safeTag = String(tag || 'manual').replace(/[^a-zA-Z0-9_-]/g, '_');
  const seq = ++_backupSeq;
  const seqSuffix = seq > 1 ? `-${String(seq).padStart(4, '0')}` : '';
  const filename = `${_timestamp(nowMs)}-${safeTag}${seqSuffix}.sqlite`;
  const finalPath = path.join(backupDir, filename);
  const partial = `${finalPath}.partial`;
  let method;
  try {
    ({ method } = await onlineCopy(db, partial));
  } catch (err) {
    log.error(`[backup] ${safeTag} copy failed:`, err && err.message);
    _removeWithSidecars(partial);
    return { ok: false, code: 'backup-failed', detail: 'copy' };
  }
  let check;
  try { check = verify(partial); } catch (_) { check = { ok: false, detail: 'verify threw' }; }
  if (!check || !check.ok) {
    const detail = check && check.detail ? check.detail : 'failed';
    log.error(`[backup] ${safeTag} copy failed quick_check, deleting it:`, detail);
    _removeWithSidecars(partial);
    return { ok: false, code: 'verify-failed', detail };
  }
  try {
    fs.renameSync(partial, finalPath);
  } catch (err) {
    _removeWithSidecars(partial);
    return { ok: false, code: 'backup-failed', detail: 'rename' };
  }
  let bytes = null;
  try { bytes = fs.statSync(finalPath).size; } catch (_) {}
  log.info(`[backup] ${safeTag} backup verified (${method}): ${finalPath}`);
  return { ok: true, path: finalPath, bytes, method };
}

/**
 * Keep the newest `keep` nightly copies; delete older ones. Only regular files
 * matching NIGHTLY_FILE_RE are ever candidates; the just-written copy is never
 * deleted. Never throws. → { kept, deleted, failed }
 */
function applyNightlyRetention(backupDir, keep = MAX_NIGHTLY_BACKUPS, justWrittenPath = null) {
  return _keepNewestOfShape(backupDir, NIGHTLY_FILE_RE, keep, justWrittenPath, 'nightly');
}

/**
 * Pre-restore copies: keep every one stamped within the last `keepDays`, plus
 * the newest `keep` of the rest; the just-written copy is never deleted. A copy
 * stamped more than a day in the future (a clock step) is not "recent": it
 * stays under the cap rather than being kept forever. Never throws.
 * → { kept, deleted, failed }
 */
function applyPreRestoreRetention(backupDir, keep = MAX_PRE_RESTORE_BACKUPS, justWrittenPath = null,
  { nowMs = Date.now(), keepDays = PRE_RESTORE_KEEP_DAYS } = {}) {
  const cutoff = nowMs - keepDays * 86400000;
  const horizon = nowMs + 86400000;
  const recent = (name) => {
    const ms = _stampMs(PRE_RESTORE_FILE_RE.exec(name)[1]);
    return ms >= cutoff && ms <= horizon;
  };
  return _keepNewestOfShape(backupDir, PRE_RESTORE_FILE_RE, keep, justWrittenPath, 'pre-restore', recent);
}

/** Keep the newest `keep` pre-repair copies (same rules as nightly). Never throws. */
function applyPreRepairRetention(backupDir, keep = MAX_PRE_REPAIR_BACKUPS, justWrittenPath = null) {
  return _keepNewestOfShape(backupDir, PRE_REPAIR_FILE_RE, keep, justWrittenPath, 'pre-repair');
}

// `alwaysKeep(name)`, when given, exempts a copy outright; the `keep` cap then
// applies only to the copies it does not exempt.
/**
 * preMigrationPrunable(backupDir) → the pre-migration copies the retention pass
 * would delete right now, by name, without deleting anything: the exact rule
 * (one copy per schema head, unreadable heads last, mtime-newest kept), so a
 * storage figure can say precisely what the prune frees. Never throws.
 */
function preMigrationPrunable(backupDir, keep = MAX_PRE_MIGRATION_BACKUPS) {
  try { return _applyPreMigrationRetention(backupDir, keep, null, { dryRun: true }).wouldDelete || []; }
  catch (_) { return []; }
}

/** The JSON sidecar path beside a pre-apply copy. */
function preApplySidecarPath(backupPath) {
  return `${backupPath}${PRE_APPLY_SIDECAR_SUFFIX}`;
}

/**
 * readPreApplySidecar(backupPath) → { heads, role, appVersion, at } | null.
 * Reads the sidecar beside a pre-apply copy; only well-formed heads survive
 * (serverKey a non-empty string, seq a finite number, sha256 a string). Never
 * throws; null when missing, unreadable or holding no valid head.
 */
function readPreApplySidecar(backupPath) {
  try {
    const st = fs.lstatSync(preApplySidecarPath(backupPath));
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) return null;
    const v = JSON.parse(fs.readFileSync(preApplySidecarPath(backupPath), 'utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const heads = normalizePreApplyHeads(v.heads);
    if (!heads.length) return null;
    return {
      heads,
      role: typeof v.role === 'string' ? v.role : null,
      appVersion: typeof v.appVersion === 'string' ? v.appVersion : null,
      at: typeof v.at === 'string' ? v.at : null,
    };
  } catch (_) {
    return null;
  }
}

/** Keep only well-formed { serverKey, localPartition, seq, sha256 } heads. */
function normalizePreApplyHeads(heads) {
  if (!Array.isArray(heads)) return [];
  const out = [];
  for (const h of heads) {
    if (!h || typeof h !== 'object') continue;
    const serverKey = typeof h.serverKey === 'string' ? h.serverKey : '';
    const seq = Number(h.seq);
    if (!serverKey || serverKey.length > 500 || !Number.isFinite(seq)) continue;
    if (typeof h.sha256 !== 'string' || h.sha256.length > 200) continue;
    out.push({
      serverKey,
      localPartition: typeof h.localPartition === 'string' ? h.localPartition : null,
      seq,
      sha256: h.sha256,
    });
  }
  return out;
}

/**
 * Keep the newest `keep` pre-apply copies (same rules as nightly); a removed
 * copy takes its JSON sidecar with it, and a sidecar whose copy is gone is
 * swept. Never throws. → { kept, deleted, failed }
 */
/** Keep the newest `keep` pre-sweep copies (same rules as nightly). Never throws. */
function applyPreSweepRetention(backupDir, keep = MAX_PRE_SWEEP_BACKUPS, justWrittenPath = null) {
  return _keepNewestOfShape(backupDir, PRE_SWEEP_FILE_RE, keep, justWrittenPath, 'pre-sweep');
}

function applyPreApplyRetention(backupDir, keep = MAX_PRE_APPLY_BACKUPS, justWrittenPath = null) {
  const dropSidecar = (name) => {
    const p = path.join(backupDir, name + PRE_APPLY_SIDECAR_SUFFIX);
    try {
      const st = fs.lstatSync(p);
      if (st.isFile() && !st.isSymbolicLink()) fs.unlinkSync(p);
    } catch (_) { /* ENOENT is the normal case */ }
  };
  const out = _keepNewestOfShape(backupDir, PRE_APPLY_FILE_RE, keep, justWrittenPath, 'pre-apply', null, dropSidecar);
  // Orphaned sidecars (their copy removed by hand or by an older build).
  try {
    for (const e of fs.readdirSync(backupDir, { withFileTypes: true })) {
      if (!e.name.endsWith(PRE_APPLY_SIDECAR_SUFFIX)) continue;
      const base = e.name.slice(0, -PRE_APPLY_SIDECAR_SUFFIX.length);
      if (!PRE_APPLY_FILE_RE.test(base) || !e.isFile() || e.isSymbolicLink()) continue;
      if (fs.existsSync(path.join(backupDir, base))) continue;
      dropSidecar(base);
    }
  } catch (_) { /* unreadable folder: nothing to sweep */ }
  return out;
}

function _keepNewestOfShape(backupDir, shapeRe, keep, justWrittenPath, label, alwaysKeep = null, onDeleted = null) {
  const out = { kept: 0, deleted: 0, failed: 0 };
  let entries;
  try { entries = fs.readdirSync(backupDir, { withFileTypes: true }); } catch (_) { return out; }
  const names = entries
    .filter((e) => shapeRe.test(e.name) && e.isFile() && !e.isSymbolicLink())
    .map((e) => e.name);
  const justName = justWrittenPath ? path.basename(justWrittenPath) : null;
  const ordered = _orderBackupsNewestFirst(names);
  const capped = alwaysKeep ? ordered.filter((n) => !alwaysKeep(n)) : ordered;
  const toDelete = capped.slice(Math.max(0, keep)).filter((n) => n !== justName);
  out.kept = ordered.length - toDelete.length;
  for (const n of toDelete) {
    try { fs.unlinkSync(path.join(backupDir, n)); out.deleted++; }
    catch (err) { out.failed++; log.warn(`[backup] ${label} retention could not delete`, n, err && err.message); continue; }
    if (onDeleted) { try { onDeleted(n); } catch (_) { /* a sidecar left behind is swept next pass */ } }
  }
  return out;
}

/**
 * listBackupFiles(backupDir) — every backup copy in the app-owned folder,
 * newest first: [{ name, kind, at (ms), bytes }]. Regular files only; symlinks
 * and in-progress `.partial` files are never listed. [] when missing; null
 * when unreadable.
 */
function listBackupFiles(backupDir) {
  let entries;
  try { entries = fs.readdirSync(backupDir, { withFileTypes: true }); }
  catch (err) { return err && err.code === 'ENOENT' ? [] : null; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || e.isSymbolicLink()) continue;
    const m = BACKUP_FILE_RE.exec(e.name);
    if (!m) continue;
    let st;
    try { st = fs.statSync(path.join(backupDir, e.name)); } catch (_) { continue; }
    if (!st.isFile() || !(st.size > 0)) continue;
    const s = m[1];
    const at = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15)).getTime();
    const entry = { name: e.name, kind: m[2], at: Number.isFinite(at) ? at : st.mtimeMs, bytes: st.size };
    if (BACKUP_KIND_LABELS[m[2]]) entry.label = BACKUP_KIND_LABELS[m[2]];
    out.push(entry);
  }
  const order = _orderBackupsNewestFirst(out.map((o) => o.name));
  const byName = new Map(out.map((o) => [o.name, o]));
  return order.map((n) => byName.get(n));
}

/**
 * listDemotionBackupFiles(backupDir) — the edition host's before-reader and
 * before-rejoin copies, newest first: [{ name, kind: 'demotion'|'rejoin', at,
 * bytes }]. Same file rules as listBackupFiles; [] when the folder is missing
 * or unreadable (the main list never fails over these).
 */
function listDemotionBackupFiles(backupDir) {
  const dir = demotionBackupDir(backupDir);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || e.isSymbolicLink()) continue;
    const m = DEMOTION_FILE_RE.exec(e.name);
    if (!m) continue;
    let st;
    try { st = fs.statSync(path.join(dir, e.name)); } catch (_) { continue; }
    if (!st.isFile() || !(st.size > 0)) continue;
    const at = Date.UTC(+m[2], +m[3] - 1, +m[4], +m[5], +m[6], +m[7], +m[8]);
    out.push({ name: e.name, kind: m[1] === 'reader' ? 'demotion' : 'rejoin', at: Number.isFinite(at) ? at : st.mtimeMs, bytes: st.size });
  }
  return out.sort((a, b) => (b.at - a.at) || (a.name < b.name ? 1 : -1));
}

/**
 * todaysBackup(tag, { nowMs }) → { ok:true, path, reused:true } | null.
 *
 * fix16 corrections-r1-7: the newest verified-looking backup of exactly `tag`
 * whose local-day stamp is today, or null. Used by the corrections tools
 * (correct a number / undo), which keep at most ONE full pre-fix copy per day
 * instead of one per click. Never throws; null means "take a fresh copy".
 */
function todaysBackup(tag, { nowMs = Date.now() } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;
    const dir = _backupDir(db);
    if (!dir) return null;
    const today = _timestamp(nowMs).slice(0, 8);
    const want = String(tag || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const list = listBackupFiles(dir) || [];
    for (const f of list) {
      if (f.kind !== want || f.name.slice(0, 8) !== today) continue;
      const full = path.join(dir, f.name);
      if (_looksLikeValidSqlite(full)) return { ok: true, path: full, reused: true };
    }
    return null;
  } catch (_) {
    return null;
  }
}

// ── Exports ───────────────────────────────────────────────────────────────────

/**
 * Copy the live database to <dbDir>/backups/<YYYYMMDD-HHmmss>-<tag>.sqlite.
 * Creates the backups directory if it does not exist, then applies the generic
 * 10-file cap to the classes without a keep rule of their own (manual,
 * data-fix, …) and the tag's own rule where it has one. Returns a Promise (async contract) so callers can await it.
 *
 * @param {string} [tag='manual'] — a short label appended to the filename
 * @returns {Promise<{ ok:true, path:string } | { ok:false, code:'no-db'|'backup-failed' }>}
 */
async function backupDatabase(tag = 'manual') {
  // PLAN-TEAM-SYNC §5.3b: a tool run against bundle-run's disposable working
  // copy takes no backup (the live re-run does).
  try { if (require('../../team/tool-sandbox').skipBackup()) return { ok: true, path: null, skipped: true }; } catch (_) { /* no sandbox */ }
  try {
    const db = getDbSafe();
    if (!db) return { ok: false, code: 'no-db' };

    const backupDir = _backupDir(db);
    if (!backupDir) return { ok: false, code: 'backup-failed' };

    // Ensure the backups directory exists.
    try {
      fs.mkdirSync(backupDir, { recursive: true });
    } catch (mkdirErr) {
      log.error('[backup] could not create backups dir:', mkdirErr.message);
      return { ok: false, code: 'backup-failed' };
    }

    const safeTag = String(tag || 'manual').replace(/[^a-zA-Z0-9_-]/g, '_');
    // Append a monotonic sequence number so two backups within the same second
    // (common in tests; can also happen during rapid automated fixes) never
    // collide on the same filename and cause VACUUM INTO to fail.
    const seq = ++_backupSeq;
    const seqSuffix = seq > 1 ? `-${String(seq).padStart(4, '0')}` : '';
    const filename = `${_timestamp()}-${safeTag}${seqSuffix}.sqlite`;
    const destPath = path.join(backupDir, filename);
    // Written under a `.partial` name and renamed into place only once it is a
    // whole SQLite file: a crash mid-VACUUM leaves a `.partial` (never listed,
    // never restorable, swept later), not a truncated copy under a final name.
    const partialPath = `${destPath}.partial`;
    _sweepStalePartials(backupDir);

    // VACUUM INTO creates a fresh, defragmented copy of the live DB — equivalent
    // to better-sqlite3's .backup(dest) for the node:sqlite driver.
    try {
      db.exec(`VACUUM INTO '${partialPath.replace(/'/g, "''")}'`);
    } catch (vacuumErr) {
      log.error('[backup] VACUUM INTO failed:', vacuumErr.message);
      _removeWithSidecars(partialPath);
      return { ok: false, code: 'backup-failed' };
    }

    // The new snapshot only counts as written once it is actually on disk as a
    // whole SQLite file. Retention below deletes older copies, so verify first:
    // if this check fails we report failure and leave every existing backup alone.
    if (!_looksLikeValidSqlite(partialPath) || !_headerSizeOk(partialPath)) {
      log.error('[backup] backup file missing, empty or not a whole SQLite file after VACUUM INTO:', partialPath);
      _removeWithSidecars(partialPath);
      return { ok: false, code: 'backup-failed' };
    }
    try {
      fs.renameSync(partialPath, destPath);
    } catch (renameErr) {
      log.error('[backup] could not move the finished backup into place:', renameErr.message);
      _removeWithSidecars(partialPath);
      return { ok: false, code: 'backup-failed' };
    }

    log.info(`[backup] database backed up to: ${destPath}`);
    // destPath is the snapshot just written and verified above — the generic cap
    // must never be able to delete it and leave this function returning its path.
    _pruneBackups(backupDir, destPath);

    // Retention runs ONLY here — after a new pre-migration snapshot exists and
    // has been verified. Wrapped so that no retention failure can turn a
    // successful backup (and therefore a migration run) into a failure.
    if (safeTag === PRE_FIX_TAG) applyPreFixRetention(backupDir, { db, justWrittenPath: destPath });
    if (safeTag === PRE_REPAIR_TAG) applyPreRepairRetention(backupDir, MAX_PRE_REPAIR_BACKUPS, destPath);
    if (safeTag === PRE_MIGRATION_TAG) {
      try {
        _applyPreMigrationRetention(backupDir, MAX_PRE_MIGRATION_BACKUPS, destPath);
      } catch (retentionErr) {
        log.warn('[backup] pre-migration retention pass failed:', retentionErr && retentionErr.message);
      }
    }

    return { ok: true, path: destPath };
  } catch (err) {
    log.error('[backup] unexpected error in backupDatabase:', err.message);
    return { ok: false, code: 'backup-failed' };
  }
}

/**
 * List existing backups, newest first.
 * Returns an array of { path, size, createdAt } or null when the DB is not open.
 *
 * @returns {{ path:string, size:number, createdAt:Date }[] | null}
 */
function listBackups() {
  try {
    const db = getDbSafe();
    if (!db) return null;

    const backupDir = _backupDir(db);
    if (!backupDir) return [];

    if (!fs.existsSync(backupDir)) return [];

    const files = fs.readdirSync(backupDir)
      .filter((f) => f.endsWith('.sqlite'))
      .sort()
      .reverse(); // newest first

    return files.map((f) => {
      const fullPath = path.join(backupDir, f);
      let size = 0;
      let createdAt = null;
      try {
        const stat = fs.statSync(fullPath);
        size = stat.size;
        createdAt = stat.birthtime || stat.mtime;
      } catch (_) {}
      return { path: fullPath, size, createdAt };
    });
  } catch (err) {
    log.warn('[backup] listBackups error:', err.message);
    return null;
  }
}

module.exports = {
  backupDatabase,
  listBackups,
  // Internal, exported for tests only — not part of any IPC or renderer surface.
  MAX_PRE_MIGRATION_BACKUPS,
  PRE_MIGRATION_FILE_RE,
  _applyPreMigrationRetention,
  // Shared with electron/v2/storage/census.js so the census counts exactly the
  // snapshots this retention pass would actually delete — a candidate that
  // fails the header check is never pruned, so it must never be advertised as
  // prunable either. Single definition, two readers.
  _looksLikeValidSqlite,
  // 1.6 B5 — nightly backups + Restore (electron/backup-service.js).
  NIGHTLY_TAG,
  PRE_RESTORE_TAG,
  MAX_NIGHTLY_BACKUPS,
  NIGHTLY_FILE_RE,
  PRE_RESTORE_FILE_RE,
  BACKUP_FILE_RE,
  onlineCopy,
  normalizeToRollbackMode,
  quickCheckFile,
  peekBackupFile,
  appSchemaHead,
  createVerifiedCopy,
  applyNightlyRetention,
  listBackupFiles,
  _pruneBackups,
  PRE_FIX_TAG,
  PRE_FIX_FILE_RE,
  PRE_REPAIR_TAG,
  PRE_REPAIR_FILE_RE,
  MAX_PRE_REPAIR_BACKUPS,
  applyPreRepairRetention,
  MAX_PRE_RESTORE_BACKUPS,
  PRE_RESTORE_KEEP_DAYS,
  preMigrationPrunable,
  DEMOTION_FILE_RE,
  demotionBackupDir,
  listDemotionBackupFiles,
  applyPreRestoreRetention,
  _sweepStalePartials,
  _isWalHeaderFile: _isWalHeader,
  _headerSizeOk,
  MIN_PRE_FIX_BACKUPS,
  PRE_FIX_KEEP_DAYS,
  applyPreFixRetention,
  todaysBackup,
  // 1.8 sync safety net — pre-apply copies (electron/backup-service.js).
  PRE_APPLY_TAG,
  PRE_APPLY_FILE_RE,
  PRE_APPLY_SIDECAR_SUFFIX,
  MAX_PRE_APPLY_BACKUPS,
  BACKUP_KIND_LABELS,
  applyPreApplyRetention,
  // 1.8.4 collector mode — pre-sweep copies (electron/backup-service.js).
  PRE_SWEEP_TAG,
  PRE_SWEEP_FILE_RE,
  MAX_PRE_SWEEP_BACKUPS,
  applyPreSweepRetention,
  preApplySidecarPath,
  readPreApplySidecar,
  normalizePreApplyHeads,
};
