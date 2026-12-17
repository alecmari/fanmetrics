'use strict';

// 1.9 D Content (C8 ride-along): two "marked removed" counts on one screen
// must never say the same words with two numbers. The review line counts the
// removed posts post history lists (streaming-catalog rows left out, every
// account). The coverage table's line counts the dashboard's removed rows for
// the accounts in scope, catalog rows included. When its number includes rows
// the review leaves out, the coverage line says what it counts.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ROWS, contentUniverseFixture, voicePerf } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

async function grid(extraCtx = {}, vmPatch = null) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const { initContentRail } = await import(R('screens/content/rail.js'));
  const { renderContentView } = await import(R('screens/content/view.js'));
  const vm0 = await contentUniverseFixture({ rows: ROWS });
  const vm = vmPatch ? vmPatch(vm0) : vm0;
  const fsx = F.initContentFilters();
  const { groups } = posts.postGroupsFor(fsx, vm);
  const ctx = {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne', mediaCache: {},
    contentFilters: fsx, contentRail: initContentRail(), contentUniverse: vm,
    contentPerf: { accountId: 'artist-1', status: 'ready', map: voicePerf(groups[0].key) },
    contentPostOpen: false, contentCovOpen: true,
    ...extraCtx,
  };
  return renderContentView(null, ctx);
}

const head = (html) => {
  const m = html.match(/<p class="ctnt-cov__rm"><span class="vfc-rm-t">([\s\S]*?)<\/span><span class="vfc-rm-chips">/);
  return m ? m[1].replace(/<[^>]+>/g, '') : null;
};
const reviewText = (html) => {
  const m = html.match(/data-action="content-review-open"[^>]*>([\s\S]*?)<\/button>/);
  return m ? m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null;
};

test('a Spotify catalog row marked removed: the review says 6, the coverage line says what its 9 counts', async () => {
  const cov = {
    accountId: 'artist-1', ok: true, saved: { instagram: 191 }, reported: {},
    removed: { instagram: { n: 6, day: '2026-06-02' }, spotify: { n: 3, day: '2026-06-02' } },
  };
  const html = await grid(
    { contentCoverage: cov, contentReview: { accountId: 'artist-1', status: 'ready', removed: 6, duplicates: 0 } },
    (vm) => ({ ...vm, accounts: [...new Set([...(vm.accounts || []), 'instagram', 'spotify'])] }),
  );
  assert.match(reviewText(html) || '', /^To review: 6 marked removed/);
  const h = head(html);
  assert.ok(h, 'coverage removed line drawn');
  assert.equal(h, '9 rows marked removed, releases included');
  // The same words never carry two numbers.
  assert.doesNotMatch(html.replace(/data-pop="[^"]*"|aria-label="[^"]*"|title="[^"]*"/g, ''), /9 marked removed/);
});

test('no catalog rows and every account in scope: the plain words, the same count as the review', async () => {
  const cov = {
    accountId: 'artist-1', ok: true, saved: { facebook: 207, instagram: 191 }, reported: {},
    removed: { facebook: { n: 67, day: '2026-06-02' }, instagram: { n: 6, day: '2026-06-02' } },
  };
  const html = await grid({ contentCoverage: cov, contentReview: { accountId: 'artist-1', status: 'ready', removed: 73, duplicates: 0 } });
  assert.equal(head(html), '73 marked removed');
  assert.match(reviewText(html) || '', /^To review: 73 marked removed/);
});

test('a filter that leaves an account with removed posts out: the coverage line says it counts these accounts', async () => {
  const F = await import(R('screens/content/filters.js'));
  const fsx = { ...F.initContentFilters(), plats: ['instagram'] };
  const cov = {
    accountId: 'artist-1', ok: true, saved: { facebook: 207, instagram: 191 }, reported: {},
    removed: { facebook: { n: 67, day: '2026-06-02' }, instagram: { n: 6, day: '2026-06-02' } },
  };
  const html = await grid({ contentFilters: fsx, contentCoverage: cov, contentReview: { accountId: 'artist-1', status: 'ready', removed: 73, duplicates: 0 } });
  assert.equal(head(html), '6 marked removed in these accounts');
});
