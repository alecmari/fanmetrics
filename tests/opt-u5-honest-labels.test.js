'use strict';

// 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum); fixtures carry their one service lane (weekly.perPlatform / services), as the read model supplies it.

// optimize-16 unit U5 regressions (2026-09-24):
//   49 · growth family's spark column is labelled what it draws (lifetime shape)
//   51 · the compare picker states its 200-row cap instead of cutting silently
//   53 · report platform labels never print a glued key ("Youtubemusic")
//   54 · the report cover carries headline figures read from composed sections

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;

// ── 49 ──────────────────────────────────────────────────────────────────────
test('49 · growth: the spark column says "lifetime shape", not "weekly shape in window"', async () => {
  const { renderGrowthBody } = await import(rendererUrl('screens/explore/families/growth.js'));
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r1', title: 'Grew', type: 'single', date: '2026-01-01',
        lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [100, 600, 1000],
        isGroup: false, artworkUrl: null,
      }],
    },
  };
  const html = renderGrowthBody({ families: { growth: raw } }, { exploreParams: { growth: { win: '90', rank: 'gained' } } });
  assert.match(html, /Lifetime shape/);
  assert.doesNotMatch(html, /weekly shape in window/);
});

// ── 51 ──────────────────────────────────────────────────────────────────────
function postRow(i) {
  return { id: 'p' + i, caption: 'Post ' + i, handle: '@a', date: '2026-01-01', platformKey: 'instagram', views: i, selected: false };
}

test('51 · compare picker: over the cap it says "Showing 200 of N" and draws exactly 200 rows', async () => {
  const { renderPickerRows, PICKER_ROW_CAP } = await import(rendererUrl('screens/explore/compare/view.js'));
  assert.strictEqual(PICKER_ROW_CAP, 200);
  const rows = Array.from({ length: 340 }, (_, i) => postRow(i));
  const html = renderPickerRows({ mode: 'posts', query: '' }, rows, 4, 0, {});
  assert.match(html, /Showing 200 of 340 posts\. Search captions to reach the rest\./);
  assert.strictEqual((html.match(/data-action="x-cmp-pick"/g) || []).length, 200);
});

test('51 · compare picker: at or under the cap no cap note is printed', async () => {
  const { renderPickerRows } = await import(rendererUrl('screens/explore/compare/view.js'));
  const rows = Array.from({ length: 200 }, (_, i) => postRow(i));
  const html = renderPickerRows({ mode: 'posts', query: '' }, rows, 4, 0, {});
  assert.doesNotMatch(html, /Showing \d/);
  assert.strictEqual((html.match(/data-action="x-cmp-pick"/g) || []).length, 200);
});

// ── 53 ──────────────────────────────────────────────────────────────────────
test('53 · report platform labels: every app platform key has an owner-language name', () => {
  const { reportPlatformLabel, reportConnectionLabel } = require('../electron/v2/report/platform-labels');
  const { PLATFORMS } = require('../src/shared/platforms');
  assert.strictEqual(reportPlatformLabel('youtubemusic'), 'YouTube Music');
  assert.strictEqual(reportPlatformLabel('youtubemusic_2'), 'YouTube Music', 'compound folds to base');
  assert.strictEqual(reportPlatformLabel('instagram_2'), 'Instagram');
  assert.strictEqual(reportPlatformLabel('applemusic'), 'Apple Music');
  assert.strictEqual(reportPlatformLabel('amazon'), 'Amazon Music');
  assert.strictEqual(reportPlatformLabel('soundcloud'), 'SoundCloud');
  assert.strictEqual(reportConnectionLabel('instagram_2'), 'Instagram · 2', 'connections stay distinct');
  assert.strictEqual(reportConnectionLabel('instagram'), 'Instagram');
  assert.strictEqual(reportPlatformLabel('some_new-thing'), 'Some New Thing', 'fallback splits words, never glues');
  assert.strictEqual(reportPlatformLabel(null), 'Service');
  const { REPORT_PLATFORM_LABELS } = require('../electron/v2/report/platform-labels');
  for (const key of PLATFORMS) {
    assert.ok(Object.prototype.hasOwnProperty.call(REPORT_PLATFORM_LABELS, key), `${key} is in the report label table`);
  }
});

test('53 · report sections no longer carry their own capitalise-the-key social dict', () => {
  const fs = require('node:fs');
  for (const f of ['content.js', 'audience.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'electron/v2/report/sections', f), 'utf8');
    assert.ok(!/const _SOCIAL_LABEL/.test(src), `${f} reads the shared report label table`);
    assert.ok(/require\('\.\.\/platform-labels'\)/.test(src));
  }
});

test('53 · report blocks print service names in Service columns, not raw keys', async () => {
  const { renderBlock } = await import(rendererUrl('screens/explore/report/blocks.js'));
  const html = renderBlock({
    kind: 'composed-comparison', title: 't', caption: '', provenance: '',
    data: { panels: [{ kind: 'release', title: 'R', status: 'series', coverage: 'x',
      lanes: [{ platformKey: 'youtubemusic', points: [{ x: 0, v: 1 }, { x: 1, v: 2 }] }] }] },
  });
  assert.match(html, /R · YouTube Music/);
  assert.doesNotMatch(html, /youtubemusic|Youtubemusic/);
});

// ── 54 ──────────────────────────────────────────────────────────────────────
function section(id, over) {
  return { sectionId: id, label: 'Label ' + id, status: 'ok', mandatory: false,
    headline: { sentence: 'Sentence ' + id + '.', figure: 1234 }, blocks: [], ...over };
}

// 2026-09-25 optimize-16 w0r: the cover no longer re-derives its figures from
// sections[].headline in arc order (that printed Spotify's all-time 303,422
// under "last 90 days"). It prints the ENGINE's cover.figures, each with its
// caption, so these fixtures now pass figures on the cover object.
function coverFig(id, over) {
  return { sectionId: id, label: 'Label ' + id, sentence: 'Sentence ' + id + '.', figure: 1234,
    unit: 'posts', basis: 'period', window: { days: 90, start: '2026-06-24', end: '2026-09-21' },
    caption: 'posts · last 90 days', ...over };
}

test('54 · report cover: carries up to four of the engine\'s cover figures (2026-09-27 optimize-16 W2: §5.7 cover is a 2×2 grid), each with its caption', async () => {
  const { renderCover, COVER_FIGURE_CAP } = await import(rendererUrl('screens/explore/report/document.js'));
  assert.strictEqual(COVER_FIGURE_CAP, 4);
  const html = renderCover({ artistName: 'A', periodLabel: 'last 90 days', figures: [
    coverFig('a'),
    coverFig('b', { figure: null }),
    coverFig('c', { caption: '' }),
    coverFig('d', { sentence: 'Zero is real.', figure: 0 }),
    coverFig('e'),
    coverFig('f'),
    coverFig('g'),
  ] }, [section('lifetime', { headline: { sentence: 'All-time.', figure: 303422 } })]);
  assert.match(html, /rpt-cover-figs/);
  const labels = (html.match(/rpt-cover-fig-label">([^<]*)</g) || []).map((m) => m.replace(/.*">/, '').replace('<', ''));
  assert.deepStrictEqual(labels, ['Label a', 'Label d', 'Label e', 'Label f'], 'null figure + uncaptioned figure skipped; cap 4');
  assert.match(html, /1,234/);
  assert.match(html, /rpt-cover-fig-num">0</, 'a real 0 stays 0');
  assert.match(html, /rpt-cover-fig-unit">posts · last 90 days</);
  assert.doesNotMatch(html, /303,422/, 'a section headline never reaches the cover on its own');
});

test('54 · report cover: no figure anywhere → no figure block (absent stays absent)', async () => {
  const { renderCover } = await import(rendererUrl('screens/explore/report/document.js'));
  const none = renderCover({ artistName: 'A' }, [section('a', { headline: null })]);
  assert.doesNotMatch(none, /rpt-cover-figs/);
  assert.doesNotMatch(renderCover({ artistName: 'A' }), /rpt-cover-figs/, 'one-arg call still works');
});

test('54 · report cover: section labels and sentences are escaped', async () => {
  const { renderCover } = await import(rendererUrl('screens/explore/report/document.js'));
  const html = renderCover({ artistName: 'A', figures: [coverFig('x', { label: '<img src=x>', sentence: '<b>s</b>', figure: 5, caption: '<i>c</i>' })] });
  assert.ok(!html.includes('<img src=x>'));
  assert.ok(!html.includes('<b>s</b>'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<i>c</i>'));
});
