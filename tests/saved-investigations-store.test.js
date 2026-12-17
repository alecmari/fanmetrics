'use strict';

// Saved investigations — migration 047 + its write/read models + the boundary
// validators.
//
// WHAT THIS FILE IS PINNING, beyond "the CRUD works":
//
//  1 · the migration is additive and idempotent (the house rule for every
//      00X_*.sql), and the table it lands is actually in sqlite_master;
//  2 · the ROUND TRIP is lossless for every input the answer depends on —
//      family, chips, persona scope, muted platforms, segment. The old app's
//      saved views dropped the last three, so a record that comes back without
//      them is the defect, not a cosmetic gap;
//  3 · the THREE-STATE read: a real read of an empty artist carries a
//      `generatedAt` (it ran and found nothing); an unreadable/absent account
//      returns the frozen EMPTY spread with `generatedAt: null`. Those are
//      different facts and the adapter branches on exactly this difference;
//  4 · a deleted persona leaves `personaMissing: true` rather than silently
//      widening the question to the whole artist;
//  5 · the validators reject what the store must never hold, and PRESERVE a
//      null chip value (which is a real "nothing selectable" state, not junk).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-investigations-'));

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
  saveInvestigation, renameInvestigation, deleteInvestigation,
} = require('../electron/v2/write-models/saved-investigations');
const {
  loadSavedInvestigations, loadSavedInvestigation,
} = require('../electron/v2/read-models/saved-investigations-read-model');
const {
  validateInvestigationPayload, validateInvestigationId, validateInvestigationName,
} = require('../electron/shared/validate');

const MIGRATION = '047_saved_investigations.sql';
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

// A saved question with EVERY scope input populated — the shape the fidelity
// assertions below read back.
function fullPayload(over = {}) {
  return {
    name: 'Winter growth',
    family: 'growth',
    params: { win: '365', rank: 'pct' },
    segment: 'investigations',
    personaId: null,
    personaName: '',
    hiddenPlatforms: ['spotify', 'amazon'],
    question: 'Over the last 12 months, which releases grew the most by % growth?',
    ...over,
  };
}

// ── 1 · the migration ───────────────────────────────────────────────────────

test('047: the migration file is additive and uses IF NOT EXISTS', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS saved_investigations/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_saved_investigations_account/);
  // A migration that drops or rewrites an existing object is not additive.
  assert.ok(!/DROP\s+TABLE/i.test(sql), 'migration must not DROP a table');
  assert.ok(!/ALTER\s+TABLE\s+\w+\s+DROP/i.test(sql), 'migration must not drop a column');
  // Transaction control belongs to the runner, never to a migration body.
  // Comment lines are stripped first — the header PROSE names BEGIN/COMMIT to
  // say the runner owns them, which is documentation, not a statement.
  const statements = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bBEGIN\b/i.test(statements), 'migration must not open its own transaction');
  assert.ok(!/\bCOMMIT\b/i.test(statements), 'migration must not commit its own transaction');
});

test('047: bootstrap lands saved_investigations in sqlite_master, exactly once in the ledger', () => {
  const db = freshDb();
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='saved_investigations'"
  ).get();
  assert.ok(table, 'saved_investigations table is missing after bootstrap');
  const idx = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_saved_investigations_account'"
  ).get();
  assert.ok(idx, 'idx_saved_investigations_account is missing after bootstrap');

  const ledger = db.prepare(
    'SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?'
  ).get(MIGRATION);
  assert.strictEqual(ledger.n, 1, 'migration should be recorded exactly once');
});

test('047: a re-bootstrap of the same file does not re-apply the migration', () => {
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

// ── 2 · the round trip ──────────────────────────────────────────────────────

test('round trip: every input the answer depends on survives save → load', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const personaId = seedPersona(db, accountId, 'Night Shift');

  const payload = fullPayload({ personaId, personaName: 'Night Shift' });
  const res = saveInvestigation({ accountId, ...payload });
  assert.ok(res && res.ok, `save failed: ${res && res.error}`);

  const { investigations, generatedAt } = loadSavedInvestigations(accountId);
  assert.ok(generatedAt, 'a read that ran must carry a generatedAt');
  assert.strictEqual(investigations.length, 1);

  const got = investigations[0];
  assert.strictEqual(got.name, payload.name);
  assert.strictEqual(got.family, payload.family);
  // THE CHIPS — the question itself.
  assert.deepStrictEqual(got.params, payload.params);
  // THE SCOPE — the half the old saved-views defect dropped.
  assert.strictEqual(got.personaId, personaId);
  assert.strictEqual(got.personaName, 'Night Shift');
  assert.strictEqual(got.personaMissing, false);
  assert.deepStrictEqual(got.hiddenPlatforms, ['spotify', 'amazon']);
  assert.strictEqual(got.segment, 'investigations');
  assert.strictEqual(got.question, payload.question);
  assert.strictEqual(got.accountId, accountId);
  assert.ok(got.createdAt && got.updatedAt);
});

test('round trip: loadSavedInvestigation returns the single row, or null across accounts', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  const res = saveInvestigation({ accountId: a, ...fullPayload() });
  const one = loadSavedInvestigation(a, res.investigation.id);
  assert.ok(one);
  assert.strictEqual(one.name, 'Winter growth');
  // Artist scoping is enforced in the WHERE clause, not by the caller.
  assert.strictEqual(loadSavedInvestigation(b, res.investigation.id), null);
});

test('a question is stored per artist: one artist never sees another artist\'s list', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  saveInvestigation({ accountId: a, ...fullPayload({ name: 'A question' }) });
  assert.strictEqual(loadSavedInvestigations(a).investigations.length, 1);
  assert.strictEqual(loadSavedInvestigations(b).investigations.length, 0);
});

// ── 3 · the three-state read ────────────────────────────────────────────────

test('honest empty: an artist with nothing saved reads as [] WITH a generatedAt', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const vm = loadSavedInvestigations(accountId);
  assert.deepStrictEqual(vm.investigations, []);
  assert.ok(vm.generatedAt, 'an empty-but-successful read must be distinguishable from a failed one');
});

test('unread: an unknown account returns the frozen EMPTY spread (generatedAt null)', () => {
  freshDb();
  const vm = loadSavedInvestigations(uid());
  assert.deepStrictEqual(vm.investigations, []);
  assert.strictEqual(vm.generatedAt, null);
});

test('the EMPTY spread is a fresh OUTER object, over a frozen inner list', () => {
  freshDb();
  const first = loadSavedInvestigations(uid());
  const second = loadSavedInvestigations(uid());
  // A fresh outer object per call: writing a field on one read cannot be seen
  // by the next.
  assert.notStrictEqual(first, second);
  first.generatedAt = 'poisoned';
  assert.strictEqual(second.generatedAt, null);
  // And the shared inner array is frozen, so the house's "never hand back the
  // frozen EMPTY itself" rule is belt AND braces here.
  assert.ok(Object.isFrozen(first.investigations));
  assert.throws(() => first.investigations.push({ id: 'poison' }), TypeError);
});

// ── 4 · scope integrity ─────────────────────────────────────────────────────

test('a deleted persona flags personaMissing rather than silently widening the scope', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const personaId = seedPersona(db, accountId, 'Night Shift');
  saveInvestigation({ accountId, ...fullPayload({ personaId, personaName: 'Night Shift' }) });

  db.prepare('DELETE FROM personas WHERE id = ?').run(personaId);

  const got = loadSavedInvestigations(accountId).investigations[0];
  // The record SURVIVES (ON DELETE SET NULL, not CASCADE) …
  assert.ok(got, 'deleting a persona must not delete the analyst\'s saved question');
  // … its scope pointer is gone …
  assert.strictEqual(got.personaId, null);
  // … and the surface can tell "scope removed" from "saved for all personas".
  assert.strictEqual(got.personaMissing, true);
  assert.strictEqual(got.personaName, 'Night Shift');
});

test('a question saved for ALL personas is not confused with a removed scope', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  saveInvestigation({ accountId, ...fullPayload({ personaId: null, personaName: '' }) });
  const got = loadSavedInvestigations(accountId).investigations[0];
  assert.strictEqual(got.personaId, null);
  assert.strictEqual(got.personaMissing, false);
});

test('removing the artist removes their saved questions (FK CASCADE)', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  saveInvestigation({ accountId, ...fullPayload() });
  db.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM saved_investigations WHERE account_id = ?').get(accountId);
  assert.strictEqual(rows.n, 0, 'a reused account UUID must never inherit saved questions');
});

// ── 5 · writes ──────────────────────────────────────────────────────────────

test('two questions cannot share a name for one artist — the collision is a stated error', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  assert.ok(saveInvestigation({ accountId, ...fullPayload() }).ok);
  const dup = saveInvestigation({ accountId, ...fullPayload() });
  assert.ok(dup && dup.error, 'a duplicate name must return an error, not throw and not silently overwrite');
  assert.match(dup.error, /already exists/i);
  assert.strictEqual(loadSavedInvestigations(accountId).investigations.length, 1);
});

test('the same name IS allowed for two different artists', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  assert.ok(saveInvestigation({ accountId: a, ...fullPayload() }).ok);
  assert.ok(saveInvestigation({ accountId: b, ...fullPayload() }).ok);
});

test('rename: changes the name, and a rename onto a taken name is a stated error', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const one = saveInvestigation({ accountId, ...fullPayload({ name: 'First' }) }).investigation;
  saveInvestigation({ accountId, ...fullPayload({ name: 'Second' }) });

  const ok = renameInvestigation({ accountId, id: one.id, name: 'Renamed' });
  assert.strictEqual(ok.renamed, 1);
  assert.strictEqual(loadSavedInvestigation(accountId, one.id).name, 'Renamed');

  const clash = renameInvestigation({ accountId, id: one.id, name: 'Second' });
  assert.ok(clash.error, 'renaming onto a taken name must be an error, never a silent no-op');
  assert.strictEqual(loadSavedInvestigation(accountId, one.id).name, 'Renamed');
});

test('rename/delete are idempotent: a missing id reports 0 rather than throwing', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  assert.strictEqual(renameInvestigation({ accountId, id: uid(), name: 'Nope' }).renamed, 0);
  assert.strictEqual(deleteInvestigation({ accountId, id: uid() }).removed, 0);
});

test('delete removes the row, and only for the owning artist', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  const rec = saveInvestigation({ accountId: a, ...fullPayload() }).investigation;
  assert.strictEqual(deleteInvestigation({ accountId: b, id: rec.id }).removed, 0);
  assert.strictEqual(loadSavedInvestigations(a).investigations.length, 1);
  assert.strictEqual(deleteInvestigation({ accountId: a, id: rec.id }).removed, 1);
  assert.strictEqual(loadSavedInvestigations(a).investigations.length, 0);
});

test('nothing in the stored row is an ANSWER — only the question and its scope', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  saveInvestigation({ accountId, ...fullPayload() });
  const cols = db.prepare('PRAGMA table_info(saved_investigations)').all().map((c) => c.name);
  // The whole feature rests on "the answer is re-run, never stored". A column
  // that could hold a figure would make a stale answer printable.
  for (const forbidden of ['value', 'answer', 'result', 'figure', 'captured_at']) {
    assert.ok(!cols.includes(forbidden), `saved_investigations must not carry an answer column (${forbidden})`);
  }
});

// ── 6 · corrupt-row tolerance ───────────────────────────────────────────────

test('a row with unparseable JSON still LISTS (so it can be removed) rather than sinking the read', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const rec = saveInvestigation({ accountId, ...fullPayload() }).investigation;
  db.prepare('UPDATE saved_investigations SET params_json = ?, hidden_platforms_json = ? WHERE id = ?')
    .run('{not json', 'nope', rec.id);
  const got = loadSavedInvestigations(accountId).investigations[0];
  assert.ok(got, 'one corrupt blob must not take the whole list down');
  assert.deepStrictEqual(got.params, {});
  assert.deepStrictEqual(got.hiddenPlatforms, []);
});

// ── 7 · the boundary validators ─────────────────────────────────────────────

test('validateInvestigationPayload keeps a null chip value (a real "nothing selectable" state)', () => {
  const out = validateInvestigationPayload({ name: 'Geo', family: 'geo', params: { song: null } });
  assert.ok(Object.prototype.hasOwnProperty.call(out.params, 'song'));
  assert.strictEqual(out.params.song, null);
});

test('validateInvestigationPayload trims and NFC-normalizes the name, and requires one', () => {
  assert.strictEqual(validateInvestigationPayload({ name: '  Spaced  ', family: 'growth' }).name, 'Spaced');
  assert.throws(() => validateInvestigationPayload({ name: '   ', family: 'growth' }), /required/);
  assert.throws(() => validateInvestigationPayload({ name: 'x'.repeat(200), family: 'growth' }), /exceeds/);
  assert.throws(() => validateInvestigationPayload({ name: 'bad name', family: 'growth' }), /control/);
});

test('validateInvestigationPayload refuses a non-slug family, segment or param key', () => {
  assert.throws(() => validateInvestigationPayload({ name: 'n', family: '../etc' }), /family/);
  assert.throws(() => validateInvestigationPayload({ name: 'n', family: 'Growth' }), /family/);
  assert.throws(() => validateInvestigationPayload({ name: 'n', family: 'growth', segment: 'a/b' }), /segment/);
  assert.throws(() => validateInvestigationPayload({ name: 'n', family: 'growth', params: { 'a b': 'x' } }), /param key/);
});

test('validateInvestigationPayload refuses non-platform-key hidden platforms', () => {
  assert.throws(
    () => validateInvestigationPayload({ name: 'n', family: 'growth', hiddenPlatforms: ['../x'] }),
    /hiddenPlatforms/,
  );
  const ok = validateInvestigationPayload({
    name: 'n', family: 'growth', hiddenPlatforms: ['instagram_2', 'spotify', 'spotify'],
  });
  // Deduped, order preserved — the compound account key survives.
  assert.deepStrictEqual(ok.hiddenPlatforms, ['instagram_2', 'spotify']);
});

test('validateInvestigationPayload caps the params blob', () => {
  const params = {};
  for (let i = 0; i < 20; i += 1) params[`k${i}`] = 'v';
  assert.throws(() => validateInvestigationPayload({ name: 'n', family: 'growth', params }), /params exceed/);
});

test('validateInvestigationId refuses path-shaped and control-char ids', () => {
  assert.strictEqual(validateInvestigationId('abc-123'), 'abc-123');
  assert.throws(() => validateInvestigationId('../secrets'), /Invalid investigation id/);
  assert.throws(() => validateInvestigationId('a b'), /Invalid investigation id/);
  assert.throws(() => validateInvestigationId(7), /Invalid investigation id/);
});

test('validateInvestigationName is the same rule the payload applies', () => {
  assert.strictEqual(validateInvestigationName('  Kept  '), 'Kept');
  assert.throws(() => validateInvestigationName(''), /required/);
});

// ── 6 · persona OWNERSHIP (Codex adversarial finding, 2026-08-26) ───────────
//
// The 047 FK proves a persona EXISTS, not that it belongs to the saving
// account. A persona from another artist would pass the FK, then miss the
// account-scoped resolver at re-run time and silently widen the question to
// the whole artist while still reading as scoped. Two independent walls:
// the write model rejects it, and the read model flags a non-resolving
// persona_id as personaMissing (the same honest "scope removed" state a
// SET-NULL delete gets) instead of letting it run artist-total unlabeled.

test('a persona belonging to ANOTHER artist is rejected at save', () => {
  const db = freshDb();
  const artistA = seedAccount(db);
  const artistB = seedAccount(db);
  const personaOfB = seedPersona(db, artistB, 'B’s Alter Ego');

  const res = saveInvestigation({
    accountId: artistA,
    ...fullPayload({ personaId: personaOfB, personaName: 'B’s Alter Ego' }),
  });
  assert.ok(res && res.error, 'a cross-account persona must be a stated error, not a save');
  assert.match(res.error, /persona/i);
  assert.match(res.error, /not saved/i);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM saved_investigations WHERE account_id = ?')
    .get(artistA);
  assert.strictEqual(rows.n, 0, 'nothing may be persisted for the rejected save');
});

test('a persisted cross-account persona_id reads back as personaMissing, never as intact scope', () => {
  const db = freshDb();
  const artistA = seedAccount(db);
  const artistB = seedAccount(db);
  const personaOfB = seedPersona(db, artistB, 'B’s Alter Ego');

  // Simulate a pre-ownership-check row (or direct DB tampering): insert the
  // bad reference beneath the write model. The FK passes — that is the trap.
  const ts = now();
  db.prepare(`INSERT INTO saved_investigations
    (id, account_id, name, family, params_json, segment, persona_id,
     hidden_platforms_json, created_at, updated_at, payload_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(uid(), artistA, 'Smuggled scope', 'outliers', '{}', 'investigations',
      personaOfB, '[]', ts, ts, JSON.stringify({ personaName: 'B’s Alter Ego', question: '' }));

  const list = loadSavedInvestigations(artistA);
  assert.strictEqual(list.investigations.length, 1);
  const rec = list.investigations[0];
  assert.strictEqual(rec.personaMissing, true,
    'a persona_id that does not resolve FOR THIS ACCOUNT must surface as scope-removed');

  // And the single-record read agrees — the pin and the rail read this shape.
  const one = loadSavedInvestigation(artistA, rec.id);
  assert.strictEqual(one.personaMissing, true);
});

test('a persona OWNED by the saving artist still saves and reads with intact scope', () => {
  const db = freshDb();
  const artistA = seedAccount(db);
  const personaOfA = seedPersona(db, artistA, 'Own Alias');

  const res = saveInvestigation({
    accountId: artistA,
    ...fullPayload({ name: 'Scoped fine', family: 'outliers', personaId: personaOfA, personaName: 'Own Alias' }),
  });
  assert.ok(res && res.ok, 'an owned persona must save');
  const rec = loadSavedInvestigation(artistA, res.investigation.id);
  assert.strictEqual(rec.personaId, personaOfA);
  assert.strictEqual(rec.personaMissing, false, 'an owned, live persona is intact scope');
});
