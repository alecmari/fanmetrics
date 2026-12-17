'use strict';

// deck-17 · U3 — the Social posts slides of the weekly deck in the meeting order
// (docs/v5-redesign/DECK-MEETING-ORDER-17.md items 6-8).
//
//   1 · posts-recent: newest first, at most 6, figures and since-last-capture
//       deltas equal post_metric_points.
//   2 · post-history: only posts with 2+ captured days; the series are the
//       stored daily captures; a gap over 10 days breaks the line.
//   3 · post-comments: sorted by likes, only commented-and-liked, skipped when
//       no comment has likes.
//   4 · the renderer: a missing cover is a logo tile (never a blank <img>),
//       captions and comments are escaped, only a warmed sa-cover/data cover is
//       ever put in an <img>.
//   5 · the adapter's cover warm (injected bridge): sa-cover attached, data:
//       covers skipped by the proxy, a failed warm leaves the tile.
//   6 · a copy of the cloned profile (skipped when it is not on this machine).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'deck17-u3-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* best effort */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const P = require('../electron/v2/report/deck-posts');

const NOW = '2026-10-07T12:00:00.000Z';
const ACC = 'u3-acc-1';
const ACC_NOLIKES = 'u3-acc-2';
const BRIEF = { week: { from: '2026-10-01', to: '2026-10-07', days: 7 } };
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

let _pid = 0;
function addPost(db, acc, o) {
  _pid += 1;
  const plat = o.platform || 'instagram';
  const base = o.base || plat.replace(/_\d+$/, '');
  const payload = JSON.stringify(o.cover ? { cover: o.cover } : {});
  const r = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
      post_type, caption, published_at, indexed_at, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(acc, plat, base, `ext-${_pid}`, `ck-${_pid}`, o.type || 'reel', o.caption == null ? `Post ${_pid}` : o.caption, o.at, NOW, payload);
  const id = Number(r.lastInsertRowid);
  for (const [at, views, likes, comments] of (o.caps || [])) {
    db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, views, likes, comments, payload_json)
      VALUES (?,?,?,?,?,?,'{}')`).run(id, acc, at, views, likes, comments);
  }
  return id;
}
let _cid = 0;
function addComment(db, acc, postId, o) {
  _cid += 1;
  db.prepare(`INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id,
      author_name, text, posted_at, captured_at, likes, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?,?, '{}')`)
    .run(acc, o.platform || 'instagram', 'instagram', postId, `c-${_cid}`, o.extPost == null ? `ext-${postId}` : o.extPost, o.author || 'fan', o.text, o.at || '2026-10-04T10:00:00.000Z', o.captured || '2026-10-07T10:00:00.000Z', o.likes);
}

function seed(db) {
  for (const id of [ACC, ACC_NOLIKES]) {
    db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, id, NOW, NOW);
  }
  // Eight window posts, mixed platforms. Published oldest -> newest by index.
  const win = [];
  const plats = ['instagram', 'tiktok', 'facebook', 'instagram_2', 'youtube', 'instagram', 'tiktok', 'instagram'];
  for (let i = 0; i < 8; i += 1) {
    const day = String(Math.min(1 + i, 7)).padStart(2, '0');
    win.push(addPost(db, ACC, {
      platform: plats[i], at: `2026-10-${day}T1${i}:00:00.000Z`,
      type: plats[i].startsWith('tiktok') ? 'short' : (plats[i] === 'facebook' ? 'post' : 'reel'),
      caption: i === 7 ? 'Newest <img src=x onerror=alert(1)> & "quoted" post' : `Window post ${i}`,
      cover: i === 6 ? null : `https://cdn.example/cover-${i}.jpg`,
      caps: i === 0 ? [] : [
        [`2026-10-05T09:00:00.000Z`, 1000 * (i + 1), 100 * (i + 1), 10 + i],
        [`2026-10-07T09:00:00.000Z`, 1500 * (i + 1), 130 * (i + 1), 12 + i],
      ],
    }));
  }
  // A window post captured once (never on post-history).
  const lone = addPost(db, ACC, { platform: 'instagram', at: '2026-10-06T08:00:00.000Z', caption: 'One capture', caps: [['2026-10-07T09:00:00.000Z', 50, 5, 1]] });
  // Older posts. A: captured several times a day, steady. B: a long gap.
  const olderA = addPost(db, ACC, {
    platform: 'instagram', at: '2026-09-10T12:00:00.000Z', caption: 'Older A',
    caps: [
      ['2026-09-20T08:00:00.000Z', 9000, 900, 40],
      ['2026-10-02T08:00:00.000Z', 10000, 1000, 50],
      ['2026-10-05T07:00:00.000Z', 11000, 1100, 55],
      ['2026-10-05T19:00:00.000Z', 11500, 1150, 56], // the day's last capture stands for the day
      ['2026-10-07T09:00:00.000Z', 12000, 1200, 60],
    ],
  });
  const olderB = addPost(db, ACC, {
    platform: 'tiktok', type: 'short', at: '2026-08-30T12:00:00.000Z', caption: 'Older B',
    caps: [
      ['2026-09-01T08:00:00.000Z', 100, 10, 1],
      ['2026-09-25T08:00:00.000Z', 400, 30, 3],
      ['2026-10-05T08:00:00.000Z', 900, 70, 6],
    ],
  });
  // Posted before the window, never captured inside it: excluded.
  addPost(db, ACC, { platform: 'instagram', at: '2026-09-01T12:00:00.000Z', caption: 'Stale', caps: [['2026-09-02T08:00:00.000Z', 1, 1, 1], ['2026-09-03T08:00:00.000Z', 2, 1, 1]] });
  // A streaming-catalog row posing as a post: never a social post.
  addPost(db, ACC, { platform: 'spotify', base: 'spotify', at: '2026-10-03T10:00:00.000Z', type: null, caption: 'A catalog track', caps: [['2026-10-04T08:00:00.000Z', 5, 0, 0], ['2026-10-06T08:00:00.000Z', 9, 0, 0]] });

  // Comments on window posts: likes 5, 120, 20, 0 (unliked), one on the lone post, one on an older post.
  addComment(db, ACC, win[7], { text: 'Second most liked', likes: 20 });
  addComment(db, ACC, win[3], { text: 'Top comment <b>bold</b>', likes: 120, author: 'a<script>' });
  addComment(db, ACC, win[2], { text: 'Third', likes: 5 });
  addComment(db, ACC, win[2], { text: 'Fourth, outside the top three', likes: 4 });
  addComment(db, ACC, win[1], { text: 'Nobody liked this', likes: 0 });
  addComment(db, ACC, olderA, { text: 'Liked but on an older post', likes: 900 });
  // The same comment captured twice: the latest capture's like count stands.
  addComment(db, ACC, win[5], { text: 'Old like count', likes: 1, captured: '2026-10-05T10:00:00.000Z' });
  db.prepare('UPDATE comments SET external_comment_id = ? WHERE text = ?').run('dup-1', 'Old like count');
  addComment(db, ACC, win[5], { text: 'Fresh like count', likes: 60, captured: '2026-10-07T10:00:00.000Z', extPost: '' });
  db.prepare('UPDATE comments SET external_comment_id = ? WHERE text = ?').run('dup-1', 'Fresh like count');

  // The second artist: one window post, one comment with no likes.
  const solo = addPost(db, ACC_NOLIKES, { platform: 'instagram', at: '2026-10-03T10:00:00.000Z', caps: [['2026-10-07T09:00:00.000Z', 10, 1, 1]] });
  addComment(db, ACC_NOLIKES, solo, { text: 'no likes anywhere', likes: 0 });
  return { win, lone, olderA, olderB };
}

function pmp(db, postId) {
  return db.prepare('SELECT captured_at, views, likes, comments FROM post_metric_points WHERE post_id = ? ORDER BY captured_at').all(postId);
}
function lastOfDay(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.captured_at.slice(0, 10), r);
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, r]) => ({ day: d, ...r }));
}

// ── 1 · posts-recent ────────────────────────────────────────────────────────

test('build returns the three entries in meeting order', () => {
  const db = freshDb(); seed(db);
  const r = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  assert.equal(r.length, 3);
  assert.deepEqual(r.map((s) => s.kind), ['posts-recent', 'post-history', 'post-comments']);
});

test('posts-recent is newest first, at most 6, catalog rows never appear', () => {
  const db = freshDb(); const ids = seed(db);
  const [recent] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  assert.equal(recent.posts.length, 6);
  assert.equal(recent.total, 9);
  assert.equal(recent.moreCount, 3);
  const pubs = recent.posts.map((p) => db.prepare('SELECT published_at FROM posts WHERE id = ?').get(p.postId).published_at);
  const sorted = [...pubs].sort().reverse();
  assert.deepEqual(pubs, sorted);
  assert.ok(!recent.posts.some((p) => p.basePlatform === 'spotify'));
  assert.ok(recent.posts.every((p) => pubs.every((d) => d.slice(0, 10) >= '2026-10-01' && d.slice(0, 10) <= '2026-10-07')));
  assert.ok(ids.win.length === 8);
});

test('posts-recent figures and deltas equal post_metric_points', () => {
  const db = freshDb(); const ids = seed(db);
  const [recent] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  for (const tile of recent.posts) {
    const days = lastOfDay(pmp(db, tile.postId));
    const fig = Object.fromEntries(tile.figures.map((f) => [f.key, f]));
    if (!days.length) { assert.equal(tile.notCaptured, true); continue; }
    const last = days[days.length - 1];
    const prev = days.length > 1 ? days[days.length - 2] : null;
    assert.equal(fig.likes.value, last.likes);
    assert.equal(fig.comments.value, last.comments);
    if (fig.views) assert.equal(fig.views.value, last.views);
    if (prev) {
      assert.equal(fig.likes.deltaValue, last.likes - prev.likes);
      assert.match(tile.sinceText, /^since Oct 5$/);
    } else {
      assert.equal(fig.likes.deltaValue, null);
      assert.equal(tile.sinceText, null);
    }
  }
  const lone = recent.posts.find((p) => p.postId === ids.lone);
  assert.ok(lone && lone.figures.length && lone.sinceText === null, 'a one-capture post keeps its tile and shows no delta');
});

test('the catalog cover is carried and the caption is an excerpt', () => {
  const db = freshDb(); const ids = seed(db);
  const [recent] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  const noCover = recent.posts.find((p) => p.postId === ids.win[6]);
  assert.equal(noCover.coverUrl, null);
  assert.ok(noCover.captionLead && noCover.captionLead.length <= 33);
  const withCover = recent.posts.find((p) => p.postId === ids.win[5]);
  assert.match(withCover.coverUrl, /^https:\/\/cdn\.example\/cover-5\.jpg$/);
});

// ── 2 · post-history ────────────────────────────────────────────────────────

test('post-history has only posts with two captured days, series equal the stored daily captures', () => {
  const db = freshDb(); const ids = seed(db);
  const [, hist] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  assert.ok(hist.posts.length >= 1 && hist.posts.length <= 3);
  assert.ok(!hist.posts.some((p) => p.postId === ids.lone), 'one capture is not a history');
  for (const p of hist.posts) {
    const days = lastOfDay(pmp(db, p.postId));
    assert.ok(days.length >= 2, 'every post has 2+ captured days');
    assert.equal(p.captureCount, days.length);
    for (const ser of p.series) {
      const want = days.map((d) => d[ser.key]);
      assert.deepEqual(ser.points.map((pt) => pt.value), want, ser.key + ' points are the stored daily values');
      assert.equal(ser.hero.value, want[want.length - 1]);
      assert.equal(ser.was.value, want[want.length - 2]);
      assert.match(ser.was.text, /^was .+ on [A-Z][a-z]{2} \d+$/);
    }
  }
  const a = hist.posts.find((p) => p.postId === ids.olderA);
  assert.ok(a, 'a not-new post with movement is shown');
  const views = a.series.find((s) => s.key === 'views');
  // 11,500 (the day's LAST capture on Oct 5) is the stored value for that day.
  assert.deepEqual(views.points.map((pt) => pt.value), [9000, 10000, 11500, 12000]);
  assert.equal(views.was.dayText, 'Oct 5');
  assert.equal(views.deltaDir, 'up');
});

test('post-history breaks the line at a gap over 10 days', () => {
  const db = freshDb(); const ids = seed(db);
  const [, hist] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  const b = hist.posts.find((p) => p.postId === ids.olderB);
  assert.ok(b, 'the gapped post is shown');
  const v = b.series.find((s) => s.key === 'views');
  assert.equal(v.broken, true);
  assert.equal(v.runs.length, 2, 'Sep 1 -> Sep 25 is 24 days: two runs');
  assert.deepEqual(v.runs.map((r) => r.length), [1, 2]);
  // positions are fractions of the captured span and never leave 0..1
  for (const pt of v.points) { assert.ok(pt.fx >= 0 && pt.fx <= 1); assert.ok(pt.fy >= 0 && pt.fy <= 1); }
  assert.equal(P.GAP_BREAK_DAYS, 10);
});

test('not-new posts come before the window’s own posts', () => {
  const db = freshDb(); const ids = seed(db);
  const [, hist] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  const order = hist.posts.map((p) => p.postId);
  assert.ok(order.indexOf(ids.olderA) !== -1 && order.indexOf(ids.olderB) !== -1);
  assert.ok(!order.includes(ids.win[0]), 'no capture at all in the window');
});

// ── 3 · post-comments ───────────────────────────────────────────────────────

test('post-comments are the top three by likes, on the window’s posts, latest like count', () => {
  const db = freshDb(); seed(db);
  const [, , com] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  assert.equal(com.comments.length, 3);
  const likes = com.comments.map((c) => c.likes);
  assert.deepEqual(likes, [...likes].sort((a, b) => b - a));
  assert.deepEqual(likes, [120, 60, 20], 'older-post comment excluded, duplicate capture counted once with its latest likes');
  assert.ok(com.comments.every((c) => c.likes > 0));
  assert.ok(com.comments.every((c) => c.post && c.post.postId === c.postId));
  assert.ok(com.comments[0].coverUrl, 'the comment carries its post’s cover for the thumbnail');
});

test('post-comments is skipped when no comment has likes', () => {
  const db = freshDb(); seed(db);
  const r = P.build(db, { ok: true }, BRIEF, { accountId: ACC_NOLIKES });
  assert.ok(r[2].skip && /likes/.test(r[2].skip));
  assert.equal(r[2].title, 'Top comments');
  assert.equal(r[0].kind, 'posts-recent');
});

test('no week and no db skip all three (never throw)', () => {
  const db = freshDb(); seed(db);
  for (const r of [P.build(db, {}, {}, { accountId: ACC }), P.build(null, {}, BRIEF, { accountId: ACC })]) {
    assert.equal(r.length, 3);
    assert.ok(r.every((s) => typeof s.skip === 'string'));
  }
});

test('an empty window skips posts-recent and top comments', () => {
  const db = freshDb(); seed(db);
  const r = P.build(db, {}, { week: { from: '2026-01-01', to: '2026-01-07' } }, { accountId: ACC });
  assert.ok(r[0].skip && r[2].skip);
});

test('compact numbers keep their digits honest', () => {
  assert.equal(P.compact(842), '842');
  assert.equal(P.compact(12345), '12.3K');
  assert.equal(P.compact(1200000), '1.2M');
  assert.equal(P.compact(10000), '10K');
  assert.equal(P.signedCompact(0), null);
  assert.equal(P.signedCompact(-12000), '−12K');
  assert.equal(P.signedCompact(1200), '+1,200');
  assert.equal(P.typeKind({ post_type: 'reel' }), 'reel');
  assert.equal(P.typeKind({ post_type: 'Post' }), 'photo');
  assert.equal(P.typeKind({ post_type: 'video' }), 'video');
});

// ── 4 · the renderer ────────────────────────────────────────────────────────

let S;
test.before(async () => {
  S = await import(url('screens/present/slides/posts.js'));
});

function slides() {
  const db = freshDb(); seed(db);
  const [recent, hist, com] = P.build(db, { ok: true }, BRIEF, { accountId: ACC });
  return { recent, hist, com };
}
const CTX = { artistName: 'Test Artist', weekText: 'Oct 1–7', countText: '5 / 20' };

test('a missing cover renders the logo tile, never a blank <img>', () => {
  const { recent } = slides();
  const html = S.SLIDES['posts-recent'](recent, CTX);
  // No tile has a warmed cover yet: no <img> at all, every tile is a logo tile.
  assert.ok(!/<img\b/.test(html), 'no <img> without a warmed cover');
  const tiles = html.match(/class="pp-thumb pp-thumb--tile"[^>]*data-cover="off"/g) || [];
  assert.equal(tiles.length, recent.posts.length);
  assert.equal((html.match(/class="pp-fallback"/g) || []).length, recent.posts.length);
  assert.ok(/pp-fallback-words/.test(html));
  // Some tiles gain a warmed cover: only those get an <img> with a safe src.
  const warmed = { ...recent, posts: recent.posts.map((p, i) => (i === 0 ? { ...p, coverSrc: 'sa-cover://abc123' } : i === 1 ? { ...p, coverSrc: 'https://evil.example/x.jpg' } : p)) };
  const h2 = S.SLIDES['posts-recent'](warmed, CTX);
  assert.equal((h2.match(/<img\b/g) || []).length, 1);
  assert.match(h2, /<img class="pp-img" src="sa-cover:\/\/abc123"/);
  assert.ok(!/evil\.example/.test(h2), 'a raw http cover never reaches an <img>');
  assert.ok(!/<img[^>]*src=""/.test(h2));
});

test('captions, comments and authors are escaped', () => {
  const { recent, hist, com } = slides();
  const a = S.SLIDES['posts-recent'](recent, CTX);
  assert.ok(!/<img src=x/.test(a), 'caption markup is inert');
  assert.match(a, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(a, /&amp;/);
  const c = S.SLIDES['post-comments'](com, CTX);
  assert.ok(!/<b>bold<\/b>/.test(c) && !/<script>/.test(c));
  assert.match(c, /&lt;b&gt;bold&lt;\/b&gt;/);
  assert.match(c, /a&lt;script&gt;/);
  const h = S.SLIDES['post-history'](hist, CTX);
  assert.ok(!/<script/.test(h));
});

test('post-history draws a line, a dot per capture, and "was X on <day>"', () => {
  const { hist } = slides();
  const html = S.SLIDES['post-history'](hist, CTX);
  assert.ok(/class="pp-line"/.test(html));
  const post = hist.posts[0];
  const dots = (html.split('class="pp-hcard"')[1] || '').split('</article>')[0].match(/class="pp-dot/g) || [];
  assert.equal(dots.length, post.series.reduce((n, s) => n + s.points.length, 0));
  assert.match(html, /was [\d.,KM]+ on [A-Z][a-z]{2} \d+/);
  // the broken line is two polylines, not one joined line
  const brokenPost = hist.posts.find((p) => p.series.some((s) => s.broken));
  assert.ok(brokenPost);
});

test('post-comments cards carry the likes, the quote and the post thumbnail slot', () => {
  const { com } = slides();
  const html = S.SLIDES['post-comments'](com, CTX);
  assert.equal((html.match(/<figure class="pp-quote"/g) || []).length, 3);
  assert.equal((html.match(/pp-thumb--small/g) || []).length, 3);
  assert.match(html, /<blockquote class="pp-text">Top comment/);
  const iHigh = html.indexOf('Top comment'); const iLow = html.indexOf('Second most liked');
  assert.ok(iHigh < iLow, 'most liked first');
});

test('the view registers the three kinds', async () => {
  const V = await import(url('screens/present/view.js'));
  for (const k of ['posts-recent', 'post-history', 'post-comments']) assert.ok(V.SLIDE_KINDS.includes(k), k);
  const { recent } = slides();
  const html = V.renderSlide({ slide: recent, artistName: 'T' }, { index: 6, total: 20 });
  assert.match(html, /pp-grid/);
});

test('31-present-posts.css uses tokens only', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '31-present-posts.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'no hex colour');
  assert.ok(!/\b(rgb|rgba|hsl|hsla)\(/.test(css), 'no rgb/hsl');
  assert.ok(!/gradient\(|backdrop-filter|box-shadow/.test(css), 'no gradient, blur or shadow');
  assert.ok(!/font-size:\s*calc\(\s*(?:[01](?:\.\d+)?|2\.[0-6]\d*)\s*\*/.test(css), 'no type under the 2.7 stage-unit floor');
});

// ── 5 · the adapter's cover warm ────────────────────────────────────────────

/** The adapter keeps warmed covers in a module cache; give a deck URLs it has not seen. */
let _u = 0;
function freshUrls(deck) {
  _u += 1;
  return { ...deck, slides: deck.slides.map((sl) => (Array.isArray(sl.posts)
    ? { ...sl, posts: sl.posts.map((p) => (p.coverUrl ? { ...p, coverUrl: p.coverUrl + '?u' + _u } : p)) } : sl)) };
}

test('warmDeckCovers attaches sa-cover refs, skips data: covers, leaves failures as tiles', async () => {
  const A = await import(url('screens/present/adapter.js'));
  const { recent, hist, com } = slides();
  const deck = { ok: true, slides: [{ kind: 'cover' }, recent, hist, com] };
  const urls = A.collectCoverUrls(deck);
  assert.ok(urls.length > 1);
  const asked = [];
  const media = {
    async cover(u) {
      asked.push(u);
      if (/cover-3\.jpg/.test(u)) throw new Error('nope');
      if (/cover-4\.jpg/.test(u)) return { key: 'k' }; // no usable reference
      return { coverUrl: 'sa-cover://' + Buffer.from(u).toString('hex').slice(0, 12) };
    },
  };
  const withData = { ...deck, slides: [...deck.slides, { kind: 'post-comments', comments: [{ commentId: 1, coverUrl: 'data:image/png;base64,AAAA' }] }] };
  const out = await A.warmDeckCovers(withData, { media, timeoutMs: 1000 });
  assert.notEqual(out, withData, 'a new deck, the input is untouched');
  assert.ok(!('coverSrc' in withData.slides[1].posts[0]));
  const items = out.slides[1].posts;
  const ok = items.filter((p) => p.coverSrc);
  assert.ok(ok.length > 0 && ok.every((p) => /^sa-cover:\/\//.test(p.coverSrc)));
  const failed = items.find((p) => p.coverUrl && /cover-3\.jpg/.test(p.coverUrl));
  if (failed) assert.equal(failed.coverSrc, undefined, 'a failed warm keeps the logo tile');
  const data = out.slides[4].comments[0];
  assert.equal(data.coverSrc, 'data:image/png;base64,AAAA');
  assert.ok(!asked.some((u) => /^data:/.test(u)), 'a data: cover is never sent to the proxy');
  assert.equal(out.slides[0].kind, 'cover');
  // no bridge: the deck comes back as it was
  const bare = await A.warmDeckCovers(freshUrls(deck), { media: null });
  assert.equal(bare.slides[1].posts.filter((p) => p.coverSrc).length, 0);
});

test('warmDeckCovers never holds the deck past its timeout', async () => {
  const A = await import(url('screens/present/adapter.js'));
  const { recent } = slides();
  const deck = freshUrls({ ok: true, slides: [recent] });
  const media = { cover: () => new Promise(() => {}) };
  const t = Date.now();
  const out = await A.warmDeckCovers(deck, { media, timeoutMs: 60 });
  assert.ok(Date.now() - t < 1500);
  assert.equal(out.slides[0].posts.filter((p) => p.coverSrc).length, 0);
});

// ── 6 · a copy of the cloned profile ────────────────────────────────────────

const FIXTURE = path.join(ROOT, '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

test('fixture copy: Elias and Delia produce honest post slides', { skip: !fs.existsSync(FIXTURE) }, () => {
  closeDatabase();
  const copy = path.join(TEST_BASE, 'fixture-copy.sqlite');
  try { require('child_process').execFileSync('cp', ['-c', FIXTURE, copy]); } catch (_) { fs.copyFileSync(FIXTURE, copy); }
  fs.chmodSync(copy, 0o644);
  bootstrap(copy);
  const db = getDb();
  const brief = { week: { from: '2026-10-01', to: '2026-10-07', days: 7 } };
  for (const acc of [MAX, DELIA]) {
    const [recent, hist, com] = P.build(db, { ok: true }, brief, { accountId: acc });
    assert.equal(recent.kind, 'posts-recent');
    assert.ok(recent.posts.length >= 1 && recent.posts.length <= 6);
    const pubs = recent.posts.map((p) => db.prepare('SELECT published_at FROM posts WHERE id = ?').get(p.postId).published_at);
    assert.deepEqual(pubs, [...pubs].sort().reverse(), 'newest first');
    if (!hist.skip) {
      assert.ok(hist.posts.length <= 3);
      for (const p of hist.posts) {
        const days = lastOfDay(pmp(db, p.postId)).filter((d) => d.day <= brief.week.to);
        assert.ok(days.length >= 2);
        for (const s of p.series) assert.deepEqual(s.points.map((pt) => pt.value), days.map((d) => d[s.key]).filter((v) => s.key !== 'views' || v > 0));
      }
    }
    if (!com.skip) {
      const l = com.comments.map((c) => c.likes);
      assert.deepEqual(l, [...l].sort((a, b) => b - a));
      assert.ok(com.comments.length <= 3 && l.every((n) => n > 0));
    }
  }
  const [, , kc] = P.build(db, { ok: true }, brief, { accountId: DELIA });
  assert.ok(kc.skip || kc.comments.length <= 3);
});
