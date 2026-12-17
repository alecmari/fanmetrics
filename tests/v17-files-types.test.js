'use strict';

// 1.7 Files: the Flyer, Logo and Bio types (owner decision 2026-10-01) end to
// end — migration 090 (file_items rebuilt with a widened type CHECK, every
// row, child, index and trigger kept), the write / read models, the release
// and event card slots, and the guesser's name / content hints.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-types-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const W = require('../electron/v2/write-models/files');
const RM = require('../electron/v2/read-models/files-read-model');
const G = require('../electron/files/guess');
const compat = require('../electron/v2/sync/migration-compat');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const SCHEMA = path.join(__dirname, '../electron/v2/db/schema');
const M090 = '090_file_types_flyer_logo_bio.sql';
const sql090 = fs.readFileSync(path.join(SCHEMA, M090), 'utf8');
const T0 = '2026-10-01T12:00:00.000Z';
const sha = (n) => n.toString(16).padStart(64, '0');

function insertRow(db, table, values) {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
  const row = { ...values };
  for (const c of cols) {
    if (Object.hasOwn(row, c.name) || !c.notnull || c.dflt_value != null || c.pk) continue;
    if (/_day$/.test(c.name)) row[c.name] = '2026-10-10';
    else if (/_at$/.test(c.name)) row[c.name] = T0;
    else row[c.name] = 'x';
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...names.map((n) => row[n]));
}

// Every migration before 090, raw, each in its own transaction (the runner's shape).
function dbBefore090() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of fs.readdirSync(SCHEMA).filter((x) => x.endsWith('.sql')).sort()) {
    if (f >= M090) break;
    db.exec('BEGIN');
    db.exec(fs.readFileSync(path.join(SCHEMA, f), 'utf8'));
    db.exec('COMMIT');
  }
  return db;
}
function apply090(db) {
  db.exec('BEGIN');
  try { db.exec(sql090); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Seed the file tables with every relation the rebuild must keep.
function seed(db) {
  insertRow(db, 'accounts', { id: 'acc-a', name: 'Artist A', created_at: T0, updated_at: T0 });
  insertRow(db, 'releases', { id: 'rel-1', account_id: 'acc-a', title: 'Blue Skies', canonical_key: 'blue-skies', created_at: T0, updated_at: T0 });
  insertRow(db, 'events', { id: 'ev-1', account_id: 'acc-a', type: 'show', title: 'Knuckleheads', starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0 });
  for (const n of [1, 2, 3, 4]) {
    db.prepare('INSERT INTO files (sha256, size_bytes, mime, original_name, stored_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sha(n), 100 + n, 'application/pdf', `f${n}.pdf`, `aa/${sha(n)}`, T0);
  }
  const item = db.prepare(`INSERT INTO file_items (id, file_sha, display_name, type, account_id, release_id, event_id, added_by,
                              version_of, guess_confidence, created_at, updated_at, deleted_at, replaced_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  item.run('it-1', sha(1), 'One sheet', 'one_sheet', 'acc-a', 'rel-1', null, 'Alec', null, 0.85, T0, T0, null, null);
  item.run('it-old', sha(2), 'One sheet v1', 'one_sheet', 'acc-a', 'rel-1', null, 'Alec', 'it-1', null, T0, T0, null, T0);
  item.run('it-org', sha(3), 'Org press', 'press', null, null, null, null, null, null, T0, T0, null, null);
  item.run('it-del', sha(4), 'Old rider', 'rider', 'acc-a', null, 'ev-1', null, null, 0.4, T0, T0, T0, null);
  db.prepare('INSERT INTO collections (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('col-1', 'Press kit', T0, T0);
  db.prepare('INSERT INTO collection_items (collection_id, item_id, added_at) VALUES (?, ?, ?)').run('col-1', 'it-1', T0);
  db.prepare('INSERT INTO tags (id, name, norm, created_at) VALUES (?, ?, ?, ?)').run(1, 'Press kit', 'presskit', T0);
  db.prepare('INSERT INTO item_tags (item_id, tag_id, added_at) VALUES (?, ?, ?)').run('it-1', 1, T0);
  db.prepare('INSERT INTO item_tags (item_id, tag_id, added_at) VALUES (?, ?, ?)').run('it-del', 1, T0);
  db.prepare(`INSERT INTO file_item_details (item_id, owner_scope, deleted_by, was_on_label, was_on_day, journal_day, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run('it-org', 'org', null, null, null, '2026-10-02', T0);
  db.prepare(`INSERT INTO file_item_details (item_id, owner_scope, deleted_by, was_on_label, was_on_day, journal_day, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run('it-del', 'artist', 'Alec', 'Knuckleheads', '2026-10-09', null, T0);
}

const dump = (db, t, order) => db.prepare(`SELECT * FROM ${t} ORDER BY ${order}`).all().map((r) => ({ ...r }));
const TABLES = [['file_items', 'id'], ['collection_items', 'collection_id, item_id'], ['item_tags', 'item_id, tag_id'],
  ['file_item_details', 'item_id'], ['files', 'sha256'], ['collections', 'id'], ['tags', 'id']];
const snapshot = (db) => Object.fromEntries(TABLES.map(([t, o]) => [t, dump(db, t, o)]));
const objectsOn = (db) => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
  WHERE tbl_name IN ('file_items', 'collection_items', 'item_tags', 'file_item_details') AND name NOT LIKE 'sqlite_autoindex_%'
  ORDER BY type, name`).all().map((r) => ({ ...r }));
const fkInto = (db) => db.prepare(`SELECT m.name AS child, fk."from" AS col, fk.on_delete AS onDelete FROM sqlite_master m, pragma_foreign_key_list(m.name) fk
  WHERE m.type = 'table' AND fk."table" = 'file_items' ORDER BY 1, 2`).all().map((r) => ({ ...r }));

// ---- migration 090 -----------------------------------------------------------
test('090: before it, file_items refuses flyer; after it, every row, child, index, trigger and FK is kept', () => {
  const db = dbBefore090();
  seed(db);
  assert.throws(() => db.prepare("UPDATE file_items SET type = 'flyer' WHERE id = 'it-1'").run(), /CHECK/);
  const before = snapshot(db);
  const objsBefore = objectsOn(db).filter((o) => o.type !== 'table' || o.name !== 'file_items');
  const fksBefore = fkInto(db);
  apply090(db);
  assert.deepEqual(snapshot(db), before, 'every row of every file table is kept, value for value');
  const after = objectsOn(db);
  assert.deepEqual(after.filter((o) => o.type !== 'table' || o.name !== 'file_items'), objsBefore,
    'indexes, triggers and child tables are byte-identical');
  assert.deepEqual(fkInto(db), fksBefore, 'the same tables point at file_items, with the same actions');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'm090_%'").all(), [], 'no TEMP table left');
  for (const t of ['flyer', 'logo', 'bio']) db.prepare('UPDATE file_items SET type = ? WHERE id = ?').run(t, 'it-1');
  assert.throws(() => db.prepare("UPDATE file_items SET type = 'contract' WHERE id = 'it-1'").run(), /CHECK/);
  // The cascades still work on the new table (and only through it).
  db.prepare("DELETE FROM file_items WHERE id = 'it-1'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM file_items WHERE id = 'it-old'").get().n, 0, 'versions cascade');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM collection_items WHERE item_id = 'it-1'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM item_tags WHERE item_id = 'it-del'").get().n, 1, 'other rows untouched');
  // 073's trigger still fires on the rebuilt table.
  db.prepare("UPDATE file_items SET account_id = 'acc-a', updated_at = ? WHERE id = 'it-org'").run('2026-10-03T00:00:00.000Z');
  assert.equal(db.prepare("SELECT owner_scope FROM file_item_details WHERE item_id = 'it-org'").get().owner_scope, 'artist');
  db.close();
});

test('090: re-running it (a forgotten ledger row) keeps everything again', () => {
  const db = dbBefore090();
  seed(db);
  apply090(db);
  db.prepare("UPDATE file_items SET type = 'flyer' WHERE id = 'it-org'").run();
  const before = snapshot(db);
  const objs = objectsOn(db);
  apply090(db);
  assert.deepEqual(snapshot(db), before);
  assert.deepEqual(objectsOn(db), objs, 'the same DDL text, so the MIG-2 audit and the outbox baseline still match');
  db.close();
});

test('090 guard: a table, index, trigger or column it has not reviewed refuses the file, and nothing changes', () => {
  const cases = [
    ['CREATE TABLE file_shares (id TEXT PRIMARY KEY, item_id TEXT REFERENCES file_items(id) ON DELETE CASCADE)',
      /m090_a_table_not_reviewed_here_references_file_items/],
    ['CREATE INDEX idx_file_items_name ON file_items (display_name)', /m090_an_index_or_trigger_not_reviewed_here/],
    ['CREATE TRIGGER trg_item_tags_gone AFTER DELETE ON item_tags BEGIN SELECT 1; END', /m090_an_index_or_trigger_not_reviewed_here/],
    ['ALTER TABLE file_items ADD COLUMN pinned INTEGER', /m090_file_items_has_a_column_not_reviewed_here/],
    // A grandchild: step 2 empties file_item_details, which would cascade into it (critic F1).
    ['CREATE TABLE file_item_notes (item_id TEXT NOT NULL REFERENCES file_item_details(item_id) ON DELETE CASCADE, note TEXT); '
      + "INSERT INTO file_item_notes VALUES ('it-org', 'keep me')",
      /m090_a_table_references_a_child_of_file_items/],
    ['CREATE TABLE tag_notes (item_id TEXT, tag_id INTEGER, note TEXT, FOREIGN KEY (item_id, tag_id) REFERENCES item_tags(item_id, tag_id) ON DELETE CASCADE); '
      + "INSERT INTO tag_notes VALUES ('it-1', 1, 'keep me')",
      /m090_a_table_references_a_child_of_file_items/],
    ['CREATE TABLE coll_notes (collection_id TEXT, item_id TEXT, FOREIGN KEY (collection_id, item_id) REFERENCES collection_items(collection_id, item_id))',
      /m090_a_table_references_a_child_of_file_items/],
  ];
  for (const [ddl, re] of cases) {
    const db = dbBefore090();
    seed(db);
    db.exec(ddl);
    const before = snapshot(db);
    assert.throws(() => apply090(db), re, ddl);
    assert.deepEqual(snapshot(db), before, `rolled back whole: ${ddl}`);
    const kept = /CREATE TABLE (\w+) .*keep me/s.exec(ddl);
    if (kept) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${kept[1]} WHERE note = 'keep me'`).get().n, 1, `grandchild row kept: ${kept[1]}`);
    assert.throws(() => db.prepare("UPDATE file_items SET type = 'flyer' WHERE id = 'it-1'").run(), /CHECK/);
    db.close();
  }
});

test('090 is registered: additive (borderline, LOCAL_ONLY rebuild) in migration-compat', () => {
  assert.equal(compat.MIGRATIONS[M090].kind, 'additive');
  assert.match(compat.MIGRATIONS[M090].note, /file_items/);
});

// ---- write / read models on the real runner ------------------------------------
const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const ctx = { db, now: T0 };
insertRow(db, 'accounts', { id: 'acc-a', name: 'Artist A', created_at: T0, updated_at: T0 });
insertRow(db, 'releases', { id: 'rel-1', account_id: 'acc-a', title: 'Blue Skies', canonical_key: 'blue-skies', created_at: T0, updated_at: T0 });
insertRow(db, 'events', { id: 'ev-1', account_id: 'acc-a', type: 'show', title: 'Knuckleheads', starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0 });
const blob = (n, extra = {}) => ({ sha256: sha(n), sizeBytes: 100 + n, mime: 'image/png', originalName: `f${n}.png`, storedPath: `aa/${sha(n)}`, ...extra });

test('write + read models: flyer, logo and bio are types; views, facets and card slots carry them', () => {
  assert.deepEqual(W.ITEM_TYPES.slice(-3), ['flyer', 'logo', 'bio']);
  const flyer = W.addItem({ ...blob(11), type: 'flyer', accountId: 'acc-a', eventId: 'ev-1' }, ctx).itemId;
  const logo = W.addItem({ ...blob(12), type: 'logo', accountId: 'acc-a' }, ctx).itemId;
  const bio = W.addItem({ ...blob(13, { mime: 'application/pdf', originalName: 'bio.pdf' }), type: 'bio', accountId: 'acc-a', releaseId: 'rel-1' }, ctx).itemId;
  const cover = W.addItem({ ...blob(14), type: 'cover', accountId: 'acc-a', releaseId: 'rel-1' }, ctx).itemId;
  W.updateItem({ id: cover, type: 'logo' }, ctx);
  W.updateItem({ id: cover, type: 'cover' }, ctx);
  assert.throws(() => W.addItem({ ...blob(15), type: 'contract' }, ctx), /Unknown file type/);

  const ids = (r) => r.items.map((i) => i.id).sort();
  assert.deepEqual(ids(RM.listFiles({ view: 'type', type: 'flyer' }, ctx)), [flyer]);
  assert.deepEqual(ids(RM.listFiles({ view: 'type', type: 'logo' }, ctx)), [logo]);
  assert.deepEqual(ids(RM.listFiles({ view: 'type', type: 'bio' }, ctx)), [bio]);
  assert.equal(RM.listFiles({ view: 'type', type: 'poster' }, ctx).error, 'Unknown file type.');
  const byType = Object.fromEntries(RM.facets({}, ctx).byType.map((r) => [r.type, r.count]));
  assert.deepEqual([byType.flyer, byType.logo, byType.bio, byType.cover], [1, 1, 1, 1]);

  const rel = RM.releaseFilesCard({ releaseId: 'rel-1' }, ctx);
  // Bio is a backend type now, so the drawn Bio slot is back (mock README MI5; critic R2-1).
  assert.deepEqual(rel.slots, [{ type: 'cover', count: 1 }, { type: 'press', count: 0 }, { type: 'one_sheet', count: 0 }, { type: 'bio', count: 1 }]);
  assert.equal(rel.byType.bio, 1);
  assert.deepEqual(RM.RELEASE_SLOTS, ['cover', 'press', 'one_sheet', 'bio']);
  const ev = RM.eventFilesCard({ eventId: 'ev-1' }, ctx);
  assert.deepEqual(ev.slots, [{ type: 'rider', count: 0 }, { type: 'flyer', count: 1 }]);
  assert.deepEqual(RM.releaseFilesCard({}, ctx).slots, []);
  assert.deepEqual(RM.eventFilesCard({}, ctx).slots, []);
});

// ---- guess hints -----------------------------------------------------------------
const pdf = { kind: 'pdf', family: 'pdf' };
const png = { kind: 'png', family: 'image' };
const type = (name, sniff, extra = {}) => G.guess({ name, sniff, ...extra }, ctx).type;

test('guess: flyer and poster names are Flyers, as documents and as images (square or not)', () => {
  assert.equal(type('Knuckleheads flyer.pdf', pdf).value, 'flyer');
  assert.equal(type('gig_poster_final.pdf', pdf).value, 'flyer');
  assert.equal(type('Oct 9 Flyers.png', png, { image: { width: 1080, height: 1350 } }).value, 'flyer');
  const sq = type('tour poster art.png', png, { image: { width: 2000, height: 2000 } });
  assert.deepEqual([sq.value, sq.source], ['flyer', 'name'], 'a square poster is not cover art');
  assert.equal(type('Blue Skies cover poster.png', png, { image: { width: 3000, height: 3000 } }).value, 'cover', '"cover" keeps a cover');
});

test('guess: logo names and vector marks are Logos', () => {
  assert.equal(type('Artist A logo.png', png, { image: { width: 1200, height: 1200 } }).value, 'logo');
  assert.equal(type('wordmark-white.png', png, { image: { width: 800, height: 200 } }).value, 'logo');
  assert.equal(type('LOGOS.pdf', pdf).value, 'logo');
  const svg = type('mark.svg', { kind: 'markup', family: 'markup' });
  assert.deepEqual([svg.value, svg.source], ['logo', 'kind']);
  assert.ok(svg.confidence < 0.6, 'the format alone is a hint that gets reviewed (critic R2-4)');
  assert.equal(type('mark', { kind: 'markup', family: 'markup' }, { text: '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>' }).value, 'logo');
  assert.equal(type('brand.eps', { kind: 'unknown', family: 'unknown' }).value, 'logo');
});

test('guess: bio, biography and press bio are Bios; press kits stay Press', () => {
  assert.equal(type('Artist A bio.docx', { kind: 'docx', family: 'office' }).value, 'bio');
  assert.equal(type('Biography 2026.pdf', pdf).value, 'bio');
  assert.equal(type('press bio short.pdf', pdf).value, 'bio');
  assert.equal(type('press kit.pdf', pdf).value, 'press');
  assert.equal(type('EPK.pdf', pdf).value, 'press');
  // Flyer, Logo and Bio come from the NAME only; first-page prose never makes one (critic F2).
  const byText = type('document.pdf', pdf, { text: 'Artist A — Biography. Born in Austin' });
  assert.deepEqual([byText.value, byText.source, Math.round(byText.confidence * 100) / 100], ['press', 'text', 0.6], 'as before 090');
  assert.equal(type('scan.pdf', pdf, { text: 'Gig poster — Knuckleheads Oct 9' }).value, 'doc');
  // The existing rules keep their order: a one-sheet and a rider still win.
  assert.equal(type('one sheet with bio.pdf', pdf).value, 'one_sheet');
  assert.equal(type('tech rider.pdf', pdf).value, 'rider');
});

test('guess: prose mentioning posters, logos or a biography is not a Flyer, Logo or Bio (critic F2)', () => {
  const adv = type('Knuckleheads advance.pdf', pdf, { text: 'Please include venue logo on all posters' });
  assert.equal(adv.value, 'doc');
  assert.equal(type('Settlement.pdf', pdf, { text: 'Merch: posters 10 sold' }).value, 'doc');
  const plan = type('Release plan.docx', { kind: 'docx', family: 'office' }, { text: 'Press: update artist bio and send the new logo' });
  assert.deepEqual([plan.value, plan.source], ['press', 'text']);
  const epk = type('untitled.pdf', pdf, { text: 'PRESS KIT — Artist A. Biography: born in Austin' });
  assert.deepEqual([epk.value, epk.source], ['press', 'text'], 'an EPK that mentions a biography stays Press');
  for (const g of [adv, plan, epk]) assert.ok(g.confidence < 0.65);
});

test('guess: a bio photo is a Photo; a named flyer in a vector format is a Flyer (critic F3)', () => {
  assert.equal(type('Bio Photo.jpg', { kind: 'jpeg', family: 'image' }, { image: { width: 2000, height: 3000 } }).value, 'photo');
  assert.equal(type('Elias - bio pic.jpg', { kind: 'jpeg', family: 'image' }, { image: { width: 1200, height: 1600 } }).value, 'photo');
  const ai = type('Elias Flyer.ai', pdf);
  assert.deepEqual([ai.value, ai.source], ['flyer', 'name']);
  assert.equal(type('Tour poster.eps', { kind: 'unknown', family: 'unknown' }).value, 'flyer');
  assert.equal(type('Artist A bio.svg', { kind: 'markup', family: 'markup' }).value, 'bio');
  // With no name rule a vector file is still a Logo.
  assert.equal(type('mark.ai', pdf).value, 'logo');
});

test('guess: square single art for a song titled Poster/Flyer/Logo is cover art, flagged for review (critic R2-2)', () => {
  const sq = { image: { width: 3000, height: 3000 } };
  const jpg = { kind: 'jpeg', family: 'image' };
  for (const n of ['Poster Child single art.jpg', 'Flyer album art.jpg', 'Logo artwork.png', 'Poster Child cover.jpg']) {
    const g = type(n, jpg, sq);
    assert.equal(g.value, 'cover', n);
    assert.ok(g.confidence < 0.6, `${n} is reviewed`);
  }
  // Plain cover words with no flyer/logo word stay confident covers.
  const plain = type('Blue Skies single art.jpg', jpg, sq);
  assert.deepEqual([plain.value, plain.confidence >= 0.6], ['cover', true]);
  assert.equal(type('Blue Skies art.png', png, sq).confidence, 0.9);
  // Off the square the flyer / logo name still wins.
  assert.equal(type('Poster Child single art.jpg', jpg, { image: { width: 1080, height: 1350 } }).value, 'flyer');
  assert.equal(type('logo artwork.png', png, { image: { width: 800, height: 200 } }).value, 'logo');
  // "art" alone is not a strong cover word: a square gig poster is still a Flyer.
  assert.equal(type('tour poster art.png', png, { image: { width: 2000, height: 2000 } }).value, 'flyer');
});

test('guess: a vector file with no telling name is a low-confidence Logo (critic R2-4)', () => {
  for (const [n, s] of [['Track 01.eps', { kind: 'unknown', family: 'unknown' }], ['setlist.ai', pdf], ['brand.eps', { kind: 'unknown', family: 'unknown' }]]) {
    const g = type(n, s);
    assert.deepEqual([g.value, g.source], ['logo', 'kind'], n);
    assert.ok(g.confidence < 0.6, `${n} is reviewed`);
  }
  // A logo word in the name keeps it confident.
  const named = type('Artist A logo.eps', { kind: 'unknown', family: 'unknown' });
  assert.deepEqual([named.value, named.source, named.confidence], ['logo', 'name', 0.85]);
});
