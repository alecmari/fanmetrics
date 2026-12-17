'use strict';

// tests/r19-d-content-comment-one-read.test.js — 1.9 Plan D, Content
// whole-branch fix wave (review C-2). "Read N of M comments" is said only
// when N and M come from the SAME read. When the newest read has the
// service's count and no list, the line says that read's count and day, and
// the comments stored from earlier reads are a separate statement, never
// joined by "of". The source card's sentence follows the same rule. Real
// read model on a temp database (from the review's probe wb-comment-mix).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..');
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'content-one-read-'));
require(path.join(ROOT, 'tests/helpers/concurrency')).installElectronStub(BASE);
const dbi = require(path.join(ROOT, 'electron/v2/db/index'));
const acc = require(path.join(ROOT, 'electron/v2/write-models/accounts'));
const posts = require(path.join(ROOT, 'electron/v2/write-models/posts'));
const cm = require(path.join(ROOT, 'electron/v2/write-models/comments'));
const { insertCommentCaptureOutcome: outcome } = require(path.join(ROOT, 'electron/v2/write-models/held-capture-figures'));
const { loadPostDetail } = require(path.join(ROOT, 'electron/v2/read-models/post-detail-read-model'));

let PP;
test.before(async () => {
  dbi.bootstrap(path.join(BASE, 'c.db'));
  acc.upsertAccount({ id: 'a', name: 'A' });
  acc.upsertPlatform({ accountId: 'a', platformKey: 'instagram', username: 'a' });
  PP = await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/content/post-page.js')).href);
});
test.after(() => { dbi.closeDatabase(); fs.rmSync(BASE, { recursive: true, force: true }); });

function post(ext, nComments) {
  const id = posts.upsertPost({ accountId: 'a', platformKey: 'instagram', post: { id: ext, type: 'reel', caption: 'x', date: '2026-10-01T10:00:00.000Z' } }).id;
  if (nComments) {
    const comments = Array.from({ length: nComments }, (_, i) => ({ id: `${ext}-c${i}`, postId: ext, text: `t${i}`, author: `u${i}`, likes: 1, date: '2026-10-02T00:00:00.000Z' }));
    cm.upsertComments({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', capturedAt: '2026-10-02T00:00:00.000Z', comments, resolvePostId: () => id });
  }
  return id;
}
const cards = (id, d) => PP.commentSourceEntries({ uploads: [{ postId: id, pk: 'instagram', bp: 'instagram' }] }, { details: new Map([[id, d]]) });

test('a count with no list after a read that stored 42: two statements, no "of"', () => {
  const id = post('E1', 42);
  outcome({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'E1', capturedAt: '2026-10-02T00:00:00.000Z', reportedCount: 50, readCount: 42, truncated: false });
  outcome({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'E1', capturedAt: '2026-10-09T12:00:00.000Z', reportedCount: 191, readCount: null, truncated: null });
  const d = loadPostDetail('a', id);
  assert.equal(d.commentRead.reportedCount, 191);
  assert.equal(d.commentRead.readCount, null);
  const line = PP.commentLine(d);
  assert.doesNotMatch(line, / of /, 'no "of" across reads');
  assert.match(line, /^191 comments reported on Oct 9[^;]*; the list was not read in that capture\. 42 comments stored from earlier reads$/);
  const c = cards(id, d);
  assert.equal(c.length, 1, 'the count keeps its source card');
  assert.doesNotMatch(c[0].sentence, /got through/, 'the card does not say the read got through comments');
  assert.match(c[0].sentence, /did not get the list of comments/);
});

test('a count with no list and nothing stored: one statement, no stored line', () => {
  const id = post('E2', 0);
  outcome({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'E2', capturedAt: '2026-10-09T12:00:00.000Z', reportedCount: 191, readCount: null, truncated: null });
  const line = PP.commentLine(loadPostDetail('a', id));
  assert.match(line, /^191 comments reported on Oct 9[^;]*; the list was not read in that capture$/);
});

test('one read with both figures still says "Read N of M comments"', () => {
  const id = post('E3', 42);
  outcome({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'E3', capturedAt: '2026-10-02T00:00:00.000Z', reportedCount: 50, readCount: 42, truncated: false });
  const d = loadPostDetail('a', id);
  assert.equal(PP.commentLine(d), 'Read 42 of 50 comments');
  assert.match(cards(id, d)[0].sentence, /got through/);
});

// Review M-2 (M20): two outcomes that stand for the same instant (one stored
// in UTC, one with an offset) tie to the row written last (the larger id).
test('a tie on the instant goes to the row written last', () => {
  const id = post('E4', 0);
  outcome({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'E4', capturedAt: '2026-10-09T12:00:00.000Z', reportedCount: 80, readCount: 70, truncated: false });
  outcome({ accountId: 'a', platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'E4', capturedAt: '2026-10-09T07:00:00.000-05:00', reportedCount: 90, readCount: 75, truncated: false });
  const d = loadPostDetail('a', id);
  assert.equal(d.commentRead.readCount, 75);
  assert.equal(d.commentRead.reportedCount, 90);
});
