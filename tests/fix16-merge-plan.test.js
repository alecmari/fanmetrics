'use strict';

// 1.6 fix wave (adversarial break-it sweep, 2026-10-01): the merge / move
// planner. Each test failed before the fix.
//   corrections-r1-3  keepTarget carried the source's correction onto the kept reading
//   corrections-r1-4  both artists corrected the same cell: preview OK, merge threw UNIQUE
//   merge-move-r1-4   expression / partial unique indexes never checked (pitch_status_events)
//   merge-move-r1-5   partial unique index (goals) treated as unconditional; misleading text
//   merge-move-r1-6   same handle in a different slot key captured twice after a merge
//   merge-move-r1-7   a move left post notes and the slot's goal behind

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./_fix16-merge-harness.cjs');

const { A, B, tools } = h;
const D1 = '2026-09-10';
const NOW = '2026-09-11T00:00:00.000Z';

function correction(id, value) {
  h.db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
                VALUES ('value', ?, 'instagram', 'followers', ?, NULL, ?, ?)`).run(id, D1, value, NOW);
}
const activeCorrections = () => h.rows('SELECT account_id, corrected_value FROM corrections WHERE reverted_at IS NULL ORDER BY id');
const backups = () => {
  const dir = path.join(path.dirname(h.db.prepare('PRAGMA database_list').get().file), 'backups');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /pre-fix/.test(f)).length : 0;
};

test('corrections-r1-3: "keep B\'s readings" sets the source\'s correction of that cell aside too; Undo brings it back', async () => {
  h.fresh({ [A]: { instagram: 'same' }, [B]: { instagram: 'same' } });
  h.snap(A, 'instagram', D1, 100);
  h.snap(B, 'instagram', D1, 7000);
  correction(A, 150);
  const r = await h.merge(A, B, { keepTarget: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.dropped.corrections, 1);
  assert.deepEqual(activeCorrections(), [], 'no correction lands on B\'s kept reading');
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const card = (loadDashboard(B).platformCards || []).find((c) => c.platform === 'instagram');
  assert.equal(card && card.followers, 7000);

  assert.equal((await h.tools.undoArtistTool({ undoToken: r.undoToken })).ok, true);
  assert.deepEqual(activeCorrections(), [{ account_id: A, corrected_value: 150 }]);
});

test('corrections-r1-4: both artists corrected the same cell → the preview refuses in plain words, no backup taken', async () => {
  h.fresh({ [A]: { instagram: 'same' }, [B]: { instagram: 'same' } });
  h.snap(A, 'instagram', D1, 100);
  h.snap(B, 'instagram', D1, 100);
  correction(A, 150);
  correction(B, 7100);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.equal(pv.code, 'collision');
  assert.match(pv.error, /both artists have a correction for instagram followers on 2026-09-10; revert one of them first/);
  const before = backups();
  const r = await tools.mergeArtists({ fromId: A, toId: B, planKey: 'x' });
  assert.equal(r.ok, false);
  assert.equal(backups(), before, 'a known refusal writes no backup');
  // keep-B's-readings settles it: A's correction is set aside (Undo restores it).
  const k = await h.merge(A, B, { keepTarget: true });
  assert.equal(k.ok, true, JSON.stringify(k));
  assert.deepEqual(activeCorrections(), [{ account_id: B, corrected_value: 7100 }]);
});

test('merge-move-r1-4: expression unique index (pitch_status_events) — identical twins fold, different ones refuse plainly', async () => {
  h.fresh({ [A]: { instagram: 'same' }, [B]: { instagram: 'same' } });
  const ev = (id, acct, seen) => h.db.prepare(`INSERT INTO pitch_status_events (id, account_id, platform_key, track_title, playlist_name, curator_name, old_status, new_status, occurred_at, seen)
    VALUES (?, ?, 'spotify', 'Song', 'List', NULL, 'pending', 'accepted', '2026-09-01T00:00:00Z', ?)`).run(id, acct, seen);
  ev('e-a', A, 1);
  ev('e-b', B, 1);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.dropped.pitch_status_events, 1);

  h.db.prepare("UPDATE pitch_status_events SET seen = 0 WHERE id = 'e-a'").run();
  const pv2 = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv2.ok, false);
  assert.equal(pv2.code, 'collision');
  assert.match(pv2.error, /pitch status events row\(s\) are saved under both artists with different details/);
  assert.doesNotMatch(pv2.error, /UNIQUE|constraint/);
});

test('merge-move-r1-5: an ARCHIVED goal does not collide with a live one (partial unique index)', async () => {
  h.fresh({ [A]: { instagram: 'same' }, [B]: { instagram: 'same' } });
  const goal = (acct, status) => h.db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, status, created_at)
    VALUES (?, 'content_cadence', 'Post', 3, 'week', '2026-09-01', 'instagram', ?, ?)`).run(acct, status, NOW);
  goal(A, 'archived');
  goal(B, 'active');
  const r = await h.merge(A, B);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(h.count('goals', B), 2);
  // Two LIVE goals on the same key are named as what they are, not as readings of a day.
  h.fresh({ [A]: { instagram: 'same' }, [B]: { instagram: 'same' } });
  h.db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, status, created_at)
    VALUES (?, 'content_cadence', 'Post', 3, 'week', '2026-09-01', 'instagram', 'active', ?)`).run(A, NOW);
  h.db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, status, created_at)
    VALUES (?, 'content_cadence', 'Post more', 5, 'week', '2026-09-01', 'instagram', 'active', ?)`).run(B, NOW);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.match(pv.error, /goals row\(s\) are saved under both artists with different details/);
  assert.doesNotMatch(pv.error, /readings for the same day/);
  assert.notEqual(pv.canKeepTarget, true);
});

test('merge-move-r1-5: two different releases with the same key are named plainly (not "readings for the same day")', () => {
  h.fresh({ [A]: { instagram: 'same' }, [B]: { instagram: 'same' } });
  const rel = (id, acct, title) => h.db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
    VALUES (?, ?, ?, 'upc:123', ?, ?)`).run(id, acct, title, NOW, NOW);
  rel('r-a', A, 'Song');
  rel('r-b', B, 'Song (Remastered)');
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.match(pv.error, /releases row\(s\) are saved under both artists with the same key but different details/);
  assert.doesNotMatch(pv.error, /readings for the same day|Keep Real Artist/);
});

test('merge-move-r1-6: the same handle in another slot key folds onto the target\'s slot (never captured twice)', async () => {
  h.fresh({ [A]: { instagram: 'samehandle' }, [B]: { instagram: 'other', instagram_2: 'samehandle' } });
  h.snap(A, 'instagram', D1, 100);
  const p = h.post(A, 'instagram', 'p1');
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.deepEqual(pv.platformMoves, [{ from: 'instagram', to: 'instagram_2', handle: '@samehandle', shared: true }]);
  const r = await tools.mergeArtists({ fromId: A, toId: B, planKey: pv.planKey });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(Object.keys(h.artist(B).platforms).sort(), ['instagram', 'instagram_2']);
  assert.equal(h.artist(B).platforms.instagram.username, 'other', 'B\'s own instagram untouched');
  assert.deepEqual(h.rows('SELECT account_id, platform_key FROM daily_snapshots'), [{ account_id: B, platform_key: 'instagram_2' }]);
  assert.deepEqual(h.rows('SELECT account_id, platform_key, canonical_key FROM posts WHERE id = ?', p), [{ account_id: B, platform_key: 'instagram_2', canonical_key: 'instagram_2\u0000p1' }]);
  assert.equal(h.rows("SELECT COUNT(*) AS n FROM account_platforms WHERE username = 'samehandle'")[0].n, 1);

  assert.equal((await tools.undoArtistTool({ undoToken: r.undoToken })).ok, true);
  assert.deepEqual(h.rows('SELECT account_id, platform_key FROM daily_snapshots'), [{ account_id: A, platform_key: 'instagram' }]);
  assert.deepEqual(h.rows('SELECT platform_key, canonical_key FROM posts WHERE id = ?', p), [{ platform_key: 'instagram', canonical_key: 'instagram\u0000p1' }]);
  assert.deepEqual(Object.keys(h.artist(A).platforms), ['instagram']);
  assert.deepEqual(Object.keys(h.artist(B).platforms).sort(), ['instagram', 'instagram_2']);
});

test('merge-move-r1-7: a move takes its posts\' notes and the slot\'s goal along; Undo brings them back', async () => {
  h.fresh({ [A]: { instagram: 'a_ig', tiktok: 'a_tt' }, [B]: { instagram: 'b_ig' } });
  const p = h.post(A, 'instagram', 'p1');
  h.db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at)
                VALUES ('n1', ?, 'post', ?, 'Great post', ?, ?)`).run(A, String(p), NOW, NOW);
  h.db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at)
                VALUES ('n2', ?, 'artist', NULL, 'Artist note', ?, ?)`).run(A, NOW, NOW);
  h.db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, status, created_at)
    VALUES (?, 'content_cadence', 'Post', 3, 'week', '2026-09-01', 'instagram', 'active', ?)`).run(A, NOW);
  h.db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, status, created_at)
    VALUES (?, 'content_cadence', 'Post', 3, 'week', '2026-09-01', 'tiktok', 'active', ?)`).run(A, NOW);
  const r = await h.move(A, B, 'instagram');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.newPlatformKey, 'instagram_2');
  assert.deepEqual(h.rows('SELECT id, account_id FROM journal_notes ORDER BY id'), [{ id: 'n1', account_id: B }, { id: 'n2', account_id: A }]);
  assert.deepEqual(h.rows('SELECT account_id, platform FROM goals ORDER BY id'), [{ account_id: B, platform: 'instagram_2' }, { account_id: A, platform: 'tiktok' }]);
  // The post page's note join (posts.account_id = notes.account_id) still finds the post.
  assert.equal(h.rows("SELECT COUNT(*) AS n FROM journal_notes n JOIN posts p ON p.account_id = n.account_id AND CAST(p.id AS TEXT) = n.scope_ref WHERE n.id = 'n1'")[0].n, 1);

  assert.equal((await tools.undoArtistTool({ undoToken: r.undoToken })).ok, true);
  assert.deepEqual(h.rows('SELECT id, account_id FROM journal_notes ORDER BY id'), [{ id: 'n1', account_id: A }, { id: 'n2', account_id: A }]);
  assert.deepEqual(h.rows('SELECT account_id, platform FROM goals ORDER BY id'), [{ account_id: A, platform: 'instagram' }, { account_id: A, platform: 'tiktok' }]);
});
