'use strict';

// 1.6 fix wave, revision 1: the critic's repros on fix16/merge, made permanent.
//   C1  a repeated Undo after the owner removed the artist put it back on the roster
//   C2  the same post saved under both artists (one account captured twice)
//       dead-ended the merge with a message calling identical rows "different"
//   C3  a merge folding a shared slot left goals on the old slot key
// plus the "exact restore" property across every Undo ordering, the narrowed
// newest-first rule for moves of unrelated slots, and the pending refusal
// that says why and names the backup.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const h = require('./_fix16-merge-harness.cjs');

const { A, B, C, tools, store } = h;
const D1 = '2026-09-10';
const NOW = '2026-09-01T00:00:00.000Z';

// Every table except the journal, rows sorted; the roster-mirror columns that
// a plain accounts.json write bumps are left out (they move on any save).
function dump() {
  const o = {};
  for (const { name } of h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'data_change_log' ORDER BY name").all()) {
    const rows = h.db.prepare(`SELECT * FROM "${name}"`).all().map((r) => {
      if (name === 'accounts' || name === 'account_platforms') { delete r.revision; delete r.updated_at; delete r.config_json; }
      return JSON.stringify(r);
    }).sort();
    if (rows.length) o[name] = rows;
  }
  return o;
}
const rosterShape = () => h.roster().map((a) => [a.id, Object.keys(a.platforms || {}).sort()]).sort();
const goal = (id, platform, title) => h.db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, metric_key, status, created_at)
  VALUES (?, 'metric_target', ?, 10000, 'deadline', '2026-12-01', ?, 'followers', 'active', ?)`).run(id, title, platform, NOW);
const point = (postId, acct, at, likes) => h.db.prepare('INSERT INTO post_metric_points (post_id, captured_at, likes, account_id) VALUES (?, ?, ?, ?)').run(postId, at, likes, acct);

test('C1: Undo again after the owner removed the merged-back artist changes nothing', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig' }, [B]: { youtube: 'real_yt' } });
  h.snap(A, 'instagram', D1, 100);
  const m = await h.merge(A, B);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  await store.removeAccount(A);
  const before = JSON.stringify(rosterShape());
  const again = await tools.undoArtistTool({ undoToken: m.undoToken }); // e.g. the old success toast's Undo
  assert.equal(again.ok, true);
  assert.equal(again.alreadyUndone, true);
  assert.equal(h.artist(A), null, 'the removed artist stays removed');
  assert.equal(JSON.stringify(rosterShape()), before);
  assert.equal(store.isTombstoned(A), true);
});

test('C1: the same for a move whose source artist was removed after its Undo', async () => {
  h.fresh({ [A]: { instagram: 'a_ig', tiktok: 'a_tt' }, [B]: { youtube: 'b_yt' } });
  h.snap(A, 'instagram', D1, 1);
  const mv = await h.move(A, B, 'instagram');
  assert.equal((await tools.undoArtistTool({ undoToken: mv.undoToken })).ok, true);
  await store.removeAccount(A);
  const before = JSON.stringify(rosterShape());
  const again = await tools.undoArtistTool({ undoToken: mv.undoToken });
  assert.equal(again.alreadyUndone, true);
  assert.equal(JSON.stringify(rosterShape()), before);
  assert.equal(h.artist(A), null);
});

test('C3: a merge that folds a shared slot moves that slot\'s goal onto the target\'s key; Undo is exact', async () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  h.snap(A, 'instagram_2', D1, 100);
  goal(A, 'instagram_2', 'IG 10k');
  goal(A, 'tiktok', 'Any');
  const pre = dump(); const preR = rosterShape();
  const m = await h.merge(A, B);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.deepEqual(h.rows('SELECT account_id, platform, title FROM goals ORDER BY title'),
    [{ account_id: B, platform: 'tiktok', title: 'Any' }, { account_id: B, platform: 'instagram', title: 'IG 10k' }]);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
  assert.deepEqual(rosterShape(), preR);
});

test('C2: the same post captured under both artists folds onto the target\'s copy, with everything hanging off it; Undo is exact', async () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  const pa = h.post(A, 'instagram_2', 'p1');
  const pb = h.post(B, 'instagram', 'p1');
  const pa2 = h.post(A, 'instagram_2', 'p2'); // only A has this one
  point(pa, A, '2026-09-10T10:00:00Z', 5); // identical to B's reading → folded
  point(pb, B, '2026-09-10T10:00:00Z', 5);
  point(pa, A, '2026-09-11T10:00:00Z', 9); // only A → re-pointed
  point(pa, null, '2026-09-12T10:00:00Z', 11); // no artist on the row → still re-pointed
  h.db.prepare("INSERT INTO post_visual_assets (post_id, asset_type, mime_type, byte_size, bytes, source) VALUES (?, 'thumb', 'image/jpeg', 3, x'010203', 'capture')").run(pa);
  const pre = dump(); const preR = rosterShape();

  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.dropped.posts, 1);
  const m = await tools.mergeArtists({ fromId: A, toId: B, planKey: pv.planKey });
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.deepEqual(h.rows('SELECT id, account_id, platform_key, canonical_key FROM posts ORDER BY id'), [
    { id: pb, account_id: B, platform_key: 'instagram', canonical_key: 'instagram\u0000p1' },
    { id: pa2, account_id: B, platform_key: 'instagram', canonical_key: 'instagram\u0000p2' },
  ]);
  assert.deepEqual(h.rows('SELECT post_id, captured_at, likes FROM post_metric_points ORDER BY captured_at'), [
    { post_id: pb, captured_at: '2026-09-10T10:00:00Z', likes: 5 },
    { post_id: pb, captured_at: '2026-09-11T10:00:00Z', likes: 9 },
    { post_id: pb, captured_at: '2026-09-12T10:00:00Z', likes: 11 },
  ]);
  assert.deepEqual(h.rows('SELECT post_id FROM post_visual_assets'), [{ post_id: pb }]);

  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
  assert.deepEqual(rosterShape(), preR);
});

test('C2: two copies of the same post that really differ are named as such (no untrue "remove the extra one")', () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  h.post(A, 'instagram_2', 'p1');
  h.post(B, 'instagram', 'p1');
  // Rev 2: caption / payload are capture state (the target's copy is kept, see
  // fix16-merge-fold); a different publish time is a different identity.
  h.db.prepare("UPDATE posts SET published_at = '2026-01-01T00:00:00Z' WHERE account_id = ?").run(A);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.match(pv.error, /posts row\(s\) are saved under both artists with the same key but different details/);
  assert.match(pv.error, /no telling which copy to keep/);
  assert.doesNotMatch(pv.error, /Remove the extra one/);
});

test('exact restore: every Undo ordering the critic tried gives back the database and roster byte for byte', async () => {
  const runs = [
    async () => { // two merges into B, newest first
      h.fresh({ [A]: { instagram: 'a' }, [C]: { tiktok: 'c' }, [B]: { youtube: 'b' } });
      h.snap(A, 'instagram', D1, 1); h.snap(C, 'tiktok', D1, 2); h.post(A, 'instagram', 'x');
      return [() => h.merge(A, B), () => h.merge(C, B)];
    },
    async () => { // a move, then a merge into its source
      h.fresh({ [A]: { instagram: 'a', tiktok: 'at' }, [C]: { youtube: 'c' }, [B]: { soundcloud: 'b' } });
      h.snap(A, 'instagram', D1, 1); h.snap(C, 'youtube', D1, 2);
      return [() => h.move(A, B, 'instagram'), () => h.merge(C, A)];
    },
    async () => { // A into B, then B into C
      h.fresh({ [A]: { instagram: 'a' }, [B]: { youtube: 'b' }, [C]: { tiktok: 'c' } });
      h.snap(A, 'instagram', D1, 1); h.snap(B, 'youtube', D1, 2);
      return [() => h.merge(A, B), () => h.merge(B, C)];
    },
  ];
  for (const setup of runs) {
    const steps = await setup();
    const pre = dump(); const preR = rosterShape();
    const done = [];
    for (const s of steps) { const r = await s(); assert.equal(r.ok, true, JSON.stringify(r)); done.push(r); }
    const older = await tools.undoArtistTool({ undoToken: done[0].undoToken });
    assert.equal(older.code, 'newer-change', 'the older change refuses while the newer one stands');
    for (const r of done.slice().reverse()) assert.equal((await tools.undoArtistTool({ undoToken: r.undoToken })).ok, true);
    assert.deepEqual(dump(), pre);
    assert.deepEqual(rosterShape(), preR);
  }
  // A move there and back: the second sits on the first's slot.
  h.fresh({ [A]: { instagram: 'a', tiktok: 't' }, [B]: { youtube: 'b' } });
  h.snap(A, 'instagram', D1, 1); h.post(A, 'instagram', 'q');
  const pre = dump(); const preR = rosterShape();
  const m1 = await h.move(A, B, 'instagram');
  const m2 = await h.move(B, A, m1.newPlatformKey || 'instagram');
  assert.equal((await tools.undoArtistTool({ undoToken: m1.undoToken })).code, 'newer-change');
  assert.equal((await tools.undoArtistTool({ undoToken: m2.undoToken })).ok, true);
  assert.equal((await tools.undoArtistTool({ undoToken: m1.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
  assert.deepEqual(rosterShape(), preR);
});

test('exact restore: "keep B\'s readings" + a refused roster write puts the post-merge state back, and the retry is exact', async () => {
  h.fresh({ [A]: { instagram: 'a' }, [B]: { instagram: 'a' } });
  h.snap(A, 'instagram', D1, 100); h.snap(B, 'instagram', D1, 7000);
  h.snap(A, 'instagram', '2026-09-11', 5); h.snap(B, 'instagram', '2026-09-11', 5);
  const pre = dump(); const preR = rosterShape();
  const m = await h.merge(A, B, { keepTarget: true });
  assert.equal(m.ok, true, JSON.stringify(m));
  const post = dump();
  const realW = store.withAccountsWrite;
  store.withAccountsWrite = (fn) => realW(({ read }) => fn({ read, write: () => false }));
  let u;
  try { u = await tools.undoArtistTool({ undoToken: m.undoToken }); } finally { store.withAccountsWrite = realW; }
  assert.equal(u.code, 'accounts-write-failed');
  assert.deepEqual(dump(), post);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
  assert.deepEqual(rosterShape(), preR);
});

test('newest-first is per slot for moves: a later move of an unrelated account does not block Undo', async () => {
  h.fresh({ [A]: { instagram: 'a_ig', tiktok: 'a_tt' }, [B]: { youtube: 'b' }, [C]: { soundcloud: 'c' } });
  h.snap(A, 'instagram', D1, 1); h.snap(A, 'tiktok', D1, 2);
  const pre = dump(); const preR = rosterShape();
  const m1 = await h.move(A, B, 'instagram');
  const m2 = await h.move(A, C, 'tiktok');
  assert.equal(m2.ok, true, JSON.stringify(m2));
  const hist = tools.listArtistToolHistory({ accountId: A }).rows;
  assert.equal(hist.find((r) => r.undoToken === m1.undoToken).undoable, true);
  const u1 = await tools.undoArtistTool({ undoToken: m1.undoToken });
  assert.equal(u1.ok, true, JSON.stringify(u1));
  assert.deepEqual(Object.keys(h.artist(A).platforms), ['instagram']);
  assert.equal((await tools.undoArtistTool({ undoToken: m2.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
  assert.deepEqual(rosterShape(), preR);

  // A move INTO the slot the first one vacated still sits on top of it.
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { youtube: 'b' }, [C]: { instagram: 'c_ig' } });
  const n1 = await h.move(A, B, 'instagram');
  const n2 = await h.move(C, A, 'instagram');
  assert.equal(n2.ok, true, JSON.stringify(n2));
  assert.equal(n2.newPlatformKey, 'instagram');
  assert.equal((await tools.undoArtistTool({ undoToken: n1.undoToken })).code, 'newer-change');
});

test('a pending earlier change refuses with the reason in plain words and the backup to restore', async () => {
  h.fresh({ [A]: { instagram: 'dup_ig', tiktok: 'dup_tt' }, [B]: { youtube: 'real_yt' }, [C]: { soundcloud: 'c' } });
  h.snap(A, 'tiktok', D1, 5);
  const realW = store.withAccountsWrite;
  let calls = 0;
  store.withAccountsWrite = (fn) => (calls++ === 0
    ? realW(({ read }) => fn({ read, write: () => { throw new Error('SIMULATED CRASH'); } }))
    : Promise.reject(new Error('dead process')));
  try { await h.move(A, B, 'tiktok'); } finally { store.withAccountsWrite = realW; }
  assert.ok(fs.existsSync(h.INTENT_PATH));
  // The target's slot now holds another account: recovery can't finish it.
  const data = JSON.parse(fs.readFileSync(h.ACCOUNTS_PATH, 'utf8'));
  data.accounts.find((a) => a.id === B).platforms.tiktok = { username: 'someone_else' };
  fs.writeFileSync(h.ACCOUNTS_PATH, JSON.stringify(data));
  const r = await h.merge(C, B);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'pending');
  assert.match(r.error, /couldn't be finished: the artist list no longer matches that change/);
  assert.match(r.error, /restore the backup from \d+ \w+ \d{4} at \d\d:\d\d on the Status page/);
  assert.equal(h.artist(C) != null, true, 'nothing changed');
});

test('History: the blocked reason is escaped inside the title attribute', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const html = T.renderToolsStrip({
    mode: 'edit', canWriteOwner: true, toolArtists: [],
    toolHistory: [{ undoToken: 'aaaaaaaaaaaa', kind: 'merge', fromName: 'A', toName: 'B', undone: false, undoable: false,
      blockedReason: 'newer', blockedMessage: 'Merging "x" onmouseover="alert(1)" into B came after this merge.' }],
  }, 'B');
  assert.doesNotMatch(html, /"x" onmouseover/);
  assert.match(html, /title="Merging &quot;x&quot; onmouseover=&quot;alert\(1\)&quot; into B/);
});
