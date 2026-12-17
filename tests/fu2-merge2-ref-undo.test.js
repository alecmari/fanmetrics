'use strict';

// FU-MERGE follow-up (team merge2): Undo compares ROW IDENTITY for the text
// references (journal_notes.scope_ref, release_windows.release_ref), as it
// already does for file_items. A note, task or release window linked after
// the tool ran between a moved post / release and one of the target's own
// would be left linked across artists once Undo puts the moved side back, so
// Undo refuses; unlinked again, Undo goes through. Fresh tiny database
// (tests/_fix16-merge-harness.cjs), no fixture copy.

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./_fix16-merge-harness.cjs');
const { A, B, tools } = H;
const J = require('../electron/v2/write-models/journal');
const RW = require('../electron/v2/write-models/release-windows');

const T0 = '2026-09-01T00:00:00.000Z';
const release = (id, accountId, extra = {}) => H.db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)`).run(id, accountId, extra.title || `Release ${id}`, extra.canonicalKey || id, T0, T0);
const note = (accountId, scopeType, scopeRef, kind = 'note') => {
  const r = J.createNote({ accountId, body: `${kind} on ${scopeType} ${scopeRef}`, scopeType, scopeRef, kind });
  assert.ok(r && r.ok !== false && r.id, JSON.stringify(r));
  return r.id;
};
const scopeOf = (id) => H.rows('SELECT account_id, scope_type, scope_ref FROM journal_notes WHERE id = ?', id)[0];
// Notes / windows whose artist differs from the artist of what they name.
const crossed = () => [
  ...H.rows(`SELECT n.id FROM journal_notes n JOIN releases r ON r.id = n.scope_ref
              WHERE n.scope_type = 'release' AND n.account_id <> r.account_id`),
  ...H.rows(`SELECT n.id FROM journal_notes n JOIN posts p ON p.id = n.scope_ref
              WHERE n.scope_type = 'post' AND n.account_id <> p.account_id`),
  ...H.rows(`SELECT w.id FROM release_windows w JOIN releases r ON r.id = w.release_ref
              WHERE w.account_id <> r.account_id`),
];
async function merged(fromId, toId) {
  const m = await H.merge(fromId, toId);
  assert.equal(m.ok, true, JSON.stringify(m));
  return m;
}
function refused(u, table) {
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.ok((u.newDataIn || []).includes(table), JSON.stringify(u.newDataIn));
}

test('a moved note re-pointed at the target\'s own release refuses Undo; pointed back, Undo is exact', async () => {
  H.fresh({ [A]: {}, [B]: {} });
  release('ra', A);
  release('rb', B);
  const n = note(A, 'release', 'ra');
  const m = await merged(A, B);
  assert.equal(J.updateNote({ accountId: B, id: n, patch: { scopeType: 'release', scopeRef: 'rb' } }).ok, true);
  refused(await tools.undoArtistTool({ undoToken: m.undoToken }), 'journal_notes');
  assert.deepEqual(scopeOf(n), { account_id: B, scope_type: 'release', scope_ref: 'rb' }, 'refused: nothing moved');
  assert.deepEqual(crossed(), []);

  assert.equal(J.updateNote({ accountId: B, id: n, patch: { scopeType: 'release', scopeRef: 'ra' } }).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(scopeOf(n), { account_id: A, scope_type: 'release', scope_ref: 'ra' });
  assert.deepEqual(crossed(), []);
});

test('the target\'s own task re-pointed at a moved release refuses Undo (count unchanged)', async () => {
  H.fresh({ [A]: {}, [B]: {} });
  release('ra', A);
  const t = note(B, 'artist', null, 'task');
  const m = await merged(A, B);
  assert.equal(J.updateNote({ accountId: B, id: t, patch: { scopeType: 'release', scopeRef: 'ra' } }).ok, true);
  refused(await tools.undoArtistTool({ undoToken: m.undoToken }), 'journal_notes');
  assert.deepEqual(crossed(), []);

  assert.equal(J.updateNote({ accountId: B, id: t, patch: { scopeType: 'artist' } }).ok, true);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(crossed(), []);
});

test('the target\'s own release window on a moved release refuses Undo', async () => {
  H.fresh({ [A]: {}, [B]: {} });
  release('ra', A);
  release('rb', B);
  assert.equal(RW.setReleaseWindow({ accountId: B, releaseRef: 'rb', startDay: '2026-09-01', endDay: '2026-09-10' }).ok, true);
  const m = await merged(A, B);
  assert.equal(RW.setReleaseWindow({ accountId: B, releaseRef: 'ra', startDay: '2026-09-02', endDay: '2026-09-12' }).ok, true);
  refused(await tools.undoArtistTool({ undoToken: m.undoToken }), 'release_windows');
  assert.deepEqual(crossed(), []);
  assert.equal(H.rows('SELECT account_id FROM releases WHERE id = ?', 'ra')[0].account_id, B, 'refused: nothing moved');
});

test('a moved release window re-pointed at the target\'s own release refuses Undo', async () => {
  H.fresh({ [A]: {}, [B]: {} });
  release('ra', A);
  release('rb', B);
  assert.equal(RW.setReleaseWindow({ accountId: A, releaseRef: 'ra', startDay: '2026-09-01', endDay: '2026-09-10' }).ok, true);
  const m = await merged(A, B);
  H.db.prepare("UPDATE release_windows SET release_ref = 'rb' WHERE release_ref = 'ra'").run();
  refused(await tools.undoArtistTool({ undoToken: m.undoToken }), 'release_windows');
  H.db.prepare("UPDATE release_windows SET release_ref = 'ra' WHERE release_ref = 'rb'").run();
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(crossed(), []);
});

test('move account: the target\'s own note on a moved post refuses Undo', async () => {
  H.fresh({ [A]: { instagram: 'dup' }, [B]: { tiktok: 'real' } });
  const p = H.post(A, 'instagram', 'p1');
  const m = await H.move(A, B, 'instagram');
  assert.equal(m.ok, true, JSON.stringify(m));
  const n = note(B, 'post', String(p));
  refused(await tools.undoArtistTool({ undoToken: m.undoToken }), 'journal_notes');
  assert.deepEqual(crossed(), []);

  assert.equal(J.updateNote({ accountId: B, id: n, patch: { scopeType: 'artist' } }).ok, true);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(crossed(), []);
});

test('a moved note re-pointed between two moved releases still Undoes exactly', async () => {
  H.fresh({ [A]: {}, [B]: {} });
  release('ra1', A);
  release('ra2', A);
  release('rb', B);
  const n = note(A, 'release', 'ra1');
  const m = await merged(A, B);
  assert.equal(J.updateNote({ accountId: B, id: n, patch: { scopeType: 'release', scopeRef: 'ra2' } }).ok, true);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(scopeOf(n), { account_id: A, scope_type: 'release', scope_ref: 'ra2' });
  assert.deepEqual(crossed(), []);
});

test('a note and a window on a folded release twin (re-pointed by the merge itself) still Undo exactly', async () => {
  H.fresh({ [A]: {}, [B]: {} });
  release('ra', A, { canonicalKey: 'same-song', title: 'Same Song' });
  release('rb', B, { canonicalKey: 'same-song', title: 'Same Song' });
  const n = note(A, 'release', 'ra');
  assert.equal(RW.setReleaseWindow({ accountId: A, releaseRef: 'ra', startDay: '2026-09-01', endDay: '2026-09-10' }).ok, true);
  const m = await merged(A, B);
  assert.deepEqual(scopeOf(n), { account_id: B, scope_type: 'release', scope_ref: 'rb' }, 'the merge folded the twin');
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(scopeOf(n), { account_id: A, scope_type: 'release', scope_ref: 'ra' });
  assert.deepEqual(crossed(), []);
});
