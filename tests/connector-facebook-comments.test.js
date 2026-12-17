'use strict';

// WU-B2 — Facebook connector comments tests
// PARITY CRITERIA: FB-VAL-3, FB-VAL-4
//
// Tests the Graph API comment-mapping path via the shared mapComment helper
// and synthesizeCommentId (real Graph ids <postId>_<commentId> are preserved).
//
// ALL tests are OFFLINE — fixture JSON only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = path.join(__dirname, 'fixtures', 'meta');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

const F_COMMENTS = fixture('fb-comments.json');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers under test
// ─────────────────────────────────────────────────────────────────────────────
const { synthesizeCommentId } = require('../electron/v2/db/helpers/synthesize-comment-id');
const { createMetaClient } = require('../electron/meta/client');

// Real client for mapping helpers only (no network)
const _mapper = createMetaClient({
  store: {
    getEntry() { return { systemUserToken: 'tok', pageId: 'pg_1' }; },
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-VAL-3: real comment id preserved through synthesizeCommentId
// ─────────────────────────────────────────────────────────────────────────────
test('FB-VAL-3: real Graph comment id (<postId>_<commentId>) preserved — no synthetic prefix', () => {
  // fb-comments.json has ids like "111222333444555_999888777666555_comment1"
  for (const c of F_COMMENTS.data) {
    const rawId = String(c.id);
    const result = synthesizeCommentId({
      rawId,
      externalPostId: '111222333444555_999888777666555',
      index: 0,
      capturedAt: '2026-06-01T20:30:00.000Z',
    });
    // Must return the rawId unchanged — NOT a syn: prefix
    assert.equal(result, rawId,
      `synthesizeCommentId must preserve real Graph comment id "${rawId}"`);
    assert.ok(!result.startsWith('syn:'),
      `real Graph ids must NOT get a syn: prefix; got: ${result}`);
  }
});

test('FB-VAL-3: FB comment id format contains postId segments (Graph <pageId>_<postId>_<commentId> pattern)', () => {
  for (const c of F_COMMENTS.data) {
    const rawId = String(c.id);
    // Graph FB comment ids contain underscore-separated numeric segments
    assert.ok(rawId.length > 0, 'comment id must be non-empty');
    assert.ok(rawId.includes('_'), 'FB Graph comment ids have underscore separators');
  }
});

test('FB-VAL-3: missing comment id falls back to synthetic', () => {
  const result = synthesizeCommentId({
    rawId: '',
    externalPostId: '111222333444555_999888777666555',
    index: 2,
    capturedAt: '2026-06-01T20:30:00.000Z',
  });
  assert.ok(result.startsWith('syn:'), 'missing rawId must produce syn: synthetic id');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-VAL-4: comment date — created_time → ISO (not relative "3 days ago")
// ─────────────────────────────────────────────────────────────────────────────
test('FB-VAL-4: comment date is ISO from created_time (not relative string)', () => {
  for (const c of F_COMMENTS.data) {
    const mapped = _mapper.mapComment(c, 'fb');
    // The mapped date must be a valid ISO string
    assert.ok(mapped.date, `comment date must be present; comment id: ${c.id}`);
    assert.ok(!isNaN(new Date(mapped.date).getTime()),
      `comment date must be valid ISO; got: ${mapped.date}`);
    // Must include the year in a recognizable ISO form (not "3 days ago")
    assert.ok(mapped.date.includes('2026'),
      `comment date must be ISO with year, not relative; got: ${mapped.date}`);
    assert.ok(!mapped.date.includes('ago'),
      `comment date must NOT be relative; got: ${mapped.date}`);
  }
});

test('FB-VAL-4: created_time from fixture maps to exact ISO', () => {
  const c = F_COMMENTS.data[0]; // "2026-06-01T19:00:00+0000"
  const mapped = _mapper.mapComment(c, 'fb');
  const parsed = new Date(mapped.date);
  assert.equal(parsed.getUTCFullYear(), 2026, 'year must be 2026');
  assert.equal(parsed.getUTCMonth(), 5, 'month must be June (index 5)');
  assert.equal(parsed.getUTCDate(), 1, 'day must be 1');
  assert.equal(parsed.getUTCHours(), 19, 'hour must be 19');
});

// ─────────────────────────────────────────────────────────────────────────────
// mapComment: FB path correctness — from.name→user, message→text
// ─────────────────────────────────────────────────────────────────────────────
test('mapComment: FB path — uses from.name for user, message for text', () => {
  const c = F_COMMENTS.data[0];
  const mapped = _mapper.mapComment(c, 'fb');
  // FB uses from.name (not username)
  assert.equal(mapped.user, c.from.name,
    'FB comment user must come from from.name');
  // FB uses 'message' for text
  assert.equal(mapped.text, String(c.message).slice(0, 500),
    'FB comment text must come from message field');
  assert.equal(mapped.likes, c.like_count, 'likes must come from like_count');
});

test('mapComment: FB path — from.username fallback when from.name absent', () => {
  const cWithUsername = {
    id: 'test_comment_1',
    message: 'Test message',
    from: { username: 'user_handle', id: '99999' },
    like_count: 1,
    created_time: '2026-06-01T20:00:00+0000',
    comment_count: 0,
  };
  const mapped = _mapper.mapComment(cWithUsername, 'fb');
  assert.equal(mapped.user, 'user_handle', 'FB comment user falls back to from.username');
});

test('mapComment: text truncated to 500 chars max', () => {
  const longMessage = 'x'.repeat(600);
  const cLong = {
    id: 'long_c_1',
    message: longMessage,
    from: { name: 'Someone', id: '12345' },
    like_count: 0,
    created_time: '2026-06-01T20:00:00+0000',
    comment_count: 0,
  };
  const mapped = _mapper.mapComment(cLong, 'fb');
  assert.equal(mapped.text.length, 500, 'text must be truncated at 500 chars');
});

test('mapComment: replies from comment_count', () => {
  const c = F_COMMENTS.data[0]; // comment_count: 2
  const mapped = _mapper.mapComment(c, 'fb');
  assert.equal(mapped.replies, 2, 'replies must come from comment_count');
});

test('mapComment: missing fields produce safe defaults', () => {
  const mapped = _mapper.mapComment({}, 'fb');
  assert.equal(typeof mapped.user, 'string');
  assert.equal(typeof mapped.text, 'string');
  assert.equal(mapped.likes, 0);
  assert.equal(mapped.date, '');
  assert.equal(mapped.replies, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixture shape validation: fb-comments.json covers the Graph API response shape
// ─────────────────────────────────────────────────────────────────────────────
test('fixture: fb-comments.json has expected Graph comment fields', () => {
  assert.ok(Array.isArray(F_COMMENTS.data), 'fixture.data must be array');
  assert.ok(F_COMMENTS.data.length > 0, 'fixture must have at least one comment');
  for (const c of F_COMMENTS.data) {
    assert.ok(typeof c.id === 'string' && c.id.length > 0, 'each comment must have a non-empty id');
    assert.ok(typeof c.message === 'string', 'each comment must have message (FB uses message, not text)');
    assert.ok(c.from && typeof c.from.name === 'string', 'each comment must have from.name');
    assert.ok(typeof c.like_count === 'number', 'each comment must have like_count');
    assert.ok(typeof c.created_time === 'string', 'each comment must have created_time (ISO)');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// synthesizeCommentId: idempotency (FB-IDEM-2 comment dedup)
// ─────────────────────────────────────────────────────────────────────────────
test('synthesizeCommentId: same real id + same capturedAt → same result (DO NOTHING stable key)', () => {
  const capturedAt = '2026-06-01T20:30:00.000Z';
  const rawId = '111222333444555_999888777666555_comment1';

  const id1 = synthesizeCommentId({ rawId, externalPostId: 'post1', index: 0, capturedAt });
  const id2 = synthesizeCommentId({ rawId, externalPostId: 'post1', index: 0, capturedAt });

  assert.equal(id1, id2, 'synthesizeCommentId must be deterministic for same inputs');
  assert.equal(id1, rawId, 'real Graph id must pass through unchanged');
});

test('synthesizeCommentId: different capturedAt → same real id (real ids are stable across sessions)', () => {
  const rawId = '111222333444555_999888777666555_comment1';
  const id1 = synthesizeCommentId({ rawId, externalPostId: 'post1', index: 0, capturedAt: '2026-06-01T20:00:00.000Z' });
  const id2 = synthesizeCommentId({ rawId, externalPostId: 'post1', index: 0, capturedAt: '2026-06-02T20:00:00.000Z' });
  // Real ids are passed through verbatim regardless of capturedAt
  assert.equal(id1, rawId, 'real id unchanged regardless of capturedAt');
  assert.equal(id2, rawId, 'real id unchanged regardless of capturedAt');
  assert.equal(id1, id2, 'same real id → same result regardless of session');
});
