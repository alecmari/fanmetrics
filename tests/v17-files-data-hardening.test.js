'use strict';

// 1.7 Files data layer, hardening round 1 (critic findings F1-F10 on team
// F-FI's first build), on a small SYNTHETIC database built by the real
// migration runner (no fixture copy). Every critic repro is an assertion here:
//   F1 reader drop with foreign keys off -> Needs attention, rename still works
//   F2 merge -> new version -> Undo is refused, never split
//   F3 other files on the removed artist's releases block the removal
//   F4 stored / staged path shape        F5 Unicode search
//   F6 undoMove round-trips a move       F7 read-model honesty
//   F8 two-phase purge, intake skip, exact 30-day boundary
//   F9 deleted items, deleted sub-collections, intake size, purge time
// Every write-model call made through `WI` is followed by W.integrity().

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-hard-'));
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
const store = require('../electron/store/accounts-store');
const tools = require('../electron/v2/write-models/artist-merge');
const { previewAccountRemoval } = require('../electron/v2/write-models/accounts');
const W = require('../electron/v2/write-models/files');
const RM = require('../electron/v2/read-models/files-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }, null, 2));
const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const T0 = '2026-10-01T12:00:00.000Z';
const DAY = 86400e3;
const at = (days) => ({ db, now: new Date(Date.parse(T0) + days * DAY).toISOString() });
const ctx = at(0);
const sha = (n) => n.toString(16).padStart(64, '0');
const blob = (n, extra = {}) => ({ sha256: sha(n), sizeBytes: 100 + n, mime: 'application/pdf', originalName: `f${n}.pdf`, storedPath: `aa/${sha(n)}`, ...extra });
const rows = (sql, ...b) => JSON.parse(JSON.stringify(db.prepare(sql).all(...b)));

// The write model with the invariant checker run after every call.
const WI = new Proxy(W, {
  get(target, key) {
    const fn = target[key];
    if (typeof fn !== 'function' || key === 'integrity' || key === 'sniffMime' || key === 'normTag') return fn;
    return (...args) => {
      let out;
      try { out = fn(...args); } finally {
        const chk = W.integrity({}, { db });
        assert.deepEqual(chk.problems, [], `integrity after ${String(key)}`);
      }
      return out;
    };
  },
});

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
const account = (id, name) => insertRow('accounts', { id, name, created_at: T0, updated_at: T0 });
const release = (id, accountId, title) => insertRow('releases', { id, account_id: accountId, title, canonical_key: id, created_at: T0, updated_at: T0 });
const event = (id, accountId, extra = {}) => insertRow('events', { id, account_id: accountId, type: 'show', title: `Show ${id}`,
  starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0, ...extra });

// Drop a row the way a reader's edition apply does: foreign keys OFF.
function dropRaw(table, id) {
  db.exec('PRAGMA foreign_keys = OFF');
  try { db.prepare(`DELETE FROM "${table}" WHERE id = ?`).run(id); } finally { db.exec('PRAGMA foreign_keys = ON'); }
}

account('h-a', 'Artist A');
account('h-b', 'Artist B');

test('F4: stored and staged paths are the engine\'s shape, stored exactly as given', () => {
  for (const bad of ['.', './', './x', 'aa/', 'aa//b', 'a/./b', 'a/../b', '/abs', '~/x', 'a/~x', ' aa/padded ', 'aa\\b', 'a/.hidden', 'x.']) {
    assert.throws(() => WI.addItem(blob(400, { storedPath: bad }), ctx), /Stored path/, JSON.stringify(bad));
    assert.throws(() => WI.stageIntake({ stagedPath: bad, originalName: 'x.pdf' }, ctx), /Staged path/, JSON.stringify(bad));
  }
  const nfd = 'aa/Café.pdf';
  const r = WI.addItem(blob(401, { storedPath: nfd }), ctx);
  assert.equal(db.prepare('SELECT stored_path FROM files WHERE sha256 = ?').get(sha(401)).stored_path, nfd, 'never NFC-normalised');
  assert.equal(r.storedPath, nfd);
  WI.softDelete({ ids: [r.itemId] }, ctx);
});

test('F5: search folds accents and case on both sides; total is every match', () => {
  account('h-u', 'Émile Ñandú');
  release('rel-u', 'h-u', 'ÜBER Alles');
  for (let n = 0; n < 5; n += 1) WI.addItem(blob(410 + n, { displayName: `Ünïque ${n}`, type: 'doc' }), ctx);
  const onRelease = WI.addItem(blob(416, { displayName: 'plain', type: 'cover', releaseId: 'rel-u' }), ctx).itemId;
  for (const q of ['ünïque', 'Ünïque', 'UNIQUE', 'unique']) assert.equal(RM.searchFiles({ q }, ctx).total, 5, q);
  const capped = RM.searchFiles({ q: 'unique', limit: 2 }, ctx);
  assert.equal(capped.items.length, 2);
  assert.equal(capped.total, 5, 'total counts every match, not the page');
  assert.equal(capped.truncated, true);
  const byArtist = RM.searchFiles({ q: 'emile nandu' }, ctx);
  assert.deepEqual(byArtist.items.map((i) => [i.id, i.matched]), [[onRelease, ['artist']]], 'the release adopted its artist');
  assert.deepEqual(RM.searchFiles({ q: 'über' }, ctx).items.map((i) => i.matched), [['release']]);
});

test('F1: an artist / release / event dropped with foreign keys off -> Needs attention; rename, retype, move still work', () => {
  account('h-gone', 'Gone Artist');
  release('rel-gone', 'h-gone', 'Gone Release');
  event('ev-gone', 'h-gone');
  const id = WI.addItem(blob(420, { type: 'press', accountId: 'h-gone', releaseId: 'rel-gone', eventId: 'ev-gone' }), ctx).itemId;
  const id2 = WI.addItem(blob(421, { type: 'press', accountId: 'h-gone' }), ctx).itemId;
  dropRaw('events', 'ev-gone');
  dropRaw('releases', 'rel-gone');
  dropRaw('accounts', 'h-gone');

  const na = RM.listFiles({ view: 'needs_attention' }, ctx);
  const it = na.items.find((i) => i.id === id);
  assert.ok(it, 'listed under Needs attention');
  assert.deepEqual(it.needsAttention, ['artist-missing', 'release-missing', 'event-missing']);
  const f = RM.facets({}, ctx);
  assert.equal(f.needsAttention, na.total);
  assert.ok(f.needsAttentionByReason['artist-missing'] >= 2);
  assert.equal(f.needsAttentionByReason['release-missing'], 1);
  assert.equal(RM.eventFilesCard({ eventId: 'ev-gone' }, ctx).count, 1, 'the card still counts it');

  assert.equal(WI.renameItem({ id, displayName: 'Renamed' }, ctx).item.display_name, 'Renamed');
  assert.equal(WI.retypeItem({ id, type: 'doc' }, ctx).item.type, 'doc');
  assert.equal(WI.moveItems({ ids: [id2], accountId: 'h-b' }, ctx).moved, 1);
  const r = WI.attachItem({ id, accountId: 'h-a' }, ctx).item;
  assert.equal(r.account_id, 'h-a');
  assert.equal(WI.detachItem({ id, from: 'release' }, ctx).item.release_id, null);
  assert.deepEqual(RM.listFiles({ view: 'artist', accountId: 'h-a' }, ctx).items.find((i) => i.id === id).needsAttention, ['event-missing']);
});

test('attach: a release / event belongs to the file\'s artist (adopt or refuse); moves clear crossing links', () => {
  release('rel-a', 'h-a', 'A Side');
  const loose = WI.addItem(blob(430, { type: 'cover' }), ctx).itemId;
  assert.equal(WI.attachItem({ id: loose, releaseId: 'rel-a' }, ctx).item.account_id, 'h-a', 'adopts the release\'s artist');
  const bFile = WI.addItem(blob(431, { type: 'cover', accountId: 'h-b' }), ctx).itemId;
  assert.throws(() => WI.attachItem({ id: bFile, releaseId: 'rel-a' }, ctx), /^Error: That release belongs to another artist\.$/);
  assert.throws(() => WI.addItem(blob(432, { accountId: 'h-b', releaseId: 'rel-a' }), ctx), /belongs to another artist/);
  assert.throws(() => WI.attachItem({ id: loose, accountId: 'h-b' }, ctx), /attached to another artist's release/);
  assert.equal(WI.detachItem({ id: loose, from: 'artist' }, ctx).item.release_id, 'rel-a', '"no artist" keeps the release link');

  const m = WI.moveItems({ ids: [loose], accountId: 'h-b' }, ctx);
  assert.equal(m.linksCleared, 1);
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', loose), [{ account_id: 'h-b', release_id: null }]);
  const u = WI.undoMove({ undo: m.undo }, ctx);
  assert.deepEqual([u.restored, u.changed], [1, 0]);
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', loose), [{ account_id: null, release_id: 'rel-a' }]);
});

test('F3 + F6: other files on the artist\'s releases block removal; Move clears and counts them; undoMove round-trips', async () => {
  await store.addAccount({ id: 'h-r', name: 'Artist R', platforms: {} });
  await store.addAccount({ id: 'h-t', name: 'Artist T', platforms: {} });
  release('rel-r', 'h-r', 'R Release');
  event('ev-r', 'h-r');
  const noArtist = WI.addItem(blob(440, { type: 'doc' }), ctx).itemId;
  db.prepare("UPDATE file_items SET release_id = 'rel-r' WHERE id = ?").run(noArtist); // as left by an old link
  const own = WI.addItem(blob(441, { type: 'rider', accountId: 'h-r', releaseId: 'rel-r', eventId: 'ev-r' }), ctx).itemId;
  WI.addVersion({ itemId: own, ...blob(442) }, ctx);
  const binned = WI.addItem(blob(443, { type: 'doc', accountId: 'h-r' }), ctx).itemId;
  WI.softDelete({ ids: [binned] }, ctx);

  const g = W.artistRemovalFileGuard({ accountId: 'h-r' }, ctx);
  assert.deepEqual([g.items, g.deletedItems, g.versions, g.onReleases, g.events], [1, 1, 1, 1, 1]);
  assert.equal(g.reason, 'This artist still has 2 files (1 in Recently Deleted) and 1 other file attached to its releases and 1 event. '
    + 'Move them to another artist (or to no artist) first, then remove the artist. Nothing was removed.');
  assert.deepEqual(previewAccountRemoval({ accountId: 'h-r' }).blockedBy,
    { files: 2, deletedFiles: 1, versions: 1, filesOnReleases: 1, events: 1, eventsOnReleases: 0, eventTasks: 0, reason: g.reason });
  await assert.rejects(store.removeAccount('h-r'), /1 other file attached to its releases/);

  const before = rows("SELECT * FROM file_items WHERE id IN (?, ?, ?) OR version_of = ? ORDER BY id", noArtist, own, binned, own);
  const evBefore = rows("SELECT * FROM events WHERE id = 'ev-r'");
  const mv = WI.moveArtistContent({ fromAccountId: 'h-r', toAccountId: 'h-t' }, at(1));
  assert.deepEqual([mv.items, mv.versions, mv.events, mv.releaseLinksCleared], [2, 1, 1, 2]);
  assert.equal(W.artistRemovalFileGuard({ accountId: 'h-r' }, ctx).blocked, false);
  assert.equal(rows("SELECT account_id FROM events WHERE id = 'ev-r'")[0].account_id, 'h-t');
  assert.equal(rows('SELECT event_id FROM file_items WHERE id = ?', own)[0].event_id, 'ev-r', 'the event moved with it, so the link stays');

  // Before the removal, the move undoes exactly (updated_at aside).
  const u = WI.undoMove({ undo: mv.undo }, at(2));
  assert.deepEqual([u.restored, u.events, u.changed], [3, 1, 0]);
  const strip = (list) => list.map(({ updated_at: _u, ...r }) => r);
  assert.deepEqual(strip(rows("SELECT * FROM file_items WHERE id IN (?, ?, ?) OR version_of = ? ORDER BY id", noArtist, own, binned, own)), strip(before));
  assert.deepEqual(strip(rows("SELECT * FROM events WHERE id = 'ev-r'")), strip(evBefore));

  // Move again, remove the artist: the files all survive; Undo now refuses plainly.
  const mv2 = WI.moveArtistContent({ fromAccountId: 'h-r', toAccountId: 'h-t' }, at(3));
  await store.removeAccount('h-r');
  assert.deepEqual(rows('SELECT COUNT(*) AS n FROM file_items WHERE id IN (?, ?, ?)', noArtist, own, binned), [{ n: 3 }]);
  assert.throws(() => WI.undoMove({ undo: mv2.undo }, ctx), /^Error: That artist was removed, so the move can’t be undone\.$/);
});

test('F6: undoMove skips a row moved again since, and never moves it back', async () => {
  // (the roster sync archives artists that are not on the roster, so use roster artists)
  await store.addAccount({ id: 'h-s', name: 'Artist S', platforms: {} });
  const id = WI.addItem(blob(450, { type: 'doc', accountId: 'h-s' }), ctx).itemId;
  const m = WI.moveItems({ ids: [id], accountId: 'h-t' }, ctx);
  WI.moveItems({ ids: [id], accountId: null }, ctx);
  const u = WI.undoMove({ undo: m.undo }, ctx);
  assert.deepEqual([u.restored, u.changed], [0, 1]);
  assert.equal(rows('SELECT account_id FROM file_items WHERE id = ?', id)[0].account_id, null);
  assert.throws(() => WI.undoMove({}, ctx), /Nothing to undo/);
});

test('F2: merge, then a new version of a moved file -> Undo refuses (never splits a file from its version)', async () => {
  await store.addAccount({ id: 'h-m1', name: 'Merge From', platforms: {} });
  await store.addAccount({ id: 'h-m2', name: 'Merge To', platforms: {} });
  const moved = WI.addItem(blob(460, { type: 'doc', accountId: 'h-m1' }), ctx).itemId;
  const pv = tools.previewMergeArtists({ fromId: 'h-m1', toId: 'h-m2' });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  const m = await tools.mergeArtists({ fromId: 'h-m1', toId: 'h-m2', planKey: pv.planKey });
  assert.equal(m.ok, true, JSON.stringify(m));
  WI.addVersion({ itemId: moved, ...blob(461) }, ctx);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false);
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('file_items'), JSON.stringify(u));
  assert.deepEqual(rows('SELECT account_id FROM file_items WHERE id = ? OR version_of = ?', moved, moved), [{ account_id: 'h-m2' }, { account_id: 'h-m2' }]);

  // A versions-only leftover is named as versions, never "0 files".
  db.prepare("UPDATE file_items SET account_id = 'h-m1' WHERE version_of = ?").run(moved);
  assert.match(W.artistRemovalFileGuard({ accountId: 'h-m1' }, ctx).reason, /^This artist still has 1 earlier file version\./);
  db.prepare("UPDATE file_items SET account_id = 'h-m2' WHERE version_of = ?").run(moved);
});

test('F7: daysLeft is clamped, expired drops are not listed, id-less views say what to pick', () => {
  const id = WI.addItem(blob(470, { type: 'doc' }), ctx).itemId;
  WI.softDelete({ ids: [id] }, at(10));
  const back = RM.listFiles({ view: 'recently_deleted' }, at(5)).items.find((i) => i.id === id);
  assert.equal(back.daysLeft, 30, 'a clock that went backwards never shows 35');
  WI.restore({ ids: [id] }, ctx);

  const q = WI.stageIntake({ stagedPath: 'staging/x1', originalName: 'x1.pdf' }, ctx);
  assert.deepEqual(RM.listIntake({}, at(6.9)).rows.filter((r) => r.id === q.id).map((r) => r.daysLeft), [1]);
  assert.deepEqual(RM.listIntake({}, at(7 + 1 / 24)).rows.filter((r) => r.id === q.id), [], 'past 7 days before expireIntake ran');
  WI.expireIntake({}, at(8));

  for (const [view, msg] of [['release', 'Pick a release.'], ['event', 'Pick an event.'], ['added_by', 'Pick who added the files.'], ['collection', 'Pick a collection.']]) {
    const r = RM.listFiles({ view }, ctx);
    assert.deepEqual([r.ok, r.error, r.items.length], [false, msg, 0], view);
  }
});

test('F8: two-phase purge; exact 30-day boundary; clock backwards; shared blobs; waiting drops', () => {
  const t = Date.parse(T0) + 100 * DAY;
  const iso = (ms) => new Date(ms).toISOString();
  WI.purgeDue({ now: t }, ctx); // earlier tests' Recently Deleted
  const a = WI.addItem(blob(480, { type: 'doc' }), ctx).itemId;
  const twin = WI.addItem(blob(480, { type: 'doc' }), ctx).itemId; // same bytes, deleted later
  WI.softDelete({ ids: [a] }, { db, now: iso(t) });
  WI.softDelete({ ids: [twin] }, { db, now: iso(t + 5 * DAY) });

  assert.equal(WI.purgeDue({ now: iso(t + 30 * DAY) }, ctx).purgedItems, 0, 'exactly 30 days: not yet');
  assert.equal(WI.purgeDue({ now: t - DAY }, ctx).purgedItems, 0, 'a clock that went backwards purges nothing');
  const p1 = WI.purgeDue({ now: t + 30 * DAY + 1 }, ctx); // a number is a time too
  assert.equal(p1.purgedItems, 1);
  assert.ok(!p1.blobs.some((b) => b.sha256 === sha(480)), 'the not-yet-due twin still holds the blob');
  assert.throws(() => WI.purgeDue({ now: 'garbage' }, ctx), /Invalid time/);

  // The same bytes dropped again between purge and unlink reclaim the blob.
  const p2 = WI.purgeDue({ now: iso(t + 36 * DAY) }, ctx);
  assert.ok(p2.blobs.some((b) => b.sha256 === sha(480)));
  const again = WI.addItem(blob(480, { storedPath: 'bb/new-copy' }), ctx);
  assert.deepEqual([again.fileCreated, again.storedPath], [false, `aa/${sha(480)}`], 'keep the old copy, drop the new one');
  assert.deepEqual(WI.confirmUnlinked({ sha256: sha(480) }, ctx), { ok: true, unlink: false, reason: 'reclaimed' });
  assert.ok(RM.listFiles({ view: 'all' }, ctx).items.some((i) => i.id === again.itemId));

  // A blob a waiting drop names is never offered.
  const x = WI.addItem(blob(481, { type: 'doc' }), ctx).itemId;
  WI.stageIntake({ stagedPath: 'staging/x481', originalName: 'x.pdf', sha256: sha(481) }, ctx);
  WI.softDelete({ ids: [x] }, ctx);
  const p3 = WI.purgeDue({ now: iso(Date.parse(T0) + 40 * DAY) }, ctx);
  assert.ok(!p3.blobs.some((b) => b.sha256 === sha(481)));
  assert.ok(db.prepare('SELECT 1 FROM files WHERE sha256 = ?').get(sha(481)));
});

test('F9: deleted items, deleted sub-collections, oversized drops', () => {
  const id = WI.addItem(blob(490, { type: 'doc' }), ctx).itemId;
  const c = WI.createCollection({ name: 'Box' }, ctx).collection;
  WI.softDelete({ ids: [id] }, ctx);
  assert.throws(() => WI.addToCollection({ collectionId: c.id, itemIds: [id] }, ctx), /Restore the file first/);
  assert.throws(() => WI.tagItem({ itemId: id, name: 'x' }, ctx), /Restore the file first/);

  const p = WI.createCollection({ name: 'P' }, ctx).collection;
  const kid = WI.createCollection({ name: 'Kid', parentId: p.id }, ctx).collection;
  const q = WI.createCollection({ name: 'Q' }, ctx).collection;
  WI.deleteCollection({ id: kid.id }, ctx);
  assert.equal(WI.moveCollection({ id: p.id, parentId: q.id }, ctx).collection.parent_id, q.id, 'only a deleted child: allowed');
  assert.equal(rows('SELECT parent_id FROM collections WHERE id = ?', kid.id)[0].parent_id, null, 'the deleted child went to the top');
  WI.restoreCollection({ id: kid.id }, ctx);

  assert.throws(() => WI.stageIntake({ stagedPath: 'staging/big', originalName: 'big.pdf', sizeBytes: 900 * 1024 * 1024 }, ctx), /over 50 MB/);
});
