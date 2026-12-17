'use strict';

// tests/r18-qf-post-layout.test.js — release-18 QA fix (unit qf-post).
//
// Post page › "By platform" rows collapsed in light + dark: the typical-range
// capsule was appended as a loose child of .ctnt-plat__figs (display:contents),
// so it claimed a stat track and pushed every later cell one track right
// (squeezed views, the YouTube views running into likes, handles cut to "@m…",
// the date chip dropped to its own line). Pins:
//   · the views figure and its capsule are ONE grid cell (.ctnt-plat__views);
//   · the publish date chip rides the account line (inside .ctnt-plat__who);
//   · the row grid has exactly views + N stats + vs-usual tracks on line two,
//     the account line spans the row, and the narrow pane has its own layout.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { contentUniverseFixture, voicePerf } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);
const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/22-content-page.css'), 'utf8');

async function render() {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const { initContentRail } = await import(R('screens/content/rail.js'));
  const { renderContentView } = await import(R('screens/content/view.js'));
  await import(R('screens/content/table.js'));
  await import(R('screens/content/calendar.js'));
  const vm = await contentUniverseFixture();
  // Every upload with views gets a typical range, so the capsule is drawn.
  for (const p of vm.posts) {
    if (p && p.views != null) p.typicalRange = { p25: 1200, p50: 2100, p75: 3400, n: 18, weeks: 12, position: 'above', young: true };
  }
  const filters = F.initContentFilters();
  const { groups } = posts.postGroupsFor(filters, vm);
  const voice = groups.find((g) => g.uploads.some((p) => p.postId === 1651));
  const ctx = {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne', mediaCache: {},
    contentFilters: filters, contentRail: initContentRail(), contentUniverse: vm,
    contentPerf: { accountId: 'artist-1', status: 'ready', map: voice ? voicePerf(voice.key) : new Map() },
    contentSel: 1651, contentPostOpen: true,
  };
  return renderContentView(null, ctx);
}

function rowsOf(html) {
  const a = html.indexOf('<ul class="ctnt-plat__rows card">');
  assert.ok(a > 0, 'By platform rows render');
  const body = html.slice(a, html.indexOf('</ul>', a));
  return body.split('<li class="ctnt-plat__row').slice(1);
}

test('qf-post: the views figure and its typical-range capsule share one cell; nothing loose in the figs', async () => {
  const rows = rowsOf(await render());
  assert.ok(rows.length >= 2);
  let caps = 0;
  for (const row of rows) {
    const figs = row.slice(row.indexOf('<div class="ctnt-plat__figs">'));
    assert.match(figs, /^<div class="ctnt-plat__figs"><span class="ctnt-plat__views"><span class="ctnt-plat__lead">/);
    const views = figs.slice(0, figs.indexOf('<span class="ctnt-plat__pill">'));
    const capAt = row.indexOf('class="ins-cap');
    if (capAt >= 0) {
      caps += 1;
      assert.ok(views.includes('class="ins-cap ins-cap--detail'), 'the capsule sits inside .ctnt-plat__views');
      assert.match(views, /<\/span><\/span>$/, 'the views cell closes before the first stat pill');
    }
  }
  assert.ok(caps >= 1, 'the fixture draws at least one capsule');
});

test('qf-post: the publish date chip rides the account line, never a track of its own', async () => {
  const rows = rowsOf(await render());
  for (const row of rows) {
    const who = row.slice(row.indexOf('<div class="ctnt-plat__who">'), row.indexOf('<div class="ctnt-plat__figs">'));
    assert.match(who, /<span class="ctnt-plat__date fk-chip" title="Published">[^<]+<\/span><\/div>$/);
    assert.equal((row.match(/ctnt-plat__date/g) || []).length, 1);
  }
});

test('qf-post: the row grid has views + N stats + vs-usual tracks; the account line spans; narrow pane stacks', () => {
  const blk = css.slice(css.indexOf('/* By platform: ONE aligned grid, two lines per row'));
  assert.match(blk, /\.ctnt-plat__row \{\s*grid-template-columns:\s*minmax\(17ch, 1\.5fr\)\s*repeat\(var\(--plat-pills, 4\), minmax\(0, 1fr\)\)\s*minmax\(0, 17ch\);/);
  assert.match(blk, /\.ctnt-plat__who \{ grid-column: 1 \/ -1;/);
  assert.match(blk, /\.ctnt-plat__who \.ctnt-plat__date \{ margin-left: auto; \}/);
  assert.match(blk, /\.ctnt-plat__views \{ display: flex; flex-direction: column;/);
  assert.match(blk, /@container ctntpage \(max-width: 620px\) \{[^}]*grid-template-columns: repeat\(var\(--plat-pills, 4\), minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(css, /\.ctnt-plat__date \{ order: -1; \}/, 'the date no longer reorders as a grid item');
});

// 1.9 D Content Task 16 (M4): the post page keeps ONE fixed section order,
// now with "By platform" right after the header and the raw log last.
test('the post page section order: header, By platform, Since, Around, comments and notes, Every capture', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/content/post-page.js'), 'utf8');
  const body = src.slice(src.indexOf('export function renderPostPage'));
  const order = ['_header(', '_groupWith(', '_ptab(', 'renderSince(', '_around(', '_comments(', '_notes(', 'renderEveryCapture(', '_preview('];
  const idx = order.map((s) => body.indexOf(s));
  assert.ok(idx.every((i) => i >= 0), `every section drawn: ${idx}`);
  assert.deepEqual(idx.slice().sort((a, b) => a - b), idx);
});
