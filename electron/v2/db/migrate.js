'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const log = (process.versions && process.versions.electron)
  ? require('electron-log')
  : { info: () => {}, warn: () => {}, error: () => {} };
const { assertRepSyncPreconditions } = require('./gate-rep-sync');

const SCHEMA_DIR = path.join(__dirname, 'schema');
const REP_SETTINGS_MARKER = 'repSyncMigrationPause102';
const MAX_SETTINGS_REVISION = 2_147_483_647;

// MIG-SAFETY §2: parse the CREATE TABLE names a migration file declares so we can
// assert (post-apply) that they actually materialized. Strictly matches
//   CREATE TABLE [IF NOT EXISTS] <name>            (bare identifier)
//   CREATE TABLE [IF NOT EXISTS] "name" | `name` | [name]   (quoted identifier)
// at a statement boundary (start-of-string or after ';'). Index-only / data-fix
// migrations (e.g. 026, 030, 010) declare no tables → returns [] → validation is a
// no-op for them. Deliberately conservative: it never matches CREATE VIRTUAL/TEMP
// or CREATE TABLE ... AS SELECT (none exist in 001-029), so a false "missing table"
// throw cannot brick launch.
// W2: strip SQL comments so a statement-boundary match is not defeated by the
// commentary migrations carry between statements. Two bugs lived here:
//   1. `(?:^|;)\s*CREATE TABLE` could not see past a `-- …` block sitting
//      between the previous `;` and the CREATE — which is exactly the shape of
//      037/049/050's rebuilds ("ALTER TABLE x RENAME TO x_old;" → comment →
//      "CREATE TABLE x"). Those three files declared ZERO tables to the
//      post-apply materialization assertion, so their own headers' claim that
//      migrate.js verifies the rebuilt table exists was false.
//   2. Naively skipping comments in the regex would then MATCH the prose
//      "CREATE TABLE" that 049/050's headers contain, inventing a declared
//      table out of a sentence.
// Stripping first fixes both: prose inside comments disappears, and the real
// statements end up separated by nothing but whitespace. String literals are
// walked (not blindly regexed) so a `--` or `/*` inside a quoted default value
// can never truncate real SQL.
function _stripSqlComments(sql) {
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      // Copy the quoted run verbatim, honouring SQL's ''-style escaping.
      const quote = ch;
      out += ch;
      i++;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) { out += sql[i + 1]; i += 2; continue; }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 1; // the loop's own i++ consumes the '/'
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function _extractDeclaredTables(sql) {
  if (!sql || typeof sql !== 'string') return [];
  sql = _stripSqlComments(sql);
  const re = /(?:^|;)\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/gi;
  const names = [];
  let m;
  while ((m = re.exec(sql)) !== null) {
    const name = m[1] || m[2] || m[3] || m[4];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// MIG-SAFETY §4: post-migration assertion. After a file's SQL runs (still INSIDE
// the runner's transaction, so a throw rolls the file back and it re-runs next
// launch rather than recording a half-applied migration), confirm every table the
// file declared exists in sqlite_master. A silently-malformed migration then fails
// LOUDLY at apply time instead of at first read. Reads are visible within the open
// transaction, so a table created earlier in this same file is queryable here.
function _validateMigrationTables(db, file, sql) {
  const declared = _extractDeclaredTables(sql);
  for (const name of declared) {
    const row = db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?"
    ).get(name);
    if (!row) {
      throw new Error(`post-migration validation failed: ${file} declares table "${name}" but it does not exist after apply`);
    }
  }
}

// ── MIG-2 (shallow) ghost classification ──────────────────────────────────
// A ledger row naming a file that is not on disk is NOT automatically proof of
// a forward-version database. Three distinct causes produce that shape, and
// only one of them is dangerous:
//
//   (a) RENAMED-IN-HISTORY files. A migration that shipped, got applied on
//       this machine, and was later renamed in the repo leaves a PERMANENT
//       ghost: the recorded name exists in no branch, now or ever again.
//       Two such rows exist on the owner's live workspace (see
//       RENAMED_MIGRATION_GHOSTS). They can never resolve, so they must not
//       even warn — a permanent warning is warning-spam that trains the owner
//       to ignore the channel.
//   (b) SIDEWAYS ghosts: a file this tree does not carry whose ordinal is at
//       or below the tree's own highest ordinal — a sibling branch's
//       migration, a worktree the DB visited, a file that has not merged yet.
//       The tree already contains schema state at and beyond that ordinal, so
//       "the DB is ahead of the app" is not established. Warn (the
//       pre-existing MIG-2 behavior), never refuse.
//   (c) FORWARD ghosts: an ordinal STRICTLY GREATER than every on-disk
//       ordinal, with no on-disk file sharing it. Only this shape actually
//       proves the DB was written by a newer app version, and only this shape
//       is fatal.
//
// Before this split, every ghost was treated as (c). On the owner's real
// database that meant FOUR false refusals — 009_remap_apple_metric_key.sql and
// 038_stream_imports_unique.sql (case a) plus 045_findings.sql and
// 046_finding_notifications.sql (case b, from a sibling stage branch) — i.e.
// the refusal fired on every boot of a perfectly healthy workspace.
//
// Historical note (2026-08-27): the two case-(b) rows above RESOLVED when the
// `internal-stage0` branch merged — 045/046 are now on disk in this tree, so
// they are ordinary applied migrations and no longer ghosts of any kind. They
// are kept named here because they are why case (b) exists; the classification
// is what matters, not that particular pair.
const RENAMED_MIGRATION_GHOSTS = new Set([
  // Renamed to 010_remap_apple_metric_key.sql. Applied under the 009 name on
  // machines that ran the build between the two, so the ledger row is
  // permanent. The file exists in no branch under this name.
  '009_remap_apple_metric_key.sql',
  // Renamed to 038_v5_foundation.sql (the stream_imports UNIQUE became one
  // part of the wider v5 foundation file). Same permanence.
  '038_stream_imports_unique.sql',
]);

// Leading integer of a migration filename ("049_x.sql" → 49). null when the
// name carries no ordinal at all — such a ghost can never be PROVEN forward,
// so it is classified sideways (warn) rather than fatal.
function _migrationOrdinal(name) {
  const m = /^(\d+)/.exec(String(name || ''));
  return m ? Number(m[1]) : null;
}

function _classifyGhosts(ghostNames, onDiskFiles) {
  const onDiskOrdinals = new Set();
  for (const f of onDiskFiles) {
    const ord = _migrationOrdinal(f);
    if (ord != null) onDiskOrdinals.add(ord);
  }
  const highestOnDisk = onDiskOrdinals.size ? Math.max(...onDiskOrdinals) : -1;

  const forward = [];
  const sideways = [];
  const renamed = [];
  for (const name of ghostNames) {
    if (RENAMED_MIGRATION_GHOSTS.has(name)) { renamed.push(name); continue; }
    const ord = _migrationOrdinal(name);
    if (ord != null && ord > highestOnDisk && !onDiskOrdinals.has(ord)) forward.push(name);
    else sideways.push(name);
  }
  return { forward, sideways, renamed, highestOnDisk };
}

function _isRepMigration(file) {
  return /^[0-9]+[_-]REP(?:[-_]?[0-9]+)?(?:[_-]|\.|$)/i.test(file);
}

// ── MIG-2 ghost audit (deep) ───────────────────────────────────────────────
// The shallow half of MIG-2 warns when schema_migrations names a file that is
// not on disk. The DANGEROUS half is the complement: a ledger row whose file IS
// on disk. The runner SKIPS those files, so if the on-disk file is not the file
// that actually produced the live schema — a "ghost" ledger row inherited from
// another device, a worktree merge, or an amended-in-place migration — the tree
// and the database diverge SILENTLY and forever.
//
// This audit reconstructs the schema the on-disk, already-applied migrations
// claim to produce, and compares it object-by-object against the live
// sqlite_master. It is WARN-ONLY by design (owner ruling: warn-only stays; the
// upgrade is comparison depth), and every step is best-effort — an audit that
// cannot run must never block launch.

// Normalize a CREATE statement for shape comparison. Both sides of the
// comparison come out of a sqlite_master (SQLite stores the ORIGINAL statement
// text, minus IF NOT EXISTS and the trailing semicolon), so the only differences
// we must forgive are cosmetic: comments, whitespace, and identifier/keyword
// case. String literals are folded too — that can only ever HIDE a mismatch, it
// can never invent one, which is the right bias for a warn-only audit.
function _normalizeDdl(sql) {
  if (typeof sql !== 'string') return '';
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),])\s*/g, '$1')
    .replace(/\s*;\s*$/, '')
    .trim()
    .toLowerCase();
}

// Replay the given migration files, in order, into a throwaway in-memory
// database and return the catalog SQLite itself derives from them. Executing
// rather than regex-parsing is deliberate: triggers embed ';' inside BEGIN…END
// and a hand-rolled splitter would mis-read them. Replaying the whole applied
// SET (not each file alone) is also deliberate: a later ALTER TABLE / DROP is
// part of what the tree claims the schema should be, so comparing against the
// single creating file would fire a permanent false positive.
function _expectedCatalogFromFiles(files, readFile) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { return null; }
  let scratch;
  try {
    scratch = new DatabaseSync(':memory:');
  } catch (_) {
    return null;
  }
  try {
    // runMigrations bootstraps this table before any file runs; a migration is
    // allowed to reference it, so the replay must have it too.
    scratch.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id         INTEGER PRIMARY KEY,
        name       TEXT    NOT NULL UNIQUE,
        applied_at TEXT    NOT NULL
      )
    `);
    const catalogQuery = scratch.prepare(
      "SELECT type, name, sql FROM sqlite_master "
      + "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'"
    );
    const snapshot = () => {
      const map = new Map();
      for (const row of catalogQuery.all()) map.set(`${row.type}:${row.name}`, row);
      return map;
    };

    // Attribute every object to the file whose apply last produced its current
    // shape, so a mismatch warning can name the file the owner has to look at.
    const originByKey = new Map();
    let previous = snapshot();
    const replayed = [];
    for (const file of files) {
      let sql;
      try {
        sql = readFile(file);
      } catch (_) {
        continue;
      }
      try {
        scratch.exec(sql);
      } catch (_) {
        // A data-fix statement that cannot run against an empty replay is not a
        // schema divergence. Keep whatever DDL landed before it and move on.
      }
      replayed.push(file);
      const next = snapshot();
      for (const [key, row] of next) {
        const before = previous.get(key);
        if (!before || before.sql !== row.sql) originByKey.set(key, file);
      }
      previous = next;
    }

    const objects = [];
    for (const [key, row] of previous) {
      objects.push({
        type: row.type,
        name: row.name,
        sql: row.sql,
        file: originByKey.get(key) || null,
      });
    }
    return { objects, replayed };
  } catch (_) {
    return null;
  } finally {
    try { scratch.close(); } catch (_) {}
  }
}

// Compare the reconstructed catalog against the live one. Returns findings;
// logging (and the decision not to throw) is the caller's.
//
// Only objects the on-disk applied files DECLARE are checked. Extra live
// objects are NOT reported: they legitimately come from pending migrations that
// have not been recorded yet, from JS-side bootstrap, or from indexes SQLite
// creates for UNIQUE constraints.
function _auditAppliedMigrationShapes(db, appliedOnDisk, readFile) {
  const expected = _expectedCatalogFromFiles(appliedOnDisk, readFile);
  if (!expected || !Array.isArray(expected.objects)) return [];

  const liveByKey = new Map();
  const liveRows = db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
  ).all();
  for (const row of liveRows) liveByKey.set(`${row.type}:${row.name}`, row);

  const findings = [];
  for (const obj of expected.objects) {
    const live = liveByKey.get(`${obj.type}:${obj.name}`);
    if (!live) {
      findings.push({
        file: obj.file,
        object: obj.name,
        objectType: obj.type,
        reason: 'missing-in-live-schema',
        expected: _normalizeDdl(obj.sql),
        actual: null,
      });
      continue;
    }
    const expectedDdl = _normalizeDdl(obj.sql);
    const actualDdl = _normalizeDdl(live.sql);
    if (expectedDdl !== actualDdl) {
      findings.push({
        file: obj.file,
        object: obj.name,
        objectType: obj.type,
        reason: 'ddl-mismatch',
        expected: expectedDdl,
        actual: actualDdl,
      });
    }
  }
  return findings;
}

function _repSettingsError(code, message, cause) {
  const error = new Error(
    `GATE-REP-SYNC ${message}${cause && cause.message ? `: ${cause.message}` : ''}`,
    cause ? { cause } : undefined
  );
  error.code = code;
  return error;
}

function _nextSettingsRevision(current) {
  const revision = typeof current === 'number' && Number.isFinite(current)
    ? current + 1
    : 1;
  return revision > MAX_SETTINGS_REVISION ? 1 : revision;
}

function _isBoundedSettingsRevision(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_SETTINGS_REVISION;
}

function _resolveSettingsPersistence(explicitPersistence) {
  if (explicitPersistence !== undefined) {
    if (!explicitPersistence || typeof explicitPersistence.path !== 'string'
      || typeof explicitPersistence.atomicWriteSync !== 'function') {
      throw _repSettingsError(
        'E_REP_SYNC_SETTINGS_UNAVAILABLE',
        'requires settingsPersistence.path and settingsPersistence.atomicWriteSync'
      );
    }
    return explicitPersistence;
  }

  if (!(process.versions && process.versions.electron)) return null;

  try {
    const { settingsPath } = require('../../store/shared/paths');
    const { atomicWriteSync } = require('../../atomic-write');
    return { path: settingsPath, atomicWriteSync };
  } catch (cause) {
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_UNAVAILABLE',
      'could not resolve authoritative settings persistence',
      cause
    );
  }
}

function _readPersistedSettings(persistence, { strict }) {
  try {
    fs.lstatSync(persistence.path);
  } catch (cause) {
    if (cause && cause.code === 'ENOENT') {
      return { exists: false, settings: null };
    }
    if (!strict) return { exists: true, settings: null, invalid: true };
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_UNREADABLE',
      'refused the repair because settings.json cannot be inspected',
      cause
    );
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(persistence.path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TypeError('settings.json root must be an object');
    }
    return { exists: true, settings: parsed };
  } catch (cause) {
    if (!strict) return { exists: true, settings: null, invalid: true };
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_UNREADABLE',
      'refused the repair because settings.json is unreadable',
      cause
    );
  }
}

function _writePersistedSettings(persistence, settings) {
  try {
    persistence.atomicWriteSync(persistence.path, JSON.stringify(settings, null, 2));
  } catch (cause) {
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_WRITE',
      'could not atomically update settings.json',
      cause
    );
  }
}

function _isValidPauseMarker(marker) {
  const markerKeys = marker && typeof marker === 'object' && !Array.isArray(marker)
    ? Object.keys(marker).sort()
    : [];
  const previous = marker && marker.previous;
  const previousKeys = previous && typeof previous === 'object' && !Array.isArray(previous)
    ? Object.keys(previous).sort()
    : [];
  const previousShapeValid = Boolean(
    previous
    && typeof previous === 'object'
    && !Array.isArray(previous)
    && typeof previous.hadKey === 'boolean'
    && (previous.hadKey
      ? typeof previous.value === 'boolean'
        && previousKeys.join(',') === 'hadKey,value'
      : !Object.prototype.hasOwnProperty.call(previous, 'value')
        && previousKeys.join(',') === 'hadKey')
  );

  return Boolean(
    marker
    && typeof marker === 'object'
    && !Array.isArray(marker)
    && markerKeys.join(',') === 'migration,pausedRevision,previous,previousRevision,token,version'
    && marker.version === 1
    && typeof marker.token === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(marker.token)
    && typeof marker.migration === 'string'
    && path.basename(marker.migration) === marker.migration
    && marker.migration.endsWith('.sql')
    && _isRepMigration(marker.migration)
    && previousShapeValid
    && _isBoundedSettingsRevision(marker.previousRevision)
    && _isBoundedSettingsRevision(marker.pausedRevision)
    && marker.pausedRevision === _nextSettingsRevision(marker.previousRevision)
  );
}

function _restorePersistedPause(persistence, { expectedToken = null, strict = true } = {}) {
  const state = _readPersistedSettings(persistence, { strict });
  if (!state.exists || !state.settings) return { restored: false };

  const current = state.settings;
  const marker = current[REP_SETTINGS_MARKER];
  if (marker === undefined) return { restored: false };
  if (!_isValidPauseMarker(marker)) {
    if (!strict) return { restored: false };
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_MARKER_INVALID',
      'refused to change an invalid REP settings pause marker'
    );
  }
  if (!_isBoundedSettingsRevision(current._revision)
    || typeof current.teamAutoSyncEnabled !== 'boolean') {
    if (!strict) return { restored: false };
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_MARKER_INVALID',
      'refused to change a REP settings pause marker with invalid current state'
    );
  }
  if (expectedToken && marker.token !== expectedToken) {
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_MARKER_MISMATCH',
      'refused to clear a different REP settings pause marker'
    );
  }

  const currentRevision = current._revision;
  const unchangedSincePause = currentRevision === marker.pausedRevision
    && current.teamAutoSyncEnabled === false;

  if (unchangedSincePause) {
    if (marker.previous.hadKey) current.teamAutoSyncEnabled = marker.previous.value;
    else delete current.teamAutoSyncEnabled;
  }
  delete current[REP_SETTINGS_MARKER];
  current._revision = _nextSettingsRevision(currentRevision);
  _writePersistedSettings(persistence, current);
  return { restored: true, settings: current };
}

function _recoverPersistedPause(persistence, { strict }) {
  if (!persistence) return { restored: false };
  return _restorePersistedPause(persistence, { strict });
}

function _pausePersistedSettings(persistence, file) {
  const state = _readPersistedSettings(persistence, { strict: true });
  if (!state.exists) {
    // Fresh installs are already authoritatively false and must stay fileless.
    return {
      settings: { teamAutoSyncEnabled: false, teamLastSyncAt: null },
      restore: null,
    };
  }

  const current = state.settings;
  if (current[REP_SETTINGS_MARKER] !== undefined) {
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_MARKER_INVALID',
      'found an unrecovered REP settings pause marker'
    );
  }
  if (current.teamAutoSyncEnabled === false) {
    return { settings: current, restore: null };
  }

  const hadAutoSyncKey = Object.prototype.hasOwnProperty.call(current, 'teamAutoSyncEnabled');
  if (hadAutoSyncKey && current.teamAutoSyncEnabled !== true) {
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_UNREADABLE',
      'refused the repair because teamAutoSyncEnabled is not boolean'
    );
  }

  const previousRevision = _isBoundedSettingsRevision(current._revision)
    ? current._revision
    : 0;
  const pausedRevision = _nextSettingsRevision(previousRevision);
  const token = randomUUID();
  const paused = {
    ...current,
    teamAutoSyncEnabled: false,
    _revision: pausedRevision,
    [REP_SETTINGS_MARKER]: {
      version: 1,
      token,
      migration: file,
      previous: {
        hadKey: hadAutoSyncKey,
        value: current.teamAutoSyncEnabled,
      },
      previousRevision,
      pausedRevision,
    },
  };
  _writePersistedSettings(persistence, paused);
  return {
    settings: paused,
    restore: () => _restorePersistedPause(persistence, { expectedToken: token, strict: true }),
  };
}

function _pauseInjectedSettings(settings) {
  if (!settings || typeof settings !== 'object') return { settings, restore: null };
  const capturedAutoSyncEnabled = settings.teamAutoSyncEnabled;
  if (capturedAutoSyncEnabled === false) return { settings, restore: null };

  const restore = () => {
    settings.teamAutoSyncEnabled = capturedAutoSyncEnabled;
  };
  settings.teamAutoSyncEnabled = false;
  return { settings, restore };
}

function runMigrations(db, options = {}) {
  if (!options || typeof options !== 'object') options = {};
  const hasInjectedSettings = Object.prototype.hasOwnProperty.call(options, 'settings')
    && options.settings
    && typeof options.settings === 'object';
  const injectedSettings = hasInjectedSettings ? options.settings : undefined;

  // Bootstrap the migrations tracking table first (idempotent).
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         INTEGER PRIMARY KEY,
      name       TEXT    NOT NULL UNIQUE,
      applied_at TEXT    NOT NULL
    )
  `);

  const files = fs.readdirSync(SCHEMA_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort();

  const checkApplied = db.prepare('SELECT id FROM schema_migrations WHERE name = ?');
  const recordApplied = db.prepare(
    'INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)'
  );

  // MIG-2 (shallow): a ledger row naming a file that is NOT on disk. Only the
  // FORWARD subset — an ordinal beyond everything this tree ships — proves the
  // DB was written by a NEWER app version, and only that subset is fatal: this
  // tree cannot know whether it's safe to run its own pending migrations on top
  // of schema state it has never seen. Refuse instead of warn so an
  // owner/coworker pair is forced back into lockstep app versions rather than
  // silently drifting. Deliberately NOT inside the best-effort try/catch below
  // — this check must actually block boot, not degrade to a log line.
  // Renamed-in-history and sideways ghosts stay warn-only (the pre-existing
  // MIG-2 behavior) — see _classifyGhosts for why each shape is what it is.
  const recorded = db.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name);
  const onDiskForGhostCheck = new Set(files);
  const ghostNames = recorded.filter((n) => !onDiskForGhostCheck.has(n));
  const ghosts = _classifyGhosts(ghostNames, files);
  if (ghosts.sideways.length) {
    log.warn(
      `[db] MIG-2: schema_migrations records ${ghosts.sideways.length} migration(s) this tree does not carry, `
      + `at or below its highest ordinal ${ghosts.highestOnDisk} (${ghosts.sideways.join(', ')}). `
      + 'Not a forward-version database — most likely a sibling branch\'s migration, or one that has not '
      + 'merged into this tree yet. Proceeding; the runner will apply this tree\'s own pending files.',
      { audit: 'MIG-2', shape: 'sideways', ghosts: ghosts.sideways }
    );
  }
  if (ghosts.forward.length) {
    const error = new Error(
      `refusing to open database: schema_migrations records ${ghosts.forward.length} migration(s) `
      + `beyond this app's highest migration ${ghosts.highestOnDisk} (${ghosts.forward.join(', ')}). This database was `
      + 'written by a newer app version. Update this app before opening this workspace, or restore a '
      + 'workspace bundle exported by a matching version.'
    );
    error.code = 'E_DB_FORWARD_VERSION';
    error.ghosts = ghosts.forward;
    throw error;
  }

  // MIG-2 (deep): the complementary, more dangerous case is a ledger row whose
  // file IS on disk — the runner will SKIP it, so a file that is not the one
  // that actually built the live schema diverges silently. Reconstruct what the
  // already-applied on-disk files claim to produce and compare object by object.
  // Still warn-only (owner ruling: warn-only stays for this half — the upgrade
  // was comparison depth, not fatality): a divergence is reported LOUDLY, never
  // fatally.
  try {
    const recordedSet = new Set(recorded);
    const appliedOnDisk = files.filter((f) => recordedSet.has(f));
    if (appliedOnDisk.length) {
      const findings = _auditAppliedMigrationShapes(
        db,
        appliedOnDisk,
        (file) => fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8')
      );
      if (findings.length) {
        log.warn(
          `[db] MIG-2 GHOST AUDIT: ${findings.length} already-applied migration object(s) do not match the live schema. `
          + 'These files are SKIPPED by the runner, so the divergence will not self-heal — '
          + 'any correction must arrive as a NEW migration file.'
        );
        for (const f of findings) {
          log.warn(
            `[db] MIG-2 GHOST AUDIT mismatch: file=${f.file || '(unattributed)'} `
            + `object=${f.objectType} "${f.object}" reason=${f.reason}\n`
            + `[db]   expected (on-disk migration): ${f.expected}\n`
            + `[db]   actual   (live sqlite_master): ${f.actual === null ? '(object absent)' : f.actual}`,
            {
              audit: 'MIG-2',
              file: f.file,
              objectType: f.objectType,
              object: f.object,
              reason: f.reason,
              expected: f.expected,
              actual: f.actual,
            }
          );
        }
      } else {
        log.info(`[db] MIG-2 ghost audit: ${appliedOnDisk.length} applied migration file(s) match the live schema`);
      }
    }
  } catch (err) {
    log.warn('[db] migration ledger audit skipped:', err && err.message);
  }

  // MIG-SAFETY §4: auto-backup before the FIRST pending migration. backupDatabase()
  // (electron/v2/db/backup.js, VACUUM INTO) turns "a bad data-fix migration
  // permanently mutated the DB" into "restore the timestamped pre-migration copy".
  // It runs ONCE, before the loop, only when there is ≥1 unapplied file — a clean
  // DB (nothing pending) takes no backup. Required lazily to avoid a load-time
  // cycle (index.js → migrate.js → backup.js → db-safe → index.js). backupDatabase
  // has no internal `await` (node:sqlite VACUUM INTO is synchronous), so its file
  // write completes during this call even though it returns a Promise; we attach a
  // handler only to log the outcome and never block the synchronous migrate path.
  const pending = files.filter((f) => !checkApplied.get(f));
  const hasPendingRep = pending.some(_isRepMigration);
  const settingsPersistence = hasInjectedSettings
    ? null
    : _resolveSettingsPersistence(options.settingsPersistence);

  if (hasPendingRep && !hasInjectedSettings && !settingsPersistence) {
    throw _repSettingsError(
      'E_REP_SYNC_SETTINGS_UNAVAILABLE',
      'refused the repair because no authoritative settings capability is available'
    );
  }

  // A durable pause marker means a previous process stopped between pausing
  // automatic sync and restoring it. Recover it before doing any new work,
  // including when the migration ledger is already current. Unrelated malformed
  // settings remain non-fatal when there is no pending REP migration and no
  // recoverable marker; pending REP work is deliberately fail-closed.
  if (settingsPersistence) {
    _recoverPersistedPause(settingsPersistence, { strict: hasPendingRep });
  }

  if (pending.length > 0) {
    try {
      const { backupDatabase } = require('./backup');
      backupDatabase('pre-migration')
        .then((res) => {
          if (res && res.ok) log.info(`[db] pre-migration backup written: ${res.path}`);
          else log.warn(`[db] pre-migration backup not taken (${res && res.code}) — proceeding`);
        })
        .catch((err) => log.warn('[db] pre-migration backup error (proceeding):', err && err.message));
    } catch (err) {
      log.warn('[db] pre-migration backup unavailable (proceeding):', err && err.message);
    }
  }

  for (const file of files) {
    if (checkApplied.get(file)) {
      log.info(`[db] migration already applied: ${file}`);
      continue;
    }

    const sql = fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
    log.info(`[db] applying migration: ${file}`);

    const isRepMigration = _isRepMigration(file);
    let repSettings;
    let restoreTeamAutoSync = null;
    let migrationError = null;
    db.exec('BEGIN');
    try {
      // GATE-REP-SYNC is intentionally inside the transaction and before both
      // repair SQL and the schema_migrations ledger write. Any hazardous or
      // unverifiable inbound state throws and follows the rollback path below.
      if (isRepMigration) {
        const pause = hasInjectedSettings
          ? _pauseInjectedSettings(injectedSettings)
          : settingsPersistence
            ? _pausePersistedSettings(settingsPersistence, file)
            : { settings: undefined, restore: null };
        repSettings = pause.settings;
        restoreTeamAutoSync = pause.restore;
        assertRepSyncPreconditions(db, { settings: repSettings });
      }
      db.exec(sql);
      // Assert declared tables materialized BEFORE recording the migration as
      // applied — inside the txn so a failure rolls back (re-runs next launch).
      _validateMigrationTables(db, file, sql);
      recordApplied.run(file, new Date().toISOString());
      db.exec('COMMIT');
      log.info(`[db] migration applied: ${file}`);
    } catch (err) {
      migrationError = err;
      // ROLLBACK can legitimately fail when SQLite already aborted the txn
      // (e.g., ABORT/CONFLICT in the migration body). The outer error is the
      // real cause — log the rollback failure at warn so we can still see it.
      try { db.exec('ROLLBACK'); } catch (rollbackErr) {
        log.warn(`[db] ROLLBACK after failed migration ${file} also failed: ${rollbackErr.message}`);
      }
      log.error(`[db] migration failed: ${file} — ${err.message}`);
    } finally {
      if (restoreTeamAutoSync) {
        try {
          restoreTeamAutoSync();
        } catch (restoreError) {
          // Preserve the gate/SQL failure as the primary refusal. The durable
          // marker remains for recovery at the next launch if restoration also
          // fails. On a successful migration, restoration failure is surfaced.
          if (migrationError) {
            migrationError.settingsRestoreError = restoreError;
            log.error(`[db] REP settings restoration after failed migration ${file} also failed: ${restoreError.message}`);
          } else {
            migrationError = restoreError;
          }
        }
      }
    }
    if (migrationError) throw migrationError;
  }
}

module.exports = {
  runMigrations,
  _extractDeclaredTables,
  _validateMigrationTables,
  _isRepMigration,
  _normalizeDdl,
  _expectedCatalogFromFiles,
  _auditAppliedMigrationShapes,
  _resolveSettingsPersistence,
  _recoverPersistedPause,
  _pausePersistedSettings,
};
