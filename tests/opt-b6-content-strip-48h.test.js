'use strict';

// 1.6 B6 #34 + #40 (2026-09-30):
//   #34 · Content: windows of 28 days and longer default to Best vs usual and
//         draw the dot strip (one row per account, each upload against its OWN
//         account's usual, never pooled); 14 days and shorter → Newest, no strip.
//   #40 · Post page: the first-48 h share bar — share of the upload's total (to
//         its latest capture) that arrived in its first 48 h, read from the real
//         capture times (interpolated only between real captures, never
//         extrapolated); "—" with its reason otherwise.
// Data-backed cases run on a VACUUM INTO copy of the frozen clone fixture.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b6-content-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;
const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));

function copyFixture() {
  const dest = path.join(TEST_BASE, `fx-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  return dest;
}

// ── #34 · window → order / strip ────────────────────────────────────────────

test('#34: 28 days and longer → Best vs usual + strip; 14 days and shorter → Newest, no strip', async () => {
  const F = await R('screens/content/filters.js');
  assert.equal(F.windowOrder('7d'), 'newest');
  assert.equal(F.windowOrder('28d'), 'best');
  assert.equal(F.windowOrder('90d'), 'best');
  assert.equal(F.windowOrder('life'), 'best');
  assert.equal(F.windowShowsStrip('7d'), false);
  assert.equal(F.windowShowsStrip('28d'), true);
  const fs0 = F.initContentFilters();
  assert.equal(fs0.win, '28d');
  assert.equal(fs0.order, 'best', 'the default window (28 days) leads with Best vs usual');
  assert.equal(F.setWin(fs0, '7d').order, 'newest');
  assert.equal(F.setWin(F.setWin(fs0, '7d'), '90d').order, 'best');
  // A chosen sort still applies until the window changes.
  assert.equal(F.setOrder(F.setWin(fs0, '7d'), 'attention').order, 'attention');
});

test('#34: the dot strip model on the fixture — one row per account, ratios from the ONE rule, never pooled', { skip }, async () => {
  const PP = require('../electron/v2/read-models/presentation/post-performance');
  const A = await R('adapters/content-adapter.js');
  const db = new DatabaseSync(copyFixture());
  try {
    const posts = db.prepare(`SELECT id, platform_key AS pk FROM posts WHERE account_id = ? AND deleted_at IS NULL
      AND base_platform NOT IN ('spotify','apple_music','applemusic','amazon_music','deezer','tidal','soundcloud','pandora','youtube_music')
      ORDER BY published_at DESC, id DESC LIMIT 60`).all(MAX);
    assert.ok(posts.length >= 10, 'fixture has recent uploads for Elias');
    const loaded = PP.loadPostPerformance(db, MAX, { postIds: posts.map((p) => Number(p.id)) });
    const byId = new Map(loaded.results.map((r) => [Number(r.postId), r]));
    // One upload per group (keys g<id>), perf map shaped like loadGroupPerformance.
    const groups = posts.map((p) => ({ key: `g${p.id}`, first: { postId: Number(p.id) }, uploads: [{ postId: Number(p.id), pk: p.pk, handle: null }] }));
    const perf = new Map(groups.map((g) => [g.key, { byPost: new Map(byId.has(g.first.postId) ? [[g.first.postId, byId.get(g.first.postId)]] : []) }]));
    const rows = A.dotStripRows(groups, perf);
    // Rows are exactly the distinct account keys; counts add up per key.
    const keys = [...new Set(posts.map((p) => p.pk))].sort();
    assert.deepEqual(rows.map((r) => r.pk).sort(), keys);
    for (const row of rows) {
      const mine = posts.filter((p) => p.pk === row.pk);
      assert.equal(row.n, mine.length);
      const withRatio = mine.filter((p) => { const r = byId.get(Number(p.id)); return r && Number.isFinite(r.ratio) && r.ratio > 0; });
      assert.equal(row.dots.length, withRatio.length, `${row.pk}: a dot per upload with a ratio`);
      assert.equal(row.noBaseline, mine.length - withRatio.length, `${row.pk}: the rest counted, never drawn as 0`);
      for (const d of row.dots) {
        const r = byId.get(Number(d.postId));
        assert.equal(d.ratio, r.ratio, 'the ratio is the rule’s own, not recomputed');
        assert.equal(d.basis, r.basis === 'same_age' ? 'same_age' : 'ages_differ');
        assert.ok(d.x >= 0 && d.x <= 1);
      }
    }
    assert.ok(rows.some((r) => r.dots.length), 'at least one upload has a ratio on the fixture');
  } finally { db.close(); }
});

test('#34: strip axis — 1× is usual, band ½×–2×, clamped off-scale dots flagged', async () => {
  const A = await R('adapters/content-adapter.js');
  assert.ok(Math.abs(A.stripX(1).x - 3 / 7) < 1e-9, '1× sits 3/7 along (⅛× … 16×, log)');
  assert.equal(A.stripX(1000).x, 1);
  assert.equal(A.stripX(1000).clamped, true);
  assert.equal(A.stripX(0.001).x, 0);
  assert.equal(A.stripX(2).clamped, false);
});

test('#34: the strip renders for 28 days, not for 7; escaped, delegated, one row per account', async () => {
  const P = await R('screens/content/posts.js');
  const F = await R('screens/content/filters.js');
  const groups = [
    { key: 'a', first: { postId: 1 }, uploads: [{ postId: 1, pk: 'instagram', handle: 'x"<y' }, { postId: 2, pk: 'tiktok', handle: 't' }] },
    { key: 'b', first: { postId: 3 }, uploads: [{ postId: 3, pk: 'instagram', handle: 'x"<y' }] },
  ];
  const perf = new Map([
    ['a', { byPost: new Map([[1, { ratio: 3.4, basis: 'same_age' }], [2, { ratio: 0.3, basis: 'ages_differ' }]]) }],
    ['b', { byPost: new Map([[3, { ratio: null, basis: null }]]) }],
  ]);
  const vm = { accounts: ['tiktok', 'instagram'] };
  const html = P.renderDotStrip(F.setWin(F.initContentFilters(), '28d'), vm, groups, perf);
  assert.match(html, /Each upload against its account’s usual/);
  assert.equal((html.match(/class="ctnt-strip__row"/g) || []).length, 2);
  assert.ok(html.indexOf('@t<') > 0 && html.indexOf('@t<') < html.indexOf('@x&quot;'), 'rows follow the account order');
  assert.equal((html.match(/data-action="content-strip-pick" data-post="\d+"/g) || []).length, 2, 'only uploads with a ratio are dots');
  assert.match(html, /is-differ/);
  assert.match(html, /\+1</, 'the upload without a ratio is counted');
  assert.ok(!html.includes('x"<y'), 'handle escaped');
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  // 1.9 Plan D Content Task 3 (S6): at 7 days no strip is drawn; one line says why.
  const short = P.renderDotStrip(F.setWin(F.initContentFilters(), '7d'), vm, groups, perf);
  assert.doesNotMatch(short, /ctnt-strip__dot|class="ctnt-strip"/);
  assert.match(short, /data-strip-short/);
});

// ── #40 · first-48 h share ──────────────────────────────────────────────────

const H = 3600000;
const T0 = Date.parse('2026-09-01T10:00:00.000Z');
const cap = (h, views) => ({ at: new Date(T0 + h * H).toISOString(), t: T0 + h * H, views, likes: null, comments: null, shares: null, saves: null });

test('#40: interpolates only between the real captures either side of 48 h', async () => {
  const C = await R('adapters/post-captures.js');
  const origin = { t: T0, kind: 'posted' };
  // 40 h: 600, 60 h: 1,000 → at 48 h: 600 + 400 × 8/20 = 760; latest 2,000 → 38 %.
  const r = C.firstWindowShare([cap(5, 100), cap(40, 600), cap(60, 1000), cap(200, 2000)], 'views', origin);
  assert.equal(r.interpolated, true);
  assert.equal(r.at48, 760);
  assert.equal(r.total, 2000);
  assert.equal(r.share, 0.38);
  // A capture exactly on 48 h is read as is.
  const ex = C.firstWindowShare([cap(48, 500), cap(100, 1000)], 'views', origin);
  assert.equal(ex.interpolated, false);
  assert.equal(ex.share, 0.5);
});

test('#40: no capture in the first 48 h, too young, or no publish time → "—" with a reason (never extrapolated)', async () => {
  const C = await R('adapters/post-captures.js');
  const origin = { t: T0, kind: 'posted' };
  const late = C.firstWindowShare([cap(72, 900), cap(120, 1200)], 'views', origin);
  assert.equal(late.share, null);
  assert.match(late.reason, /No capture was taken in the first 48 hours/);
  const young = C.firstWindowShare([cap(3, 10), cap(30, 90)], 'views', origin);
  assert.equal(young.share, null);
  assert.match(young.reason, /inside the first 48 hours/);
  const unknown = C.firstWindowShare([cap(3, 10), cap(90, 90)], 'views', { t: T0, kind: 'first-reading' });
  assert.equal(unknown.share, null);
  assert.match(unknown.reason, /publish time/);
  const absent = C.firstWindowShare([cap(3, 10), cap(90, 90)], 'likes', origin);
  assert.equal(absent.share, null, 'an absent metric is never a 0 share');
});

test('#40: on the fixture — every upload’s share equals an independent recompute from its raw capture rows', { skip }, async () => {
  const C = await R('adapters/post-captures.js');
  const db = new DatabaseSync(copyFixture());
  try {
    const posts = db.prepare(`SELECT p.id, p.published_at FROM posts p WHERE p.account_id = ? AND p.deleted_at IS NULL
      AND p.published_at LIKE '%T%' AND EXISTS (SELECT 1 FROM post_metric_points m WHERE m.post_id = p.id AND m.views IS NOT NULL)
      ORDER BY p.id LIMIT 300`).all(MAX);
    assert.ok(posts.length > 0);
    let some = 0; let dashes = 0;
    for (const p of posts) {
      const rows = db.prepare('SELECT captured_at AS capturedAt, views, likes, comments, shares, saves FROM post_metric_points WHERE post_id = ? ORDER BY captured_at').all(p.id);
      const { list } = C.capturesFor({}, { captures: rows });
      const origin = C.originOf(p.published_at, list);
      const r = C.firstWindowShare(list, 'views', origin);
      const pub = Date.parse(p.published_at);
      const cut = pub + 48 * H;
      const pts = rows.filter((x) => x.views != null).map((x) => ({ t: Date.parse(x.capturedAt), v: x.views })).sort((a, b) => a.t - b.t);
      const before = pts.filter((x) => x.t <= cut).pop();
      const after = pts.find((x) => x.t > cut);
      const last = pts[pts.length - 1];
      if (!before || !after || !(last.v > 0)) { assert.equal(r.share, null); assert.ok(r.reason); dashes += 1; continue; }
      const v48 = before.t === cut ? before.v : before.v + (after.v - before.v) * ((cut - before.t) / (after.t - before.t));
      assert.ok(Math.abs(r.share - Math.max(0, Math.min(1, v48 / last.v))) < 1e-12, `post ${p.id}`);
      some += 1;
    }
    assert.ok(some + dashes === posts.length);
  } finally { db.close(); }
});

test('#40: the post page row draws the bar, or "—" with its reason behind ⓘ', async () => {
  const S = await R('screens/content/post-since.js');
  const origin = { t: T0, kind: 'posted' };
  const ok = S.renderShare48({ list: [cap(40, 600), cap(60, 1000), cap(200, 2000)], origin }, 'views');
  assert.match(ok, /ctnt-s48__fill/);
  assert.match(ok, /≈38%/);
  assert.match(ok, /fk-tip/);
  const none = S.renderShare48({ list: [cap(72, 900), cap(120, 1200)], origin }, 'views');
  assert.match(none, /is-none/);
  assert.match(none, /—/);
  assert.match(none, /No capture was taken in the first 48 hours/);
});
