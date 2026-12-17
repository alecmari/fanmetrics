'use strict';

// 1.9 Plan F, Task 12 (P9): older posts stay reachable. Paging through post
// history must show every post exactly once, for every sort, even when posts
// share a published time (the sort ends on a unique key).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The read model reads the app's database through electron.app.getPath():
// point it at a temp folder (the pattern tests/post-history-read-model.test.js uses).
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-f-post-paging-'));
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
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* electron-log may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-11-15T15:00:00.000Z';
const ACC = 'acc-mel';

// 450 Instagram posts for acc-mel, newest first by index. Posts 200 to 239
// share one published_at and one indexed_at. Post 440 (old) is "tour diary".
function seed() {
  bootstrap(path.join(TEST_BASE, 'paging.sqlite'));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ACC, 'Elias Thorne', NOW, NOW);
  const ins = db.prepare(`
    INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
                       post_type, caption, published_at, indexed_at)
    VALUES (?, 'instagram', 'instagram', ?, ?, 'post', ?, ?, ?)`);
  const metric = db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const base = Date.parse('2026-11-10T12:00:00.000Z');
  const tied = new Date(base - 200 * 3600e3).toISOString();
  db.exec('BEGIN');
  for (let i = 0; i < 450; i += 1) {
    const isTied = i >= 200 && i < 240;
    const published = isTied ? tied : new Date(base - i * 3600e3).toISOString();
    const indexed = isTied ? NOW : new Date(base - i * 3600e3 + 60e3).toISOString();
    const caption = i === 440 ? 'tour diary' : `post ${i}`;
    const id = Number(ins.run(ACC, `p${i}`, `instagram:p${i}`, caption, published, indexed).lastInsertRowid);
    // The tied posts also tie on likes, views and engagement, so every sort
    // has a run of 40 rows only the final key can order.
    if (isTied) metric.run(id, ACC, NOW, 10, 1, 100);
    else metric.run(id, ACC, NOW, i % 7, i % 3, 50 + (i % 11));
  }
  db.exec('COMMIT');
}
seed();

const load = (opts) => loadPostHistory(ACC, opts);
const TIED = /^post 2[0-3]\d$/;

test('every post appears once across pages, for every sort', () => {
  for (const sort of ['recent', 'oldest', 'mostLikes', 'mostViews', 'topEngagement']) {
    const ids = [];
    for (let offset = 0; offset < 450; offset += 37) ids.push(...load({ sort, limit: 37, offset }).posts.map((p) => p.id));
    assert.equal(new Set(ids).size, 450, sort);
    assert.equal(ids.length, 450, sort);
  }
});

// SQLite returns rows that tie on every sort key in whatever order its plan
// reads them, so without a unique last key a page boundary inside the tie can
// skip one post and repeat another. The last key is the post id: newest id
// first, and oldest id first on the oldest sort.
test('posts that tie on every sort key keep one order, by post id', () => {
  for (const sort of ['recent', 'oldest', 'mostLikes', 'mostViews', 'topEngagement']) {
    const tied = load({ sort, limit: 450, offset: 0 }).posts.filter((p) => TIED.test(p.caption)).map((p) => p.id);
    assert.equal(tied.length, 40, sort);
    const want = [...tied].sort((a, b) => (sort === 'oldest' ? a - b : b - a));
    assert.deepEqual(tied, want, sort);
  }
});

test('past the 400 the screen loads first', () => {
  const r = load({ sort: 'recent', limit: 400, offset: 400 });
  assert.equal(r.posts.length, 50);
  assert.equal(r.total, 450);
});

test('search reaches an old post and total is the filtered count', () => {
  const r = load({ q: 'tour', limit: 50, offset: 0 });
  assert.deepEqual([r.total, r.posts[0].caption], [1, 'tour diary']);
});
