'use strict';
// deck-17 U5: weekly report prints meeting pages from doc.deck after the cover.
// Slide shapes are the REAL ones: posts / followers come from the deck-posts and
// deck-followers builders run on the fixture (tests/fixtures/deck17-u5-real-shapes.json);
// the streaming slides mirror deck.js slideStreaming / slideTrend output.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let Doc;
test.before(async () => { Doc = await import('file://' + path.join(ROOT, 'renderer/social/screens/explore/report/document.js')); });

const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/deck17-u5-real-shapes.json'), 'utf8'));
const svc = (platform, name, gain, extra = {}) => ({
  platform, name, included: gain != null, valueText: gain != null ? '+' + gain : '—', gain,
  spanText: gain != null ? 'over 7 days' : null, throughText: 'through Oct 5', lifetimeText: '1,000',
  statusText: gain != null ? 'New streams between readings' : 'No recent reading', ...extra,
});
const STREAMING = {
  key: 'streaming-platforms', kind: 'streaming-platforms', headline: 'We got 1,881 streams',
  combined: { valueText: '+1,881', line: '1,881 streams across 3 of 4 services', perWeekText: null, coverageText: 'across 3 of 4 services', spanText: 'over 7 days', everySpanIsWindow: true },
  lifetime: { valueText: '2,400,000' },
  spotifyCheck: { text: 'Spotify’s own 7-day figure: 1,700 — a cross-check, not part of the total above.' },
  rows: [svc('spotify', 'Spotify', 1000), svc('apple', 'Apple Music', 600), svc('amazon', 'Amazon Music', 281), svc('youtubemusic', 'YouTube Music', null)],
};
const TREND = { key: 'trend', kind: 'trend', headline: 'Spotify monthly listeners: 9,000', valueText: '9,000', unitLine: 'monthly listeners', startLabel: '8,000 · Sep 7', endLabel: '9,000 · Oct 5',
  points: [{ date: '2026-09-07', value: 8000 }, { date: '2026-09-14', value: 8400 }, { date: '2026-09-21', value: 8700 }, { date: '2026-10-05', value: 9000 }] };

function doc({ preset = 'weekly', slides = null, ok = true, clone = true } = {}) {
  const base = JSON.parse(JSON.stringify(REAL.slides));
  return {
    ok: true,
    cover: { artistName: 'Elias Thorne', preset, windowDays: 7, windowStart: '2026-09-29', windowEnd: '2026-10-05', datasetClock: '2026-10-05', figures: [] },
    atAGlance: null,
    deck: ok ? { ok: true, artistName: 'Elias Thorne', slides: slides || [base[3], { kind: 'sources', title: 'Sources' }, base[0], base[1], base[2], JSON.parse(JSON.stringify(TREND)), JSON.parse(JSON.stringify(STREAMING))] } : null,
    sections: [{ sectionId: 'x', group: 'data', arc: 'data', label: 'X', unit: 'full', status: 'ok', headline: { sentence: 's' }, blocks: [], entities: {}, honesty: { asOf: null, scope: '', sources: [], stale: [], limits: [], orientationTotals: [], methods: [] } }],
  };
}
const render = (d = doc()) => Doc.renderReportDocument(d, { preset: 'weekly' });
const meetingPages = (html) => html.split('data-page-kind="meeting"').slice(1);

test('u5: meeting pages follow the cover in meeting order incl. streaming fallbacks', () => {
  const html = render();
  const kinds = [...html.matchAll(/data-page-kind="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(kinds.slice(0, 7), ['cover', 'meeting', 'meeting', 'meeting', 'meeting', 'meeting', 'meeting']);
  const pos = ['We got 1,881 streams', 'Spotify monthly listeners', '>6 new posts', 'How older posts moved', 'Most-liked comments', 'Followers by platform'].map((t) => html.indexOf(t));
  assert.ok(pos.every((p) => p > 0), JSON.stringify(pos));
  assert.deepEqual([...pos].sort((a, b) => a - b), pos, 'streaming, then posts, then followers');
  assert.ok(!html.includes('>Sources<'));
});

test('u5: streaming page shows combined gain, lifetime, coverage, stacked bar, logos, dimmed excluded service', () => {
  const html = render();
  const p = meetingPages(html).find((x) => x.includes('+1,881'));
  assert.ok(p.includes('Streaming'));
  for (const t of ['across 3 of 4 services', '2,400,000', 'rpt-mtg-stack', 'Spotify', 'Apple Music', 'No recent reading', 'cross-check']) assert.ok(p.includes(t), t);
  assert.equal((p.match(/rpt-mtg-logo--dim/g) || []).length, 1, 'only the excluded service is dimmed');
  assert.equal((p.match(/rpt-mtg-dot--off/g) || []).length, 1, 'one hollow coverage dot');
  assert.match(p, /aria-label="Spotify"/);
});

test('u5: recent posts show figures, deltas, platform names, a warmed thumbnail else a logo tile', () => {
  const slides = JSON.parse(JSON.stringify(REAL.slides));
  Object.assign(slides[0].posts[0].figures[0], { deltaText: '+1.2K', deltaDir: 'up', sinceText: 'since Sep 28' });
  const p = meetingPages(render(doc({ slides }))).find((x) => x.includes('new posts'));
  assert.ok(!p.includes('>facebook_2<') && !p.includes('>instagram<'), 'no raw platform keys');
  assert.ok(p.includes('Views') && p.includes('Likes') && p.includes('Comments'));
  assert.ok(p.includes('522') && p.includes('Facebook') && p.includes('Instagram'));
  assert.equal((p.match(/<img /g) || []).length, 1, 'only the warmed cover is an <img>');
  assert.ok(p.includes('src="sa-cover://abc/1.jpg"'));
  assert.ok(!p.includes('cdn.example'), 'a raw CDN url is never printed');
  assert.ok(p.includes('rpt-mtg-thumb--tile'), 'logo tile for the rest');
  assert.ok(/rpt-mtg-delta--up/.test(p) && p.includes('+1.2K') && p.includes('since Sep 28'), 'delta since the last capture');
});

test('u5: post history draws one line per series with capture dots', () => {
  const p = meetingPages(render()).find((x) => x.includes('How older posts moved'));
  const nSeries = REAL.slides[1].posts.reduce((a, q) => a + q.series.length, 0);
  assert.equal((p.match(/class="rpt-mtg-line"/g) || []).length, nSeries);
  const nPts = REAL.slides[1].posts.reduce((a, q) => a + q.series.reduce((b, s) => b + s.points.length, 0), 0);
  assert.equal((p.match(/<circle [^>]*r="2"/g) || []).length, nPts, 'a dot per stored capture');
  assert.ok(p.includes('was 5.9M on Sep 30') || /was [0-9.]+[KM]? on /.test(p));
});

test('u5: a gap over 10 days breaks the line (runs are not joined)', () => {
  const s = JSON.parse(JSON.stringify(REAL.slides[1]));
  const sr = s.posts[0].series[0];
  const pts = [{ day: '2026-09-01', dayText: 'Sep 1', value: 1, valueText: '1', fx: 0, fy: 0.1 }, { day: '2026-09-02', dayText: 'Sep 2', value: 2, valueText: '2', fx: 0.05, fy: 0.2 },
    { day: '2026-09-20', dayText: 'Sep 20', value: 5, valueText: '5', fx: 0.9, fy: 0.8 }, { day: '2026-09-21', dayText: 'Sep 21', value: 6, valueText: '6', fx: 1, fy: 1 }];
  sr.points = pts; sr.runs = [pts.slice(0, 2), pts.slice(2)]; sr.broken = true;
  s.posts = [s.posts[0]]; s.posts[0].series = [sr];
  const p = meetingPages(render(doc({ slides: [s] })))[0];
  assert.equal((p.match(/<polyline/g) || []).length, 2);
  assert.ok(p.includes('gap over 10 days'));
});

test('u5: comments show quote, likes and author', () => {
  const p = meetingPages(render()).find((x) => x.includes('Most-liked comments'));
  assert.ok(p.includes('This feels like it would play at the end'));
  assert.ok(p.includes('236') && p.includes('kenopsiadraws'));
});

test('u5: followers page shows change bar, usual tick, verdict chip, platform names and dimmed rows', () => {
  const fol = JSON.parse(JSON.stringify(REAL.slides[3]));
  fol.rows[1].dimmed = true; fol.rows[1].barPct = null; fol.rows[1].usualPct = null; fol.rows[1].verdict = null; fol.rows[1].verdictText = null; fol.rows[1].statusText = 'No recent reading';
  const p = meetingPages(render(doc({ slides: [fol] })))[0];
  assert.ok(p.includes('Above usual') && p.includes('Instagram') && p.includes('41,533'));
  assert.ok(p.includes('rpt-mtg-div'), 'diverging change bar');
  assert.ok(/<line x1="[-0-9.]+" y1="0"[^>]+stroke="#16181d"/.test(p), 'usual-week tick');
  assert.ok(p.includes('+1,523') && p.includes('followers') && p.includes('subscribers'));
  assert.ok(p.includes('No recent reading') && p.includes('rpt-mtg-logo--dim'));
  assert.ok(!p.includes('>instagram<'));
});

test('u5: preview carries its own meeting css; the export carries it once', () => {
  const html = render();
  assert.match(html, /<style class="rpt-mtg-css">/);
  const ex = Doc.buildExportHtml(doc(), 'T', { preset: 'weekly' });
  assert.equal((ex.match(/\.rpt-mtg-hero-num\{/g) || []).length, 1);
  assert.ok(!ex.includes('rpt-mtg-css'));
});

test('u5: export never prints a sa-cover url (only a data: image can leave the app)', () => {
  const ex = Doc.buildExportHtml(doc(), 'T', { preset: 'weekly' });
  assert.ok(!ex.includes('sa-cover://'));
});

test('u5: non-weekly preset or missing deck gets no meeting pages', () => {
  assert.ok(!Doc.renderReportDocument(doc({ preset: 'release' }), { preset: 'release' }).includes('data-page-kind="meeting"'));
  assert.ok(!Doc.renderReportDocument(doc({ ok: false }), { preset: 'weekly' }).includes('data-page-kind="meeting"'));
});

test('u5: values are escaped', () => {
  const slides = JSON.parse(JSON.stringify(REAL.slides));
  slides[0].posts[0].caption = '<b>Reel</b>';
  slides[0].posts[0].platformName = '<i>x</i>';
  const html = render(doc({ slides }));
  assert.ok(!html.includes('<b>Reel</b>') && !html.includes('<i>x</i>'));
  assert.ok(html.includes('&lt;b&gt;Reel&lt;/b&gt;'));
});

test('u5: roster decks print in the order given (artist order follows the model)', () => {
  const d = doc();
  const mk = (name) => ({ ok: true, artistName: name, slides: [JSON.parse(JSON.stringify(REAL.slides[3]))] });
  d.decks = [mk('Elias Thorne'), mk('Delia Marsh')];
  const html = render(d);
  assert.ok(html.indexOf('Followers · Elias Thorne') > 0 && html.indexOf('Followers · Elias Thorne') < html.indexOf('Followers · Delia Marsh'));
});

test('u5: per-service top-songs drill-downs are not printed; the combined ranking is', () => {
  const slides = [
    { kind: 'top-songs', mode: 'combined', platform: null, headline: 'Top songs combined', rows: [{ rank: 1, title: 'Song A', valueText: '+500', value: 500, basisText: '500 streams across 2 of 2 services', breakdown: [{ platform: 'spotify', name: 'Spotify', gain: 300 }, { platform: 'apple', name: 'Apple Music', gain: 200 }] }] },
    { kind: 'top-songs', mode: 'same-source', platform: 'spotify', headline: 'Top songs on Spotify', rows: [] },
  ];
  const html = render(doc({ slides }));
  assert.ok(html.includes('Top songs combined') && html.includes('Song A') && !html.includes('Top songs on Spotify'));
});
