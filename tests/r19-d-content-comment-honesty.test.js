'use strict';

// tests/r19-d-content-comment-honesty.test.js — 1.9 Plan D, Content Task 16:
// the comment figures say only what was read, and the per-platform table
// comes right after the header.
//
//   · "Read N of M comments" is drawn from Task 14's commentRead (the latest
//     comment read's own outcome). A rounded service's count is "≈1.2K"; the
//     count's source card says "Not recorded" for precision unless the
//     service count was not rounded and the read did not stop early.
//   · A read that stopped early says so beside the figures, never instead.
//   · With no outcome on record, the old pair is "42 comments read": no "of",
//     since the platform's count and the read count came from different reads.
//   · The per-platform table has one row per upload and no total row.
//   · Page order (M4): header, per-platform, Since, Around, comments and
//     notes, Every capture (the raw log, last). Around is drawn only when it
//     has something to show, so the order fixture carries a jump card.
//
// Plan deviations: the header's class is ctnt-pp__hd (the plan wrote
// ctnt-pp__head); the source card is read through the page's own
// commentSourceEntries -> sourceCardFrom -> kit sourceCard, the same path the
// popover draws.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(SOCIAL, rel)).href);

const DAY = 86400000;
const PUB = '2026-11-01T00:00:00.000Z';
const at = (d) => new Date(Date.parse(PUB) + d * DAY).toISOString();

function row(o) {
  return {
    id: o.id, platform: o.pk, basePlatform: o.pk, postType: 'video', handle: `h${o.id}`,
    caption: 'the same clip everywhere', captionMissing: false, groupId: 'g1',
    publishedAt: PUB, url: `https://example.com/${o.id}`, coverUrl: null,
    views: 1000 + o.id, likes: 10, comments: o.comments == null ? 191 : o.comments, capturedAt: at(3), history: [],
  };
}

// fx({ commentRead, captured }) -> one Instagram upload with that outcome.
function fx({ commentRead, captured = 300, uploads = 1 } = {}) {
  const pks = ['instagram', 'tiktok', 'facebook'];
  const ids = Array.from({ length: uploads }, (_, i) => i + 1);
  const details = {};
  for (const id of ids) {
    details[id] = {
      comments: [], totalCommentsCaptured: captured,
      commentRead: commentRead === undefined ? null : (commentRead && { at: at(3), ...commentRead }),
      captures: [{ capturedAt: at(1), views: 900, likes: 8 }, { capturedAt: at(3), views: 1000, likes: 10 }],
    };
  }
  return { rows: ids.map((id, i) => row({ id, pk: pks[i] })), details };
}
const fxTwoUploads = () => fx({ uploads: 2, commentRead: null, captured: 12 });

async function renderPostPage(f, { cards = [] } = {}) {
  const posts = await load('screens/content/posts.js');
  const F = await load('screens/content/filters.js');
  const vm = await contentUniverseFixture({ rows: f.rows, anchor: '2026-11-05' });
  const fs = { ...F.initContentFilters(), win: 'life' };
  const g = posts.postGroupsFor(fs, vm).groups.find((x) => x.uploads.some((p) => p.postId === 1));
  const details = new Map(Object.entries(f.details).map(([id, d]) => [Number(id), d]));
  const ctx = {
    activeArtistId: 'artist-1', mediaCache: {}, contentSel: 1, contentPostOpen: true,
    contentPage: { key: g.key, accountId: 'artist-1', status: 'ready', details, jumps: { status: 'ready', cards }, notes: { status: 'ready', list: [] } },
  };
  return { html: posts.renderPostsWorkspace({ fs, vm, ctx }), g, ctx };
}

async function mounted(f) {
  const r = await renderPostPage(f);
  const doc = new KitDocument();
  await mount(doc, r.html);
  return { ...r, doc };
}

async function commentLine(f) {
  const P = await load('screens/content/post-page.js');
  const id = Object.keys(f.details)[0];
  return P.commentLine(f.details[id], { comments: f.rows[0].comments });
}

// The comments source card's Precision line, as the kit card prints it.
async function cardFor(r, which) {
  assert.equal(which, 'comments');
  const P = await load('screens/content/post-page.js');
  const { sourceCardFrom } = await load('adapters/_shared/source-card.js');
  const { sourceCard } = await load('components/kit/source-card.js');
  const [en] = P.commentSourceEntries(r.g, r.ctx.contentPage);
  assert.ok(en, 'the comment count carries a source card');
  assert.match(r.html, new RegExp(`data-pop="src:${en.id}"`), 'opened from the count itself');
  const html = sourceCard(sourceCardFrom(en.facts, { id: en.id, platform: en.platform, sentence: en.sentence }));
  const m = html.match(/<dt class="kit-source-card__term">Precision<\/dt><dd[^>]*>([^<]*)<\/dd>/);
  return { precisionLine: m ? m[1] : '' };
}

test('a rounded Instagram count is ≈ and its card does not say exact', async () => {
  const r = await mounted(fx({ commentRead: { reportedCount: 1200, readCount: 1187, truncated: false, reportedRounded: true } }));
  assert.match(r.doc.querySelector('[data-comment-read]').textContent, /Read 1,187 of ≈1\.2K comments/);
  const card = await cardFor(r, 'comments');
  assert.match(card.precisionLine, /Not recorded/);
  assert.doesNotMatch(card.precisionLine, /exact/i);
});

test('reportedRounded not recorded (null, what every read writes today): exact figures, card says Not recorded', async () => {
  const r = await mounted(fx({ commentRead: { reportedCount: 1200, readCount: 1187, truncated: false, reportedRounded: null } }));
  assert.match(r.doc.querySelector('[data-comment-read]').textContent, /Read 1,187 of 1,200 comments/);
  assert.match((await cardFor(r, 'comments')).precisionLine, /Not recorded/);
});

test('a count the service did not round and a read that finished: the card may say exact', async () => {
  const r = await mounted(fx({ commentRead: { reportedCount: 300, readCount: 300, truncated: false, reportedRounded: false } }));
  assert.match(r.doc.querySelector('[data-comment-read]').textContent, /Read 300 of 300 comments/);
  assert.match((await cardFor(r, 'comments')).precisionLine, /Exact/);
});

test('300 of 300 that stopped early says so beside the figures', async () => {
  const t = await commentLine(fx({ commentRead: { reportedCount: 300, readCount: 300, truncated: true, reportedRounded: false } }));
  assert.match(t, /Read 300 of 300 comments · the latest read stopped early/);
  const r = await mounted(fx({ commentRead: { reportedCount: 300, readCount: 300, truncated: true, reportedRounded: false } }));
  assert.match((await cardFor(r, 'comments')).precisionLine, /Not recorded/, 'a read that stopped early is never exact');
});

test('no outcome: no "of"', async () => {
  assert.match(await commentLine(fx({ commentRead: null, captured: 42 })), /^42 comments read$/);
  const r = await renderPostPage(fx({ commentRead: null, captured: 42 }));
  assert.doesNotMatch(r.html, /42 of 191/);
});

test('the per-platform table has no total row', async () => {
  const { html } = await renderPostPage(fx({ uploads: 3, commentRead: null }));
  const a = html.indexOf('data-ptab');
  const body = html.slice(a, html.indexOf('</section>', a));
  assert.equal((body.match(/class="ctnt-plat__row[" ]/g) || []).length, 3, 'one row per upload');
  assert.doesNotMatch(body, /Total|All platforms|combined/i);
});

// A weekly brief jump card that falls around upload 1, so every section
// (Around the same time included) is drawn when the order is pinned.
const JUMP = {
  id: 'audience:instagram', jump: true, headline: 'Instagram followers rose +80',
  jumpWords: { headline: 'Unusual jump: +80 in the week to Nov 3', shareText: '' },
  timing: { lead: 'Posted between the Oct 27 and Nov 3 readings (timing only).', interval: { from: '2026-10-27', to: '2026-11-03' }, posts: [{ id: 1 }] },
  passport: { metric: { kind: 'followers', noun: 'followers' }, whose: { platform: 'instagram', handle: 'h1' }, value: { n: 1200 }, period: { kind: 'point' }, asOf: { basis: 'moment', dataDate: '2026-11-03' }, exact: { mark: null }, compare: null },
};

test('each platform’s figures come right after the header; the raw log comes last', async () => {
  const { html } = await renderPostPage(fxTwoUploads(), { cards: [JUMP] });
  assert.match(html, /Unusual jump: \+80/, 'the fixture has something around the post');
  const at = (re) => html.search(re);
  const order = [/class="ctnt-pp__hd/, /data-ptab/, /class="ctnt-sec ctnt-since/, /data-around/, /data-comment-read|ctnt-pp__pair/, /class="ctnt-sec ctnt-caps/];
  const idx = order.map(at);
  assert.ok(idx.every((i) => i >= 0), `every section drawn ${idx}`);
  assert.deepEqual(idx.slice().sort((a, b) => a - b), idx);
});

// Controller ruling after Task 16: Around the same time is drawn only when it
// has something to show (as before Task 16); no "nothing here" line.
test('a post with nothing around it draws no Around the same time section', async () => {
  const { html } = await renderPostPage(fxTwoUploads());
  assert.doesNotMatch(html, /data-around/);
  assert.doesNotMatch(html, /Around the same time/);
  assert.doesNotMatch(html, /Nothing in the weekly brief/);
});
