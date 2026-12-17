'use strict';

// tests/r19-d-content-link-over-live.test.js — 1.9 Plan D, Content
// whole-branch fix wave, commit 1 (review C-1, M08). HIGH RISK: undo paths.
// The post→release link write is an upsert that answers an EXISTING link's
// id, so "Link" over a live link used to overwrite it and ⌘Z then set the old
// link aside ("Link undone."). Now:
// - the post page does not offer Link to a release the post already has a
//   live link to (read from that release's live links, not the pills);
// - the Link handler reads the live links BEFORE the write: already live, no
//   write, "Already linked.", no undo; the read fails, the link is made and
//   no undo is pushed; not linked before, as before (Link, ⌘Z sets it aside);
// - the undo checks at undo time that the link it made is still the live one
//   it made (same id, unchanged); otherwise it refuses in one line;
// - a Mac that turned reader after the press gets no unlink (M08);
// - a failed link never says "Nothing changed." when it may have changed.
// Real write and read models on a temp SQLite database (from the review's
// probe wb-link-over-live).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const { createHarness, seed, ARTIST } = require('./helpers/content-real-harness');
const dbi = require(path.join(ROOT, 'electron/v2/db/index'));
const posts = require(path.join(ROOT, 'electron/v2/write-models/posts'));
const rel = require(path.join(ROOT, 'electron/v2/write-models/releases'));
const prl = require(path.join(ROOT, 'electron/v2/write-models/post-release-links'));
const { getPromoPillsForPosts, getLinkedPostsForRelease } = require(path.join(ROOT, 'electron/v2/read-models/attribution-read-model'));
const { loadPostDetail } = require(path.join(ROOT, 'electron/v2/read-models/post-detail-read-model'));

const DEAD = 'That change can’t be undone any more. Nothing changed.';

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());

const act = (name) => h.M.EV.getRegisteredAction(name, 'content');
const pageHtml = () => h.M.P.renderPostsWorkspace({ fs: h.ctx.contentFilters, vm: h.ctx.contentUniverse, ctx: h.ctx });

let W; // the world for one test
function linkRows() {
  return dbi.getDb().prepare('SELECT id, post_id, release_id, match_type, marker, linked_at, undone_at FROM post_release_links ORDER BY id').all().map((r) => ({ ...r }));
}

// Seeds a post whose caption names "Night Swim" plus a second post, two
// releases, and wires window.api to the real models. `opts.liveNight` links
// the first post to Night Swim (exact, with its marker) before the newer
// Blue Hour Tape link, so the pill shows Blue Hour Tape only.
async function world(opts = {}) {
  seed(2);
  const p = posts.upsertPost({ accountId: ARTIST, platformKey: 'instagram', post: { id: 'nsw', type: 'reel', caption: 'Night Swim out now', date: '2026-10-20T10:00:00.000Z' } });
  posts.upsertMetricPoint({ postId: p.id, capturedAt: '2026-11-01T00:00:00.000Z', likes: 5, comments: 1, views: 100 });
  const q = posts.upsertPost({ accountId: ARTIST, platformKey: 'tiktok', post: { id: 'nsw2', type: 'video', caption: 'Night Swim on tiktok', date: '2026-10-20T11:00:00.000Z' } });
  posts.upsertMetricPoint({ postId: q.id, capturedAt: '2026-11-01T00:00:00.000Z', likes: 5, comments: 1, views: 90 });
  // Fixed ids: the page keeps the artist's release titles for the session.
  const r1 = rel.upsertRelease({ id: 'rel-night', accountId: ARTIST, title: 'Night Swim', releaseDate: '2026-10-01' });
  const r2 = rel.upsertRelease({ id: 'rel-blue', accountId: ARTIST, title: 'Blue Hour Tape', releaseDate: '2026-10-10' });
  if (opts.liveNight) prl.linkPostToRelease({ accountId: ARTIST, postId: p.id, releaseId: r1.id, matchType: 'exact', marker: '#nightswim', linkedAt: '2026-10-21T00:00:00.000Z' });
  prl.linkPostToRelease({ accountId: ARTIST, postId: p.id, releaseId: r2.id, matchType: 'manual', linkedAt: '2026-10-25T00:00:00.000Z' });
  await h.reset({ role: opts.role || 'writer' });
  const calls = [];
  const fail = { read: false, link: null, undo: null };
  const api = h.doc.window.api;
  api.v2.postDetail = { load: async (a, id, o) => loadPostDetail(a, id, o) };
  api.v2.discography = { load: async () => ({ releases: [{ id: r1.id, title: 'Night Swim' }, { id: r2.id, title: 'Blue Hour Tape' }] }) };
  api.v2.attribution = {
    promoPills: async (a, ids) => { const m = getPromoPillsForPosts(a, ids); const o = {}; for (const [k, v] of m.entries()) o[k] = v; return { pills: o }; },
    linkedPosts: async (a, rid) => {
      calls.push(['read', rid]);
      if (fail.read) throw new Error('read failed');
      return { links: getLinkedPostsForRelease(a, rid) };
    },
    link: async (a, pl) => {
      calls.push(['link', pl.postId, pl.releaseId]);
      if (fail.link && fail.link(pl)) return { error: 'no room' };
      return prl.linkPostToRelease({ accountId: a, postId: pl.postId, releaseId: pl.releaseId, matchType: 'manual', confidence: 1.0 });
    },
    undo: async (a, id) => {
      calls.push(['undo', id]);
      if (fail.undo) return { error: 'no' };
      return prl.undoLink({ accountId: a, id });
    },
  };
  api.briefing = { weekly: async () => ({ cards: [] }) };
  W = { p, q, r1, r2, calls, fail };
  return W;
}

async function openPage(id) {
  await h.reload();
  const card = h.card(id);
  assert.ok(card, 'card drawn');
  await h.click(card);
  await h.flush(); await h.flush();
}

const press = (ids, rid = W.r1.id) => act('content-rel-link')({ dataset: { ids: ids.join(','), releaseId: rid, title: 'Night Swim' } }, h.ctx, 'click');
const linkButtonFor = (rid) => new RegExp(`data-action="content-rel-link"[^>]*data-release-id="${rid}"`).test(pageHtml());

// ── the page ────────────────────────────────────────────────────────────────

test('the post page offers no Link to a release the post already has a live link to (the pill shows another)', async () => {
  await world({ liveNight: true });
  await openPage(W.p.id);
  assert.equal(h.ctx.contentPage.releases.status, 'ready');
  assert.ok(h.ctx.contentPage.releases.linked.some((l) => l.releaseId === W.r1.id), 'Night Swim is drawn as linked');
  assert.equal(linkButtonFor(W.r1.id), false, 'no Link to Night Swim');
});

test('the post page still offers Link to a named release with no live link', async () => {
  await world();
  await openPage(W.p.id);
  assert.equal(linkButtonFor(W.r1.id), true, 'Link to Night Swim is offered');
});

// ── the handler over a live link ────────────────────────────────────────────

test('Link over a live link: no write, "Already linked.", no undo; ⌘Z leaves the old link exactly as it was', async () => {
  await world({ liveNight: true });
  await openPage(W.p.id);
  const before = linkRows();
  W.calls.length = 0;
  h.toasts.length = 0;
  await press([W.p.id]); // a stale page, or a press racing the read
  assert.deepEqual(W.calls.filter((c) => c[0] === 'link'), [], 'no link write');
  assert.deepEqual(h.toasts.map((t) => t.text), ['Already linked.']);
  assert.equal(h.M.U.canUndo(), false, 'no undo');
  await h.cmdZ(h.doc.body);
  assert.deepEqual(linkRows(), before, 'match type, marker and time as before; still live');
});

test('a group with one upload linked live: only the other is linked, and ⌘Z sets aside only that one', async () => {
  await world({ liveNight: true });
  await openPage(W.p.id);
  const before = linkRows();
  W.calls.length = 0;
  await press([W.p.id, W.q.id]);
  assert.deepEqual(W.calls.filter((c) => c[0] === 'link'), [['link', W.q.id, W.r1.id]]);
  assert.equal(h.M.U.canUndo(), true);
  await h.cmdZ(h.doc.body);
  const after = linkRows();
  const old = after.find((r) => r.post_id === W.p.id && r.release_id === W.r1.id);
  assert.deepEqual(old, before.find((r) => r.id === old.id), 'the live link is untouched');
  const made = after.find((r) => r.post_id === W.q.id);
  assert.ok(made.undone_at, 'the new link is set aside');
});

// ── the prior read fails ────────────────────────────────────────────────────

test('the prior read fails: the link is made, the toast carries no Undo, nothing is pushed', async () => {
  await world();
  await openPage(W.p.id);
  // Only the read before the write fails; the read back after it answers.
  const orig = h.doc.window.api.v2.attribution.linkedPosts;
  let n = 0;
  h.doc.window.api.v2.attribution.linkedPosts = async (a, rid) => { n += 1; if (n === 1) throw new Error('read failed'); return orig(a, rid); };
  W.calls.length = 0;
  h.toasts.length = 0;
  await press([W.p.id]);
  assert.equal(W.calls.filter((c) => c[0] === 'link').length, 1, 'linked');
  assert.equal(h.M.U.canUndo(), false, 'no entry');
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'success');
  assert.ok(!h.toasts[0].undoId && !h.toasts[0].action, 'no Undo on the toast');
  assert.ok(linkRows().some((r) => r.post_id === W.p.id && r.release_id === W.r1.id && !r.undone_at));
});

test('the read back after the write fails: no undo is pushed', async () => {
  await world();
  await openPage(W.p.id);
  let n = 0;
  const orig = h.doc.window.api.v2.attribution.linkedPosts;
  // The prior read answers; the read back after the write fails.
  h.doc.window.api.v2.attribution.linkedPosts = async (a, rid) => { n += 1; if (n > 1) throw new Error('read failed'); return orig(a, rid); };
  await press([W.p.id]);
  assert.equal(n, 2, 'read before and after the write');
  assert.equal(h.M.U.canUndo(), false);
  assert.ok(linkRows().some((r) => r.post_id === W.p.id && r.release_id === W.r1.id && !r.undone_at), 'the link stays');
});

test('a partial link with no prior read: nothing is set aside and it never says "Nothing changed."', async () => {
  await world({ liveNight: true });
  await openPage(W.p.id);
  const before = linkRows();
  W.fail.read = true;
  W.fail.link = (pl) => pl.postId === W.q.id;
  W.calls.length = 0;
  h.toasts.length = 0;
  await press([W.p.id, W.q.id]);
  assert.deepEqual(W.calls.filter((c) => c[0] === 'undo'), [], 'no rollback over a link that may have been there');
  assert.equal(h.toasts.length, 1);
  assert.doesNotMatch(h.toasts[0].text, /Nothing changed/);
  assert.equal(h.M.U.canUndo(), false);
  const old = linkRows().find((r) => r.id === before.find((b) => b.post_id === W.p.id && b.release_id === W.r1.id).id);
  assert.equal(old.undone_at, null, 'the live link stays live');
});

test('a partial link whose rollback fails says so, never "Nothing changed."', async () => {
  await world();
  await openPage(W.p.id);
  W.fail.link = (pl) => pl.postId === W.q.id;
  W.fail.undo = true;
  h.toasts.length = 0;
  await press([W.p.id, W.q.id]);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'error');
  assert.doesNotMatch(h.toasts[0].text, /Nothing changed/);
});

// ── not linked before ───────────────────────────────────────────────────────

test('not linked before: Link, ⌘Z sets that link aside and says so', async () => {
  await world();
  await openPage(W.p.id);
  await press([W.p.id]);
  assert.equal(h.M.U.canUndo(), true);
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), true);
  assert.deepEqual(h.toasts.map((t) => t.text), ['Link undone.']);
  const row = linkRows().find((r) => r.post_id === W.p.id && r.release_id === W.r1.id);
  assert.ok(row.undone_at, 'set aside');
});

// ── the undo re-checks ──────────────────────────────────────────────────────

test('the link changed since (a scan re-linked it): ⌘Z refuses in one line and changes nothing', async () => {
  await world();
  await openPage(W.p.id);
  await press([W.p.id]);
  prl.linkPostToRelease({ accountId: ARTIST, postId: W.p.id, releaseId: W.r1.id, matchType: 'exact', marker: '#nightswim', linkedAt: '2026-11-02T00:00:00.000Z' });
  const before = linkRows();
  W.calls.length = 0;
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), true);
  assert.deepEqual(h.toasts.map((t) => t.text), ['That link changed since. Nothing changed.']);
  assert.deepEqual(W.calls.filter((c) => c[0] === 'undo'), []);
  assert.deepEqual(linkRows(), before);
  assert.equal(await h.cmdZ(h.doc.body), false, 'spent');
});

test('the link was set aside elsewhere since: ⌘Z refuses and changes nothing', async () => {
  await world();
  await openPage(W.p.id);
  await press([W.p.id]);
  const id = linkRows().find((r) => r.post_id === W.p.id && r.release_id === W.r1.id).id;
  prl.undoLink({ accountId: ARTIST, id, undoneAt: '2026-11-03T00:00:00.000Z' });
  const before = linkRows();
  h.toasts.length = 0;
  await h.cmdZ(h.doc.body);
  assert.deepEqual(h.toasts.map((t) => t.text), ['That link changed since. Nothing changed.']);
  assert.deepEqual(linkRows(), before);
});

test('the check at undo time cannot read: ⌘Z refuses and changes nothing', async () => {
  await world();
  await openPage(W.p.id);
  await press([W.p.id]);
  const before = linkRows();
  W.fail.read = true;
  W.calls.length = 0;
  h.toasts.length = 0;
  await h.cmdZ(h.doc.body);
  assert.deepEqual(h.toasts.map((t) => t.text), ['Couldn’t check the link. Nothing changed.']);
  assert.deepEqual(W.calls.filter((c) => c[0] === 'undo'), []);
  assert.deepEqual(linkRows(), before);
});

// ── a Mac that turned reader (review M08) ───────────────────────────────────

test('the Mac turned reader after the press: ⌘Z makes no unlink and the link stays', async () => {
  await world();
  await openPage(W.p.id);
  await press([W.p.id]);
  const before = linkRows();
  h.ctx.editionRole = 'reader';
  W.calls.length = 0;
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), true);
  assert.deepEqual(W.calls.filter((c) => c[0] === 'undo'), [], 'no unlink');
  assert.deepEqual(h.toasts.map((t) => t.text), [DEAD]);
  assert.deepEqual(linkRows(), before);
});

// ── a reader Mac (Content WB fix wave, review M-5) ──────────────────────────
// "Not related" is kept only on this Mac, so a reader Mac is offered it, with
// its Undo; it is still offered no Link.

test('a reader Mac is offered "Not related" and its Undo, and no Link', async () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
  try {
    await world({ role: 'reader' });
    await openPage(W.p.id);
    const html = pageHtml();
    assert.equal(linkButtonFor(W.r1.id), false, 'no Link');
    assert.doesNotMatch(html, /Linking puts this post on the release page/);
    assert.match(html, new RegExp(`data-action="content-rel-no"[^>]*data-release-id="${W.r1.id}"`), 'Not related is offered');
    const btn = h.doc.querySelector('[data-action="content-rel-no"]');
    assert.ok(btn);
    await h.click(btn);
    const key = btn.getAttribute('data-key');
    assert.equal(h.M.A.releaseDismissed(ARTIST, key, W.r1.id), true, 'kept on this Mac');
    assert.equal(h.M.U.canUndo(), true, 'with its Undo');
    assert.equal(await h.cmdZ(h.doc.body), true);
    assert.equal(h.M.A.releaseDismissed(ARTIST, key, W.r1.id), false, 'undone');
    assert.deepEqual(W.calls.filter((c) => c[0] !== 'read'), [], 'no owner-data write');
  } finally { delete globalThis.localStorage; }
});
