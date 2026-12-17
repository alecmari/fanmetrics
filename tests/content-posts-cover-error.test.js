'use strict';

// tests/content-posts-cover-error.test.js — A145-COVERS, restated for the 1.6
// Posts grid (2026-09-25 optimize-16 w2a1: the three-pane card rail and its
// hero are retired; DESIGN-1.6 §5.3's card is a 4:5 cover with a TEXT-CARD
// fallback). The three mediaCache states stay distinguishable:
//   resolved → an <img> (lazy, async decode);
//   pending  → the text card with "Cover loading" (non-terminal);
//   error    → the text card with "Cover couldn't be fetched" (terminal,
//              never the "loading" wording);
//   no cover stored → the text card alone (no false "loading"/"failed").

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);
const COVER = 'https://cdn.example/ig.jpg'; // the fixture's Instagram reel cover

async function renderWith(cacheState) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const vm = await contentUniverseFixture();
  const mediaCache = cacheState === undefined ? {} : { [COVER]: cacheState };
  const html = posts.renderPostsWorkspace({ fs: F.initContentFilters(), vm, ctx: { activeArtistId: 'artist-1', mediaCache, contentSel: 1644 } });
  const i = html.indexOf('data-i="1631"'); // the Voice clip card (lead: the Instagram reel)
  const start = html.lastIndexOf('<li class="ctnt-card', i);
  return html.slice(start, html.indexOf('</li>', i));
}

test('a resolved cover renders a lazy, async-decoded <img>, never the text card', async () => {
  const card = await renderWith('sa-cover://abc123');
  assert.match(card, /<img class="ctnt-card__img" src="sa-cover:\/\/abc123" alt="" loading="lazy" decoding="async">/);
  assert.doesNotMatch(card, /ctnt-card__text/);
});

function assertTile(card, platform, word) {
  assert.match(card, new RegExp(`class="pk-tile" data-bp="${platform}">`));
  assert.match(card, new RegExp(`<span class="pk-tile__w">${word}</span>`));
  assert.doesNotMatch(card, /ctnt-card__text|ctnt-card__tq/);
  assert.doesNotMatch(card, /couldn’t be fetched|couldn't be fetched|Cover loading/);
  // The caption is printed exactly once, under the tile.
  assert.equal((card.match(/class="ctnt-card__cap"/g) || []).length, 1);
}

for (const [label, state] of [['pending', 'pending'], ['errored', 'error'], ['never-warmed', undefined]]) {
  test(`a ${label} cover renders the designed platform tile: no error text, caption once`, async () => {
    const card = await renderWith(state);
    assertTile(card, 'instagram', 'Reel');
    const text = card.replace(/<[^>]*>/g, ' ');
    // 1.9 Task 7: the caption is the owner's words, drawn as a quote.
    const cap = card.match(/<span class="ctnt-card__cap"[^>]*><q class="ctnt-card__q">([^<]*)<\/q><\/span>/)[1].replace(/…$/, '');
    assert.ok(cap.length > 3);
    assert.equal(text.split(cap).length - 1, 1, 'the caption is visible text exactly once');
  });
}

test('an upload with no stored cover is the same designed tile, caption once', async () => {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const vm = await contentUniverseFixture();
  const html = posts.renderPostsWorkspace({ fs: F.initContentFilters(), vm, ctx: { activeArtistId: 'artist-1', mediaCache: {} } });
  const i = html.indexOf('data-i="1648"'); // the Facebook reaction video: no cover stored
  const card = html.slice(html.lastIndexOf('<li class="ctnt-card', i), html.indexOf('</li>', i));
  assert.match(card, /class="pk-tile" data-bp="facebook">/);
  assert.doesNotMatch(card, /Cover loading|couldn’t be fetched/);
  assert.equal(card.replace(/<[^>]*>/g, ' ').split('My reaction to singing with Raphael Dubré The Stage').length - 1, 1, 'caption visible exactly once');
});

test('platformTile escapes platform and type text', async () => {
  const T = await import(R('components/post-tile.js'));
  const html = T.platformTile('"><img src=x>', '<b>Reel</b>');
  assert.doesNotMatch(html, /<img src=x>|<b>/);
  assert.match(html, /&lt;b&gt;Reel&lt;\/b&gt;/);
  assert.equal(T.platformTile('instagram_2', 'reel').includes('data-bp="instagram"'), true);
});
