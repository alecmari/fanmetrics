'use strict';

// deck-17 · unit P2 — Best post, "Moved more than usual" (The week) and the
// All-artists roster, figure-first.
//
//   · the stage headlines are a few words; logos + numbers, no "Readings
//     compared" / tile-caption paragraphs; sentences sit behind the info mark;
//   · Best post: a thumbnail (or a platform-hue tile), the hero metric, one bar
//     pair with label / track / value in separate columns (no overlap);
//   · same measure, same number: the roster tile prints exactly the change and
//     window of the artist's own week tile, never another artist's base date;
//   · the usual-range marker is a field the deck wrote (passport compare.usual).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const css = (f) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', f), 'utf8');
const D = require('../electron/v2/report/deck');

let M; let V; let F; let A;
test.before(async () => {
  M = await import(url('screens/present/model.js'));
  V = await import(url('screens/present/view.js'));
  F = await import(url('screens/present/slides/figures.js'));
  A = await import(url('screens/present/adapter.js'));
});

// What is on the stage surface: the tooltip sentences and aria-labels removed.
const surface = (html) => html.replace(/<span class="p2-tip">.*?<\/span><\/span>/g, '').replace(/ aria-label="[^"]*"/g, '');
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const ctx = { artistName: 'Elias Thorne', weekText: 'Sep 29 – Oct 5', countText: '3 / 9' };

// ── builder: the usual marker and the window ────────────────────────────────

function passport({ perWeek = 11, lo = -20, hi = 25, median = 4, k = 6, days = 7, delta = 40, pct = 1.4, from = 2658, to = 2698, reason = null, unusual = false, mad = 9 } = {}) {
  return {
    whose: { platform: 'spotify', scope: 'artist' },
    metric: { noun: 'monthly listeners', kind: 'listeners' },
    asOf: { dataDate: '2026-10-03' },
    exact: { precisionRecorded: false },
    period: null,
    compare: {
      from: { n: from, date: '2026-09-26' }, to: { n: to, date: '2026-10-03' }, delta, pct, perWeek, days, reason, unusual,
      usual: { median, lo, hi, k, mad, kind: 'audience', step: 0 },
    },
  };
}

test('P2 builder: a tile carries its window and a usual-range marker built from the passport alone', () => {
  const t = D.tileFrom({ key: 'spotify_ml', label: 'Spotify monthly listeners', latest: 2698, latestText: '2,698', passport: passport() }, { role: 'listeners' });
  assert.equal(t.windowText, '7 days');
  assert.equal(t.pctText, '+1.4%');
  const m = t.marker;
  assert.ok(m, 'a marker');
  assert.equal(m.verdict, 'within');
  assert.equal(m.verdictText, 'Usual');
  assert.ok(m.fromPct < m.atPct && m.atPct < m.toPct, 'the dot sits inside the usual band');
  assert.ok(m.zeroPct > m.fromPct && m.zeroPct < m.toPct, 'zero is inside a band that spans zero');
  assert.match(m.rangeText, /^Usual week: \+4 \(last 6 weeks, .*20 to \+25\)\.$/);
  for (const v of [m.fromPct, m.toPct, m.zeroPct, m.atPct]) assert.ok(v >= 0 && v <= 100);
});

test('P2 builder: above / below the usual range, and no marker when there is no usual or no comparison', () => {
  assert.equal(D.usualMarker(passport({ perWeek: 80, unusual: true })).verdict, 'above');
  assert.equal(D.usualMarker(passport({ perWeek: -90, unusual: true })).verdict, 'below');
  assert.equal(D.usualMarker(passport({ unusual: null })), null, 'no judge verdict: no marker');
  assert.equal(D.usualMarker(passport({ median: null })), null, 'too few weeks for a usual: no marker, nothing invented');
  assert.equal(D.usualMarker(passport({ reason: 'source_changed' })), null);
  const t = D.tileFrom({ key: 'k', label: 'L', latest: 1, latestText: '1', passport: passport({ reason: 'too_little_history', delta: null }) }, { role: 'listeners' });
  assert.equal(t.marker, null);
});

// ── The week: a few words, logos and figures ────────────────────────────────

function weekTile(over = {}) {
  return {
    role: 'listeners', key: 'spotify_ml', label: 'Spotify monthly listeners', value: 2698, noun: 'monthly listeners', valueText: '2,698', platform: 'spotify',
    passportLine: 'Spotify monthly listeners · through Oct 3 · precision not recorded',
    delta: { dir: 'up', text: 'Up 36 (1.4%) since Sep 26 · 7 days earlier', head: 'Up 36 (1.4%)', basis: 'since Sep 26 · 7 days earlier', span: 'over 7 days', pct: 1.4, fromDate: '2026-09-26', days: 7 },
    pctText: '+1.4%', underTenth: false, windowText: '7 days',
    marker: { fromPct: 20, toPct: 70, zeroPct: 40, atPct: 52, verdict: 'within', verdictText: 'Usual', rangeText: 'A usual week moves −20 to +25 (from 6 weeks).' },
    ...over,
  };
}
function weekSlide() {
  return {
    key: 'week', kind: 'week', title: 'The week',
    headline: 'Moved more than usual',
    fullHeadline: 'Moved more than usual: Instagram followers, YouTube subscribers, Twitch followers and 1 more.',
    movers: [
      { platform: 'instagram', label: 'Instagram followers', pctText: '+3.8%', dir: 'up', windowText: '7 days', verdict: 'above', verdictText: 'Above usual' },
      { platform: 'youtube', label: 'YouTube subscribers', pctText: '+3%', dir: 'up', windowText: '7 days', verdict: 'above', verdictText: 'Above usual' },
      { platform: 'twitch', label: 'Twitch followers', pctText: '−2.2%', dir: 'down', windowText: '7 days', verdict: 'below', verdictText: 'Below usual' },
    ],
    moversMore: 1,
    lanesLine: 'Readings compared: Social profiles Sep 28 → Oct 5 · 7 days',
    coverage: { text: '4 sources current (through Oct 3–4) · 14 need a capture · 1 stopped', status: 'partial', chip: '4 current · 14 need a capture · 1 stopped' },
    tiles: [weekTile(), weekTile({ role: 'social', platform: 'tiktok', label: 'TikTok followers · @eliasthornemusic', valueText: '88,299', pctText: '+0.2%', windowText: '7 days', marker: null })],
    missingTiles: [],
  };
}

test('P2 The week: a three-word headline, movers as logos, figure cards, sentences behind the info mark', () => {
  const html = F.SLIDES.week(weekSlide(), ctx);
  const words = plain(html.match(/<h2[^>]*>(.*?)<\/h2>/)[1]).trim();
  assert.equal(words, 'Moved more than usual');
  assert.ok(words.split(' ').length <= 4);
  assert.match(html, /p2-movers/);
  assert.ok((html.match(/p2-mover"/g) || []).length === 3, 'one logo chip per mover');
  assert.match(html, /p2-more|is-more">\+1 more/);
  assert.match(html, /\+1\.4%/);
  assert.match(html, /2,698/);
  assert.match(html, />7 days</, 'the window is on the card');
  assert.match(html, /p2-mk-band/, 'the usual-range marker is drawn');
  assert.ok(!/Readings compared:\s*<\/(p|span)>/.test(html));
  // The long sentences exist only inside the info tooltip.
  const outside = surface(html);
  assert.ok(!/Readings compared/.test(outside), 'lanes line is not on the stage surface');
  assert.ok(!/need a capture · 1 stopped\./.test(outside));
  assert.match(html, /Readings compared/, 'but it is still there behind the info mark');
  assert.ok(!/<p class="pr-sub/.test(html), 'no sub-paragraphs');
});

test('P2 The week: a steady week has no movers row', () => {
  const s = { ...weekSlide(), headline: 'A steady week', movers: [], moversMore: 0 };
  const html = F.SLIDES.week(s, ctx);
  assert.ok(!/p2-movers/.test(html));
  assert.match(html, /A steady week/);
});

test('P2 The week: under "Moved more than usual" only above/below movers with a figure; none → a calm line', () => {
  const usual = { platform: 'tiktok', label: 'TikTok followers', pctText: '+0.2%', dir: 'up', windowText: '7 days', verdict: 'within', verdictText: 'Usual' };
  const noVerdict = { platform: 'apple', label: 'Apple Music plays', pctText: '+10.4%', dir: 'up', windowText: '28 days', verdict: null, verdictText: null };
  const figureless = { platform: 'spotify', kind: 'release', label: '“September (feat. Ava Lindqvist)” on Spotify', pctText: null, verdict: null };
  const above = weekSlide().movers[0];
  const html = F.SLIDES.week({ ...weekSlide(), movers: [above, usual, noVerdict, figureless], moversMore: 0 }, ctx);
  const row = html.match(/<ul class="p2-movers"[\s\S]*?<\/ul>/)[0];
  assert.equal((row.match(/p2-mover"/g) || []).length, 1, 'only the above-usual mover');
  assert.ok(!/September/.test(row), 'a figureless chip is dropped');
  assert.ok(!/>Usual</.test(row), 'no "Usual" chip under the heading');
  assert.match(row, /Above usual/);
  const calm = F.SLIDES.week({ ...weekSlide(), headline: 'A steady week', movers: [usual, figureless], moversMore: 0, calmText: 'Nothing moved outside the usual range' }, ctx);
  assert.ok(!/p2-movers/.test(calm));
  assert.match(calm, /class="p2-calm">Nothing moved outside the usual range</);
});

// ── roster: same measure, same number ───────────────────────────────────────

function rosterRow(id, name, weekText, tiles, extra = {}) {
  return {
    artistId: id, name,
    deck: {
      ok: true, artistName: name, week: { from: '2026-09-29', to: '2026-10-05', days: 7, text: weekText },
      slides: [{ key: 'cover', kind: 'cover', title: 'Cover', artistName: name }, { ...weekSlide(), tiles: tiles.map((t) => weekTile(t)) }, { key: 'sources', kind: 'sources', title: 'Sources and limits', standing: [], notes: [], skipped: [], throughGroups: [] }],
      notes: {},
      roster: {
        artistName: name,
        tiles: tiles.map((t) => ({ role: t.role || 'listeners', platform: t.platform || 'spotify', label: t.label || 'Spotify monthly listeners', pctText: t.pctText, underTenth: false, valueText: t.valueText, dir: t.dir || 'up', deltaText: t.delta ? t.delta.text : 'Up 36', windowText: t.windowText, days: 7, marker: t.marker || null })),
        week: { from: '2026-09-29', to: '2026-10-05' }, series: [],
        closing: '4 unusual moves this week; 4 sources current (through Oct 3–4) · 14 need a capture · 1 stopped.',
        unusualChip: '4 unusual moves',
        ...extra,
      },
    },
  };
}

test('P2 roster: each tile says exactly what the artist’s own week slide says (one window per measure)', () => {
  const max = rosterRow('a', 'Elias Thorne', 'Sep 29 – Oct 5', [{ pctText: '+1.4%', valueText: '2,698', windowText: '7 days', delta: weekTile().delta }]);
  const kit = rosterRow('b', 'Delia Marsh', 'Oct 1–7', [{ pctText: '−0.2%', valueText: '6,600', platform: 'facebook', label: 'Facebook followers · DeliaMarshMusic', role: 'social', dir: 'down', windowText: '9 days', delta: { dir: 'down', text: 'Down 10 since Sep 28 · 9 days earlier', head: 'Down 10', days: 9 } }]);
  const order = M.buildRunningOrder({ mode: 'roster', decks: [
    { artistId: 'a', name: 'Elias Thorne', result: { state: 'ok', deck: max.deck } },
    { artistId: 'b', name: 'Delia Marsh', result: { state: 'ok', deck: kit.deck } },
  ] });
  const ov = order.slides[0].slide.overview;
  const wkTile = (deck) => deck.slides.find((s) => s.kind === 'week').tiles[0];
  assert.equal(ov.rows[0].tiles[0].pctText, wkTile(max.deck).pctText, 'Elias: roster = week slide');
  assert.equal(ov.rows[0].tiles[0].windowText, wkTile(max.deck).windowText);
  assert.equal(ov.rows[0].tiles[0].pctText, '+1.4%', 'not the old shared-base +0.8% over 4 days');
  assert.equal(ov.rows[1].tiles[0].state, 'missing', 'Delia has no Spotify tile here: quiet, never a 0');
  assert.equal(ov.rows[1].tiles[1].pctText, '−0.2%');
  assert.equal(ov.rows[1].tiles[1].windowText, '9 days', 'Delia keeps her own window');
  assert.ok(!/sharedBase|baseDate/.test(JSON.stringify(ov)), 'no shared base date');
  const html = F.SLIDES.roster(order.slides[0].slide, ctx);
  assert.match(html, /\+1\.4%/);
  assert.match(html, />9 days</);
  assert.match(html, /4 unusual moves/);
  assert.match(html, /Weeks differ/);
  const outside = surface(html);
  assert.ok(!/Weeks differ:/.test(outside), 'the sentence is behind the info mark; the chip is two words');
  assert.ok(!/sources current/.test(outside), 'the closing sentence is behind the info mark');
  assert.ok(!/<p class="pr-sub/.test(html));
  assert.ok((html.match(/fk-logo/g) || []).length >= 2, 'logos carry the platforms');
});

// ── Best post ───────────────────────────────────────────────────────────────

function bestPost(over = {}) {
  return {
    key: 'best-post', kind: 'best-post', title: 'Best post', headline: 'Best post',
    kickerText: 'Facebook video · ~Oct 3', ageText: '2 days old', unitWord: 'views', ratioBig: '1.7×',
    heroText: '522', ratioText: '1.7× usual', reference: 'Facebook video, ~Oct 3', caption: 'song of rivers #pixel #arcadian #fyp',
    bars: {
      unit: 'views',
      rows: [{ key: 'usual', label: 'Usual video', value: 303, valueText: '303', pct: 58 }, { key: 'post', label: 'This video', value: 522, valueText: '522', pct: 100 }],
      range: null,
    },
    infoLines: ['Views at 2 days old, compared with 7 earlier Facebook videos at the same age.', 'Usual ≈ 303 views at 2 days.', 'Best post is the highest same-age ratio of the week (one rule, everywhere).'],
    posts: [{ postId: 'p1', platform: 'facebook', basePlatform: 'facebook', typeKind: 'video', typeWord: 'Video', coverUrl: 'https://cdn.example/x.jpg', captionLead: 'song of rivers #pixel…', ...(over.post || {}) }],
    ...over.slide,
  };
}

test('P2 Best post: figure-first — hero number, ratio chip, one bar pair, no sentences on the stage', () => {
  const html = F.SLIDES['best-post'](bestPost(), ctx);
  assert.match(html, /class="bp-hero n">522</);
  assert.match(html, /1\.7×<span> usual/);
  assert.equal((html.match(/class="bp-row"/g) || []).length, 2, 'a bar pair');
  assert.match(html, /Usual video/); assert.match(html, /This video/);
  // Labels and values live in their own grid columns (the old slide overlapped them).
  assert.ok(!/pr-ev-label|pr-ev-dot-label|pr-ev-tick-label/.test(html), 'the absolutely-positioned evidence labels are gone');
  const g = css('31-present-figures.css');
  assert.match(g, /\.bp-row\s*{[^}]*grid-template-columns:\s*calc\(21 \* var\(--pr-sh\)\) minmax\(0, 1fr\) calc\(15 \* var\(--pr-sh\)\)/);
  // Honesty behind the info mark, not in paragraphs.
  const outside = surface(html);
  assert.ok(!/compared with 7 earlier/.test(outside));
  assert.ok(!/one rule, everywhere/.test(outside));
  assert.match(html, /compared with 7 earlier Facebook videos/);
  assert.ok(!/<p class="pr-sub/.test(html));
});

test('P2 Best post: a warmed cover is drawn over the logo tile; a missing one is never blank', () => {
  const withCover = F.SLIDES['best-post'](bestPost({ post: { coverSrc: 'sa-cover://abc' } }), ctx);
  assert.match(withCover, /<img class="bp-img" src="sa-cover:\/\/abc"/);
  assert.match(withCover, /data-cover="on"/);
  const raw = F.SLIDES['best-post'](bestPost({ post: { coverSrc: 'https://cdn.example/x.jpg' } }), ctx);
  assert.ok(!/<img/.test(raw), 'a raw CDN url never reaches an <img>');
  assert.match(raw, /data-cover="off"/);
  assert.ok(!/bp-fallback-words/.test(raw), 'the caption is not said twice');
  const noCap = F.SLIDES['best-post'](bestPost({ slide: { caption: null }, post: { coverSrc: 'https://cdn.example/x.jpg' } }), ctx);
  assert.match(noCap, /bp-fallback-words">song of rivers/);
  assert.match(raw, /fk-logo/);
});

test('P2 Best post: the adapter warms the best post’s cover like any other post cover', () => {
  const deck = { slides: [bestPost()] };
  assert.deepEqual(A.collectCoverUrls(deck), ['https://cdn.example/x.jpg']);
  const out = A.applyCoverSrc(deck, new Map([['https://cdn.example/x.jpg', 'sa-cover://k']]));
  assert.equal(out.slides[0].posts[0].coverSrc, 'sa-cover://k');
});

test('P2 view: the three slides are registered and render through the stage', () => {
  for (const k of ['best-post', 'week', 'roster']) assert.ok(V.SLIDE_KINDS.includes(k), k);
  const order = { slides: [{ key: 'best-post', artistId: null, artistName: 'Elias Thorne', weekText: 'Sep 29 – Oct 5', chapter: 0, posInChapter: 1, chapterLen: 1, slide: bestPost() }], chapters: [], total: 1 };
  const html = V.renderStage({ order, notesFor: () => [] }, { index: 0, theme: 'dark', status: 'ready' }, {});
  assert.match(html, /class="bp-hero n">522</);
  assert.ok(!/NaN|undefined/.test(html));
});

// ── CSS discipline ──────────────────────────────────────────────────────────

test('P2 css: stage units only, no px, no blur or glass, every colour a token', () => {
  const c = css('31-present-figures.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/\d\s*px\b/.test(c.replace(/999px/g, '')), 'no pixel sizes (999px is the pill radius)');
  assert.ok(!/backdrop-filter|blur\(|linear-gradient|radial-gradient/.test(c), 'no glass, no gradients');
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(c), 'no hex colours');
  assert.ok(!/await\s/.test(fs.readFileSync(path.join(ROOT, 'renderer/social/screens/present/slides/figures.js'), 'utf8').replace(/\/\/.*$/gm, '')), 'no top-level await');
});

test('P2 The week: a mover carries its change, window and above-usual marker', () => {
  const s = { ...weekSlide(), movers: [{ platform: 'instagram', label: 'Instagram followers', pctText: '+3.1%', dir: 'up', windowText: '7 days', verdict: 'above', verdictText: 'Above usual' }], moversMore: 0 };
  const html = F.SLIDES.week(s, ctx);
  assert.match(html, /p2-mover-pct[^>]*>.*\+3\.1%/);
  assert.match(html, /7 days/);
  assert.match(html, /Above usual/);
});
