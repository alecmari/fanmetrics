// 2026-10-22 — the weekly report PDF printed every post as a logo tile: the
// export never warmed covers, comment rows put the warmed cover where the
// renderer did not look, and Twitch covers were unfilled size templates.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const url = (p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', p)).href;

function deck() {
  return {
    ok: true,
    slides: [
      { kind: 'posts-recent', posts: [{ postId: 1, platform: 'instagram', coverUrl: 'https://cdn.example/a.jpg' }, { postId: 2, platform: 'tiktok', coverUrl: 'https://cdn.example/fail.jpg' }] },
      { kind: 'post-comments', comments: [{ commentId: 9, platform: 'tiktok', coverUrl: 'https://cdn.example/a.jpg', post: { postId: 1, platform: 'tiktok', coverUrl: 'https://cdn.example/a.jpg' } }] },
    ],
  };
}

test('export warming embeds data:image covers, never sa-cover links', async () => {
  const A = await import(url('screens/present/adapter.js'));
  const media = {
    async cover(u) {
      if (/fail/.test(u)) throw new Error('403');
      return { coverUrl: 'sa-cover://k', dataUrl: 'data:image/jpeg;base64,QUJD' };
    },
  };
  const doc = { ok: true, deck: deck() };
  const out = await A.warmDocCoversForExport(doc, { media, timeoutMs: 1000 });
  assert.notEqual(out, doc);
  const [p1, p2] = out.deck.slides[0].posts;
  assert.equal(p1.coverSrc, 'data:image/jpeg;base64,QUJD');
  assert.equal(p2.coverSrc, undefined, 'a failed fetch keeps the logo tile');
  assert.equal(out.deck.slides[1].comments[0].coverSrc, 'data:image/jpeg;base64,QUJD');
  assert.equal(doc.deck.slides[0].posts[0].coverSrc, undefined, 'input untouched');
  // sa-cover only (no dataUrl) is not usable in a standalone file
  const onlyLink = await A.warmDeckCoversForExport({ ok: true, slides: [{ kind: 'posts-recent', posts: [{ coverUrl: 'https://cdn.example/b.jpg' }] }] },
    { media: { cover: async () => ({ coverUrl: 'sa-cover://k' }) }, timeoutMs: 500 });
  assert.equal(onlyLink.slides[0].posts[0].coverSrc, undefined);
  assert.equal(await A.warmDocCoversForExport(null), null);
});

test('comment thumbnails use the cover warmed onto the comment row', async () => {
  const D = await import(url('screens/explore/report/document.js'));
  const A = await import(url('screens/present/adapter.js'));
  const media = { cover: async () => ({ dataUrl: 'data:image/jpeg;base64,WFla' }) };
  const d = await A.warmDeckCoversForExport(deck(), { media, timeoutMs: 1000 });
  const doc = { ok: true, cover: { preset: 'weekly' }, sections: [], deck: d };
  const html = D.buildExportHtml(doc, 'Artist', { preset: 'weekly' });
  const section = html.slice(html.indexOf('rpt-mtg-comments'));
  assert.ok(section.includes('src="data:image/jpeg;base64,WFla"'), 'the comment prints its post cover');
});

test('deck-posts fills Twitch thumbnail size templates', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'electron', 'v2', 'report', 'deck-posts.js'), 'utf8');
  assert.match(src, /coverUrl: fillCoverTemplate\(row\.cover_url\)/);
  const fill = (u) => u.replace(/%\{width\}x%\{height\}/g, '640x360');
  assert.equal(fill('https://static-cdn.jtvnw.net/cf_vods/x//thumb/thumb0-%{width}x%{height}.jpg'), 'https://static-cdn.jtvnw.net/cf_vods/x//thumb/thumb0-640x360.jpg');
});

test('the printed report lists every new post; Present keeps its six', async () => {
  const D = await import(url('screens/explore/report/document.js'));
  const A = await import(url('screens/present/adapter.js'));
  const all = Array.from({ length: 18 }, (_, i) => ({ postId: i + 1, platform: 'instagram', caption: 'post ' + (i + 1), coverUrl: 'https://cdn.example/p' + i + '.jpg', figures: [] }));
  const slide = { kind: 'posts-recent', title: 'Recent posts', total: 18, moreCount: 12, posts: all.slice(0, 6), allPosts: all };
  const media = { cover: async () => ({ dataUrl: 'data:image/jpeg;base64,QQ==' }) };
  const d = await A.warmDeckCoversForExport({ ok: true, slides: [slide] }, { media, timeoutMs: 1000 });
  assert.equal(d.slides[0].allPosts.filter((p) => p.coverSrc).length, 18, 'every listed post gets its cover');
  const html = D.buildExportHtml({ ok: true, cover: { preset: 'weekly' }, sections: [], deck: d }, 'Artist', { preset: 'weekly' });
  assert.equal((html.match(/class="rpt-mtg-post"/g) || []).length, 18);
  assert.ok(!/\+12 more/.test(html), 'nothing is hidden behind "+12 more"');
  // Present's live warming still covers only the six it shows.
  assert.equal(A.collectCoverUrls({ slides: [slide] }).length, 6);
});

test('a Facebook post stored twice under rotated ids is listed once', () => {
  const { dedupeReKeyed } = require('../electron/v2/report/deck-posts');
  const cap = 'The astonishingly beautiful Cliffs of Moher. #ireland';
  const rows = [
    { id: 1722, platform_key: 'facebook', caption: cap, published_at: '2026-10-17T16:00:00Z' },
    { id: 1718, platform_key: 'facebook', caption: cap, published_at: '2026-10-17T16:00:00Z' },
    { id: 1721, platform_key: 'facebook', caption: 'Dublin sunset. #ireland #rest', published_at: '2026-10-18T16:00:00Z' },
    { id: 1717, platform_key: 'facebook', caption: 'Dublin sunset. #ireland #rest', published_at: '2026-10-17T18:16:00Z' },
    { id: 1716, platform_key: 'instagram', caption: cap, published_at: '2026-10-17T15:59:00Z' },
    { id: 1600, platform_key: 'facebook', caption: cap, published_at: '2026-09-01T16:00:00Z' },
    { id: 1500, platform_key: 'facebook', caption: 'hi', published_at: '2026-10-17T10:00:00Z' },
    { id: 1501, platform_key: 'facebook', caption: 'hi', published_at: '2026-10-17T11:00:00Z' },
  ];
  const out = dedupeReKeyed(rows);
  assert.equal(out.length, 6, 'two re-keyed pairs merge; cross-platform, far-apart and short captions do not');
  const sunset = out.find((r) => /Dublin/.test(r.caption));
  assert.equal(sunset.id, 1721, 'keeps the newest row (current figures)');
  assert.equal(sunset.published_at, '2026-10-17T18:16:00Z', 'keeps the earliest published time');
  assert.equal(out.filter((r) => r.platform_key === 'instagram').length, 1);
});
