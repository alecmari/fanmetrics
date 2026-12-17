'use strict';

// 1.9 Plan D, Content Task 6 (HIGH RISK, electron/**, read only): every
// post-history row carries `sourceFacts`, built by the same helper post detail
// uses (sourceFactsForPostPoint) over the row's latest metric point. A row with
// no metric point gets null, never a made-up date. Nothing new is stored; the
// row count, order, paging and every existing field are unchanged; and the
// facts come from the page query itself, not one query per row.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-d-content-post-row-facts');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');

const ACC = 'acc-row-facts';
const SEVEN_KEYS = ['basis', 'capturedAt', 'capturedBy', 'dataThrough', 'dataThroughBasis', 'precision', 'source'];
const LATEST_AT = '2026-11-14T15:02:00.000Z';

const IDS = {};
function seed() {
  closeDatabase();
  bootstrap(path.join(BASE, 'fixture.db'));
  const db = getDb();
  upsertAccount({ id: ACC, name: 'Row Facts' });
  upsertPlatform({ accountId: ACC, platformKey: 'instagram', username: 'rf_instagram' });
  db.prepare("INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES ('self', 'peer-a', 'org-1', 'MacBook', ?)")
    .run('2026-11-13T00:00:00.000Z');

  const post = (id, date, caption) => upsertPost({ accountId: ACC, platformKey: 'instagram',
    post: { id, type: 'reel', caption, date, url: `https://www.instagram.com/reel/${id}/` } }).id;
  // Newest first under sort 'recent'.
  IDS.measured = post('ig-measured', '2026-11-10T12:00:00.000Z', 'Measured reel');
  IDS.bare = post('ig-bare', '2026-11-09T12:00:00.000Z', 'Never measured');
  IDS.older = post('ig-older', '2026-11-01T12:00:00.000Z', 'Older reel');

  // Two readings; the latest was read on this Mac (peer-a) and says so.
  upsertMetricPoint({ postId: IDS.measured, capturedAt: '2026-11-11T09:00:00.000Z', likes: 10, comments: 1, views: 100 });
  upsertMetricPoint({ postId: IDS.measured, capturedAt: LATEST_AT, likes: 40, comments: 4, views: 900,
    payload: { readBy: 'peer-a' } });
  // An older reading with nothing recorded about who read it.
  upsertMetricPoint({ postId: IDS.older, capturedAt: '2026-11-03T08:30:00.000Z', likes: 5, comments: 0, views: 300 });
}
seed();

const rowFor = (id, opts = {}) => loadPostHistory(ACC, { limit: 50, offset: 0, sort: 'recent', ...opts })
  .posts.find((p) => p.id === id);

test('every measured post row has the seven-key sourceFacts from its latest point', () => {
  const page = loadPostHistory(ACC, { limit: 5, offset: 0, sort: 'recent', withHistory: true });
  const measured = page.posts.filter((p) => p.capturedAt != null);
  assert.equal(measured.length, 2);
  for (const r of measured) assert.deepEqual(Object.keys(r.sourceFacts).sort(), SEVEN_KEYS);
  assert.equal(page.posts[0].id, IDS.measured);
  assert.deepEqual(page.posts[0].sourceFacts, {
    source: null,
    capturedAt: LATEST_AT,
    capturedBy: { peerId: 'peer-a', label: 'MacBook' },
    dataThrough: '2026-11-14',
    dataThroughBasis: 'read-day',
    precision: 'exact',
    basis: null,
  });
});

test('a reading with nothing recorded about its Mac says so (null), never a guess', () => {
  const f = rowFor(IDS.older).sourceFacts;
  assert.equal(f.capturedAt, '2026-11-03T08:30:00.000Z');
  assert.equal(f.capturedBy, null);
});

test('a row with no metric point gets the null form, never a made-up date', () => {
  const r = rowFor(IDS.bare);
  assert.ok(r, 'the unmeasured post is still listed');
  assert.ok(Object.prototype.hasOwnProperty.call(r, 'sourceFacts'));
  assert.equal(r.sourceFacts, null);
  assert.equal(r.capturedAt, null);
});

test('capturedAt stays the row\'s own captured_at, and agrees with the facts', () => {
  const r = rowFor(IDS.measured);
  assert.equal(r.capturedAt, LATEST_AT);
  assert.equal(r.sourceFacts.capturedAt, r.capturedAt);
});

test('the list row and the post page state the same facts for the same post', () => {
  for (const id of [IDS.measured, IDS.older]) {
    const detail = loadPostDetail(ACC, id);
    assert.deepEqual(rowFor(id).sourceFacts, detail.post.latest.sourceFacts);
  }
});

test('count, order and paging are unchanged by the new field', () => {
  const all = loadPostHistory(ACC, { limit: 50, offset: 0, sort: 'recent' });
  assert.equal(all.total, 3);
  assert.deepEqual(all.posts.map((p) => p.id), [IDS.measured, IDS.bare, IDS.older]);
  const page = loadPostHistory(ACC, { limit: 1, offset: 1, sort: 'recent' });
  assert.deepEqual(page.posts.map((p) => p.id), [IDS.bare]);
  const oldest = loadPostHistory(ACC, { limit: 50, offset: 0, sort: 'oldest' });
  assert.deepEqual(oldest.posts.map((p) => p.id), [IDS.older, IDS.bare, IDS.measured]);
});

test('no field the row already had changed; only sourceFacts is new', () => {
  const r = rowFor(IDS.measured);
  assert.equal(r.likes, 40);
  assert.equal(r.comments, 4);
  assert.equal(r.views, 900);
  assert.equal(r.caption, 'Measured reel');
  assert.ok(!Object.prototype.hasOwnProperty.call(r, 'metric_payload_json'), 'no raw column leaks onto the row');
  assert.ok(!Object.prototype.hasOwnProperty.call(r, 'payload'), 'no raw payload leaks onto the row');
});

test('sourceFacts never enters a stored row', () => {
  loadPostHistory(ACC, { limit: 50, offset: 0, withHistory: true });
  const hit = getDb().prepare("SELECT COUNT(*) AS n FROM post_metric_points WHERE payload_json LIKE '%sourceFacts%'").get().n;
  assert.equal(hit, 0);
});

test('the facts add no query per row: a 3-row page and a 40-row page prepare the same number of statements', () => {
  const db = getDb();
  const count = (opts) => {
    const real = db.prepare;
    let n = 0;
    db.prepare = function counted(...args) { n += 1; return real.apply(this, args); };
    try { loadPostHistory(ACC, opts); } finally { db.prepare = real; }
    return n;
  };
  // Grow the artist to 40 measured posts, each read by this Mac.
  for (let i = 0; i < 37; i++) {
    const id = upsertPost({ accountId: ACC, platformKey: 'instagram',
      post: { id: `ig-bulk-${i}`, type: 'reel', caption: `Bulk ${i}`, date: '2026-10-01T12:00:00.000Z', url: `https://www.instagram.com/reel/bulk-${i}/` } }).id;
    upsertMetricPoint({ postId: id, capturedAt: '2026-11-12T10:00:00.000Z', likes: i, comments: 0, views: 100 + i, payload: { readBy: 'peer-a' } });
  }
  const small = count({ limit: 3, offset: 0, sort: 'recent' });
  const big = count({ limit: 40, offset: 0, sort: 'recent' });
  assert.equal(big, small);
  const rows = loadPostHistory(ACC, { limit: 40, offset: 0, sort: 'recent' }).posts;
  assert.equal(rows.length, 40);
  assert.ok(rows.every((r) => (r.capturedAt == null ? r.sourceFacts === null : r.sourceFacts.capturedAt === r.capturedAt)));
});
