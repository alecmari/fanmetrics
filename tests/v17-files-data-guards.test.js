'use strict';

// 1.7 Files data layer, the two guards (PLAN-1.7 §11.5), on a small SYNTHETIC
// database built by the real migration runner (no fixture copy):
//   (a) removing an artist never silently deletes its files (or events):
//       purgeAccountData refuses with a plain reason, removeAccount surfaces
//       it and changes nothing; after "Move to ..." the removal goes through.
//   (b) merge carries file_items (067), events (066) and event-linked tasks
//       (069 journal_task_meta via journal_notes), and Undo round-trips them
//       row for row. A file added to the target after the merge does not
//       block Undo (it stays with the target); one added under a moved
//       release does (Undo would not be exact).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-guards-'));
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
const { purgeAccountData } = require('../electron/v2/write-models/accounts');
const W = require('../electron/v2/write-models/files');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }, null, 2));
const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const T0 = '2026-10-01T12:00:00.000Z';
const ctx = { db, now: T0 };
const sha = (n) => n.toString(16).padStart(64, '0');
const blob = (n) => ({ sha256: sha(n), sizeBytes: 100 + n, mime: 'application/pdf', originalName: `f${n}.pdf`, storedPath: `aa/${sha(n)}` });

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

const rows = (sql, ...b) => JSON.parse(JSON.stringify(db.prepare(sql).all(...b)));
const roster = () => JSON.parse(fs.readFileSync(path.join(TEST_BASE, 'accounts.json'), 'utf8')).accounts.map((a) => a.id);

test('(a) removing an artist with files refuses with a plain reason; after Move it goes through', async () => {
  await store.addAccount({ id: 'acc-c', name: 'Artist C', platforms: {} });
  await store.addAccount({ id: 'acc-d', name: 'Artist D', platforms: {} });
  const live = W.addItem({ ...blob(1), type: 'doc', accountId: 'acc-c' }, ctx).itemId;
  const binned = W.addItem({ ...blob(2), type: 'doc', accountId: 'acc-c' }, ctx).itemId;
  W.softDelete({ ids: [binned] }, ctx);
  insertRow('journal_notes', { id: 'note-c', account_id: 'acc-c', body: 'keep me', created_at: T0, updated_at: T0 });

  const g = W.artistRemovalFileGuard({ accountId: 'acc-c' }, ctx);
  assert.equal(g.blocked, true);
  assert.equal(g.items, 1);
  assert.equal(g.deletedItems, 1);

  const p = purgeAccountData({ accountId: 'acc-c' });
  assert.equal(p.ok, false);
  assert.equal(p.reason, 'has-content');
  assert.deepEqual([p.blockedBy.files, p.blockedBy.deletedFiles], [2, 1]);
  assert.equal(p.error, 'This artist still has 2 files (1 in Recently Deleted). Move them to another artist (or to no artist) first, then remove the artist. Nothing was removed.');
  assert.ok(db.prepare("SELECT 1 FROM journal_notes WHERE id = 'note-c'").get(), 'the purge deleted nothing');

  await assert.rejects(store.removeAccount('acc-c'), /still has 2 files/);
  assert.ok(roster().includes('acc-c'), 'the artist stays on the roster');
  assert.equal(db.prepare("SELECT archived_at FROM accounts WHERE id = 'acc-c'").get().archived_at, null);

  const moved = W.moveArtistContent({ fromAccountId: 'acc-c', toAccountId: 'acc-d' }, ctx);
  assert.equal(moved.items, 2);
  assert.deepEqual(moved.undo.items.map((r) => r.id).sort(), [live, binned].sort());
  await store.removeAccount('acc-c');
  assert.ok(!roster().includes('acc-c'));
  assert.deepEqual(rows('SELECT account_id, deleted_at IS NOT NULL AS d FROM file_items WHERE id IN (?, ?) ORDER BY d', live, binned),
    [{ account_id: 'acc-d', d: 0 }, { account_id: 'acc-d', d: 1 }], 'both files survived, on D');
});

test('(a) an event alone also blocks the removal', async () => {
  await store.addAccount({ id: 'acc-e', name: 'Artist E', platforms: {} });
  insertRow('events', { id: 'ev-e', account_id: 'acc-e', type: 'show', title: 'Gig', starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0 });
  await assert.rejects(store.removeAccount('acc-e'), /still has 1 event\b/);
  W.moveArtistContent({ fromAccountId: 'acc-e', toAccountId: null }, ctx);
  await store.removeAccount('acc-e');
  assert.equal(db.prepare("SELECT account_id FROM events WHERE id = 'ev-e'").get().account_id, null);
});

// Every row the merge should carry, keyed for an exact before/after compare.
function snapshot() {
  return {
    files: rows("SELECT * FROM file_items WHERE id LIKE 'm-%' OR account_id IN ('acc-a', 'acc-b') ORDER BY id"),
    events: rows("SELECT * FROM events WHERE account_id IN ('acc-a', 'acc-b') ORDER BY id"),
    notes: rows("SELECT * FROM journal_notes WHERE account_id IN ('acc-a', 'acc-b') ORDER BY id"),
    meta: rows("SELECT * FROM journal_task_meta WHERE note_id = 'task-a'"),
    releases: rows("SELECT * FROM releases WHERE account_id IN ('acc-a', 'acc-b') ORDER BY id"),
    blobs: rows('SELECT * FROM files ORDER BY sha256'),
  };
}

test('(b) merge carries files, events and event-linked tasks; Undo round-trips them exactly', async () => {
  await store.addAccount({ id: 'acc-a', name: 'Artist A', platforms: {} });
  await store.addAccount({ id: 'acc-b', name: 'Artist B', platforms: {} });
  insertRow('releases', { id: 'rel-a', account_id: 'acc-a', title: 'Blue Skies', canonical_key: 'blue-skies', created_at: T0, updated_at: T0 });
  insertRow('events', { id: 'ev-a', account_id: 'acc-a', type: 'show', title: 'Knuckleheads', starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', release_id: 'rel-a', created_at: T0, updated_at: T0 });
  const onRelease = W.addItem({ ...blob(10), type: 'cover', accountId: 'acc-a', releaseId: 'rel-a' }, ctx).itemId;
  const onEvent = W.addItem({ ...blob(11), type: 'rider', accountId: 'acc-a', eventId: 'ev-a' }, ctx).itemId;
  W.addVersion({ itemId: onEvent, ...blob(12) }, ctx);
  const binned = W.addItem({ ...blob(13), type: 'doc', accountId: 'acc-a' }, ctx).itemId;
  W.softDelete({ ids: [binned] }, ctx);
  W.tagItem({ itemId: onRelease, name: 'Artwork' }, ctx);
  insertRow('journal_notes', { id: 'task-a', account_id: 'acc-a', kind: 'task', body: 'Send rider', due: '2026-10-02', created_at: T0, updated_at: T0 });
  insertRow('journal_task_meta', { note_id: 'task-a', event_id: 'ev-a', assignee_role: 'assistant', offset_days: -7 });
  const b4File = W.addItem({ ...blob(14), type: 'photo', accountId: 'acc-b' }, ctx).itemId;

  const before = snapshot();
  const pv = tools.previewMergeArtists({ fromId: 'acc-a', toId: 'acc-b' });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.tables.file_items, 4, 'live + version + Recently Deleted');
  assert.equal(pv.tables.events, 1);
  assert.equal(pv.tables.journal_notes, 1);
  assert.equal(pv.summary.files, 3, 'files as the owner sees them (N10): live + Recently Deleted heads');
  assert.equal(pv.summary.fileVersions, 1);
  assert.equal(pv.summary.events, 1);

  const m = await tools.mergeArtists({ fromId: 'acc-a', toId: 'acc-b', planKey: pv.planKey });
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM file_items WHERE account_id = 'acc-a'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM file_items WHERE account_id = 'acc-b'").get().n, 5);
  assert.equal(db.prepare("SELECT account_id FROM events WHERE id = 'ev-a'").get().account_id, 'acc-b');
  assert.equal(db.prepare("SELECT account_id FROM journal_notes WHERE id = 'task-a'").get().account_id, 'acc-b');
  assert.equal(db.prepare("SELECT event_id FROM journal_task_meta WHERE note_id = 'task-a'").get().event_id, 'ev-a', 'the task still points at its event');
  assert.equal(db.prepare('SELECT release_id FROM file_items WHERE id = ?').get(onRelease).release_id, 'rel-a');
  assert.equal(W.artistRemovalFileGuard({ accountId: 'acc-a' }, ctx).blocked, false, 'nothing left stranded on A');

  // A file added to B after the merge, not under a moved release/event: Undo
  // stays exact (the new file stays with B), so it is allowed.
  const later = W.addItem({ ...blob(15), type: 'photo', accountId: 'acc-b' }, ctx).itemId;
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(later).account_id, 'acc-b');
  db.prepare('DELETE FROM file_items WHERE id = ?').run(later);
  db.prepare('DELETE FROM files WHERE sha256 = ?').run(sha(15));
  assert.deepEqual(snapshot(), before, 'every carried row is back exactly');
  assert.equal(db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(b4File).account_id, 'acc-b');
});

test('(b) a file added under a moved release after the merge blocks Undo (it would not be exact)', async () => {
  const pv = tools.previewMergeArtists({ fromId: 'acc-a', toId: 'acc-b' });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  const m = await tools.mergeArtists({ fromId: 'acc-a', toId: 'acc-b', planKey: pv.planKey });
  assert.equal(m.ok, true, JSON.stringify(m));
  W.addItem({ ...blob(16), type: 'press', accountId: 'acc-b', releaseId: 'rel-a' }, ctx);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false);
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('file_items'), JSON.stringify(u));
});
