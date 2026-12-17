'use strict';

// 1.7 Files data layer (migration 067, PLAN-1.7 §4.2 / §11): the write model
// (electron/v2/write-models/files.js) and the read model
// (electron/v2/read-models/files-read-model.js) on a small SYNTHETIC database
// built by the real migration runner (no fixture copy). Covers content
// addressing, soft delete / purge refcounts, versions, collections nesting,
// case-insensitive tags, the intake queue's 7 days, every smart view, search,
// the release / event Files cards, and the LOCAL_ONLY + additive registries.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-data-'));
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
const reg = require('../electron/v2/sync/edition-tables');
const compat = require('../electron/v2/sync/migration-compat');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const T0 = '2026-10-01T12:00:00.000Z';
const at = (days) => ({ db, now: new Date(Date.parse(T0) + days * 86400e3).toISOString() });
const ctx = at(0);
const sha = (n) => n.toString(16).padStart(64, '0');
const blob = (n, extra = {}) => ({ sha256: sha(n), sizeBytes: 100 + n, mime: 'application/pdf', originalName: `f${n}.pdf`, storedPath: `aa/${sha(n)}`, ...extra });

// Insert a row filling every NOT NULL column without a default, so the test
// does not break when a sibling migration (066) gains a required column.
function insertRow(table, values) {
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

insertRow('accounts', { id: 'acc-a', name: 'Artist A', created_at: T0, updated_at: T0 });
insertRow('accounts', { id: 'acc-b', name: 'Artist B', created_at: T0, updated_at: T0 });
insertRow('accounts', { id: 'acc-gone', name: 'Removed', archived_at: T0, created_at: T0, updated_at: T0 });
insertRow('releases', { id: 'rel-1', account_id: 'acc-a', title: 'Blue Skies', canonical_key: 'blue-skies', created_at: T0, updated_at: T0 });
insertRow('events', { id: 'ev-1', account_id: 'acc-a', type: 'show', title: 'Knuckleheads', starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0 });

test('schema: 067 tables exist and the migration re-runs cleanly', () => {
  for (const t of ['files', 'file_items', 'collections', 'collection_items', 'tags', 'item_tags', 'intake_queue', 'guess_corrections']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t), t);
  }
  const sql = fs.readFileSync(path.join(__dirname, '../electron/v2/db/schema/067_files.sql'), 'utf8');
  db.exec(sql); // idempotent
  const raw = (h, p) => db.prepare('INSERT INTO files (sha256, size_bytes, mime, original_name, stored_path, created_at) VALUES (?, 1, ?, ?, ?, ?)')
    .run(h, 'x', 'x', p, T0);
  // The engine's path shape only: never the files folder, a shard directory, or outside.
  for (const bad of ['/abs/path', 'a/../b', '.', './', './x', 'aa/', 'aa//b', 'a/./b', 'a/.hidden', '~/x', ' aa/padded ', 'a\\b', 'x.']) {
    assert.throws(() => raw(sha(999), bad), /CHECK/, JSON.stringify(bad));
  }
  assert.throws(() => raw('NOTHEX', 'a/b'), /CHECK/);
});

test('registries: every 067 table is LOCAL_ONLY with the D-17-1 reason; 067 is additive', () => {
  for (const t of ['files', 'file_items', 'collections', 'collection_items', 'tags', 'item_tags', 'intake_queue', 'guess_corrections']) {
    assert.equal(reg.classify(t), 'LOCAL_ONLY', t);
    assert.match(reg.LOCAL_ONLY_REASONS[t], /^D-17-1: per-Mac content; edition apply would wipe the boss's entries$/);
  }
  assert.equal(compat.MIGRATIONS['067_files.sql'].kind, 'additive');
});

test('sniffMime reads the bytes, never the name', () => {
  assert.equal(W.sniffMime(Buffer.from('%PDF-1.7\n...')), 'application/pdf');
  assert.equal(W.sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(W.sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(W.sniffMime(Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0')), 'text/calendar');
  assert.equal(W.sniffMime(Buffer.from('PK\u0003\u0004rest')), 'application/zip');
  assert.equal(W.sniffMime(Buffer.from([0, 1, 2, 3, 0xfe])), 'application/octet-stream');
  assert.equal(W.sniffMime(Buffer.alloc(0)), 'application/octet-stream');
});

test('addItem: same bytes twice = one blob, two items; refusals are plain', () => {
  const a = W.addItem({ ...blob(1), type: 'one_sheet', accountId: 'acc-a', addedBy: 'zoe' }, ctx);
  assert.equal(a.fileCreated, true);
  assert.deepEqual(a.alreadyInLibrary, []);
  const b = W.addItem({ ...blob(1, { storedPath: 'bb/other-copy', originalName: 'renamed.pdf' }), displayName: 'Copy' }, ctx);
  assert.equal(b.fileCreated, false);
  assert.equal(b.storedPath, `aa/${sha(1)}`, 'the existing copy is canonical');
  assert.equal(b.alreadyInLibrary.length, 1);
  assert.equal(b.alreadyInLibrary[0].id, a.itemId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM files WHERE sha256 = ?').get(sha(1)).n, 1);
  assert.equal(db.prepare('SELECT type FROM file_items WHERE id = ?').get(b.itemId).type, null, 'no type until chosen');

  assert.throws(() => W.addItem({ ...blob(1, { sizeBytes: 5 }) }, ctx), /different size/);
  assert.throws(() => W.addItem({ ...blob(2, { sizeBytes: 50 * 1024 * 1024 + 1 }) }, ctx), /50 MB/);
  assert.throws(() => W.addItem({ ...blob(2, { storedPath: '/Users/x/f.pdf' }) }, ctx), /inside the app folder/);
  assert.throws(() => W.addItem({ ...blob(2, { storedPath: 'a/../../etc' }) }, ctx), /inside the app folder/);
  assert.throws(() => W.addItem({ ...blob(2), type: 'contract' }, ctx), /Unknown file type/);
  assert.throws(() => W.addItem({ ...blob(2), accountId: 'acc-gone' }, ctx), /artist was removed/);
  assert.throws(() => W.addItem({ ...blob(2), releaseId: 'nope' }, ctx), /Unknown release/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM files WHERE sha256 = ?').get(sha(2)).n, 0, 'a refusal writes nothing');
});

test('rename / retype / attach / detach; a hand edit clears the guess', () => {
  const { itemId } = W.addItem({ ...blob(3), type: 'photo', accountId: 'acc-a', guessConfidence: 0.4 }, ctx);
  assert.equal(W.renameItem({ id: itemId, displayName: 'Press photo 1' }, ctx).item.display_name, 'Press photo 1');
  assert.equal(db.prepare('SELECT guess_confidence AS c FROM file_items WHERE id = ?').get(itemId).c, 0.4, 'a rename keeps the guess');
  const r = W.retypeItem({ id: itemId, type: 'press' }, ctx);
  assert.equal(r.item.type, 'press');
  assert.equal(r.item.guess_confidence, null);
  assert.equal(r.undo.type, 'photo');
  W.attachItem({ id: itemId, releaseId: 'rel-1', eventId: 'ev-1' }, ctx);
  let row = db.prepare('SELECT * FROM file_items WHERE id = ?').get(itemId);
  assert.equal(row.release_id, 'rel-1');
  assert.equal(row.event_id, 'ev-1');
  W.detachItem({ id: itemId, from: 'event' }, ctx);
  row = db.prepare('SELECT * FROM file_items WHERE id = ?').get(itemId);
  assert.equal(row.event_id, null);
  assert.equal(row.release_id, 'rel-1');
  assert.throws(() => W.detachItem({ id: itemId, from: 'everything' }, ctx), /detach/);
  assert.throws(() => W.attachItem({ id: itemId }, ctx), /attach/);
  assert.throws(() => W.renameItem({ id: itemId, displayName: '  ' }, ctx), /required/);
});

test('soft delete, restore, purge after 30 days returns only unreferenced blobs', () => {
  const keep = W.addItem({ ...blob(10), type: 'doc', accountId: 'acc-b' }, ctx);
  const twin = W.addItem({ ...blob(10) }, ctx); // same bytes, second item
  const solo = W.addItem({ ...blob(11), type: 'doc', accountId: 'acc-b' }, ctx);
  const bulk = W.softDelete({ ids: [twin.itemId, solo.itemId] }, at(0));
  assert.deepEqual(bulk.deleted.sort(), [twin.itemId, solo.itemId].sort());
  assert.deepEqual(W.restore({ ids: [solo.itemId] }, at(1)).restored, [solo.itemId]);
  W.softDelete({ ids: [solo.itemId] }, at(1));

  const rd = RM.listFiles({ view: 'recently_deleted' }, at(11));
  const soloRow = rd.items.find((i) => i.id === solo.itemId);
  assert.equal(soloRow.daysLeft, 20);
  assert.ok(!RM.listFiles({ view: 'all' }, at(11)).items.some((i) => i.id === solo.itemId), 'hidden from live views');

  assert.equal(W.purgeRecentlyDeleted({ idle: false }, at(40)).reason, 'not-idle');
  assert.equal(W.purgeDue({}, at(29)).purgedItems, 0, 'never younger than 30 days');
  const p = W.purgeDue({ now: at(31.5).now }, ctx);
  assert.equal(p.purgedItems, 2);
  assert.deepEqual(p.blobs, [{ sha256: sha(11), storedPath: `aa/${sha(11)}` }], 'sha 10 is still used by a live item');
  assert.ok(db.prepare('SELECT 1 FROM files WHERE sha256 = ?').get(sha(10)));
  // Two-phase: the row waits, marked, until the engine confirms right before unlinking.
  assert.ok(db.prepare('SELECT purge_pending_at FROM files WHERE sha256 = ?').get(sha(11)).purge_pending_at);
  assert.deepEqual(W.confirmUnlinked({ sha256: sha(11) }, ctx), { ok: true, unlink: true, storedPath: `aa/${sha(11)}` });
  assert.ok(!db.prepare('SELECT 1 FROM files WHERE sha256 = ?').get(sha(11)));
  assert.equal(W.confirmUnlinked({ sha256: sha(11) }, ctx).unlink, false, 'a second confirm never unlinks');
  assert.deepEqual(W.restoreItem({ id: solo.itemId }, ctx), { ok: false, reason: 'gone' });
  assert.ok(db.prepare('SELECT 1 FROM file_items WHERE id = ?').get(keep.itemId));
  // RESTRICT: a blob can never go while an item points to it.
  assert.throws(() => db.prepare('DELETE FROM files WHERE sha256 = ?').run(sha(10)), /FOREIGN KEY/);
});

test('versions: replacing keeps the item id and tags; purge takes the versions too', () => {
  const { itemId } = W.addItem({ ...blob(20), type: 'rider', accountId: 'acc-a' }, ctx);
  W.tagItem({ itemId, name: 'Show docs' }, ctx);
  const v = W.addVersion({ itemId, ...blob(21) }, at(1));
  assert.equal(v.itemId, itemId);
  assert.ok(v.versionId);
  assert.equal(db.prepare('SELECT file_sha FROM file_items WHERE id = ?').get(itemId).file_sha, sha(21));
  const vs = RM.listVersions({ itemId }, ctx);
  assert.equal(vs.versions.length, 1);
  assert.equal(vs.versions[0].sha256, sha(20));
  const live = RM.listFiles({ view: 'artist', accountId: 'acc-a' }, ctx).items;
  assert.ok(live.some((i) => i.id === itemId && i.versionCount === 1 && i.tags[0].name === 'Show docs'));
  assert.ok(!live.some((i) => i.id === v.versionId), 'a previous version is never listed');
  assert.equal(W.addVersion({ itemId, ...blob(21) }, ctx).unchanged, true);
  assert.throws(() => W.renameItem({ id: v.versionId, displayName: 'x' }, ctx), /not found/);

  W.softDelete({ ids: [itemId] }, at(2));
  const p = W.purgeDue({}, at(40));
  assert.ok(p.blobs.some((b) => b.sha256 === sha(20)) && p.blobs.some((b) => b.sha256 === sha(21)));
  assert.ok(!db.prepare('SELECT 1 FROM file_items WHERE id = ? OR version_of = ?').get(itemId, itemId));
});

test('collections nest once; delete/restore brings children back; files are untouched', () => {
  const tour = W.createCollection({ name: 'Tour 2026', createdBy: 'zoe' }, ctx).collection;
  const logi = W.createCollection({ name: 'Logistics', parentId: tour.id }, ctx).collection;
  assert.throws(() => W.createCollection({ name: 'Deep', parentId: logi.id }, ctx), /nested only once/);
  // The trigger holds even past the write model.
  assert.throws(() => db.prepare("INSERT INTO collections (id, name, parent_id, created_at, updated_at) VALUES ('deep', 'Deep', ?, ?, ?)").run(logi.id, T0, T0), /nest only once/);
  const other = W.createCollection({ name: 'Other' }, ctx).collection;
  assert.throws(() => W.moveCollection({ id: tour.id, parentId: other.id }, ctx), /its own collections inside/);

  const { itemId } = W.addItem({ ...blob(30), type: 'doc', accountId: 'acc-b' }, ctx);
  assert.equal(W.addToCollection({ collectionId: logi.id, itemIds: [itemId] }, ctx).added, 1);
  assert.equal(W.addToCollection({ collectionId: other.id, itemIds: [itemId] }, ctx).added, 1, 'in several collections, stored once');
  W.renameCollection({ id: logi.id, name: 'Logistics (contract-free)' }, ctx);
  assert.equal(db.prepare('SELECT display_name FROM file_items WHERE id = ?').get(itemId).display_name, 'f30.pdf');

  let cols = RM.listCollections({}, ctx).collections;
  const tourNode = cols.find((c) => c.id === tour.id);
  assert.equal(tourNode.children[0].name, 'Logistics (contract-free)');
  assert.equal(tourNode.children[0].itemCount, 1);
  assert.equal(tourNode.empty, false);
  assert.equal(RM.listFiles({ view: 'collection', collectionId: logi.id }, ctx).items[0].id, itemId);

  assert.equal(W.deleteCollection({ id: tour.id }, ctx).collections, 2);
  assert.ok(!RM.listCollections({}, ctx).collections.some((c) => c.id === tour.id));
  assert.throws(() => W.restoreCollection({ id: logi.id }, ctx), /inside first/);
  assert.equal(W.restoreCollection({ id: tour.id }, ctx).collections, 2);
  cols = RM.listCollections({}, ctx).collections;
  assert.equal(cols.find((c) => c.id === tour.id).children.length, 1);
  assert.ok(db.prepare('SELECT 1 FROM file_items WHERE id = ? AND deleted_at IS NULL').get(itemId));
});

test('tags are case- and punctuation-insensitive; type-ahead and rename', () => {
  const { itemId } = W.addItem({ ...blob(40), type: 'press', accountId: 'acc-a' }, ctx);
  const t1 = W.tagItem({ itemId, name: 'Press kit' }, ctx);
  const t2 = W.tagItem({ itemId, name: 'press-KIT' }, ctx);
  assert.equal(t1.tag.id, t2.tag.id);
  assert.equal(t2.tag.merged, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM item_tags WHERE item_id = ?').get(itemId).n, 1);
  assert.throws(() => W.tagItem({ itemId, name: '--' }, ctx), /letter or number/);
  const other = W.tagItem({ itemId, name: 'Photos' }, ctx).tag;
  assert.throws(() => W.renameTag({ tagId: other.id, name: 'PRESS KIT' }, ctx), /already a tag "Press kit"/);
  assert.deepEqual(RM.listTags({ prefix: 'pre' }, ctx).tags.map((t) => t.name), ['Press kit']);
  assert.equal(W.deleteTag({ tagId: other.id }, ctx).untagged, 1);
  assert.equal(W.untagItem({ itemId, tagId: t1.tag.id }, ctx).ok, true);
});

test('intake queue: Not added after a quit, expires after 7 days', () => {
  const s = W.stageIntake({ stagedPath: 'staging/x1', originalName: 'onesheet.pdf', sizeBytes: 9, sha256: sha(50), guessedType: 'one_sheet', guessedAccountId: 'acc-a', guessConfidence: 0.8, dropTarget: { kind: 'release', id: 'rel-1' } }, ctx);
  assert.equal(s.expiresAt, at(7).now);
  W.stageIntake({ stagedPath: 'staging/x2', originalName: 'b.png' }, ctx);
  assert.throws(() => W.stageIntake({ stagedPath: '/tmp/x', originalName: 'c' }, ctx), /inside the app folder/);
  W.updateIntakeGuess({ id: s.id, guessedType: 'press', guessConfidence: 0.3 }, ctx);
  assert.equal(W.markPendingNotAdded({}, ctx).changed, 2);
  let rows = RM.listIntake({}, at(2)).rows;
  assert.equal(rows.length, 2);
  const r1 = rows.find((r) => r.id === s.id);
  assert.equal(r1.status, 'not_added');
  assert.equal(r1.guessedType, 'press');
  assert.equal(r1.daysLeft, 5);
  assert.deepEqual(r1.dropTarget, { kind: 'release', id: 'rel-1' });
  const { itemId } = W.addItem({ ...blob(50, { sizeBytes: 9 }), type: 'press' }, ctx);
  assert.equal(W.resolveIntake({ id: s.id, status: 'added', itemId }, at(3)).ok, true);
  assert.throws(() => W.resolveIntake({ id: s.id, status: 'bogus' }, ctx), /Unknown intake status/);
  const ex = W.expireIntake({}, at(7));
  assert.deepEqual(ex.expired.map((e) => e.stagedPath), ['staging/x2']);
  rows = RM.listIntake({}, at(8)).rows;
  assert.equal(rows.length, 0);
});

test('guess corrections: the latest fix wins', () => {
  W.recordCorrection({ signature: 'onesheet*.pdf|release', field: 'type', guessedValue: 'press', correctedValue: 'one_sheet' }, ctx);
  W.recordCorrection({ signature: 'onesheet*.pdf|release', field: 'type', guessedValue: 'one_sheet', correctedValue: 'doc' }, ctx);
  assert.equal(W.lookupCorrection({ signature: 'onesheet*.pdf|release', field: 'type' }, ctx), 'doc');
  assert.equal(W.lookupCorrection({ signature: 'unknown', field: 'type' }, ctx), null);
  assert.throws(() => W.recordCorrection({ signature: 's', field: 'colour' }, ctx), /Unknown guess field/);
});

test('smart views: needs attention reasons, type, date, recent, added by, artist', () => {
  const noType = W.addItem({ ...blob(60), accountId: 'acc-b' }, ctx).itemId;
  const noOwner = W.addItem({ ...blob(61), type: 'photo' }, ctx).itemId;
  const guessed = W.addItem({ ...blob(62), type: 'cover', accountId: 'acc-b', guessConfidence: 0.3, addedBy: 'sam' }, ctx).itemId;
  const fine = W.addItem({ ...blob(63), type: 'cover', accountId: 'acc-b', guessConfidence: 0.9, addedBy: 'sam' }, at(-20)).itemId;
  const orphan = W.addItem({ ...blob(64), type: 'doc', accountId: 'acc-b' }, ctx).itemId;
  // The artist is archived elsewhere (e.g. a roster sync): never hidden.
  db.prepare("UPDATE file_items SET account_id = 'acc-gone' WHERE id = ?").run(orphan);

  const na = RM.listFiles({ view: 'needs_attention' }, ctx);
  const reasons = Object.fromEntries(na.items.map((i) => [i.id, i.needsAttention]));
  assert.deepEqual(reasons[noType], ['no-type']);
  assert.deepEqual(reasons[noOwner], ['no-artist']);
  assert.deepEqual(reasons[guessed], ['low-confidence']);
  assert.deepEqual(reasons[orphan], ['artist-removed']);
  assert.ok(!(fine in reasons));
  assert.equal(RM.facets({}, ctx).needsAttention, na.total);

  assert.deepEqual(RM.listFiles({ view: 'type', type: 'cover' }, ctx).items.map((i) => i.id).sort(), [guessed, fine].sort());
  assert.ok(RM.listFiles({ view: 'type', type: null }, ctx).items.some((i) => i.id === noType));
  assert.equal(RM.listFiles({ view: 'type', type: 'contract' }, ctx).error, 'Unknown file type.');
  assert.ok(RM.listFiles({ view: 'date', month: '2026-09' }, ctx).items.some((i) => i.id === fine));
  assert.ok(!RM.listFiles({ view: 'recent' }, ctx).items.some((i) => i.id === fine), 'added 20 days ago');
  assert.ok(RM.listFiles({ view: 'recent' }, ctx).items.some((i) => i.id === guessed));
  assert.deepEqual(RM.listFiles({ view: 'added_by', addedBy: 'sam' }, ctx).items.map((i) => i.id).sort(), [guessed, fine].sort());
  assert.ok(RM.listFiles({ view: 'artist', accountId: null }, ctx).items.some((i) => i.id === noOwner));
  const f = RM.facets({}, ctx);
  assert.ok(f.byArtist.some((r) => r.accountId === 'acc-gone' && r.removed === true));
  assert.ok(f.byType.some((r) => r.type === null));
  assert.equal(RM.listFiles({ view: 'nope' }, ctx).error, 'Unknown view.');
  const limited = RM.listFiles({ view: 'all', limit: 2 }, ctx);
  assert.equal(limited.items.length, 2);
  assert.equal(limited.truncated, true);
});

test('search: name, tag (normalised), artist and release; LIKE wildcards are literal', () => {
  const { itemId } = W.addItem({ ...blob(70), displayName: 'Blue Skies one-sheet', type: 'one_sheet', accountId: 'acc-a', releaseId: 'rel-1' }, ctx);
  const tagged = W.addItem({ ...blob(71), displayName: 'IMG_0042.jpg', type: 'photo', accountId: 'acc-a' }, ctx).itemId;
  W.tagItem({ itemId: tagged, name: 'Press kit' }, ctx);
  assert.ok(RM.searchFiles({ q: 'one-SHEET' }, ctx).items.some((i) => i.id === itemId && i.matched.includes('name')));
  const byTag = RM.searchFiles({ q: 'presskit' }, ctx).items.find((i) => i.id === tagged);
  assert.deepEqual(byTag.matched, ['tag']);
  assert.ok(RM.searchFiles({ q: 'blue skies' }, ctx).items.some((i) => i.id === itemId));
  assert.ok(RM.searchFiles({ q: 'artist a' }, ctx).items.some((i) => i.id === tagged && i.matched.includes('artist')));
  assert.equal(RM.searchFiles({ q: '%' }, ctx).items.length, 0);
  assert.equal(RM.searchFiles({ q: '   ' }, ctx).items.length, 0);
});

test('release and event Files cards', () => {
  const cover = W.addItem({ ...blob(80), type: 'cover', accountId: 'acc-a', releaseId: 'rel-1' }, at(-5)).itemId;
  W.addItem({ ...blob(81), accountId: 'acc-a', releaseId: 'rel-1' }, ctx);
  const rider = W.addItem({ ...blob(82), type: 'rider', accountId: 'acc-a', eventId: 'ev-1' }, ctx).itemId;
  const card = RM.releaseFilesCard({ releaseId: 'rel-1' }, ctx);
  assert.equal(card.ok, true);
  assert.equal(card.items[0].id, cover, 'the cover leads');
  assert.equal(card.byType.cover, 1);
  assert.ok(card.byType.unset >= 1);
  assert.ok(card.needsAttention >= 1);
  assert.equal(card.count, card.items.length);
  assert.equal(card.items[0].releaseTitle, 'Blue Skies');
  const ev = RM.eventFilesCard({ eventId: 'ev-1' }, ctx);
  assert.deepEqual(ev.items.map((i) => i.id), [rider]);
  assert.equal(ev.items[0].eventTitle, 'Knuckleheads');
  assert.equal(ev.items[0].eventDay, '2026-10-09');
  assert.equal(RM.releaseFilesCard({}, ctx).ok, false);
});

test('read model on a database without 067 reports "could not run", not empty', () => {
  const { DatabaseSync } = require('node:sqlite');
  const bare = new DatabaseSync(':memory:');
  const r = RM.listFiles({ view: 'all' }, { db: bare });
  assert.equal(r.ok, false);
  assert.equal(r.generatedAt, null);
  assert.equal(RM.releaseFilesCard({ releaseId: 'x' }, { db: bare }).generatedAt, null);
  bare.close();
});
