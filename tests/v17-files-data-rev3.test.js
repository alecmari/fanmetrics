'use strict';

// 1.7 Files data layer, hardening round 3 (critic findings on team F-FI's
// revision 2), on a small SYNTHETIC database built by the real migration
// runner (no fixture copy). Every critic repro is an assertion here:
//   N2b merge -> detach one moved file + attach another to the target's own
//       release (count-neutral) -> Undo still refuses
//   N7  a move / owner change / Undo never rewrites a version's replaced date
//   N8  "Move to ..." carries event-linked tasks with their events; removal
//       then deletes nothing of theirs and leaves no orphan journal_task_meta
//   N9  purgeDue counts heads and versions apart, whatever the delete order
//   N10 the merge preview counts files as the owner sees them
// Plus: a release twin collision with a file on each twin refuses cleanly.
// Every test ends with W.integrity() clean (afterEach).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-rev3-'));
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
const clean = () => assert.deepEqual(W.integrity({}, { db }).problems, []);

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
const release = (id, accountId, title) => insertRow('releases', { id, account_id: accountId, title, canonical_key: id, created_at: T0, updated_at: T0 });
const event = (id, accountId, extra = {}) => insertRow('events', { id, account_id: accountId, type: 'show', title: `Show ${id}`,
  starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0, ...extra });
// (the roster sync archives artists that are not on the roster, so every artist is a roster artist)
const artist = (id, name) => store.addAccount({ id, name, platforms: {} });

async function merge(fromId, toId) {
  const pv = tools.previewMergeArtists({ fromId, toId });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  const m = await tools.mergeArtists({ fromId, toId, planKey: pv.planKey });
  assert.equal(m.ok, true, JSON.stringify(m));
  clean();
  return m;
}

test.afterEach(() => clean());

test('N2b: a detach elsewhere cannot cancel out a new crossing link; Undo still refuses', async () => {
  await artist('x2-m', 'Cross From');
  await artist('x2-b', 'Cross To');
  release('x2-rel-m', 'x2-m', 'M Release');
  release('x2-rel-b', 'x2-b', 'B Release');
  const m1 = WI.addItem(blob(2000, { type: 'cover', accountId: 'x2-m', releaseId: 'x2-rel-m' }), ctx).itemId;
  const m2 = WI.addItem(blob(2001, { type: 'doc', accountId: 'x2-m' }), ctx).itemId;
  const m = await merge('x2-m', 'x2-b');
  WI.detachItem({ id: m1, from: 'release' }, ctx); // file_items under moved parents: -1
  WI.attachItem({ id: m2, releaseId: 'x2-rel-b' }, ctx); // crossing link: +1
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.deepEqual(u.newDataIn, ['file_items'], 'the crossing key is reported under its table');
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', m2), [{ account_id: 'x2-b', release_id: 'x2-rel-b' }]);

  WI.detachItem({ id: m2, from: 'release' }, ctx);
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id IN (?, ?) ORDER BY id', m1, m2).map((r) => r.account_id),
    ['x2-m', 'x2-m']);
});

test('FU-MERGE: Undo compares row identity — a detach cannot cancel out the target\'s own file joining a moved release', async () => {
  await artist('x3-m', 'Ident From');
  await artist('x3-b', 'Ident To');
  release('x3-rel-m', 'x3-m', 'M Release');
  const m1 = WI.addItem(blob(2100, { type: 'cover', accountId: 'x3-m', releaseId: 'x3-rel-m' }), ctx).itemId;
  const b1 = WI.addItem(blob(2101, { type: 'doc', accountId: 'x3-b' }), ctx).itemId;
  const m = await merge('x3-m', 'x3-b');
  WI.detachItem({ id: m1, from: 'release' }, ctx); // file_items under moved parents: -1
  WI.attachItem({ id: b1, releaseId: 'x3-rel-m' }, ctx); // the target's own file on the moved release: +1
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.deepEqual(u.newDataIn, ['file_items']);
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', b1), [{ account_id: 'x3-b', release_id: 'x3-rel-m' }]);

  WI.detachItem({ id: b1, from: 'release' }, ctx);
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
  assert.deepEqual(rows('SELECT account_id FROM file_items WHERE id IN (?, ?) ORDER BY id', m1, b1).map((r) => r.account_id).sort(), ['x3-b', 'x3-m']);
});

test('FU-MERGE: a detach cannot cancel out a new version of a moved file (no version split from its file)', async () => {
  await artist('x4-m', 'Version From');
  await artist('x4-b', 'Version To');
  release('x4-rel-m', 'x4-m', 'M Release');
  const m1 = WI.addItem(blob(2200, { type: 'cover', accountId: 'x4-m', releaseId: 'x4-rel-m' }), ctx).itemId;
  const m2 = WI.addItem(blob(2201, { type: 'doc', accountId: 'x4-m' }), ctx).itemId;
  const m = await merge('x4-m', 'x4-b');
  WI.detachItem({ id: m1, from: 'release' }, ctx); // -1
  const v = WI.addVersion({ itemId: m2, ...blob(2202) }, ctx); // a version under a moved file: +1
  assert.equal(v.ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.deepEqual(u.newDataIn, ['file_items']);
  assert.deepEqual(rows('SELECT account_id FROM file_items WHERE id IN (?, ?) ORDER BY id', m2, v.versionId).map((r) => r.account_id), ['x4-b', 'x4-b'],
    'the file and its version stay together');
});

// FU-MERGE rev 1 (critic CR1-1 / CR1-3): the crossing check covers events and
// event-linked tasks, and a re-point between two moved rows is exact.
const EV = require('../electron/v2/write-models/events');
const TR = require('../electron/v2/write-models/tasks-recurrence');
const task = (id, accountId) => insertRow('journal_notes', { id, account_id: accountId, scope_type: 'artist', kind: 'task', body: `task ${id}`, created_at: T0, updated_at: T0 });

test('FU-MERGE CR1-1: a moved event re-linked to the target\'s own release refuses Undo (no cross-artist event)', async () => {
  await artist('x5-m', 'Event From');
  await artist('x5-b', 'Event To');
  release('x5-rm', 'x5-m', 'M Release');
  release('x5-rb', 'x5-b', 'B Release');
  event('x5-e', 'x5-m', { release_id: 'x5-rm' });
  const m = await merge('x5-m', 'x5-b');
  assert.equal(EV.updateEvent({ id: 'x5-e', releaseId: 'x5-rb' }, ctx).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('events'), JSON.stringify(u.newDataIn));
  assert.deepEqual(rows("SELECT account_id, release_id FROM events WHERE id = 'x5-e'"), [{ account_id: 'x5-b', release_id: 'x5-rb' }]);
  // Put back on its own release: Undo is exact again.
  assert.equal(EV.updateEvent({ id: 'x5-e', releaseId: 'x5-rm' }, ctx).ok, true);
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
  assert.deepEqual(rows("SELECT e.account_id AS ev, r.account_id AS rel FROM events e JOIN releases r ON r.id = e.release_id WHERE e.id = 'x5-e'"), [{ ev: 'x5-m', rel: 'x5-m' }]);
});

test('FU-MERGE CR1-1: the target\'s own task linked to a moved show refuses Undo (no task pointing at the other artist\'s show)', async () => {
  await artist('x6-m', 'Task From');
  await artist('x6-b', 'Task To');
  event('x6-e', 'x6-m');
  const m = await merge('x6-m', 'x6-b');
  task('x6-task', 'x6-b');
  assert.equal(TR.setTaskMeta({ noteId: 'x6-task', eventId: 'x6-e' }, ctx).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('journal_task_meta'), JSON.stringify(u.newDataIn));
  assert.deepEqual(rows("SELECT n.account_id AS task, e.account_id AS ev FROM journal_task_meta t JOIN journal_notes n ON n.id = t.note_id JOIN events e ON e.id = t.event_id WHERE t.note_id = 'x6-task'"),
    [{ task: 'x6-b', ev: 'x6-b' }], 'refused: nothing moved');
  // Unlinked again: Undo goes through.
  assert.equal(TR.setTaskMeta({ noteId: 'x6-task', eventId: null }, ctx).ok, true);
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
});

test('FU-MERGE CR1-1: a moved task linked to the target\'s own show refuses Undo (the reverse crossing)', async () => {
  await artist('x7-m', 'Task2 From');
  await artist('x7-b', 'Task2 To');
  event('x7-eb', 'x7-b');
  task('x7-task', 'x7-m');
  const m = await merge('x7-m', 'x7-b');
  assert.equal(TR.setTaskMeta({ noteId: 'x7-task', eventId: 'x7-eb' }, ctx).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.ok(u.newDataIn.includes('journal_task_meta'), JSON.stringify(u.newDataIn));
});

test('FU-MERGE CR1-1: a task and its show that moved together still Undo cleanly', async () => {
  await artist('x8-m', 'Task3 From');
  await artist('x8-b', 'Task3 To');
  event('x8-e', 'x8-m');
  task('x8-task', 'x8-m');
  assert.equal(TR.setTaskMeta({ noteId: 'x8-task', eventId: 'x8-e' }, ctx).ok, true);
  const m = await merge('x8-m', 'x8-b');
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(rows("SELECT n.account_id AS task, e.account_id AS ev FROM journal_task_meta t JOIN journal_notes n ON n.id = t.note_id JOIN events e ON e.id = t.event_id WHERE t.note_id = 'x8-task'"),
    [{ task: 'x8-m', ev: 'x8-m' }]);
});

test('FU-MERGE CR1-3: a moved file re-pointed from one moved release to another moved release Undoes exactly', async () => {
  await artist('x9-m', 'Repoint From');
  await artist('x9-b', 'Repoint To');
  release('x9-r1', 'x9-m', 'R1');
  release('x9-r2', 'x9-m', 'R2');
  const m1 = WI.addItem(blob(2300, { type: 'cover', accountId: 'x9-m', releaseId: 'x9-r1' }), ctx).itemId;
  const loose = WI.addItem(blob(2301, { type: 'doc', accountId: 'x9-m' }), ctx).itemId;
  const m = await merge('x9-m', 'x9-b');
  WI.attachItem({ id: m1, releaseId: 'x9-r2' }, ctx);
  WI.attachItem({ id: loose, releaseId: 'x9-r1' }, ctx); // a moved file joining a moved release: also exact
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(rows('SELECT f.account_id AS f, r.account_id AS r FROM file_items f JOIN releases r ON r.id = f.release_id WHERE f.id IN (?, ?)', m1, loose),
    [{ f: 'x9-m', r: 'x9-m' }, { f: 'x9-m', r: 'x9-m' }]);
});

// FU-MERGE rev 2 (critic CR2-1): an event dupe-merge (events.merged_into) is
// a link like any other. Merging the target's own show with a moved show, in
// either direction, would leave one artist's show folded into the other's.
const mergedAcross = (p) => rows(`SELECT d.id, d.account_id AS d_acct, k.account_id AS k_acct FROM events d JOIN events k ON k.id = d.merged_into
  WHERE d.id LIKE '${p}-%' AND d.account_id <> k.account_id`);
for (const [tag, keep, drop] of [['D10a', 'em', 'eb'], ['D10b', 'eb', 'em']]) {
  test(`FU-MERGE CR2-1 ${tag}: a show dupe-merge between a moved show and the target's own (keep ${keep}) refuses Undo`, async () => {
    const p = tag.toLowerCase();
    await artist(`${p}-m`, `${tag} From`);
    await artist(`${p}-b`, `${tag} To`);
    event(`${p}-em`, `${p}-m`, { source: 'manual' });
    event(`${p}-eb`, `${p}-b`, { source: 'manual' });
    const m = await merge(`${p}-m`, `${p}-b`);
    assert.equal(EV.mergeEvents({ keepId: `${p}-${keep}`, dropId: `${p}-${drop}` }, ctx).ok, true);
    const u = await tools.undoArtistTool({ undoToken: m.undoToken });
    assert.equal(u.ok, false, JSON.stringify(u));
    assert.equal(u.code, 'changed-since');
    assert.ok(u.newDataIn.includes('events'), JSON.stringify(u.newDataIn));
    assert.deepEqual(mergedAcross(p), [], 'refused: nothing crossed');
    // The show merge undone first: the artist Undo is exact again.
    assert.equal(EV.unmergeEvents({ dropId: `${p}-${drop}` }, ctx).ok, true);
    const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
    assert.equal(u2.ok, true, JSON.stringify(u2));
    assert.deepEqual(rows(`SELECT id, account_id, merged_into FROM events WHERE id LIKE '${p}-%' ORDER BY id`),
      [{ id: `${p}-eb`, account_id: `${p}-b`, merged_into: null }, { id: `${p}-em`, account_id: `${p}-m`, merged_into: null }]);
  });
}

test('FU-MERGE CR2-1: two moved shows dupe-merged together still Undo cleanly', async () => {
  await artist('d11-m', 'D11 From');
  await artist('d11-b', 'D11 To');
  event('d11-e1', 'd11-m', { source: 'manual' });
  event('d11-e2', 'd11-m', { source: 'manual' });
  const m = await merge('d11-m', 'd11-b');
  assert.equal(EV.mergeEvents({ keepId: 'd11-e1', dropId: 'd11-e2' }, ctx).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(rows("SELECT id, account_id, merged_into FROM events WHERE id LIKE 'd11-%' ORDER BY id"),
    [{ id: 'd11-e1', account_id: 'd11-m', merged_into: null }, { id: 'd11-e2', account_id: 'd11-m', merged_into: 'd11-e1' }]);
});

// FU-MERGE rev 2 (critic CR2-3): event_links (show -> file / task) cross
// artists the same way journal_task_meta does.
const linksAcross = (p) => rows(`SELECT l.target_type, l.target_id FROM event_links l JOIN events e ON e.id = l.event_id
  LEFT JOIN file_items f ON l.target_type = 'file' AND f.id = l.target_id
  LEFT JOIN journal_notes n ON l.target_type = 'task' AND n.id = l.target_id
  WHERE e.id LIKE '${p}-%' AND COALESCE(f.account_id, n.account_id) <> e.account_id ORDER BY l.target_type`);
test('FU-MERGE CR2-3 D9: the target\'s own task and file linked to a moved show refuse Undo', async () => {
  await artist('d9-m', 'D9 From');
  await artist('d9-b', 'D9 To');
  event('d9-em', 'd9-m');
  task('d9-bt', 'd9-b');
  const bf = WI.addItem(blob(4400, { type: 'doc', accountId: 'd9-b' }), ctx).itemId;
  const m = await merge('d9-m', 'd9-b');
  for (const [targetType, targetId] of [['task', 'd9-bt'], ['file', bf]]) {
    assert.equal(EV.linkEvent({ eventId: 'd9-em', targetType, targetId }, ctx).ok, true);
    const u = await tools.undoArtistTool({ undoToken: m.undoToken });
    assert.equal(u.ok, false, `${targetType}: ${JSON.stringify(u)}`);
    assert.ok(u.newDataIn.includes('event_links'), JSON.stringify(u.newDataIn));
    assert.deepEqual(linksAcross('d9'), [], 'refused: nothing crossed');
    assert.equal(EV.unlinkEvent({ eventId: 'd9-em', targetType, targetId }, ctx).ok, true);
  }
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
});

test('FU-MERGE CR2-3: a moved task linked to the target\'s own show refuses Undo; links that moved together are exact', async () => {
  await artist('d12-m', 'D12 From');
  await artist('d12-b', 'D12 To');
  event('d12-eb', 'd12-b');
  event('d12-em', 'd12-m');
  task('d12-t', 'd12-m');
  const mf = WI.addItem(blob(4500, { type: 'doc', accountId: 'd12-m' }), ctx).itemId;
  assert.equal(EV.linkEvent({ eventId: 'd12-em', targetType: 'file', targetId: mf }, ctx).ok, true);
  const m = await merge('d12-m', 'd12-b');
  assert.equal(EV.linkEvent({ eventId: 'd12-eb', targetType: 'task', targetId: 'd12-t' }, ctx).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.ok(u.newDataIn.includes('event_links'), JSON.stringify(u.newDataIn));
  assert.equal(EV.unlinkEvent({ eventId: 'd12-eb', targetType: 'task', targetId: 'd12-t' }, ctx).ok, true);
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
  assert.deepEqual(linksAcross('d12'), []);
  assert.deepEqual(rows("SELECT target_id FROM event_links WHERE event_id = 'd12-em'"), [{ target_id: mf }]);
});

test('N7: moves, owner changes and Undo never rewrite when a version was replaced', async () => {
  await artist('v7-a', 'Version A');
  await artist('v7-b', 'Version B');
  const id = WI.addItem(blob(2100, { type: 'press', accountId: 'v7-a' }), { db, now: '2026-01-15T09:00:00.000Z' }).itemId;
  WI.addVersion({ itemId: id, ...blob(2101) }, { db, now: '2026-02-01T09:00:00.000Z' });
  WI.addVersion({ itemId: id, ...blob(2102) }, { db, now: '2026-03-01T09:00:00.000Z' });
  const history = () => RM.listVersions({ itemId: id }, ctx).versions.map((v) => [v.sha256, v.replacedAt]);
  const want = [[sha(2101), '2026-03-01T09:00:00.000Z'], [sha(2100), '2026-02-01T09:00:00.000Z']];
  assert.deepEqual(history(), want);

  const mv = WI.moveItems({ ids: [id], accountId: 'v7-b' }, { db, now: '2026-09-15T09:00:00.000Z' });
  assert.deepEqual(history(), want, 'moveItems');
  WI.undoMove({ undo: mv.undo }, { db, now: '2026-09-16T09:00:00.000Z' });
  assert.deepEqual(history(), want, 'undoMove');
  WI.updateItem({ id, accountId: 'v7-b' }, { db, now: '2026-09-17T09:00:00.000Z' });
  assert.deepEqual(history(), want, 'updateItem owner change');
  const mc = WI.moveArtistContent({ fromAccountId: 'v7-b', toAccountId: 'v7-a' }, { db, now: '2026-09-18T09:00:00.000Z' });
  assert.deepEqual(history(), want, 'moveArtistContent');
  WI.undoMove({ undo: mc.undo }, { db, now: '2026-09-19T09:00:00.000Z' });
  assert.deepEqual(history(), want, 'undo of moveArtistContent');

  // The schema keeps the column honest: a head never has one, a version always does.
  assert.throws(() => db.prepare('UPDATE file_items SET replaced_at = ? WHERE id = ?').run(T0, id), /CHECK/);
  assert.throws(() => db.prepare('UPDATE file_items SET replaced_at = NULL WHERE version_of = ?').run(id), /CHECK/);
});

test('N8: "Move to ..." carries event-linked tasks; removal then deletes none and leaves no orphan meta', async () => {
  await artist('k1-a', 'Task A');
  await artist('k1-b', 'Task B');
  await artist('k1-c', 'Task C');
  release('k1-rel-a', 'k1-a', 'A Release');
  event('k1-ev-a', 'k1-a');
  event('k1-ev-c', 'k1-c');
  insertRow('journal_notes', { id: 'k1-task-a', account_id: 'k1-a', kind: 'task', body: 'Send rider', due: '2026-10-02', created_at: T0, updated_at: T0 });
  insertRow('journal_task_meta', { note_id: 'k1-task-a', event_id: 'k1-ev-a', assignee_role: 'assistant', offset_days: -7 });
  // A's own task on ANOTHER artist's event, scoped to A's release.
  insertRow('journal_notes', { id: 'k1-task-x', account_id: 'k1-a', kind: 'task', body: 'Guest list', due: '2026-10-03',
    scope_type: 'release', scope_ref: 'k1-rel-a', created_at: T0, updated_at: T0 });
  insertRow('journal_task_meta', { note_id: 'k1-task-x', event_id: 'k1-ev-c', assignee_role: 'manager', offset_days: -1 });
  // A plain task (no event) goes with the artist as before: never counted.
  insertRow('journal_notes', { id: 'k1-task-plain', account_id: 'k1-a', kind: 'task', body: 'Plain', due: '2026-10-04', created_at: T0, updated_at: T0 });

  const g = W.artistRemovalFileGuard({ accountId: 'k1-a' }, ctx);
  assert.deepEqual([g.blocked, g.events, g.eventTasks], [true, 1, 2]);
  assert.match(g.reason, /2 tasks linked to events/);
  assert.equal(previewAccountRemoval({ accountId: 'k1-a' }).blockedBy.eventTasks, 2);

  assert.throws(() => WI.moveArtistContent({ fromAccountId: 'k1-a', toAccountId: null }, ctx), /a task needs an artist/);
  assert.deepEqual(rows("SELECT account_id FROM events WHERE id = 'k1-ev-a'"), [{ account_id: 'k1-a' }], 'the refusal moved nothing');

  const before = rows("SELECT id, account_id, scope_type, scope_ref FROM journal_notes WHERE id LIKE 'k1-%' ORDER BY id");
  const mv = WI.moveArtistContent({ fromAccountId: 'k1-a', toAccountId: 'k1-b' }, ctx);
  assert.deepEqual([mv.events, mv.tasks], [1, 2]);
  assert.deepEqual(rows("SELECT id, account_id, scope_type, scope_ref FROM journal_notes WHERE id LIKE 'k1-%' ORDER BY id"), [
    { id: 'k1-task-a', account_id: 'k1-b', scope_type: 'artist', scope_ref: null },
    { id: 'k1-task-plain', account_id: 'k1-a', scope_type: 'artist', scope_ref: null },
    { id: 'k1-task-x', account_id: 'k1-b', scope_type: 'artist', scope_ref: null },
  ], 'a scope naming A’s release cannot follow to B');
  assert.equal(W.artistRemovalFileGuard({ accountId: 'k1-a' }, ctx).blocked, false);

  // Undo puts both tasks back exactly, scope included.
  const u = WI.undoMove({ undo: mv.undo }, ctx);
  assert.deepEqual([u.events, u.tasks, u.changed], [1, 2, 0]);
  assert.deepEqual(rows("SELECT id, account_id, scope_type, scope_ref FROM journal_notes WHERE id LIKE 'k1-%' ORDER BY id"), before);

  // Moved again, then removed: the show and its tasks live on B, no orphan meta.
  WI.moveArtistContent({ fromAccountId: 'k1-a', toAccountId: 'k1-b' }, ctx);
  await store.removeAccount('k1-a');
  assert.deepEqual(rows("SELECT id, account_id FROM journal_notes WHERE id IN ('k1-task-a', 'k1-task-x') ORDER BY id"),
    [{ id: 'k1-task-a', account_id: 'k1-b' }, { id: 'k1-task-x', account_id: 'k1-b' }]);
  assert.deepEqual(rows(`SELECT m.note_id FROM journal_task_meta m WHERE m.note_id LIKE 'k1-%'
                           AND NOT EXISTS (SELECT 1 FROM journal_notes n WHERE n.id = m.note_id)`), [], 'no orphan meta');
  assert.deepEqual(rows("SELECT account_id FROM events WHERE id = 'k1-ev-a'"), [{ account_id: 'k1-b' }]);
});

test('N8: undoMove skips a task someone moved again since (counted as changed)', async () => {
  await artist('k2-a', 'Task2 A');
  await artist('k2-b', 'Task2 B');
  await artist('k2-c', 'Task2 C');
  event('k2-ev-a', 'k2-a');
  insertRow('journal_notes', { id: 'k2-task', account_id: 'k2-a', kind: 'task', body: 'Load-in', due: '2026-10-02', created_at: T0, updated_at: T0 });
  insertRow('journal_task_meta', { note_id: 'k2-task', event_id: 'k2-ev-a', assignee_role: 'assistant', offset_days: -2 });
  const mv = WI.moveArtistContent({ fromAccountId: 'k2-a', toAccountId: 'k2-b' }, ctx);
  db.prepare("UPDATE journal_notes SET account_id = 'k2-c' WHERE id = 'k2-task'").run();
  const u = WI.undoMove({ undo: mv.undo }, ctx);
  assert.deepEqual([u.events, u.tasks, u.changed], [1, 0, 1]);
  assert.deepEqual(rows("SELECT account_id FROM journal_notes WHERE id = 'k2-task'"), [{ account_id: 'k2-c' }]);
});

test('N9: purgeDue counts heads and previous versions apart, whatever the delete order', async () => {
  await artist('p9-a', 'Purge A');
  const ids = [2200, 2201, 2202].map((n) => WI.addItem(blob(n, { type: 'doc', accountId: 'p9-a' }), ctx).itemId);
  WI.addVersion({ itemId: ids[1], ...blob(2203) }, ctx);
  WI.softDelete({ ids }, ctx);
  const p = WI.purgeDue({}, at(31));
  assert.deepEqual([p.purgedItems, p.purgedVersions], [3, 1]);
  assert.deepEqual(rows("SELECT id FROM file_items WHERE account_id = 'p9-a'"), []);
  for (const b of p.blobs) WI.confirmUnlinked({ sha256: b.sha256 }, ctx);
});

test('N10: the merge preview counts files as the owner sees them, versions apart', async () => {
  await artist('x1-m', 'Preview From');
  await artist('x1-b', 'Preview To');
  const live = WI.addItem(blob(2300, { type: 'doc', accountId: 'x1-m' }), ctx).itemId;
  WI.addVersion({ itemId: live, ...blob(2301) }, ctx);
  WI.addItem(blob(2302, { type: 'doc', accountId: 'x1-m' }), ctx);
  const binned = WI.addItem(blob(2303, { type: 'doc', accountId: 'x1-m' }), ctx).itemId;
  WI.softDelete({ ids: [binned] }, ctx);
  const pv = tools.previewMergeArtists({ fromId: 'x1-m', toId: 'x1-b' });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.deepEqual([pv.summary.files, pv.summary.fileVersions, pv.tables.file_items], [3, 1, 4]);
  assert.equal(W.artistRemovalFileGuard({ accountId: 'x1-m' }, ctx).items + W.artistRemovalFileGuard({ accountId: 'x1-m' }, ctx).deletedItems,
    pv.summary.files, 'the removal sheet and the merge sheet agree');
});

test('release twins with a file on each: identical twins fold, no file link is cleared, Undo restores; different twins refuse cleanly', async () => {
  // Identical twins (the same release saved under both artists) fold onto the
  // target's copy (fix16 merge: captured twins fold on identity): the source's
  // file is re-pointed to the target's release, never unlinked, and Undo puts
  // every link back exactly.
  await artist('tw-m', 'Twin From');
  await artist('tw-b', 'Twin To');
  insertRow('releases', { id: 'tw-rel-m', account_id: 'tw-m', title: 'Same Song', canonical_key: 'tw-same', created_at: T0, updated_at: T0 });
  insertRow('releases', { id: 'tw-rel-b', account_id: 'tw-b', title: 'Same Song', canonical_key: 'tw-same', created_at: T0, updated_at: T0 });
  const fm = WI.addItem(blob(2400, { type: 'cover', accountId: 'tw-m', releaseId: 'tw-rel-m' }), ctx).itemId;
  const fb = WI.addItem(blob(2401, { type: 'cover', accountId: 'tw-b', releaseId: 'tw-rel-b' }), ctx).itemId;
  const before = rows('SELECT id, account_id, release_id FROM file_items WHERE id IN (?, ?) ORDER BY id', fm, fb);
  const m = await merge('tw-m', 'tw-b');
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', fm), [{ account_id: 'tw-b', release_id: 'tw-rel-b' }], 'followed the folded twin');
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', fb), [{ account_id: 'tw-b', release_id: 'tw-rel-b' }], 'the target file is untouched');
  assert.equal(rows("SELECT id FROM releases WHERE id = 'tw-rel-m'").length, 0, 'the source twin is folded away');
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(rows('SELECT id, account_id, release_id FROM file_items WHERE id IN (?, ?) ORDER BY id', fm, fb), before, 'Undo restores every link');

  // Twins that differ ('releases' is referenced: files hang off it) are never
  // set aside: the plan refuses and nothing changes.
  await artist('tw2-m', 'Twin2 From');
  await artist('tw2-b', 'Twin2 To');
  insertRow('releases', { id: 'tw2-rel-m', account_id: 'tw2-m', title: 'Same Song (demo)', canonical_key: 'tw2-same', created_at: T0, updated_at: T0 });
  insertRow('releases', { id: 'tw2-rel-b', account_id: 'tw2-b', title: 'Same Song', canonical_key: 'tw2-same', created_at: T0, updated_at: T0 });
  const gm = WI.addItem(blob(2402, { type: 'cover', accountId: 'tw2-m', releaseId: 'tw2-rel-m' }), ctx).itemId;
  const gb = WI.addItem(blob(2403, { type: 'cover', accountId: 'tw2-b', releaseId: 'tw2-rel-b' }), ctx).itemId;
  const before2 = rows('SELECT id, account_id, release_id FROM file_items WHERE id IN (?, ?) ORDER BY id', gm, gb);
  const pv = tools.previewMergeArtists({ fromId: 'tw2-m', toId: 'tw2-b' });
  assert.deepEqual([pv.ok, pv.code], [false, 'collision'], JSON.stringify(pv));
  assert.match(pv.error, /Nothing was changed/);
  assert.deepEqual(rows('SELECT id, account_id, release_id FROM file_items WHERE id IN (?, ?) ORDER BY id', gm, gb), before2, 'nothing changed');
});
