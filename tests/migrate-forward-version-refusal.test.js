'use strict';

// S1 hardening — MIG-2 (shallow): a schema_migrations ledger row naming a
// migration file that is NOT on this app's disk means the DATABASE is ahead
// of the APP — it was written by a newer app version that applied a
// migration this tree does not ship. That used to be WARN-only (same as the
// unrelated "deep" shape-audit below it, which stays warn-only by owner
// ruling). A forward-version DB is a different, more dangerous case: this
// tree has no idea whether it is safe to run its own pending migrations on
// top of schema state it has never seen. It must now REFUSE with a typed
// error (E_DB_FORWARD_VERSION) so an owner/coworker pair is forced back into
// lockstep app versions instead of silently drifting or corrupting the
// schema.
//
// These tests exercise the REAL runMigrations() against a REAL in-memory
// SQLite DB (node:sqlite), matching the harness in tests/mig-2-ghost-audit.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-forward-version-'));

// migrate.js picks its logger at load time: electron-log under Electron, a
// silent stub otherwise. Present as Electron (like mig-2-ghost-audit.test.js)
// and inject a capturing logger so we can assert the deep audit still only
// warns while the shallow forward-version check throws.
process.versions.electron = process.versions.electron || '99.0.0-test';

const LOG = { info: [], warn: [], error: [] };
const capturing = {
  info: (...args) => LOG.info.push(args),
  warn: (...args) => LOG.warn.push(args),
  error: (...args) => LOG.error.push(args),
};
require.cache[require.resolve('electron-log')] = {
  id: require.resolve('electron-log'),
  filename: require.resolve('electron-log'),
  loaded: true,
  exports: capturing,
};
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { runMigrations } = require('../electron/v2/db/migrate');

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function resetLog() {
  LOG.info.length = 0;
  LOG.warn.length = 0;
  LOG.error.length = 0;
}

test('a schema_migrations row naming a file NOT on disk (forward-version DB) throws E_DB_FORWARD_VERSION', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  // Simulate a DB written by a NEWER app: it recorded a migration this tree's
  // schema directory does not carry.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
    )
  `);
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run('999_from_the_future.sql', new Date().toISOString());

  resetLog();
  assert.throws(
    () => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }),
    (err) => {
      assert.equal(err.code, 'E_DB_FORWARD_VERSION');
      assert.match(err.message, /999_from_the_future\.sql/);
      assert.match(err.message, /newer app version/);
      assert.deepEqual(err.ghosts, ['999_from_the_future.sql']);
      return true;
    },
  );
  db.close();
});

test('the forward-version refusal names EVERY unrecognized ledger row, not just the first', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run('997_alpha_from_future.sql', new Date().toISOString());
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run('998_beta_from_future.sql', new Date().toISOString());

  assert.throws(
    () => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }),
    (err) => {
      assert.equal(err.code, 'E_DB_FORWARD_VERSION');
      assert.deepEqual(err.ghosts.sort(), ['997_alpha_from_future.sql', '998_beta_from_future.sql']);
      return true;
    },
  );
  db.close();
});

test('a clean, matching ledger does NOT throw (no false positive on ordinary boot)', () => {
  const db = new DatabaseSync(':memory:');
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  db.close();
});

test('the forward-version check is independent of the deep shape-audit, which still only WARNS', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  // Deep-audit divergence (an already-applied ON-DISK file whose live shape no
  // longer matches) — this must still be warn-only per the pinned MIG-2 deep
  // audit contract, NOT thrown by this hardening change.
  db.exec('ALTER TABLE goals ADD COLUMN mig_forward_version_probe TEXT');

  resetLog();
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  const warned = LOG.warn.some((args) =>
    args.some((a) => typeof a === 'string' && a.includes('MIG-2 GHOST AUDIT')));
  assert.ok(warned, 'the deep shape-audit warning must still fire');

  // Now ALSO add a genuine forward-version ghost alongside the shape drift —
  // that combination must throw, proving the two checks are independent and
  // the fatal one is not silently absorbed by the warn-only one.
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run('996_from_the_future_too.sql', new Date().toISOString());
  assert.throws(
    () => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }),
    (err) => err.code === 'E_DB_FORWARD_VERSION',
  );
  db.close();
});

test('a forward-version DB refuses BEFORE any migration file is applied or backed up (fails fast)', () => {
  const db = new DatabaseSync(':memory:');
  // Bootstrap only the ledger table — no migrations applied yet at all — then
  // plant a ghost. Every real migration must still be unapplied after refusal.
  //
  // UPDATED PIN (was '000_ghost_from_future.sql'): ordinal 000 is BELOW every
  // on-disk migration, so under the corrected classification it is a SIDEWAYS
  // ghost, not a forward one — the old pin only passed because the check used
  // to treat every ghost as fatal, which is exactly the defect being fixed. The
  // "fails fast" property this test actually exists to pin is unchanged; it is
  // now asserted with a genuinely-future ordinal.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
    )
  `);
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run('995_ghost_from_future.sql', new Date().toISOString());

  assert.throws(
    () => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }),
    (err) => err.code === 'E_DB_FORWARD_VERSION',
  );

  // No real schema objects were created by a refused run.
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'"
  ).all();
  assert.deepEqual(tables, [], 'refusing on a forward-version ledger must not apply any migration first');
  db.close();
});

// ── The BLOCKER-1 correction: not every ghost is a forward-version ghost ─────
// The first cut of this refusal treated ANY ledger row with no file on disk as
// proof the DB came from a newer app. On the owner's REAL workspace that fired
// on four rows of a perfectly healthy database — two permanently-renamed
// historical migrations and two from a sibling stage branch — and main.js
// swallowed the throw into a log line, so the app booted WRITABLE on the OLD
// schema. These tests pin the corrected classification.

const fsForTree = require('fs');
const SCHEMA_DIR_FOR_TESTS = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const ON_DISK_FILES = fsForTree.readdirSync(SCHEMA_DIR_FOR_TESTS).filter((f) => f.endsWith('.sql')).sort();
const HIGHEST_ON_DISK = Math.max(...ON_DISK_FILES.map((f) => Number(/^(\d+)/.exec(f)[1])));

function ledgerRow(db, name) {
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run(name, new Date().toISOString());
}

// A sibling branch's migrations that THIS tree does not carry: ordinals sitting
// inside the range the tree already covers, filenames present on no disk here.
//
// These fixtures used to be the literal pair from the owner's live DB —
// `045_findings.sql` / `046_finding_notifications.sql`. The `internal-stage0`
// merge (2026-08-27) brought both files INTO this tree, so they stopped being
// ghosts of any kind and became ordinary applied migrations; seeding them here
// then collided with the ledger rows `runMigrations` had just written for them
// (UNIQUE schema_migrations.name). The property under test was never about that
// specific pair — it is the CLASSIFICATION of a file-absent ledger row whose
// ordinal the tree already covers — so the pins now use names that are absent
// by construction, asserted below.
const SIDEWAYS_GHOSTS = ['020_sibling_branch_findings.sql', '021_sibling_branch_notify.sql'];

test('premise: the sideways-ghost fixtures are genuinely absent from this tree', () => {
  for (const g of SIDEWAYS_GHOSTS) {
    assert.equal(ON_DISK_FILES.includes(g), false, `${g} must not exist on disk for these pins to mean anything`);
    const ord = Number(/^(\d+)/.exec(g)[1]);
    assert.ok(ord <= HIGHEST_ON_DISK, `${g} must be sideways (ordinal at/below the tree), not forward`);
  }
});

test('a SIDEWAYS ghost (ordinal at/below the tree, file absent) warns and boots — it is not a newer app', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  // The shape that was live on the owner's DB: two sibling-branch migrations
  // whose ordinals sit inside the range this tree already covers.
  ledgerRow(db, SIDEWAYS_GHOSTS[0]);
  ledgerRow(db, SIDEWAYS_GHOSTS[1]);
  assert.ok(HIGHEST_ON_DISK > 46, 'this pin assumes the tree ships past ordinal 046');

  resetLog();
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  const warned = LOG.warn.some((args) => args.some((a) =>
    typeof a === 'string' && a.includes(SIDEWAYS_GHOSTS[0]) && a.includes(SIDEWAYS_GHOSTS[1])));
  assert.ok(warned, 'a sideways ghost must still be reported loudly — warn-only, never silent');
  db.close();
});

test('the two RENAMED-in-history ghosts on the live workspace neither refuse nor warn-spam', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  // These files exist in NO branch under these names — they were renamed after
  // shipping, so the ledger rows are PERMANENT. A warning that can never be
  // resolved is warning-spam.
  ledgerRow(db, '009_remap_apple_metric_key.sql');
  ledgerRow(db, '038_stream_imports_unique.sql');

  resetLog();
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  const mentioned = [...LOG.warn, ...LOG.error].some((args) => args.some((a) =>
    typeof a === 'string' && (a.includes('009_remap_apple_metric_key') || a.includes('038_stream_imports_unique'))));
  assert.equal(mentioned, false, 'permanently-renamed ghosts must not warn on every boot');
  db.close();
});

test("the owner's FULL live ledger shape boots clean and still applies this tree's pending migrations", () => {
  // ── WHY THIS FIXTURE IS BUILT AND NOT MERELY DECLARED ────────────────────
  //
  // This test used to seed ledger ROWS ONLY — names in `schema_migrations` for
  // migrations that had never been executed against the in-memory DB — and then
  // assert nothing beyond `err.code !== 'E_DB_FORWARD_VERSION'` around a
  // catch-everything. It passed while `runMigrations` threw
  // `no such table: comments` on the first pending file and applied NOTHING. A
  // test whose only assertion is "it did not fail in this ONE way" reports
  // green on a total failure of the thing it is named after.
  //
  // So the fixture is now REAL: every file except the pending tail is actually
  // EXECUTED, in order, and only then recorded. The pending files therefore have
  // the schema they expect to find, and the assertions can be the honest ones —
  // no throw at all, and both pending migrations actually applied.
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
    )
  `);
  const pendingTail = ON_DISK_FILES.slice(-2);
  for (const f of ON_DISK_FILES.slice(0, -2)) {
    db.exec(fsForTree.readFileSync(path.join(SCHEMA_DIR_FOR_TESTS, f), 'utf8'));
    ledgerRow(db, f);
  }
  // …plus all four real ghosts from the owner's live workspace: two permanently
  // renamed, two sideways.
  for (const g of ['009_remap_apple_metric_key.sql', '038_stream_imports_unique.sql',
    ...SIDEWAYS_GHOSTS]) ledgerRow(db, g);

  resetLog();
  const pendingBefore = pendingTail.filter((f) =>
    !db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(f));
  assert.deepEqual(pendingBefore, pendingTail, 'the tail files must start unapplied');

  let threw = null;
  try { runMigrations(db, { settings: { teamAutoSyncEnabled: false } }); } catch (err) { threw = err; }
  assert.equal(threw, null,
    `the owner's real ledger must boot clean; it threw ${threw && threw.code} — ${threw && threw.message}`);
  assert.notEqual(threw && threw.code, 'E_DB_FORWARD_VERSION',
    "the owner's real ledger must never be refused as a forward-version database");

  // The point of the test: the pending files were APPLIED, not merely
  // unblocked. Both ledger rows must exist afterwards.
  for (const f of pendingTail) {
    assert.ok(
      db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE name = ?').get(f),
      `${f} must be recorded as applied after the run — "not refused" is not "applied"`,
    );
  }
  // …and the ghosts are still classified as ghosts rather than swallowed.
  const warnedSideways = LOG.warn.some((args) => args.some((a) =>
    typeof a === 'string' && a.includes(SIDEWAYS_GHOSTS[0])));
  assert.ok(warnedSideways, 'the sideways ghosts must still be reported loudly');
  db.close();
});

test('a genuinely-future ghost still refuses even when sideways and renamed ghosts sit beside it', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  ledgerRow(db, '009_remap_apple_metric_key.sql');
  ledgerRow(db, SIDEWAYS_GHOSTS[0]);
  ledgerRow(db, '999_x.sql');

  assert.throws(
    () => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }),
    (err) => {
      assert.equal(err.code, 'E_DB_FORWARD_VERSION');
      // ONLY the genuinely-forward row is named as the reason.
      assert.deepEqual(err.ghosts, ['999_x.sql']);
      return true;
    },
  );
  db.close();
});

test('a ghost sharing an ordinal with an on-disk file is sideways, not forward (rename-collision shape)', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  // Same ordinal as this tree's highest file, different name — e.g. the newest
  // migration got renamed between two machines. The tree already carries schema
  // state at that ordinal, so "the DB is ahead" is not established.
  ledgerRow(db, `${String(HIGHEST_ON_DISK).padStart(3, '0')}_renamed_elsewhere.sql`);
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  db.close();
});
