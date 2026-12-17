'use strict';

// 1.6 fix wave (adversarial break-it sweep, 2026-10-01): Undo of a merge or a
// move must refuse anything it cannot reverse exactly, say why in plain words,
// and survive a crash like the merge itself does. Each test failed before the fix.
//   merge-move-r2-2  out-of-order Undo after two merges into the same artist
//   merge-move-r1-1  Undo of a move after the source artist was removed
//   merge-move-r1-2  Undo has its own intent marker + crash recovery
//   merge-move-r1-3  Undo re-checks under the accounts lock (capture during backup)
//   merge-move-r2-1  rows under the merged-away id refuse Undo plainly
//   merge-move-r2-6  tombstone write failure after the roster write

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const h = require('./_fix16-merge-harness.cjs');

const { A, B, C, tools, store } = h;
const D1 = '2026-09-10';

test('r2-2: undoing the OLDER of two merges into the same artist refuses until the newer one is undone', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [C]: { tiktok: 'third_tt' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  h.snap(C, 'tiktok', D1, 200);
  const m1 = await h.merge(A, B);
  assert.equal(m1.ok, true, JSON.stringify(m1));
  const m2 = await h.merge(C, B);
  assert.equal(m2.ok, true, JSON.stringify(m2));

  const hist = tools.listArtistToolHistory({ accountId: B }).rows;
  const older = hist.find((r) => r.undoToken === m1.undoToken);
  assert.equal(older.undoable, false);
  assert.match(older.blockedReason, /newer/i);
  assert.equal(hist.find((r) => r.undoToken === m2.undoToken).undoable, true);

  const u = await tools.undoArtistTool({ undoToken: m1.undoToken });
  assert.equal(u.ok, false);
  assert.equal(u.code, 'newer-change');
  assert.match(u.error, /Third Artist/);
  assert.match(u.error, /Undo that first/);
  // Nothing moved: the second merge's account is still on B's roster entry.
  assert.ok(Object.hasOwn(h.artist(B).platforms, 'tiktok'), 'tiktok stays on B');
  assert.ok(Object.hasOwn(h.artist(B).platforms, 'instagram'), 'instagram stays on B');
  assert.equal(h.artist(A), null);

  // In order, both undo exactly.
  assert.equal((await tools.undoArtistTool({ undoToken: m2.undoToken })).ok, true);
  assert.equal((await tools.undoArtistTool({ undoToken: m1.undoToken })).ok, true);
  assert.deepEqual(Object.keys(h.artist(B).platforms), ['youtube']);
  assert.deepEqual(Object.keys(h.artist(A).platforms), ['instagram']);
  assert.deepEqual(Object.keys(h.artist(C).platforms), ['tiktok']);
  assert.equal(h.count('daily_snapshots', A), 1);
  assert.equal(h.count('daily_snapshots', C), 1);
  assert.equal(h.count('daily_snapshots', B), 0);
});

test('r1-1: undoing a move after the source artist was removed refuses and changes nothing', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig', tiktok: 'dup_tt' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  h.post(A, 'instagram', 'p1');
  const mv = await h.move(A, B, 'instagram');
  assert.equal(mv.ok, true, JSON.stringify(mv));
  await store.removeAccount(A);
  assert.equal(h.artist(A), null);

  const hist = tools.listArtistToolHistory({ accountId: B }).rows[0];
  assert.equal(hist.undoable, false);
  assert.match(hist.blockedReason, /removed/);

  const u = await tools.undoArtistTool({ undoToken: mv.undoToken });
  assert.equal(u.ok, false);
  assert.equal(u.code, 'source-removed');
  assert.match(u.error, /Dup Artist was removed after this move/);
  assert.equal(h.count('daily_snapshots', B), 1, 'history stays with B');
  assert.equal(h.count('posts', B), 1);
  assert.ok(Object.hasOwn(h.artist(B).platforms, 'instagram'));
});

test('r1-2: a crash after Undo committed SQLite is finished from its own intent marker', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const m = await h.merge(A, B);
  assert.equal(m.ok, true);

  const realW = store.withAccountsWrite;
  let calls = 0;
  store.withAccountsWrite = (fn) => (calls++ === 0
    ? realW(({ read }) => fn({ read, write: () => { throw new Error('SIMULATED CRASH'); } }))
    : Promise.reject(new Error('SIMULATED CRASH (dead process)')));
  let u;
  try { u = await tools.undoArtistTool({ undoToken: m.undoToken }); } catch (err) { u = { threw: err.message }; } finally { store.withAccountsWrite = realW; }
  assert.notEqual(u.ok, true, 'never reports success while the roster is not updated');
  assert.ok(fs.existsSync(h.INTENT_PATH), 'undo intent marker left for recovery');
  assert.equal(h.artist(A), null, 'roster not yet restored');
  assert.equal(h.count('daily_snapshots', A), 1, 'SQLite side of the undo committed');

  const rec = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.equal(rec.outcome, 'rolled-forward');
  assert.ok(!fs.existsSync(h.INTENT_PATH));
  assert.deepEqual(Object.keys(h.artist(A).platforms), ['instagram']);
  assert.deepEqual(Object.keys(h.artist(B).platforms), ['youtube']);
  assert.equal(store.isTombstoned(A), false, 'merge tombstone lifted');
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).alreadyUndone, true);
});

test('r1-2: an Undo whose roster write is refused puts SQLite back and says so', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const m = await h.merge(A, B);
  const realW = store.withAccountsWrite;
  store.withAccountsWrite = (fn) => realW(({ read }) => fn({ read, write: () => false }));
  let u;
  try { u = await tools.undoArtistTool({ undoToken: m.undoToken }); } finally { store.withAccountsWrite = realW; }
  assert.equal(u.ok, false);
  assert.equal(u.code, 'accounts-write-failed');
  assert.equal(h.count('daily_snapshots', B), 1, 'merge still in place in SQLite');
  assert.equal(h.count('daily_snapshots', A), 0);
  assert.ok(!fs.existsSync(h.INTENT_PATH));
  // And a later Undo still works.
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.equal(h.count('daily_snapshots', A), 1);
});

test('r1-2: a half-done undo from an older build (SQL undone, roster not) is finished by the retry', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const m = await h.merge(A, B);
  const realW = store.withAccountsWrite;
  let calls = 0;
  store.withAccountsWrite = (fn) => (calls++ === 0
    ? realW(({ read }) => fn({ read, write: () => { throw new Error('crash'); } }))
    : Promise.reject(new Error('dead process')));
  try { await tools.undoArtistTool({ undoToken: m.undoToken }); } catch (_) { /* crashed */ } finally { store.withAccountsWrite = realW; }
  fs.rmSync(h.INTENT_PATH, { force: true }); // an older build left no marker
  assert.equal(h.artist(A), null);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true);
  assert.deepEqual(Object.keys(h.artist(A).platforms), ['instagram']);
  assert.equal(store.isTombstoned(A), false);
});

test('r1-3: a capture that lands while Undo backs up is caught under the lock (changed-since)', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const m = await h.merge(A, B);
  const realW = store.withAccountsWrite;
  store.withAccountsWrite = (fn) => { h.snap(B, 'instagram', '2026-09-11', 101); return realW(fn); };
  let u;
  try { u = await tools.undoArtistTool({ undoToken: m.undoToken }); } finally { store.withAccountsWrite = realW; }
  assert.equal(u.ok, false);
  assert.equal(u.code, 'changed-since');
  assert.equal(h.count('daily_snapshots', B), 2, 'nothing moved back');
  assert.ok(!fs.existsSync(h.INTENT_PATH));
  assert.deepEqual(tools.undoTargets(m.undoToken), { fromId: A, toId: B, kind: 'merge' });
  assert.equal(tools.undoTargets('ffffffffffff'), null);
});

test('r2-1: rows filed under the merged-away id refuse Undo in plain words (no raw SQLite error)', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const m = await h.merge(A, B);
  // A late import still holding A's id (the SQLite row exists; archived/tombstoned).
  h.snap(A, 'instagram', D1, 100);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false);
  assert.equal(u.code, 'changed-since');
  assert.doesNotMatch(u.error, /constraint|SQLITE/i);
  assert.match(u.error, /New data arrived since the merge/);
  assert.equal(h.count('daily_snapshots', B), 1);
});

test('r2-6: a failed tombstone write after the roster write still returns the Undo token; recovery tombstones', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const real = store.markMergedInto;
  store.markMergedInto = async () => { throw new Error('EACCES tombstones.json'); };
  let r;
  try { r = await h.merge(A, B); } finally { store.markMergedInto = real; }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.undoToken);
  assert.equal(r.tombstonePending, true);
  assert.ok(fs.existsSync(h.INTENT_PATH), 'marker kept so recovery tombstones A');
  const rec = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec.outcome, 'already-applied');
  assert.equal(store.isTombstoned(A), true);
  assert.ok(!fs.existsSync(h.INTENT_PATH));
});

test('r2-2 / r1-1: History shows a dimmed reason instead of Undo for a change that cannot be undone now', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const drawer = {
    mode: 'edit', canWriteOwner: true, toolArtists: [],
    toolHistory: [
      { undoToken: 'aaaaaaaaaaaa', kind: 'merge', fromName: 'A', toName: 'B', undone: false, undoable: false, blockedReason: 'newer', blockedMessage: 'Merging <C> into B came after this merge. Undo that first, then this one.' },
      { undoToken: 'bbbbbbbbbbbb', kind: 'move', platformKey: 'instagram', fromName: 'A', toName: 'B', undone: false, undoable: false, blockedReason: 'removed' },
      { undoToken: 'cccccccccccc', kind: 'merge', fromName: 'C', toName: 'B', undone: false, undoable: true },
    ],
  };
  const html = T.renderToolsStrip(drawer, 'B');
  assert.match(html, /Undo the newer change first/);
  assert.match(html, /Can’t be undone here/);
  assert.doesNotMatch(html, /data-token="aaaaaaaaaaaa"/);
  assert.doesNotMatch(html, /data-token="bbbbbbbbbbbb"/);
  assert.match(html, /data-token="cccccccccccc"/);
  assert.match(html, /Merging &lt;C&gt;/, 'reason escaped');
});

// r2-4: recovery never trusts a roster it cannot read, and an unreadable marker
// is matched to the change it named instead of being dropped.
async function crashedMove() {
  h.fresh({ [A]: { instagram: 'dup_ig', tiktok: 'dup_tt' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'tiktok', D1, 5);
  const realW = store.withAccountsWrite;
  let calls = 0;
  store.withAccountsWrite = (fn) => (calls++ === 0
    ? realW(({ read }) => fn({ read, write: () => { throw new Error('SIMULATED CRASH'); } }))
    : Promise.reject(new Error('dead process')));
  let r;
  try { r = await h.move(A, B, 'tiktok'); } finally { store.withAccountsWrite = realW; }
  assert.equal(r.code, 'accounts-write-pending');
  assert.ok(fs.existsSync(h.INTENT_PATH));
}

test('r2-4: an emptied / wrong-shape roster leaves the marker pending (nothing cleared, nothing tombstoned)', async () => {
  await crashedMove();
  const good = fs.readFileSync(h.ACCOUNTS_PATH, 'utf8');
  fs.writeFileSync(h.ACCOUNTS_PATH, JSON.stringify({ accounts: [], revision: 3 }));
  const rec = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec.ok, false);
  assert.equal(rec.code, 'pending');
  assert.ok(fs.existsSync(h.INTENT_PATH), 'marker kept for the next start');
  // A new merge / move refuses while it is pending, before touching anything.
  const pv = tools.previewMoveAccount({ fromId: A, toId: B, platformKey: 'instagram' });
  fs.writeFileSync(h.ACCOUNTS_PATH, JSON.stringify({ accounts: [], revision: 3 }));
  const blocked = await tools.moveAccount({ fromId: A, toId: B, platformKey: 'instagram', planKey: pv.planKey });
  assert.equal(blocked.ok, false);
  // With the roster back, recovery finishes the move.
  fs.writeFileSync(h.ACCOUNTS_PATH, good);
  assert.equal(tools.recoverArtistToolIntentAtBoot().outcome, 'rolled-forward');
  assert.ok(Object.hasOwn(h.artist(B).platforms, 'tiktok'));
});

test('r2-4: a move never overwrites a slot the target already holds with another account', async () => {
  await crashedMove();
  const data = JSON.parse(fs.readFileSync(h.ACCOUNTS_PATH, 'utf8'));
  data.accounts.find((a) => a.id === B).platforms.tiktok = { username: 'someone_else' };
  fs.writeFileSync(h.ACCOUNTS_PATH, JSON.stringify(data));
  const rec = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec.code, 'pending');
  assert.equal(h.artist(B).platforms.tiktok.username, 'someone_else');
  assert.ok(fs.existsSync(h.INTENT_PATH));
});

test('r2-4: an unreadable marker is matched to the change it was written for and finished', async () => {
  await crashedMove();
  fs.writeFileSync(h.INTENT_PATH, '{"change":"tool_mo'); // torn write
  const rec = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.equal(rec.outcome, 'rolled-forward');
  assert.match(rec.change, /^tool_move:/);
  assert.ok(Object.hasOwn(h.artist(B).platforms, 'tiktok'));
  assert.ok(!Object.hasOwn(h.artist(A).platforms, 'tiktok'));
});
