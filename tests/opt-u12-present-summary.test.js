// tests/opt-u12-present-summary.test.js — optimize-16 U12 (2026-09-24).
//
// Item 1 · PRESENT: Meeting mode's new door is the Explore › Report rail; it
//   presents the composer's own document (cover or one-page summary, then one
//   section per slide), keys: ←/→, PageUp/PageDown, Space/Shift+Space (not on
//   a control), Home/End, Escape; the stage sits on frosted glass, not solid.
// Item 2 · ONE-PAGE SUMMARY: a fifth preset whose document pane is ONE sheet,
//   and whose Export PDF sends that sheet through the existing export.save path.
//   Honesty: absent ≠ zero, follower figures never summed, source-changed
//   connections kept out of "gain"/"moves", orientation label on the one sum,
//   pitching scope stated, every string escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;
const css = (f) => fs.readFileSync(path.join(ROOT, 'renderer/social/styles', f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

// ── fixtures, shaped as electron/v2/report/compose.js emits them ─────────────

function pts(pairs, source) {
  return pairs.map(([date, value]) => ({ date, value, ...(source ? { source } : {}) }));
}

function summaryDoc(over = {}) {
  const followers = over.followers || [
    { platformKey: 'instagram', basePlatform: 'instagram', username: 'maxc', currentValue: 1200,
      followerSeries: { points: pts([['2026-09-01', 1000], ['2026-09-20', 1200]], 'exact') } },
    { platformKey: 'instagram_2', basePlatform: 'instagram', username: 'synthman', currentValue: 900,
      followerSeries: { points: pts([['2026-09-01', 950], ['2026-09-20', 900]], 'exact') } },
    // A change of ruler: og_likes → exact. Must NOT count as the largest gain.
    { platformKey: 'facebook', basePlatform: 'facebook', currentValue: 5000,
      followerSeries: { points: [
        { date: '2026-09-01', value: 3000, source: 'og_likes' },
        { date: '2026-09-20', value: 5000, source: 'exact' },
      ] } },
    // Tiny base: −7 of 9 is −78% and must not take a "top move" seat.
    { platformKey: 'pandora', basePlatform: 'pandora', currentValue: 2,
      followerSeries: { points: pts([['2026-09-01', 9], ['2026-09-20', 2]]) } },
  ];
  const releases = over.releases || [
    { id: 'r1', title: 'Paper Lanterns', weekAbs: 5000, weekDelta: 6.2 },
    { id: 'r2', title: 'September', weekAbs: 3000, weekDelta: 27.7 },
    { id: 'r3', title: 'Blue Skies', weekAbs: null, weekDelta: null },
  ];
  return {
    ok: true,
    generatedAt: '2026-09-24T12:00:00Z',
    cover: {
      artistName: over.artistName || 'Elias Thorne', personaName: '', personaMissing: false,
      periodLabel: 'last 30 days · to 2026-09-24', windowDays: 30,
      datasetClock: '2026-09-24T12:00:00Z',
    },
    sections: [
      { sectionId: 'streaming.totals-trends', status: 'ok', label: 'Totals & trends', group: 'Streaming',
        headline: { sentence: 'Spotify carries the largest series this period.', figure: 300 },
        honesty: { limits: [] },
        blocks: [
          { kind: 'multi-line-chart', title: 'Streams by service', data: { platforms: over.streams || [
            { platformKey: 'spotify', basePlatform: 'spotify', currentValue: 300,
              points: pts([['2026-06-01', 50], ['2026-08-28', 200], ['2026-09-05', 220], ['2026-09-20', 300]]),
              trackingStarted: [] },
          ] } },
          { kind: 'multi-line-chart', title: 'Followers by connection', data: { platforms: followers } },
        ] },
      over.noCatalog
        ? { sectionId: 'streaming.catalog-momentum', status: 'empty', label: 'Catalog momentum', blocks: [],
          reason: { why: 'No releases.' } }
        : { sectionId: 'streaming.catalog-momentum', status: 'ok', label: 'Catalog momentum',
          headline: { sentence: 'Paper Lanterns led the catalog this period.', figure: 5000 },
          honesty: { limits: [] },
          blocks: [
            // numbers-17 U5: the engine's ONE combined figure (each service over its
            // own dates, added) with the breakdown; the page prints it, never a sum.
            ...(over.streamsCombined === null ? [] : [over.streamsCombined || {
              kind: 'streams-combined', title: 'Streams gained, combined and by service',
              data: { mode: 'gain', scope: 'catalog', gain: 8000,
                gainLine: '+8,000 streams across 2 of 3 services, over 7\u20139 days',
                lifetime: 381774, lifetimeLine: '381,774 streams across 3 services, through Sep 24',
                services: [
                  { platform: 'spotify', label: 'Spotify', gain: 6000, spanMinDays: 7, spanMaxDays: 7, spanDays: 7, fromDate: '2026-09-13', toDate: '2026-09-20', dataThrough: '2026-09-20', lifetime: 300000, included: true },
                  { platform: 'applemusic', label: 'Apple Music', gain: 2000, spanMinDays: 9, spanMaxDays: 9, spanDays: 9, perWeek: 1555.6, fromDate: '2026-09-11', toDate: '2026-09-20', dataThrough: '2026-09-20', lifetime: 81774, included: true },
                  { platform: 'youtubemusic', label: 'YouTube Music', gain: null, dataThrough: '2026-09-04', lifetime: 0, included: false, excludedReason: 'first-reading', excludedWhy: 'first reading, nothing to compare yet' },
                ] } }]),
            { kind: 'ranked-bars', title: 'Top', data: releases }, { kind: 'table', title: 'Full catalog', data: releases }] },
      { sectionId: 'pitching.results-spend', status: 'ok', label: 'Results & spend',
        headline: { sentence: '12 of 40 pitches were accepted.', figure: 30 },
        honesty: { limits: [{ what: 'report period', why: 'all pitches' }] },
        blocks: [
          { kind: 'funnel', title: 'Submissions', data: { submitted: 40, accepted: 12, pending: 3, rejected: 25, acceptRatePct: 32.4, /* 2026-09-25 optimize-16 w1f: the summary READS the funnel's rate; the fixture now holds the engine's own 12 / 37 */
            perPlatform: [{ label: 'Daily Playlists' }, { label: 'SubmitHub' }] } },
          { kind: 'spend', title: 'Spend', data: { creditsSpent: 0 } },
        ] },
      { sectionId: 'data.coverage', status: 'ok', label: 'Capture coverage',
        blocks: [{ kind: 'coverage-grid', title: 'Coverage', data: [{ platforms: [
          { platformKey: 'instagram', basePlatform: 'instagram', lastSnapshotDate: '2026-09-21', currentGapDays: 3 },
          { platformKey: 'tiktok', basePlatform: 'tiktok', lastSnapshotDate: '2026-09-02', currentGapDays: 22 },
        ] }] }] },
      { sectionId: 'colophon.provenance', status: 'ok', mandatory: true, label: 'Provenance',
        headline: { sentence: 'About these numbers.', figure: null }, blocks: [] },
    ],
  };
}

let S;
test.before(async () => { S = await import(url('screens/explore/report/summary.js')); });

// ═══ item 2 · the summary model ═════════════════════════════════════════════

test('U12 summary: headline figures come from the composed blocks, labelled honestly', () => {
  const m = S.buildSummaryModel(summaryDoc(), { orgName: 'GreenDoorArtists' });
  const fig = Object.fromEntries(m.figures.map((f) => [f.id, f]));
  assert.equal(m.figures.length, 4);
  // numbers-17 U5: the tile is the engine's ONE combined gain, never a sum made here.
  assert.equal(fig.streams.value, '+8,000', 'the engine\'s combined gain');
  assert.match(fig.streams.sub, /across 2 of 3 services, over 7.9 days/, 'coverage and span range travel with it');
  assert.match(fig.streams.sub, /381,774 streams across 3 services, through Sep 24/, 'combined lifetime beside it');
  assert.ok(!/this week/i.test(fig.streams.sub), 'never "this week" when spans differ');
  assert.equal(fig.release.value, '+5,000');
  assert.match(fig.release.sub, /Paper Lanterns/);
  // facebook +2,000 is a source change (og_likes → exact): never "the largest gain".
  assert.equal(fig.followers.value, '+200');
  assert.match(fig.followers.sub, /Instagram/);
  // 2026-09-25 optimize-16 w1f: ONE acceptance rate — accepted ÷ pitches with a
  // reply (12 of 12+25 = 32.4%), from the same counts as the "N of M" beside it.
  assert.equal(fig.pitching.value, '32.4%');
  // 2026-09-25 optimize-16 w1f: the basis in pitching.js's words, "decided pitches".
  assert.match(fig.pitching.sub, /^12 of 37 decided pitches accepted/);
  assert.match(fig.pitching.sub, /every pitch on record/);
  assert.equal(m.orgName, 'GreenDoorArtists');
  assert.equal(m.periodLabel, 'Last 30 days, to Sep 24, 2026');
});

test('U12 summary: follower movement is per connection and never totalled', () => {
  const m = S.buildSummaryModel(summaryDoc());
  assert.deepEqual(m.followers.map((f) => f.key), ['facebook', 'instagram', 'instagram_2', 'pandora']);
  const fb = m.followers.find((f) => f.key === 'facebook');
  assert.equal(fb.sourceChanged, true);
  const html = S.renderSummaryPage(m);
  assert.match(html, /source changed, not all growth/);
  assert.match(html, /never added together/);
  // No figure on the page equals the sum of the four connections' followers.
  assert.ok(!html.includes('7,102'), 'no cross-connection follower total is printed');
});

test('U12 summary: top moves skip source changes and immaterial tiny-base swings', () => {
  const m = S.buildSummaryModel(summaryDoc());
  const whats = m.moves.map((x) => x.what);
  assert.equal(m.moves.length, 3);
  assert.ok(!whats.some((w) => /Facebook/.test(w)), 'a change of ruler is not a move');
  assert.ok(!whats.some((w) => /Pandora/.test(w)), '−7 on a 9-follower base is below materiality');
  assert.equal(whats[0], 'September', 'ranked by relative change (+27.7% leads)');
});

test('U12 summary: absent stays absent — no catalog prints dashes and reasons, never 0', () => {
  const m = S.buildSummaryModel(summaryDoc({ noCatalog: true }));
  const fig = Object.fromEntries(m.figures.map((f) => [f.id, f]));
  assert.equal(fig.streams.value, null);
  assert.equal(fig.release.value, null);
  const html = S.renderSummaryPage(m);
  assert.match(html, /data-fig="streams"><dt class="rsum-fig-k">Streams gained<\/dt><dd class="rsum-fig-v"><span class="rsum-dash">—<\/span>/);
  assert.match(html, /The catalog has no stream captures\./);
  assert.ok(!/rsum-fig-v">0</.test(html), 'no fabricated zero tile');
});

test('U12 summary: pitching line states its scope; 0 credits is not printed as spend', () => {
  const html = S.renderSummaryPage(S.buildSummaryModel(summaryDoc()));
  // 2026-09-25 optimize-16 w1f: sent and accepted-of-replied are separate counts.
  assert.match(html, /40 pitches sent via Daily Playlists and SubmitHub\. 12 of 37 decided pitches were accepted \(32\.4%\)\./);
  assert.match(html, /Counts every pitch on record, not only this period\./);
  assert.ok(!/credits spent/.test(html));
});

test('U12 summary: freshness names connections not captured in over a week', () => {
  const html = S.renderSummaryPage(S.buildSummaryModel(summaryDoc()));
  assert.match(html, /Latest capture Sep 21, 2026 · 2 connections · not captured in over a week: TikTok/);
});

test('U12 summary: the chart clips to the period and never bridges a >14-day gap', () => {
  const m = S.buildSummaryModel(summaryDoc());
  assert.equal(m.chart.title, 'Spotify streams');
  assert.deepEqual(m.chart.points.map((p) => p.date), ['2026-08-28', '2026-09-05', '2026-09-20'],
    'the June capture is outside the 30-day window');
  const html = S.renderSummaryPage(m);
  // Aug 28 → Sep 5 (8 days) is cadence and joins; Sep 5 → Sep 20 (15 days) is a
  // gap: one line run + one lone dot run, never one continuous line.
  const lines = (html.match(/class="rsum-line"/g) || []).length;
  assert.equal(lines, 1, 'only the Aug 28 → Sep 5 run is a line');
  assert.match(html, /d="M0 [\d.]+ L[\d.]+ [\d.]+" \/>/, 'the line run has exactly two points');
  assert.match(html, /role="img" aria-label="Spotify streams, 200 on Aug 28 to 300 on Sep 20, 3 captures"/);
});

test('U12 summary: fewer than two in-period points → no chart, one honest line', () => {
  const m = S.buildSummaryModel(summaryDoc({
    streams: [{ platformKey: 'spotify', points: pts([['2026-09-20', 300]]) }],
    followers: [{ platformKey: 'tiktok', basePlatform: 'tiktok', currentValue: 5, points: pts([['2026-09-20', 5]]) }],
  }));
  assert.equal(m.chart, null);
  assert.match(S.renderSummaryPage(m), /Not enough captures in this period to draw a line\./);
});

test('U12 summary: every data string is escaped; no interface in the artifact', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const d = summaryDoc({
    artistName: evil,
    releases: [{ id: 'r1', title: evil, weekAbs: 10, weekDelta: 1 }],
    followers: [{ platformKey: 'instagram', basePlatform: 'instagram', label: evil, currentValue: 5,
      followerSeries: { points: pts([['2026-09-01', 4], ['2026-09-20', 5]]) } }],
  });
  const m = S.buildSummaryModel(d, { orgName: evil });
  const page = S.renderSummaryPage(m);
  const file = S.buildSummaryExportHtml(m, evil);
  for (const html of [page, file]) {
    assert.ok(!html.includes('<img'), 'no raw markup survives');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), 'no live on* handler');
    assert.ok(!/data-action=/.test(html), 'the page is an artifact, not an interface');
  }
  assert.match(file, /^<!doctype html>/);
  assert.match(file, /<style>@font-face\{font-family:'Hanken Grotesk'/);
  assert.ok(!/Blue ?Key/i.test(S.SUMMARY_EXPORT_CSS));
});

test('U12 summary: the preview is ONE paper sheet', () => {
  const html = S.renderSummaryDocument(S.buildSummaryModel(summaryDoc()));
  assert.equal((html.match(/class="rpt-page/g) || []).length, 1);
  assert.match(html, /^<div class="rpt-doc rsum-doc" data-pages="1">/);
  assert.equal(S.buildSummaryModel(null), null);
  assert.equal(S.buildSummaryModel({ ok: false }), null);
});

// ═══ item 2 · wired into the composer ═══════════════════════════════════════

test('U12 composer: "One-page summary" is a preset over the four sections it reads', async () => {
  const D = await import(url('screens/explore/report/derive.js'));
  const p = D.presetById(D.SUMMARY_PRESET_ID);
  assert.equal(p.label, 'One-page summary');
  assert.deepEqual(p.sections.slice(), [
    'streaming.totals-trends', 'streaming.catalog-momentum', 'pitching.results-spend', 'data.coverage',
  ]);
});

async function renderSegment(ctx) {
  const V = await import(url('screens/explore/report/view.js'));
  return V.renderReportSegment(null, ctx);
}

test('U12 composer: summary preset draws one sheet, 1 preview page, and a Present door', async () => {
  const html = await renderSegment({
    exploreRpt: { preset: 'summary', picks: ['streaming.totals-trends'], windowDays: 30 },
    exploreReport: { read: true, doc: summaryDoc(), orgName: 'GreenDoorArtists', key: 'k' },
  });
  assert.match(html, /class="rpt-doc rsum-doc"/);
  // 2026-09-25 optimize-16 w2b2 (u28): the page count sits on the selected template segment,
  // and the Present door opens Present (screens/present/**), not Meeting Mode.
  assert.ok(!/xrpt-seg-pages/.test(html), 'the page count prints once, as the paper folio, not on the pill (1.7 U12)');
  assert.match(html, /<p class="rsum-org">GreenDoorArtists<\/p>/);
  assert.match(html, /class="xrpt-present" data-action="present-enter"/);
  assert.match(html, /The PDF is this one page\./);
  assert.ok(!/data-action="x-rpt-remove"/.test(html), 'the summary sheet carries no in-margin editing');
});

test('U12 composer: an edited composition is a full document again (preset cleared)', async () => {
  const html = await renderSegment({
    exploreRpt: { preset: '', picks: ['streaming.totals-trends'], windowDays: 30 },
    exploreReport: { read: true, doc: summaryDoc(), key: 'k' },
  });
  assert.ok(!/rsum-doc/.test(html));
  assert.match(html, /class="rpt-doc" data-pages=/);
});

// 2026-09-25 optimize-16 w2b2 (u28): Present composes its OWN Weekly document, so its door
// can always act; what disappears with no document is Share (nothing to send).
test('U12 composer: no document → no Share; Present stays (it composes this week itself)', async () => {
  const html = await renderSegment({
    exploreRpt: { preset: 'summary', picks: [], windowDays: 30 },
    exploreReport: { read: true, doc: null, refusal: { why: 'Nothing.' }, key: 'k' },
  });
  assert.ok(!/x-rpt-share-toggle/.test(html));
  assert.ok(!/meeting-mode-enter/.test(html), 'Meeting Mode is retired');
  assert.match(html, /data-action="present-enter"/);
});

test('U12 export: summary preset → Export PDF sends the one page via export.save', async () => {
  const sent = [];
  globalThis.__SA_TOAST_SPY__ = () => {};
  globalThis.window = {
    api: {
      export: { save: async (id, payload) => { sent.push(payload); return { success: true, filePath: '/tmp/x.pdf' }; } },
      v2: {
        reportCompositions: { compose: async () => summaryDoc() },
        exportHistory: { list: async () => ({ exports: [] }) },
      },
    },
  };
  try {
    const { reportActions } = await import(url('screens/explore/report/actions.js'));
    const ctx = {
      activeArtistId: 'a1', artistName: 'Elias Thorne', org: { name: 'GreenDoorArtists' },
      exploreRpt: { preset: 'summary', picks: [{ sectionId: 'streaming.totals-trends', params: {} }], windowDays: 30 },
      exploreReport: { read: true, doc: summaryDoc(), key: 'k' },
      _render() {},
    };
    await reportActions['x-rpt-export-pdf'](null, ctx, 'click');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, 'report');
    assert.equal(sent[0].format, 'pdf');
    assert.equal(sent[0].filename, 'elias_thorne_summary');
    assert.match(sent[0].html, /<body class="rsum-export"><div class="rsum">/);
    assert.match(sent[0].html, /<p class="rsum-org">GreenDoorArtists<\/p>/);
    assert.equal((sent[0].html.match(/class="rsum-artist"/g) || []).length, 1, 'one page, one artist line');
  } finally {
    delete globalThis.window;
    delete globalThis.__SA_TOAST_SPY__;
  }
});

// ═══ item 1 · Present ═══════════════════════════════════════════════════════
// 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode is RETIRED into Present (DESIGN-1.6 §5.7).
// Every Meeting Mode behaviour pinned here is retargeted to its Present
// equivalent; the deck itself is pinned in tests/opt-w2-u28-*.test.js.

function presentDeck() {
  return {
    ok: true, artistName: 'Elias Thorne', week: { from: '2026-09-15', to: '2026-09-21', days: 7, text: 'Sep 15–21' },
    slides: [
      { key: 'cover', kind: 'cover', title: 'Cover', kicker: 'Weekly sweep', artistName: 'Elias Thorne', periodText: 'Sep 15–21', sourcesLine: 'Sources through Sep 20–21 · captured Sep 21' },
      { key: 'coming-up', kind: 'coming-up', title: 'Coming up', headline: 'Coming up', rows: [{ kind: 'release', kindWord: 'Release', title: 'Blue Skies', dayText: 'Nov 13', line: 'Blue Skies · Nov 13' }] },
      { key: 'sources', kind: 'sources', title: 'Sources and limits', notes: [], standing: ['a', 'b'], skipped: [], throughGroups: [] },
    ],
    notes: {},
  };
}

async function presentModules() {
  const view = await import(url('screens/present/view.js'));
  const model = await import(url('screens/present/model.js'));
  const handlers = await import(url('screens/present/handlers.js'));
  return { ...view, ...model, ...handlers };
}

test('U12 present → Present: the document becomes one slide per deck entry, the count covers rendered slides', async () => {
  const { buildRunningOrder } = await presentModules();
  const order = buildRunningOrder({ mode: 'single', decks: [{ artistId: 'a1', name: 'Elias Thorne', result: { state: 'ok', deck: presentDeck() } }] });
  assert.equal(order.total, 3);
  assert.deepEqual(order.slides.map((x) => x.slide.kind), ['cover', 'coming-up', 'sources']);
});

test('U12 present → Present: only the current slide renders, with a named slide label and count', async () => {
  const { buildRunningOrder, renderStage } = await presentModules();
  const order = buildRunningOrder({ mode: 'single', decks: [{ artistId: 'a1', name: 'Elias Thorne', result: { state: 'ok', deck: presentDeck() } }] });
  const html = renderStage({ order, notesFor: () => [] }, { index: 1, theme: 'dark', status: 'ready' }, { animate: false });
  assert.equal((html.match(/aria-roledescription="slide"/g) || []).length, 1);
  assert.match(html, /aria-label="2 of 3: Coming up"/);
  assert.match(html, /class="pr-count">2 \/ 3</);
  assert.match(html, /data-action="present-exit"/);
  assert.ok(!/data-glass/.test(html), 'no glass on the stage');
  assert.ok(!/\son[a-zA-Z]+\s*=\s*["']/.test(html));
});

test('U12 present → Present: Space / Shift+Space / Home / End, and Space on a control is left alone', async () => {
  const { handlePresentKey, newSession } = await presentModules();
  const s = newSession({ returnTo: { route: 'explore', exploreSeg: 'report' } });
  s.status = 'ready';
  s.results = [{ artistId: 'a1', name: 'Elias Thorne', result: { state: 'ok', deck: presentDeck() } }];
  const ctx = { route: 'present', presentSession: s };
  assert.equal(handlePresentKey({ key: ' ' }, ctx), true);
  assert.equal(s.index, 1);
  assert.equal(handlePresentKey({ key: ' ', shiftKey: true }, ctx), true);
  assert.equal(s.index, 0);
  assert.equal(handlePresentKey({ key: 'End' }, ctx), true);
  assert.equal(s.index, 2);
  assert.equal(handlePresentKey({ key: 'Home' }, ctx), true);
  assert.equal(s.index, 0);
  const onButton = { key: ' ', target: { closest: (sel) => (/button/.test(sel) ? {} : null) } };
  assert.equal(handlePresentKey(onButton, ctx), false, 'Space presses a focused control, it does not advance');
  assert.equal(s.index, 0);
});

test('U12 present → Present: the stage is a solid plane — no glass, no backdrop blur', () => {
  const c = css('30-present.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/backdrop-filter/.test(c), 'the old .mm-backdrop blur does not survive into Present');
  assert.match(c, /\.pr-stage \{[^}]*background: var\(--pr-bg\)/);
  assert.match(c, /@media \(prefers-reduced-motion: reduce\)/);
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', '30-meeting-mode.css')),
    '30-meeting-mode.css is deleted');
});

test('U12 styles: the summary + Present rules use tokens, no Fraunces', () => {
  const c = css('22-explore-rpt.css');
  const tail = c.slice(c.indexOf('.xrpt-present {'));
  assert.ok(tail.length > 0);
  assert.ok(!/--font-display/.test(tail), 'the one-pager is Hanken Grotesk only');
  assert.ok(!/font-size:\s*[\d.]+px/.test(tail), 'no raw-px type');
});
