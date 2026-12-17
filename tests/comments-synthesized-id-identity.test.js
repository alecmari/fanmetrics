'use strict';

// ST-13 (1.0.2 register) — synthesized comment identity, final shape.
// electron/v2/db/helpers/synthesize-comment-id.js + write-models/comments.js.
//
// The defect this pins, and why the shape it replaces was WORSE than the bug it
// fixed. A comment with no platform-supplied id gets a synthesized
// external_comment_id, and that id is the dedup key the write model upserts on.
//
//   shape 1  "syn:<post>:<index>:<capturedAt>"
//            capturedAt in the identity defeated capture-independent dedup, so
//            every re-scrape appended a DUPLICATE row (81 measured live).
//            Additive, recoverable.
//   shape 2  "syn:<post>:<index>"   ← ST-13's first fix, REVERTED
//            `index` is `globalIdx`: a CAPTURE-GLOBAL counter, never reset per
//            post, naming a SLOT in scrape order. Live proof from the owner's
//            workspace: post 7641339513332820953's tail comments sat at
//            37/38/39 on 2026-08-24 and 43/44/45 on 2026-08-25, and post
//            7649194394078283401's slot :108 held "Helping small creators" in
//            July but a different comment in August. Under the keep-newest
//            upsert the second capture then OVERWRITES the first comment's
//            text/author/payload in place — and reports it as a healthy
//            "skipped". Content CORRUPTION, unrecoverable.
//   shape 3  "syn:<post>:<sha1(author \0 text)>"   ← what these tests pin
//            Identity is a property of the comment, so it is stable across
//            captures and distinct for distinct content.
//
// Constraint hierarchy asserted below, in order:
//   never-overwrite-distinct-content > cross-capture dedup > row economy.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-syn-id-'));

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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertComments, reconcileSynthesizedCommentIds } = require('../electron/v2/write-models/comments');
const {
  synthesizeCommentId,
  deriveContentCommentId,
  parseSynthesizedPostPart,
} = require('../electron/v2/db/helpers/synthesize-comment-id');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `syn-${_counter}.sqlite`));
  upsertAccount({ id: 'acc', name: 'Acct' });
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// An id-less comment, the only kind that reaches the synthesis path.
const c = (user, text, likes = 0) => ({ id: '', user, text, likes, date: '', replies: 0 });

function capture(capturedAt, posts) {
  return upsertComments({
    accountId: 'acc',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    capturedAt,
    comments: posts,
    // Deliberately unresolved so the post-reference component of the key is the
    // raw scraper post id — the harder half of the key to keep stable.
    resolvePostId: () => null,
  });
}

function commentsFor(postRef) {
  return getDb().prepare(
    'SELECT external_comment_id, author_name, text, likes, captured_at FROM comments WHERE external_post_id = ? ORDER BY text'
  ).all(postRef);
}

// ─────────────────────────────────────────────────────────────────────────────
// The id shape itself
// ─────────────────────────────────────────────────────────────────────────────

test('a synthesized id is derived from content, not position', () => {
  const a = synthesizeCommentId({ rawId: '', externalPostId: 'p1', index: 0, capturedAt: 'T1', author: 'ann', text: 'hi' });
  const b = synthesizeCommentId({ rawId: '', externalPostId: 'p1', index: 999, capturedAt: 'T2', author: 'ann', text: 'hi' });
  assert.equal(a, b, 'same content under the same post must map to the same id regardless of index or capture time');
  assert.equal(a, deriveContentCommentId('p1', 'ann', 'hi'));

  const other = synthesizeCommentId({ rawId: '', externalPostId: 'p1', index: 0, capturedAt: 'T1', author: 'ann', text: 'bye' });
  assert.notEqual(a, other, 'different text must mint a different id');
  const otherAuthor = synthesizeCommentId({ rawId: '', externalPostId: 'p1', index: 0, capturedAt: 'T1', author: 'bob', text: 'hi' });
  assert.notEqual(a, otherAuthor, 'different author must mint a different id');
  const otherPost = synthesizeCommentId({ rawId: '', externalPostId: 'p2', index: 0, capturedAt: 'T1', author: 'ann', text: 'hi' });
  assert.notEqual(a, otherPost, 'the id stays post-scoped');
});

test('the author/text NUL separator prevents a boundary collision', () => {
  assert.notEqual(deriveContentCommentId('p', 'ab', 'c'), deriveContentCommentId('p', 'a', 'bc'));
});

test('a raw platform id always wins — synthesis is only for id-less comments', () => {
  assert.equal(synthesizeCommentId({ rawId: 'real-1', externalPostId: 'p', index: 3, author: 'a', text: 't' }), 'real-1');
});

test('a comment with NO author and NO text falls back to the positional+capturedAt shape (duplicates over corruption)', () => {
  // Nothing to hash means nothing that could PROVE two such rows are the same
  // comment. Merging them is the one thing the hierarchy forbids, so the
  // fallback deliberately keeps every capture distinct instead.
  const a = synthesizeCommentId({ rawId: '', externalPostId: 'p', index: 4, capturedAt: 'T1', author: '', text: '' });
  const b = synthesizeCommentId({ rawId: '', externalPostId: 'p', index: 4, capturedAt: 'T2', author: '', text: '' });
  assert.equal(a, 'syn:p:4:T1');
  assert.notEqual(a, b, 'content-free comments must never merge across captures');

  // TikTok — the only platform actually on this path on the live workspace —
  // supplies text but no author. That is still content, so it hashes.
  const t = synthesizeCommentId({ rawId: '', externalPostId: 'p', index: 4, capturedAt: 'T1', author: '', text: 'real text' });
  assert.equal(t, deriveContentCommentId('p', '', 'real text'));
});

// ─────────────────────────────────────────────────────────────────────────────
// The regression the audit named: a multi-post capture across two scrapes with
// shifting comment counts.
// ─────────────────────────────────────────────────────────────────────────────

test('ST-13: two scrapes of MULTIPLE posts with shifting counts never merge or overwrite distinct comments', () => {
  freshDb();

  // Scrape 1: three posts. globalIdx runs 0..5 straight through them, so post
  // B's first comment is already at a non-zero slot.
  capture('2026-08-01T00:00:00.000Z', [
    { id: 'postA', comments: [c('ann', 'A-first'), c('bob', 'A-second')] },
    { id: 'postB', comments: [c('cat', 'B-first')] },
    { id: 'postC', comments: [c('dan', 'C-first'), c('eve', 'C-second'), c('fay', 'C-third')] },
  ]);

  const a1 = commentsFor('postA').map((r) => r.text);
  const b1 = commentsFor('postB').map((r) => r.text);
  const c1 = commentsFor('postC').map((r) => r.text);
  assert.deepEqual(a1, ['A-first', 'A-second']);
  assert.deepEqual(b1, ['B-first']);
  assert.deepEqual(c1, ['C-first', 'C-second', 'C-third']);

  // Scrape 2, one week later. Every source of positional drift at once:
  //   - post A GAINED two comments (so every later post's slots shift by 2)
  //   - post B's list is REORDERED and gained one
  //   - post C LOST its middle comment (slots shift again, downward)
  //   - the posts themselves arrive in a different order
  // Under the positional id this is precisely the drift that relabelled one
  // comment's slot onto another comment and overwrote its text in place.
  const r2 = capture('2026-08-08T00:00:00.000Z', [
    { id: 'postC', comments: [c('fay', 'C-third'), c('dan', 'C-first')] },
    { id: 'postA', comments: [c('gus', 'A-new-1'), c('ann', 'A-first'), c('hal', 'A-new-2'), c('bob', 'A-second')] },
    { id: 'postB', comments: [c('ivy', 'B-new'), c('cat', 'B-first')] },
  ]);

  // Only the genuinely new comments are new rows; every returning comment
  // upserts onto its own row.
  assert.equal(r2.inserted, 3, 'exactly the 3 genuinely-new comments insert (A-new-1, A-new-2, B-new)');
  assert.equal(r2.skipped, 5, 'the 5 returning comments must land on their existing rows');

  // Nothing merged, nothing overwritten, nothing lost.
  assert.deepEqual(commentsFor('postA').map((r) => r.text), ['A-first', 'A-new-1', 'A-new-2', 'A-second']);
  assert.deepEqual(commentsFor('postB').map((r) => r.text), ['B-first', 'B-new']);
  // C-second was not in this scrape. Absence is not deletion — its row stays,
  // untouched, which is exactly why the slot shift it caused was so dangerous
  // under the positional id.
  assert.deepEqual(commentsFor('postC').map((r) => r.text), ['C-first', 'C-second', 'C-third']);

  // Every author is still attached to its OWN text — the corruption signature
  // was an author/text pair drifting apart.
  // node:sqlite rows have a null prototype; spread so the strict deepEqual
  // compares values rather than prototypes.
  const pairs = getDb().prepare('SELECT author_name, text FROM comments ORDER BY text').all().map((r) => ({ ...r }));
  assert.deepEqual(pairs, [
    { author_name: 'ann', text: 'A-first' },
    { author_name: 'gus', text: 'A-new-1' },
    { author_name: 'hal', text: 'A-new-2' },
    { author_name: 'bob', text: 'A-second' },
    { author_name: 'cat', text: 'B-first' },
    { author_name: 'ivy', text: 'B-new' },
    { author_name: 'dan', text: 'C-first' },
    { author_name: 'eve', text: 'C-second' },
    { author_name: 'fay', text: 'C-third' },
  ]);
});

test('ST-13: a comment that lands on a slot a DIFFERENT comment used to occupy cannot overwrite it', () => {
  freshDb();
  // The exact live shape: post 7649194394078283401 slot :108.
  capture('2026-07-15T02:17:22.027Z', [
    { id: '7649194394078283401', comments: [c('', 'filler-1'), c('', 'Helping small creators')] },
  ]);
  const before = commentsFor('7649194394078283401')
    .find((r) => r.text === 'Helping small creators');
  assert.ok(before, 'the July comment must exist');

  // A later capture in which a DIFFERENT comment occupies the same ordinal.
  capture('2026-08-24T21:09:44.641Z', [
    { id: '7649194394078283401', comments: [c('', 'filler-1'), c('', 'what about life is a highway')] },
  ]);

  const rows = commentsFor('7649194394078283401');
  assert.equal(rows.length, 3, 'the displaced comment keeps its row; the new one gets its own');
  const survivor = rows.find((r) => r.external_comment_id === before.external_comment_id);
  assert.equal(survivor.text, 'Helping small creators', 'the older comment must NOT be overwritten');
  assert.ok(rows.some((r) => r.text === 'what about life is a highway'), 'the new comment must get its own row');
});

test('cross-capture dedup still holds: the same comment re-scraped does not duplicate, and keep-newest still refreshes likes', () => {
  freshDb();
  capture('2026-08-01T00:00:00.000Z', [{ id: 'p', comments: [c('ann', 'stable', 3)] }]);
  const r = capture('2026-08-02T00:00:00.000Z', [{ id: 'p', comments: [c('ann', 'stable', 9)] }]);
  assert.equal(r.inserted, 0);
  assert.equal(r.skipped, 1);
  const rows = commentsFor('p');
  assert.equal(rows.length, 1, 'no duplicate row — the original ST-13 defect stays fixed');
  assert.equal(rows[0].likes, 9, 'keep-newest still refreshes the like count');
});

test('row economy is the tradeoff that gives: byte-identical comments under one post collapse (ST-12 precedent)', () => {
  freshDb();
  const r = capture('2026-08-01T00:00:00.000Z', [
    { id: 'p', comments: [c('ann', 'same'), c('ann', 'same')] },
  ]);
  assert.equal(commentsFor('p').length, 1);
  assert.equal(r.inserted + r.skipped, 2, 'both were processed; one collapsed onto the other');
});

test('an EDITED comment mints a new identity rather than mutating history under the old one', () => {
  freshDb();
  capture('2026-08-01T00:00:00.000Z', [{ id: 'p', comments: [c('ann', 'original')] }]);
  capture('2026-08-02T00:00:00.000Z', [{ id: 'p', comments: [c('ann', 'edited')] }]);
  assert.deepEqual(commentsFor('p').map((r) => r.text), ['edited', 'original']);
});

// ─────────────────────────────────────────────────────────────────────────────
// The reconciliation path for rows already written under a legacy id
// ─────────────────────────────────────────────────────────────────────────────

test('legacy shape recognition parses the raw post id back out of both old id forms', () => {
  assert.equal(parseSynthesizedPostPart('syn:7649194394078283401:108:2026-07-15T02:17:22.027Z'), '7649194394078283401');
  assert.equal(parseSynthesizedPostPart('syn:7649194394078283401:108'), '7649194394078283401');
  assert.equal(parseSynthesizedPostPart('syn:has:colons:in:it:12'), 'has:colons:in:it');
  assert.equal(parseSynthesizedPostPart('real-platform-id'), null);
  assert.equal(parseSynthesizedPostPart(deriveContentCommentId('p', 'ann', 'hi')), null);
});

function plantLegacyRow(db, { id, author, text, capturedAt, likes = null, postRef = 'p1' }) {
  db.prepare(
    'INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, '
    + 'external_post_id, author_name, text, posted_at, captured_at, likes, replies, payload_json) '
    + "VALUES ('acc','tiktok','tiktok',NULL,?,?,?,?,NULL,?,?,NULL,'{}')"
  ).run(id, postRef, author, text, capturedAt, likes);
}

test('reconcile: a legacy-keyed row is re-keyed in place, and nothing but the id changes', () => {
  const db = freshDb();
  plantLegacyRow(db, { id: 'syn:rawpost:7:2026-07-01T00:00:00.000Z', author: 'ann', text: 'hello', capturedAt: '2026-07-01T00:00:00.000Z', likes: 4 });

  const stats = reconcileSynthesizedCommentIds();
  assert.equal(stats.rekeyed, 1);
  assert.equal(stats.merged, 0);

  const row = db.prepare('SELECT * FROM comments').get();
  assert.equal(row.external_comment_id, deriveContentCommentId('rawpost', 'ann', 'hello'));
  assert.equal(row.text, 'hello');
  assert.equal(row.author_name, 'ann');
  assert.equal(row.likes, 4);
  assert.equal(row.captured_at, '2026-07-01T00:00:00.000Z');
});

test('reconcile: exact duplicates minted by the old capturedAt-in-the-id shape collapse KEEP-NEWEST', () => {
  const db = freshDb();
  plantLegacyRow(db, { id: 'syn:rawpost:37:2026-08-24T00:00:00.000Z', author: 'ann', text: 'dup', capturedAt: '2026-08-24T00:00:00.000Z', likes: null });
  plantLegacyRow(db, { id: 'syn:rawpost:43:2026-08-25T00:00:00.000Z', author: 'ann', text: 'dup', capturedAt: '2026-08-25T00:00:00.000Z', likes: null });

  const stats = reconcileSynthesizedCommentIds();
  assert.equal(stats.merged, 1);
  assert.equal(stats.rekeyed, 1);

  const rows = db.prepare('SELECT * FROM comments').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].captured_at, '2026-08-25T00:00:00.000Z', 'the NEWER capture survives');
  assert.equal(rows[0].external_comment_id, deriveContentCommentId('rawpost', 'ann', 'dup'));
});

test('reconcile: a duplicate collapse COALESCEs the loser\'s likes/replies into the survivor', () => {
  const db = freshDb();
  plantLegacyRow(db, { id: 'syn:rawpost:1:2026-08-24T00:00:00.000Z', author: 'ann', text: 'dup', capturedAt: '2026-08-24T00:00:00.000Z', likes: 12 });
  plantLegacyRow(db, { id: 'syn:rawpost:2:2026-08-25T00:00:00.000Z', author: 'ann', text: 'dup', capturedAt: '2026-08-25T00:00:00.000Z', likes: null });

  reconcileSynthesizedCommentIds();
  const rows = db.prepare('SELECT * FROM comments').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].likes, 12, 'a count the survivor lacks is carried across rather than discarded');
});

test('reconcile: DISTINCT comments never merge — a legacy row keeps its own identity', () => {
  const db = freshDb();
  plantLegacyRow(db, { id: 'syn:rawpost:108:2026-07-15T00:00:00.000Z', author: '', text: 'Helping small creators', capturedAt: '2026-07-15T00:00:00.000Z' });
  plantLegacyRow(db, { id: 'syn:rawpost:108:2026-08-24T00:00:00.000Z', author: '', text: 'what about life is a highway', capturedAt: '2026-08-24T00:00:00.000Z' });

  const stats = reconcileSynthesizedCommentIds();
  assert.equal(stats.rekeyed, 2);
  assert.equal(stats.merged, 0);
  assert.equal(stats.refused, 0);
  const texts = db.prepare('SELECT text FROM comments ORDER BY text').all().map((r) => r.text);
  assert.deepEqual(texts, ['Helping small creators', 'what about life is a highway']);
});

test('reconcile: content-free rows keep their positional identity (never merged on an empty hash)', () => {
  const db = freshDb();
  plantLegacyRow(db, { id: 'syn:rawpost:0:2026-08-01T00:00:00.000Z', author: null, text: null, capturedAt: '2026-08-01T00:00:00.000Z' });
  plantLegacyRow(db, { id: 'syn:rawpost:1:2026-08-01T00:00:00.000Z', author: null, text: null, capturedAt: '2026-08-01T00:00:00.000Z' });

  const stats = reconcileSynthesizedCommentIds();
  assert.equal(stats.contentFree, 2);
  assert.equal(stats.rekeyed, 0);
  assert.equal(stats.merged, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM comments').get().c, 2);
});

test('reconcile: idempotent — a second and third pass change nothing', () => {
  const db = freshDb();
  plantLegacyRow(db, { id: 'syn:rawpost:7:2026-07-01T00:00:00.000Z', author: 'ann', text: 'hello', capturedAt: '2026-07-01T00:00:00.000Z' });
  plantLegacyRow(db, { id: 'syn:rawpost:8:2026-07-01T00:00:00.000Z', author: 'bob', text: 'hello', capturedAt: '2026-07-01T00:00:00.000Z' });

  reconcileSynthesizedCommentIds();
  const afterFirst = db.prepare('SELECT external_comment_id, text FROM comments ORDER BY id').all();
  for (let i = 0; i < 2; i++) {
    const s = reconcileSynthesizedCommentIds();
    assert.equal(s.rekeyed, 0);
    assert.equal(s.merged, 0);
  }
  assert.deepEqual(db.prepare('SELECT external_comment_id, text FROM comments ORDER BY id').all(), afterFirst);
});

test('reconcile: a re-keyed row is the row a later capture upserts onto — no duplicate after reconciliation', () => {
  const db = freshDb();
  // postRef matches what the capture below produces (unresolved post → the raw
  // wrapper id). Reconciliation re-keys external_comment_id ONLY; the post
  // reference component of the key is deliberately left exactly as stored.
  plantLegacyRow(db, {
    id: 'syn:rawpost:7:2026-07-01T00:00:00.000Z', postRef: 'rawpost',
    author: 'ann', text: 'hello', capturedAt: '2026-07-01T00:00:00.000Z',
  });
  reconcileSynthesizedCommentIds();

  const r = capture('2026-09-01T00:00:00.000Z', [{ id: 'rawpost', comments: [c('ann', 'hello', 5)] }]);
  assert.equal(r.inserted, 0, 'the reconciled row must absorb the re-capture, not spawn a duplicate');
  const rows = db.prepare('SELECT * FROM comments').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].likes, 5);
});

test('reconcile: leaves rows carrying a REAL platform comment id completely alone', () => {
  const db = freshDb();
  db.prepare(
    'INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, '
    + 'external_post_id, author_name, text, posted_at, captured_at, likes, replies, payload_json) '
    + "VALUES ('acc','instagram','instagram',NULL,'real-id-1','p1','ann','hi',NULL,'2026-08-01T00:00:00.000Z',NULL,NULL,'{}')"
  ).run();
  const stats = reconcileSynthesizedCommentIds();
  assert.equal(stats.examined, 0);
  assert.equal(db.prepare("SELECT external_comment_id FROM comments").get().external_comment_id, 'real-id-1');
});
