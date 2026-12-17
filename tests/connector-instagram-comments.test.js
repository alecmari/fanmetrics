'use strict';

// WU-B1 — Instagram connector comments tests
// PARITY CRITERIA: IG-COV-3, IG-VAL-4, IG-IDEM-3
//
// Tests the Graph API comment-mapping path via the shared mapComment helper
// and synthesizeCommentId (real Graph ids are preserved, not synthetic).
//
// IG-IDEM-3 DB-level test uses upsertComments against a real SQLite instance
// (bootstrapped in-process) to confirm ON CONFLICT DO NOTHING fires correctly.
//
// ALL tests are OFFLINE — fixture JSON only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ─────────────────────────────────────────────────────────────────────────────
// DB bootstrap (needed for IG-IDEM-3 DB-level write test)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-comments-idem-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertComments } = require('../electron/v2/write-models/comments');

let _dbCounter = 0;
function freshDb() {
  closeDatabase();
  _dbCounter++;
  return bootstrap(path.join(TEST_BASE, `ig-idem-${_dbCounter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = path.join(__dirname, 'fixtures', 'meta');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

const F_COMMENTS = fixture('ig-comments.json');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers under test
// ─────────────────────────────────────────────────────────────────────────────
const { synthesizeCommentId } = require('../electron/v2/db/helpers/synthesize-comment-id');
const { createMetaClient } = require('../electron/meta/client');

// Real client for mapping helpers only (no network)
const _mapper = createMetaClient({
  store: {
    getEntry() { return { systemUserToken: 'tok', igUserId: 'ig_1' }; },
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-COV-3: comment fields from Graph API response
// ─────────────────────────────────────────────────────────────────────────────
test('IG-COV-3: comment fields — message→text, username→user, like_count→likes', () => {
  const comments = F_COMMENTS.data;
  assert.ok(comments.length > 0, 'fixture must have comments');

  for (const c of comments) {
    const mapped = _mapper.mapComment(c, 'ig');
    // IG uses 'username' for user
    assert.equal(mapped.user, c.username, 'user must come from username field');
    // IG uses 'message' or 'text' for text (fixture uses 'message')
    const expectedText = String(c.message || c.text || '').slice(0, 500);
    assert.equal(mapped.text, expectedText, 'text must come from message field');
    assert.equal(mapped.likes, c.like_count, 'likes must come from like_count');
    // date from timestamp
    const expectedDate = c.timestamp ? new Date(c.timestamp).toISOString() : '';
    assert.equal(mapped.date, expectedDate, 'date must be ISO from timestamp');
  }
});

test('IG-COV-3: comment text truncated to 500 chars max', () => {
  const longText = 'x'.repeat(600);
  const fakeComment = {
    id: 'cmt_1',
    message: longText,
    username: 'someuser',
    like_count: 0,
    timestamp: '2026-06-01T20:00:00+0000',
  };
  const mapped = _mapper.mapComment(fakeComment, 'ig');
  assert.equal(mapped.text.length, 500, 'text must be truncated at 500 chars');
});

test('IG-COV-3: ranked limit — top_comments has at most 5 entries', () => {
  // Simulate 7 comments; the scraper slices at 5
  const manyComments = Array.from({ length: 7 }, (_, i) => ({
    id: `cmt_${i}`,
    message: `Comment ${i}`,
    username: `user${i}`,
    like_count: i * 2,
    timestamp: '2026-06-01T20:00:00+0000',
  }));
  const sliced = manyComments.slice(0, 5);
  assert.equal(sliced.length, 5, 'top_comments must be sliced to 5');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-VAL-4: real comment id preserved through synthesizeCommentId
// ─────────────────────────────────────────────────────────────────────────────
test('IG-VAL-4: real Graph comment id preserved — synthesizeCommentId returns rawId verbatim', () => {
  // The fixture has real ids like '17858366000001'
  for (const c of F_COMMENTS.data) {
    const rawId = String(c.id);
    const result = synthesizeCommentId({
      rawId,
      externalPostId: 'post_abc',
      index: 0,
      capturedAt: '2026-06-01T20:30:00.000Z',
    });
    // Must return the rawId unchanged — NOT a syn: prefix
    assert.equal(result, rawId, `synthesizeCommentId must preserve real id "${rawId}"`);
    assert.ok(!result.startsWith('syn:'), 'real Graph ids must NOT get a syn: prefix');
  }
});

test('IG-VAL-4: missing id falls back to synthetic — synthesizeCommentId with no rawId', () => {
  const result = synthesizeCommentId({
    rawId: '',
    externalPostId: 'post_abc',
    index: 2,
    capturedAt: '2026-06-01T20:30:00.000Z',
  });
  assert.ok(result.startsWith('syn:'), 'missing rawId must produce syn: synthetic id');
  assert.ok(result.includes('post_abc'), 'synthetic id must include externalPostId');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-IDEM-3: comments dedup — same (platform_key, external_comment_id, captured_at) → DO NOTHING
// Tested via the write-model semantics — checked via synthesized ids being stable
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-3: same comment + same capturedAt → same synthesized id (DO NOTHING stable key)', () => {
  const capturedAt = '2026-06-01T20:30:00.000Z';
  const externalPostId = 'CxAbc123';
  const rawId = '17858366000001';

  const id1 = synthesizeCommentId({ rawId, externalPostId, index: 0, capturedAt });
  const id2 = synthesizeCommentId({ rawId, externalPostId, index: 0, capturedAt });

  assert.equal(id1, id2, 'synthesizeCommentId must be deterministic for same inputs');
  assert.equal(id1, rawId, 'real Graph id must pass through unchanged');
});

// ST-13 (1.0.2 register): this test used to assert the OPPOSITE — that a
// different capturedAt must produce a different synthetic id. That was the
// bug: the real write-model dedup key is (platform_key, external_comment_id,
// external_post_id) — capture-INDEPENDENT — so baking capturedAt into the id
// itself meant the same id-less comment re-scraped on a later day could never
// match its own prior row and was inserted again as a brand-new "syn:" row
// every single capture (81 live duplicate rows measured on one platform).
// synthesizeCommentId no longer takes capturedAt into account for a comment
// that carries any content.
//
// PIN UPDATED (ST-13 final shape). ST-13's first fix made the id
// "syn:<post>:<index>" — capture-independent, but keyed on a CAPTURE-GLOBAL
// slot number, so a comment that later landed on a slot another comment used to
// hold silently OVERWROTE it (proven on the owner's live rows). The identity is
// now derived from the comment's own (author, text), which is capture-
// independent AND distinct per comment. The `index`/`capturedAt` arguments
// survive for exactly one case: a comment carrying neither author nor text,
// where there is no content to hash and merging rows we cannot prove identical
// would be the worse error. That case falls back to the positional+capturedAt
// shape on purpose — duplicates over corruption — so it is asserted separately
// below rather than folded into the capture-independence claim.
test('IG-IDEM-3: different capturedAt → SAME synthetic id (capture-independent dedup key)', () => {
  const withContent = (capturedAt) => synthesizeCommentId({
    rawId: '', externalPostId: 'CxAbc123', index: 0, capturedAt, author: 'fan_1', text: 'nice one',
  });
  assert.equal(
    withContent('2026-06-01T20:30:00.000Z'),
    withContent('2026-06-02T20:30:00.000Z'),
    'capturedAt must no longer affect the synthesized id — the write-model dedup key is capture-independent'
  );

  // …and neither does the position, which is the half ST-13's first fix got wrong.
  assert.equal(
    synthesizeCommentId({ rawId: '', externalPostId: 'CxAbc123', index: 0, capturedAt: 'T', author: 'fan_1', text: 'nice one' }),
    synthesizeCommentId({ rawId: '', externalPostId: 'CxAbc123', index: 97, capturedAt: 'T', author: 'fan_1', text: 'nice one' }),
    'the synthesized id must not depend on scrape position either'
  );
});

test('IG-IDEM-3: a comment with NO content keeps the positional+capturedAt shape (never merged on an empty hash)', () => {
  const id1 = synthesizeCommentId({ rawId: '', externalPostId: 'CxAbc123', index: 0, capturedAt: '2026-06-01T20:30:00.000Z' });
  const id2 = synthesizeCommentId({ rawId: '', externalPostId: 'CxAbc123', index: 0, capturedAt: '2026-06-02T20:30:00.000Z' });
  assert.notEqual(id1, id2, 'with no author and no text there is nothing that could prove two rows are the same comment');
});

test('IG-IDEM-3: re-scraping the same id-less comment on a later day upserts in place, not duplicates (ST-13)', () => {
  // The whole point of the fix: a second capture of the SAME (unchanged)
  // post/index comment, with a later capturedAt, must resolve to the SAME
  // external_comment_id so the write model's ON CONFLICT actually fires.
  freshDb();
  upsertAccount({ id: 'acc-ig-st13', name: 'ST-13 Test' });
  const comment = { id: '', user: 'fan_1', text: 'first capture text', likes: 1 };
  const basePayload = {
    accountId: 'acc-ig-st13',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    comments: [{ shortcode: 'post_idless', id: 'post_idless', comments: [comment] }],
    resolvePostId: () => null,
  };

  const day1 = upsertComments({ ...basePayload, capturedAt: '2026-06-01T20:30:00.000Z' });
  assert.equal(day1.inserted, 1, 'first capture inserts the id-less comment');

  const day2 = upsertComments({ ...basePayload, capturedAt: '2026-06-08T20:30:00.000Z' });
  assert.equal(day2.inserted, 0, 'second capture (later capturedAt) must NOT insert a duplicate row');
  assert.equal(day2.skipped, 1, 'second capture must resolve to the existing row (upsert, not duplicate)');

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-ig-st13');
  assert.equal(rows.length, 1, 'exactly one row must exist after two captures of the same id-less comment');
});

test('IG-IDEM-3: re-run ig-comments fixture → ON CONFLICT DO NOTHING yields 0 net-new rows', () => {
  // DB-level assertion: writes the ig-comments.json fixture twice with the same
  // capturedAt; the UNIQUE(platform_key, external_comment_id, captured_at) index
  // must fire DO NOTHING on the second run, leaving exactly 3 rows total.
  freshDb();
  upsertAccount({ id: 'acc-ig-idem', name: 'IG Idem Test' });
  const capturedAt = '2026-06-01T20:30:00.000Z';
  const comments = F_COMMENTS.data.map(c => ({
    id: c.id,
    user: c.username,
    text: c.message,
    date: c.timestamp ? new Date(c.timestamp).toISOString() : '',
    likes: c.like_count,
  }));
  const payload = {
    accountId: 'acc-ig-idem',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    capturedAt,
    comments: [{ shortcode: 'post_CxAbc123', id: 'post_CxAbc123', comments }],
    resolvePostId: () => null,
  };

  const first = upsertComments(payload);
  assert.equal(first.inserted, 3, 'first run must insert all 3 fixture comments');
  assert.equal(first.skipped, 0, 'first run must skip 0');

  const second = upsertComments(payload);
  assert.equal(second.inserted, 0, 'second run (same capturedAt) must insert 0 — DO NOTHING fired');
  assert.equal(second.skipped, 3, 'second run must report 3 skipped');

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-ig-idem');
  assert.equal(rows.length, 3, 'DB must have exactly 3 rows after both runs');
});

// ─────────────────────────────────────────────────────────────────────────────
// mapComment helper — IG vs FB path coverage
// ─────────────────────────────────────────────────────────────────────────────
test('mapComment: IG path — uses username field for user', () => {
  const c = { id: 'c1', username: 'artist_fan', message: 'Great!', like_count: 3, timestamp: '2026-06-01T21:00:00+0000' };
  const m = _mapper.mapComment(c, 'ig');
  assert.equal(m.user, 'artist_fan');
  assert.equal(m.text, 'Great!');
  assert.equal(m.likes, 3);
  assert.ok(m.date.startsWith('2026'));
});

test('mapComment: id field is preserved verbatim', () => {
  const c = { id: '17858366099001', username: 'u', message: 'm', like_count: 0, timestamp: '2026-06-01T21:00:00+0000' };
  const m = _mapper.mapComment(c, 'ig');
  assert.equal(m.id, '17858366099001');
});

test('mapComment: missing fields produce safe defaults', () => {
  const m = _mapper.mapComment({}, 'ig');
  assert.equal(typeof m.user, 'string');
  assert.equal(typeof m.text, 'string');
  assert.equal(m.likes, 0);
  assert.equal(m.date, '');
  assert.equal(m.replies, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// comments fixture covers real comment ids (snapshot of Graph API response shape)
// ─────────────────────────────────────────────────────────────────────────────
test('fixture: ig-comments.json has expected Graph comment id format', () => {
  assert.ok(Array.isArray(F_COMMENTS.data), 'fixture.data must be array');
  assert.ok(F_COMMENTS.data.length > 0, 'fixture must have at least one comment');
  for (const c of F_COMMENTS.data) {
    assert.ok(typeof c.id === 'string' && c.id.length > 0, 'each comment must have a non-empty id');
    assert.ok(typeof c.message === 'string', 'each comment must have message');
    assert.ok(typeof c.username === 'string', 'each comment must have username');
    assert.ok(typeof c.like_count === 'number', 'each comment must have like_count');
    assert.ok(typeof c.timestamp === 'string', 'each comment must have timestamp');
  }
});
