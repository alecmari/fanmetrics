'use strict';

// Saved report compositions — migration 048 + its write/read models + the
// boundary validators.
//
// WHAT THIS FILE IS PINNING, beyond "the CRUD works":
//
//  1 · the migration is additive and idempotent (the house rule for every
//      00X_*.sql), the table lands in sqlite_master, and — the law this table
//      exists under — NO COLUMN HOLDS A FIGURE. A stored number in a saved
//      composition is a number that can never be re-dated once the PDF leaves
//      the app, which is the whole of E-8;
//  2 · the ROUND TRIP is lossless for every input the DOCUMENT depends on —
//      picked sections, their per-section params, persona scope, as-of window.
//      047's lesson, applied to a document instead of a question;
//  3 · the THREE-STATE read: a real read of an empty artist carries a
//      `generatedAt` (it ran and found nothing); an unreadable/absent account
//      returns the frozen EMPTY spread with `generatedAt: null`;
//  4 · persona OWNERSHIP is enforced at WRITE (a persona belonging to another
//      artist is rejected, not merely FK-checked), and a deleted persona leaves
//      `personaMissing: true` rather than silently widening the document;
//  5 · the validators reject what the store must never hold, and let an UNKNOWN
//      section id through on purpose — a composition saved by a later build must
//      stay openable, and the honest handling of an unrecognised section is a
//      printed reason, not an unopenable document.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'report-compositions-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  saveComposition, updateComposition, renameComposition, deleteComposition,
} = require('../electron/v2/write-models/report-compositions');
const {
  loadReportCompositions, loadReportComposition,
} = require('../electron/v2/read-models/report-compositions-read-model');
const {
  validateCompositionPayload, validateCompositionPatch,
  validateCompositionId, validateCompositionName, validateComposeRequest,
} = require('../electron/shared/validate');

const MIGRATION = '048_report_compositions.sql';
const MIGRATION_PATH = path.resolve(
  __dirname, '..', 'electron', 'v2', 'db', 'schema', MIGRATION,
);

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function uid() { return crypto.randomUUID(); }
function now() { return new Date().toISOString(); }

function seedAccount(db, id = uid()) {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(id, 'Test Artist', ts, ts);
  return id;
}
function seedPersona(db, accountId, name = 'Alter Ego', id = uid()) {
  const ts = now();
  db.prepare('INSERT INTO personas (id, account_id, name, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(id, accountId, name, ts, ts);
  return id;
}

function fullPayload(over = {}) {
  return {
    name: 'Monthly artist report',
    sections: [
      { sectionId: 'streaming.catalog-momentum', params: { windowDays: 7 } },
      { sectionId: 'period.what-changed', params: {} },
      { sectionId: 'streaming.release-detail', params: { releaseIds: ['rel-1', 'rel-2'] } },
    ],
    preset: 'monthly-artist',
    personaId: null,
    personaName: '',
    window: { preset: 'last-90', start: '2026-06-01', end: '2026-08-24', label: 'June – August 2026' },
    scopeLine: 'Test Artist · June – August 2026',
    ...over,
  };
}

// ── 1 · the migration ───────────────────────────────────────────────────────

test('048: the migration file is additive and uses IF NOT EXISTS', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS report_compositions/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_report_compositions_account/);
  assert.ok(!/DROP\s+TABLE/i.test(sql), 'migration must not DROP a table');
  assert.ok(!/ALTER\s+TABLE\s+\w+\s+DROP/i.test(sql), 'migration must not drop a column');
  // Transaction control belongs to the runner, never to a migration body.
  const statements = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bBEGIN\b/i.test(statements), 'migration must not open its own transaction');
  assert.ok(!/\bCOMMIT\b/i.test(statements), 'migration must not commit its own transaction');
});

test('048: bootstrap lands report_compositions in sqlite_master, exactly once in the ledger', () => {
  const db = freshDb();
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='report_compositions'"
  ).get();
  assert.ok(table, 'report_compositions table is missing after bootstrap');
  const idx = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_report_compositions_account'"
  ).get();
  assert.ok(idx, 'idx_report_compositions_account is missing after bootstrap');

  const ledger = db.prepare(
    'SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?'
  ).get(MIGRATION);
  assert.strictEqual(ledger.n, 1, 'migration should be recorded exactly once');
});

test('048: a re-bootstrap of the same file does not re-apply the migration', () => {
  const file = path.join(TEST_BASE, 'reboot.sqlite');
  closeDatabase();
  bootstrap(file);
  const first = getDb().prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  closeDatabase();
  bootstrap(file);
  const second = getDb().prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  assert.strictEqual(first, 1);
  assert.strictEqual(second, 1);
});

test('048: NO COLUMN HOLDS A FIGURE — the composition stores a recipe, never a report', () => {
  const db = freshDb();
  const cols = db.prepare('PRAGMA table_info(report_compositions)').all().map((c) => c.name);
  // Anything that reads as a measured quantity is banned. A saved figure could
  // never be re-dated once the report left the app (E-8).
  const banned = /(^|_)(value|values|figure|figures|total|totals|count|counts|streams|followers|listeners|delta|deltas|result|results|answer|answers|metric|metrics|number|numbers)(_|$)/i;
  const offenders = cols.filter((c) => banned.test(c));
  assert.deepStrictEqual(offenders, [], `report_compositions must hold no figure columns, found: ${offenders.join(', ')}`);
  // And the recipe/scope columns it DOES hold are all present.
  for (const required of ['id', 'account_id', 'name', 'sections_json', 'preset', 'persona_id', 'window_json', 'created_at', 'updated_at', 'payload_json']) {
    assert.ok(cols.includes(required), `missing column ${required}`);
  }
});

// ── 2 · the round trip ──────────────────────────────────────────────────────

test('round trip: every input the document depends on survives save → load', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const personaId = seedPersona(db, accountId, 'Night Shift');

  const payload = fullPayload({ personaId, personaName: 'Night Shift' });
  const res = saveComposition({ accountId, ...payload });
  assert.ok(res && res.ok, `save failed: ${res && res.error}`);

  const { compositions, generatedAt } = loadReportCompositions(accountId);
  assert.ok(generatedAt, 'a read that ran must carry a generatedAt');
  assert.strictEqual(compositions.length, 1);

  const got = compositions[0];
  assert.strictEqual(got.name, payload.name);
  assert.strictEqual(got.preset, 'monthly-artist');
  // THE RECIPE — sections and their per-section params.
  assert.deepStrictEqual(got.sections, payload.sections);
  // THE SCOPE — the half a saved artifact must never drop.
  assert.strictEqual(got.personaId, personaId);
  assert.strictEqual(got.personaName, 'Night Shift');
  assert.strictEqual(got.personaMissing, false);
  assert.deepStrictEqual(got.window, payload.window);
  assert.strictEqual(got.scopeLine, payload.scopeLine);
  assert.strictEqual(got.accountId, accountId);
  assert.ok(got.createdAt && got.updatedAt);
});

test('round trip: loadReportComposition returns the single row, or null across accounts', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  const res = saveComposition({ accountId: a, ...fullPayload() });
  const one = loadReportComposition(a, res.composition.id);
  assert.ok(one);
  assert.strictEqual(one.name, 'Monthly artist report');
  // Artist scoping is enforced in the WHERE clause, not by the caller.
  assert.strictEqual(loadReportComposition(b, res.composition.id), null);
});

test('a composition is stored per artist: one artist never sees another artist\'s rail', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  saveComposition({ accountId: a, ...fullPayload({ name: 'A recipe' }) });
  saveComposition({ accountId: b, ...fullPayload({ name: 'B recipe' }) });
  assert.deepStrictEqual(loadReportCompositions(a).compositions.map((c) => c.name), ['A recipe']);
  assert.deepStrictEqual(loadReportCompositions(b).compositions.map((c) => c.name), ['B recipe']);
});

test('a duplicate name for one artist is an honest error, not a second row', () => {
  const db = freshDb();
  const a = seedAccount(db);
  assert.ok(saveComposition({ accountId: a, ...fullPayload() }).ok);
  const dupe = saveComposition({ accountId: a, ...fullPayload() });
  assert.ok(dupe.error, 'a duplicate name must be rejected');
  assert.strictEqual(loadReportCompositions(a).compositions.length, 1);
});

// ── 3 · the three-state read ────────────────────────────────────────────────

test('three-state: a read that RAN and found nothing is not the same as a read that could not run', () => {
  const db = freshDb();
  const a = seedAccount(db);

  const ran = loadReportCompositions(a);
  assert.deepStrictEqual(ran.compositions, []);
  assert.ok(ran.generatedAt, 'an empty artist still ran the read');

  const missing = loadReportCompositions(uid());
  assert.deepStrictEqual(missing.compositions, []);
  assert.strictEqual(missing.generatedAt, null, 'an unreadable account must report generatedAt: null');
});

// ── 4 · persona ownership and scope loss ────────────────────────────────────

test('persona OWNERSHIP is checked at write: another artist\'s persona is rejected', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  const bPersona = seedPersona(db, b, 'Not Yours');

  const res = saveComposition({ accountId: a, ...fullPayload({ personaId: bPersona, personaName: 'Not Yours' }) });
  assert.ok(res && res.error, 'a persona from another artist must not be accepted');
  assert.strictEqual(loadReportCompositions(a).compositions.length, 0);
});

test('a deleted persona leaves personaMissing: true, never a silent widening to the artist', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const personaId = seedPersona(db, a, 'Night Shift');
  saveComposition({ accountId: a, ...fullPayload({ personaId, personaName: 'Night Shift' }) });

  db.prepare('DELETE FROM personas WHERE id = ?').run(personaId);

  const got = loadReportCompositions(a).compositions[0];
  assert.strictEqual(got.personaId, null, 'the FK is SET NULL on persona delete');
  assert.strictEqual(got.personaName, 'Night Shift', 'the scope it was saved under is still nameable');
  assert.strictEqual(got.personaMissing, true, 'scope removal must be reported, never repaired');
});

test('the composition survives its persona: SET NULL, not CASCADE', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const personaId = seedPersona(db, a);
  saveComposition({ accountId: a, ...fullPayload({ personaId, personaName: 'Alter Ego' }) });
  db.prepare('DELETE FROM personas WHERE id = ?').run(personaId);
  assert.strictEqual(loadReportCompositions(a).compositions.length, 1);
});

test('removing the artist removes their compositions (CASCADE)', () => {
  const db = freshDb();
  const a = seedAccount(db);
  saveComposition({ accountId: a, ...fullPayload() });
  db.prepare('DELETE FROM accounts WHERE id = ?').run(a);
  const n = db.prepare('SELECT COUNT(*) AS n FROM report_compositions WHERE account_id = ?').get(a).n;
  assert.strictEqual(n, 0);
});

// ── 5 · update / rename / delete ────────────────────────────────────────────

test('update writes only the keys supplied, and an explicit null persona widens on purpose', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const personaId = seedPersona(db, a, 'Night Shift');
  const saved = saveComposition({ accountId: a, ...fullPayload({ personaId, personaName: 'Night Shift' }) });

  // Change only the sections. Persona, window and preset must be untouched.
  const r1 = updateComposition({
    accountId: a, id: saved.composition.id,
    sections: [{ sectionId: 'data.coverage', params: {} }],
  });
  assert.strictEqual(r1.updated, 1);
  const after1 = loadReportComposition(a, saved.composition.id);
  assert.deepStrictEqual(after1.sections, [{ sectionId: 'data.coverage', params: {} }]);
  assert.strictEqual(after1.personaId, personaId);
  assert.strictEqual(after1.preset, 'monthly-artist');
  assert.strictEqual(after1.window.end, '2026-08-24');

  // An explicit null persona is a real intent: widen to all personas.
  updateComposition({ accountId: a, id: saved.composition.id, personaId: null, personaName: '' });
  const after2 = loadReportComposition(a, saved.composition.id);
  assert.strictEqual(after2.personaId, null);
  assert.strictEqual(after2.personaMissing, false, 'a deliberate widening is not a lost scope');
});

test('update of a vanished composition is an idempotent 0, not an error', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const res = updateComposition({ accountId: a, id: uid(), sections: [] });
  assert.strictEqual(res.updated, 0);
});

test('rename is unique-per-artist and idempotent when the row is gone', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const one = saveComposition({ accountId: a, ...fullPayload({ name: 'One' }) });
  saveComposition({ accountId: a, ...fullPayload({ name: 'Two' }) });

  const clash = renameComposition({ accountId: a, id: one.composition.id, name: 'Two' });
  assert.ok(clash.error, 'renaming onto an existing name must be refused');

  const ok = renameComposition({ accountId: a, id: one.composition.id, name: 'One renamed' });
  assert.strictEqual(ok.renamed, 1);

  const gone = renameComposition({ accountId: a, id: uid(), name: 'Anything' });
  assert.strictEqual(gone.renamed, 0);
});

test('delete is a hard, idempotent removal', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const saved = saveComposition({ accountId: a, ...fullPayload() });
  assert.strictEqual(deleteComposition({ accountId: a, id: saved.composition.id }).removed, 1);
  assert.strictEqual(deleteComposition({ accountId: a, id: saved.composition.id }).removed, 0);
  assert.strictEqual(loadReportCompositions(a).compositions.length, 0);
});

// ── 6 · the validators ──────────────────────────────────────────────────────

test('validator: a well-formed payload is normalized, not merely accepted', () => {
  const out = validateCompositionPayload(fullPayload());
  assert.strictEqual(out.name, 'Monthly artist report');
  assert.strictEqual(out.sections.length, 3);
  assert.deepStrictEqual(out.sections[2].params.releaseIds, ['rel-1', 'rel-2']);
  // A numeric knob stays numeric so the serializer's Number.isInteger guard is real.
  assert.strictEqual(out.sections[0].params.windowDays, 7);
  assert.strictEqual(out.window.preset, 'last-90');
});

test('validator: an UNKNOWN section id passes, on purpose', () => {
  // A composition saved by a later build must stay openable. The honest handling
  // of a section this build does not know is a printed reason (compose.js), not
  // a payload this build refuses to load.
  const out = validateCompositionPayload(fullPayload({
    sections: [{ sectionId: 'future.section-nobody-shipped', params: {} }],
  }));
  assert.strictEqual(out.sections[0].sectionId, 'future.section-nobody-shipped');
});

test('validator: rejects what the store must never hold', () => {
  assert.throws(() => validateCompositionPayload(null), /Invalid composition payload/);
  assert.throws(() => validateCompositionPayload({ name: '   ' }), /required/);
  assert.throws(() => validateCompositionPayload(fullPayload({ sections: 'nope' })), /must be an array/);
  // A path-shaped section id is not a catalog id.
  assert.throws(() => validateCompositionPayload(fullPayload({
    sections: [{ sectionId: '../../etc/passwd' }],
  })), /catalog section id/);
  // A window whose start is after its end is a scope nobody can be under.
  assert.throws(() => validateCompositionPayload(fullPayload({
    window: { start: '2026-09-01', end: '2026-06-01' },
  })), /must not be after/);
  assert.throws(() => validateCompositionPayload(fullPayload({
    window: { end: 'August' },
  })), /YYYY-MM-DD/);
  assert.throws(() => validateCompositionId('a/b'), /Invalid composition id/);
  assert.throws(() => validateCompositionName(''), /required/);
});

test('validator: a patch keeps "leave alone" and "widen to all personas" apart', () => {
  const untouched = validateCompositionPatch({ preset: 'release-recap' });
  assert.ok(!('personaId' in untouched), 'an absent key must stay absent');
  const widened = validateCompositionPatch({ personaId: null });
  assert.ok('personaId' in widened);
  assert.strictEqual(widened.personaId, null);
});

test('validator: a compose request is either a saved id or an inline recipe', () => {
  const byId = validateComposeRequest({ compositionId: 'abc-123' });
  assert.deepStrictEqual(byId, { compositionId: 'abc-123' });
  const inline = validateComposeRequest({ sections: [{ sectionId: 'data.coverage' }] });
  assert.strictEqual(inline.sections.length, 1);
  assert.strictEqual(inline.personaId, null);
});
