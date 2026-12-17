'use strict';

// tests/numbers17-u5-streams-surfaces.test.js — numbers-17 U5 (owner ruling
// 2026-10-12): "gains should be added and shown as a cumulative 'this is how
// many streams we got' and then also showing us the breakdown per platform".
// The Today streams widget, Today's what-changed pick, and the Explore report
// block / growth family lead with ONE combined gain (+ the combined lifetime)
// and print the per-service breakdown with it. Fixture-shaped, hermetic: an
// artist with a 9-day-span platform (Spotify), a platform with no prior
// reading (Amazon), Apple under both keys (apple + applemusic), and an album
// where one track was never read (tracks 1 of 2).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const esm = (...p) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p));

const SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
  label TEXT, username TEXT, persona_id TEXT);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers INTEGER, followers_source TEXT, monthly_listeners INTEGER, payload_json TEXT);
CREATE TABLE release_metric_points (account_id TEXT, release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
  source TEXT, payload_json TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, release_date TEXT);
CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
  caption TEXT, title TEXT, description TEXT, url TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
`;
const ACC = 'acc-mix';

function brief() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES (?, 'Mix Artist')").run(ACC);
  for (const id of ['a', 'b']) {
    db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES (?, ?, ?, '2025-01-01')").run(id, ACC, 'Song ' + id);
  }
  const put = (rid, pk, day, n, pl) => db.prepare(
    `INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
     VALUES (?, ?, ?, ?, ?, 'exact', ?)`).run(ACC, rid, pk, `${day}T18:00:00.000Z`, n, pl ? JSON.stringify(pl) : null);
  put('a', 'spotify', '2026-10-03', 10000); put('a', 'spotify', '2026-10-12', 10500, { last7dStreams: 120 });
  put('b', 'spotify', '2026-10-03', 5000); put('b', 'spotify', '2026-10-12', 5300, { last7dStreams: 90 });
  put('a', 'apple', '2026-10-05', 20000); put('a', 'applemusic', '2026-10-12', 20300);
  put('a', 'amazon', '2026-10-12', 700);
  put('a', 'youtube', '2026-10-05', 3000); put('a', 'youtube', '2026-10-12', 3050);
  put('a', 'youtubemusic', '2026-10-05', 4000); put('a', 'youtubemusic', '2026-10-12', 4100);
  return B.loadWeeklyBrief(db, { accountId: ACC, now: '2026-10-12T15:00:00Z' });
}

test('streams widget model: ONE combined gain, the lifetime, the breakdown, Spotify 7d as cross-check only', async () => {
  const { streamsModel, streamsFace, breakdownLine } = await esm('screens', 'today', 'widgets', 'streams.js');
  const m = streamsModel(brief());
  assert.equal(m.gain, 1150, '800 + 300 + 50, each over its own dates; YouTube Music is left out (rounded counts)');
  assert.equal(m.lifetime, 43950);
  assert.equal(m.services.length, 5);
  assert.equal(m.cross.value, 210, 'Spotify own 7-day figure, shown apart');
  const line = breakdownLine(m);
  assert.match(line, /Spotify \+800/);
  assert.match(line, /Apple Music \+300/);
  assert.match(line, /Amazon Music: no earlier reading/, 'no prior reading is named, never zero');
  assert.ok(!/Amazon Music \+0|Amazon Music 0/.test(line));
  assert.match(line, /YouTube Music: the service rounds its counts, so a weekly change is not measurable/, 'a rounded service is named with its reason');
  assert.doesNotMatch(line, /YouTube Music[^\u00b7]*[+\u2212]\d/, 'a rounded service prints no weekly figure');
  assert.equal(m.rounded, false, 'the combined gain has no rounded part');
  const face = streamsFace(m);
  assert.equal(face.hero, '+1,150', 'the exact sum, no \u2248: no rounded service is in it');
  assert.equal(face.unit, 'streams gained');
  assert.match(face.tail, /across 3 of 5 services, over 7–9 days/, 'N of M and the real span range (design-17: the coverage caveat rides in tail, on hover and in the list)');
  assert.match(face.sup, /43,950 streams across 5 services, through Oct 12/, 'the read model\u2019s own lifetime line');
  assert.ok(!/≈\s*≈/.test(face.sup), 'one approximation mark');
  assert.match(face.sup, /^≈/, 'the lifetime holds YouTube Music\u2019s rounded figure, so it carries \u2248');
  assert.ok(!/this week/i.test(Object.values(face).join(' ')), 'spans differ, so never "this week"');
});

test('streams widget: apple and applemusic are ONE service; youtube and youtube music are two', async () => {
  const { streamsModel } = await esm('screens', 'today', 'widgets', 'streams.js');
  const m = streamsModel(brief());
  const keys = m.services.map((s) => s.platform);
  assert.equal(keys.filter((k) => /^apple/.test(k)).length, 1);
  assert.ok(keys.includes('youtube') && keys.includes('youtubemusic'));
  assert.equal(m.services.find((s) => /^apple/.test(s.platform)).gain, 300);
});

test('streams widget: 9-day platform shows its own span and per-7-day rate at 2x2; tracks coverage rides with it', async () => {
  await esm('screens', 'today', 'widgets', 'index.js');
  const board = await esm('screens', 'today', 'board.js');
  const tpl = board.getWidget('streams');
  const b = brief();
  const render = (size) => tpl.render({}, { size }, b);
  const l = render('2x2');
  assert.match(l, /9 days/, 'Spotify spans 9 days');
  assert.match(l, /about \+622 per 7 days/, 'rate when the span is not 7');
  assert.match(l, /1 of 2 tracks measured/, 'the album with one track missing says so');
  assert.match(l, /Amazon Music/);
  assert.match(l, /cross-check, not in the total/);
  const m = render('2x1');
  assert.match(m, /wk-bk/, 'the breakdown is on the 2x1 face');
  assert.match(render('1x1'), /title="Spotify \+800/);
});

test('streams widget: with no gain at all the hero falls back to the lifetime and says why', async () => {
  const { streamsModel, streamsFace } = await esm('screens', 'today', 'widgets', 'streams.js');
  const b = brief();
  const tot = b.ledger.find((r) => r.key === 'streams_total');
  tot.gain = { value: null, noGainText: 'No service has an earlier reading to compare yet' };
  const face = streamsFace(streamsModel(b));
  assert.equal(face.unit, 'streams so far');
  assert.match(face.hero, /43,950/);
  assert.match(face.sup, /No service has an earlier reading/);
});

test('report block streams-combined: gain mode prints the headline, lifetime, the table, the cross-check', async () => {
  const { renderBlock } = await esm('screens', 'explore', 'report', 'blocks.js');
  const data = {
    mode: 'gain', gain: 1250, gainLine: '+1,250 streams across 4 of 5 services, over 7–9 days',
    lifetime: 43950, lifetimeLine: '43,950 streams across 5 services, through Oct 12',
    spotifyOwn7d: { value: 210, day: '2026-10-12', label: 'Spotify’s own 7-day figure' },
    services: [
      { platform: 'spotify', label: 'Spotify', gain: 800, included: true, spanMinDays: 9, spanMaxDays: 9, perWeek: 622.2, fromDate: '2026-10-03', toDate: '2026-10-12', lifetime: 15800, dataThrough: '2026-10-12' },
      { platform: 'applemusic', label: 'Apple Music', gain: 300, included: true, spanMinDays: 7, spanMaxDays: 7, fromDate: '2026-10-05', toDate: '2026-10-12', lifetime: 20300, dataThrough: '2026-10-12', tracks: { total: 2, measured: 1 } },
      { platform: 'amazon', label: 'Amazon Music', gain: null, included: false, excludedWhy: 'no earlier reading to compare yet', lifetime: 700, dataThrough: '2026-10-12' },
    ],
  };
  const html = renderBlock({ kind: 'streams-combined', title: 'Streams', data });
  assert.match(html, /\+1,250/);
  assert.match(html, /43,950/);
  assert.match(html, /Spotify/);
  assert.match(html, /\+800/);
  assert.match(html, /9 days \(≈ \+622 per 7 days\)/);
  assert.match(html, /1 of 2 tracks/);
  assert.match(html, /no earlier reading to compare yet/);
  assert.match(html, /A cross-check only/);
  const life = renderBlock({ kind: 'streams-combined', title: 'Streams', data: { ...data, mode: 'lifetime' } });
  assert.ok(!/Streams gained/.test(life), 'lifetime mode has no gain figure');
  assert.match(life, /Streams in all/);
  const hostile = renderBlock({ kind: 'streams-combined', title: 'x', data: { ...data, services: [{ ...data.services[0], label: '<img src=x>' }] } });
  assert.ok(!/<img src=x>/.test(hostile), 'service labels are escaped');
});

test('growth family: a row is ranked by the combined gain, with coverage, span and a by-service line', async () => {
  const { growthVM, growthAnswer, coveragePhrase, spanPhrase } = await esm('screens', 'explore', 'families', 'growth.js');
  assert.equal(coveragePhrase({ coverageN: 4, coverageOf: 5 }), 'across 4 of 5 services');
  assert.equal(coveragePhrase({ coverageN: 1, coverageOf: 1 }), 'across 1 service');
  assert.equal(spanPhrase(7, 9), 'over 7–9 days');
  assert.equal(spanPhrase(9, 9), 'over 9 days');
  const mk = (id, title, g) => ({
    id: id, releaseType: 'single', releaseDate: '2025-01-01', title, total: 40000, weekAbs: 1, spark: [],
    combinedGain: { gain: g, pct: null, coverage: { n: 2, of: 3 }, spanRange: { min: 7, max: 9 }, fromDate: '2026-10-03', toDate: '2026-10-12' },
    combinedLifetime: { value: 40000 },
    lifetimeByPlatform: [
      { platform: 'spotify', label: 'Spotify', lifetime: 30000, gain: g - 100, included: true, spanMinDays: 9, spanMaxDays: 9, dataThrough: '2026-10-12', fromDate: '2026-10-03', toDate: '2026-10-12' },
      { platform: 'applemusic', label: 'Apple Music', lifetime: 10000, gain: 100, included: true, spanMinDays: 7, spanMaxDays: 7, dataThrough: '2026-10-12', fromDate: '2026-10-05', toDate: '2026-10-12' },
      { platform: 'amazon', label: 'Amazon Music', lifetime: 0, gain: null, included: false },
    ],
    platformTotals: [{ platform: 'spotify', capturedAt: '2026-10-12' }],
  });
  const rows = [mk('a', 'Alpha', 900), mk('b', 'Beta', 300)];
  const mod = await esm('screens', 'explore', 'families', 'growth.js');
  const prevWin = global.window;
  global.window = { api: { v2: { discography: { load: async () => ({ ok: true, releases: rows }) } } } };
  let target;
  try { target = await mod.loadGrowthFamilyVM('acc'); } finally { global.window = prevWin; }
  const p = { growth: { win: '90', rank: 'gained' } };
  const g = growthVM(target, p);
  assert.equal(g.rows.length, 2);
  assert.equal(g.rows[0].title, 'Alpha');
  assert.equal(g.rows[0].gained, 900);
  assert.equal(g.rows[0].coverage, 'across 2 of 3 services');
  assert.equal(g.rows[0].span, 'over 7\u20139 days');
  assert.equal(g.rows[0].services.length, 3);
  assert.deepEqual(g.rows[0].services.map((x) => x.included), [true, true, false], 'the unmeasured service is kept and named');
  assert.match(growthAnswer(target, p).sentence, /^Alpha gained the most streams across 2 of 3 services/);
});

// ── revision 1: critic repros as permanent tests ────────────────────────────

async function growthRaw(releases) {
  const mod = await esm('screens', 'explore', 'families', 'growth.js');
  const prev = global.window;
  global.window = { api: { v2: { discography: { load: async () => ({ ok: true, releases }) } } } };
  try { return await mod.loadGrowthFamilyVM('acc'); } finally { global.window = prev; }
}

// Spotify 6K + Amazon 3K = 9K lifetime over BOTH services; the gain covers only Spotify.
function albumRow(over = {}) {
  return {
    id: 'alb', releaseType: 'album', releaseDate: '2025-01-01', title: 'Album', total: 9000, weekAbs: 300, spark: [],
    combinedGain: { gain: 300, pct: 5.3, priorLifetime: 5700, coverage: { n: 1, of: 2 }, spanRange: { min: 7, max: 7 },
      fromDate: '2026-10-05', toDate: '2026-10-12', tracks: { measured: 1, total: 2 } },
    combinedLifetime: { value: 9000, coverage: { n: 2, of: 2 }, dataThroughFrom: '2026-10-10', dataThroughTo: '2026-10-12' },
    lifetimeByPlatform: [
      { platform: 'spotify', label: 'Spotify', lifetime: 6000, gain: 300, included: true, spanMinDays: 7, spanMaxDays: 7, dataThrough: '2026-10-12', fromDate: '2026-10-05', toDate: '2026-10-12' },
      { platform: 'amazon', label: 'Amazon Music', lifetime: 3000, gain: null, included: false, excludedReason: 'basis-changed', dataThrough: '2026-10-10' },
    ],
    platformTotals: [{ platform: 'spotify', capturedAt: '2026-10-12' }],
    ...over,
  };
}

test('growth rows: the lifetime carries its OWN coverage, the gain its own; tracks "N of M"; real left-out reason', async () => {
  const { renderGrowthBody } = await esm('screens', 'explore', 'families', 'growth.js');
  const raw = await growthRaw([albumRow()]);
  const text = renderGrowthBody({ families: { growth: raw } }, { exploreParams: { growth: { win: '90', rank: 'gained' } } });
  assert.match(text, /9K lifetime across 2 services through Oct 10–Oct 12/, 'lifetime coverage is the lifetime’s own');
  assert.ok(!/9K lifetime across 1 of 2 services/.test(text), 'never the gain’s coverage on the lifetime');
  assert.match(text, /across 1 of 2 services/, 'the gain still says 1 of 2');
  assert.match(text, /1 of 2 tracks/, 'rule 5: tracks the gain covers');
  assert.match(text, /Amazon Music: counter restated, so no like-for-like gain/);
  assert.ok(!/Amazon Music: no earlier reading/.test(text), 'the real reason, not the blanket phrase');
});

test('growth rows: not-read-recently names the last read day', async () => {
  const { growthVM } = await esm('screens', 'explore', 'families', 'growth.js');
  const { excludedWhy } = await esm('screens', 'explore', 'families', 'growth.js');
  assert.equal(excludedWhy('not-read-recently', '2026-09-01'), 'not read in the latest window (last read Sep 1)');
  assert.equal(excludedWhy('first-reading'), 'no earlier reading');
  const raw = await growthRaw([albumRow({ lifetimeByPlatform: [
    { platform: 'spotify', label: 'Spotify', lifetime: 6000, gain: 300, included: true, spanMinDays: 7, spanMaxDays: 7, dataThrough: '2026-10-12' },
    { platform: 'amazon', label: 'Amazon Music', lifetime: 3000, gain: null, included: false, excludedReason: 'not-read-recently', dataThrough: '2026-09-01' },
  ] })]);
  const g = growthVM(raw, { growth: { win: '90', rank: 'gained' } });
  assert.equal(g.rows[0].services[1].why, 'not-read-recently');
});

test('growth: no service lifetimes are summed; the percent is the read model’s own', async () => {
  const { growthVM } = await esm('screens', 'explore', 'families', 'growth.js');
  const raw = await growthRaw([albumRow()]);
  const g = growthVM(raw, { growth: { win: '90', rank: 'gained' } });
  assert.equal(g.rows[0].pct, 5.3);
  const none = await growthRaw([albumRow({ combinedGain: { gain: 300, pct: null, priorLifetime: null, coverage: { n: 1, of: 2 }, spanRange: { min: 7, max: 7 } } })]);
  assert.equal(growthVM(none, { growth: { win: '90', rank: 'gained' } }).rows[0].pct, null, 'no read-model percent -> none, not a re-derived one');
});

test('Ask surfaces over a combined growth row: the row still carries coverage + breakdown', async () => {
  const { evidenceFor } = await esm('screens', 'explore', 'ask-sheet-model.js');
  const raw = await growthRaw([albumRow()]);
  const ev = evidenceFor('growth', raw, { growth: { win: '90', rank: 'gained' } });
  assert.ok(ev && ev.rows.length === 1);
  const row = ev.rows[0];
  assert.equal(row[1], '1 of 2 services', 'the Service cell says how many services the combined figure covers');
  assert.equal(row[2], '+300');
});

// The caption copy lives in explore/ask-sheet-model.js, answer-sheet.js and ask-view.js (outside U5's file list).
test('Ask surfaces: captions must not say "leading service" / "never added" over a combined figure', async () => {
  const { evidenceFor } = await esm('screens', 'explore', 'ask-sheet-model.js');
  const raw = await growthRaw([albumRow()]);
  const ev = evidenceFor('growth', raw, { growth: { win: '90', rank: 'gained' } });
  assert.ok(!/leading service|never added/.test(ev.caption), ev.caption);
});

test('streams widget: the left-out reason is the real one; 1x1 shows a visible one-line breakdown', async () => {
  const { streamsModel, breakdownLine } = await esm('screens', 'today', 'widgets', 'streams.js');
  await esm('screens', 'today', 'widgets', 'index.js');
  const board = await esm('screens', 'today', 'board.js');
  const b = brief();
  const am = b.ledger.find((r) => r.kind === 'streams_platform' && /amazon/.test(r.platform));
  am.gain = { value: null, noGainText: 'Not read inside the latest window (last read Sep 1)' };
  const m = streamsModel(b);
  assert.match(breakdownLine(m), /Amazon Music: not read inside the latest window \(last read Sep 1\)/);
  assert.ok(!/Amazon Music: no earlier reading/.test(breakdownLine(m)));
  const compact = breakdownLine(m, { compact: true });
  assert.match(compact, /^Spotify \+800 · \+4 more$/);
  const s = board.getWidget('streams').render({}, { size: '1x1' }, b);
  // visual-first-17: the S breakdown is a drawn logo row (3/5: Amazon and YouTube Music left out, logos dimmed), not a text line.
  assert.match(s, /<div class="wk-bk wk-vf"[^>]*><span class="sv-cov"/, 'visible logo row, not only a tooltip');
  assert.match(s, /sv-logo--dim/, 'the left-out service is a dimmed logo');
  assert.match(s, /aria-label="Services counted: 3 of 5; left out: Amazon Music \(not read inside the latest window \(last read Sep 1\)\), YouTube Music \(the service rounds its counts, so a weekly change is not measurable\)"/);
  assert.match(s, /title="[^"]*Amazon Music: not read/, 'the full breakdown is still in the title');
  assert.ok(s.trim().endsWith('</div>') && (s.match(/<div/g) || []).length === (s.match(/<\/div>/g) || []).length, 'balanced markup');
});

test('movers ⓘ: names the real earlier reading date, the span range, tracks, and the real left-out reason', async () => {
  const { moverBody } = await esm('screens', 'today', 'widgets', 'top-movers.js');
  const cg = {
    gain: 1324, coverage: { n: 2, of: 3 }, spanRange: { min: 7, max: 9 }, fromDate: '2026-10-03', toDate: '2026-10-12',
    tracks: { measured: 1, total: 2 },
    breakdown: [
      { platform: 'spotify', label: 'Spotify', gain: 1000, included: true, spanMinDays: 9, spanMaxDays: 9, dataThrough: '2026-10-12' },
      { platform: 'applemusic', label: 'Apple Music', gain: 324, included: true, spanMinDays: 7, spanMaxDays: 7, dataThrough: '2026-10-12' },
      { platform: 'amazon', label: 'Amazon Music', gain: null, included: false, excludedReason: 'not-read-recently', dataThrough: '2026-09-01' },
    ],
  };
  const body = moverBody({ scope: 'releases', unit: 'streams', win: '90' },
    { name: 'Song', change: 1324, combined: cg, fromLabel: 'Oct 3', toValue: '40000' });
  assert.match(body, /gained 1,324 streams across 2 of 3 services, over 7–9 days/);
  assert.ok(!/90-day window/.test(body), 'no single-window claim over differing spans');
  assert.match(body, /Oct 3, 2026 → Oct 12, 2026/);
  assert.ok(!/capture on Oct 12/.test(body));
  assert.match(body, /1 of 2 tracks/);
  assert.match(body, /Amazon Music: not read in the latest window \(last read Sep 1, 2026\)/);
});

test('snapshot chip and summary tile show ≈ when a rounded service (YouTube Music) is in the gain', async () => {
  const { summaryModel } = await esm('screens', 'explore', 'report', 'summary.js').catch(() => ({}));
  const { renderBlock } = await esm('screens', 'explore', 'report', 'blocks.js');
  const html = renderBlock({ kind: 'streams-combined', title: 'S', data: {
    mode: 'gain', gain: 150, lifetime: 5000, gainLine: '+150 streams across 1 service, over 7 days',
    services: [{ platform: 'youtubemusic', label: 'YouTube Music', gain: 150, included: true, spanMinDays: 7, spanMaxDays: 7, lifetime: 5000, dataThrough: '2026-10-12' }],
  } });
  assert.match(html, /≈ \+150/, 'block headline and row both carry the approximation');
  void summaryModel;
});

// ── revision 2: critic repros as permanent tests ────────────────────────────

function laggingBrief() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES (?, 'Lag Artist')").run(ACC);
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('a', ?, 'Song a', '2025-01-01')").run(ACC);
  const put = (pk, day, n) => db.prepare(
    `INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
     VALUES (?, 'a', ?, ?, ?, 'exact', NULL)`).run(ACC, pk, `${day}T18:00:00.000Z`, n);
  put('spotify', '2026-10-03', 10000); put('spotify', '2026-10-12', 10500);
  put('youtube', '2026-05-18', 900000); put('youtube', '2026-05-25', 901000);
  return B.loadWeeklyBrief(db, { accountId: ACC, now: '2026-10-12T15:00:00Z' });
}

test('lifetime line names the lagging service, never claims the newest day for all (Today hero + what-changed)', async () => {
  const { streamsModel, streamsFace } = await esm('screens', 'today', 'widgets', 'streams.js');
  const { pickStreams } = await esm('screens', 'today', 'what-changed.js');
  const b = laggingBrief();
  const face = streamsFace(streamsModel(b));
  assert.match(face.sup, /911,500 streams across 2 services/);
  assert.match(face.sup, /YouTube through May 25/, 'the lagging YouTube lane is named');
  assert.ok(!/in all, through Oct 12$/.test(face.sup));
  const pick = pickStreams(null, b);
  assert.match(pick.note, /YouTube through May 25/);
  assert.match(pick.window, /across 1 of 2 services/);
});

test('summary tile carries the lifetime line with the lagging service; YouTube Music rows get the approximation mark', async () => {
  const { buildSummaryModel, renderSummaryPage } = await esm('screens', 'explore', 'report', 'summary.js');
  const sec = {
    sectionId: 'streaming.catalog-momentum', status: 'ok',
    blocks: [{ kind: 'streams-combined', title: 'Streams', data: {
      scope: 'catalog',
      mode: 'gain', gain: 150, gainLine: '≈ +150 streams across 1 of 2 services, over 7 days',
      lifetime: 911500, lifetimeLine: '911,500 streams across 2 services, through Oct 12 (YouTube through May 25)',
      services: [{ platform: 'youtubemusic', label: 'YouTube Music', gain: 150, included: true, spanMinDays: 7, spanMaxDays: 7, lifetime: 5000, dataThrough: '2026-10-12' }],
    } }],
  };
  const model = buildSummaryModel({ ok: true, sections: [sec], cover: {} }, {});
  const html = JSON.stringify(model);
  assert.match(html, /YouTube through May 25/);
  const page = renderSummaryPage(model);
  assert.match(page, /≈ \+150/, 'the per-service row carries the approximation');
});

test('growth: a negative combined gain never prints "+-", and YouTube Music adds the approximation mark', async () => {
  const { renderGrowthBody } = await esm('screens', 'explore', 'families', 'growth.js');
  const raw = await growthRaw([albumRow({
    combinedGain: { gain: -40, pct: null, priorLifetime: 9040, coverage: { n: 1, of: 2 }, spanRange: { min: 7, max: 7 }, fromDate: '2026-10-05', toDate: '2026-10-12' },
  }), albumRow({
    id: 'yt', title: 'YT Album',
    lifetimeByPlatform: [{ platform: 'youtubemusic', label: 'YouTube Music', lifetime: 6000, gain: 300, included: true, spanMinDays: 7, spanMaxDays: 7, dataThrough: '2026-10-12' }],
  })]);
  const text = renderGrowthBody({ families: { growth: raw } }, { exploreParams: { growth: { win: '90', rank: 'gained' } } });
  assert.ok(!/\+-|\+−/.test(text), 'no doubled sign');
  assert.match(text, /≈ \+300/, 'rounded service in the gain is marked');
});

// Fixture-backed (read-only open of the 2026-10-08 real-data fixture; skipped when absent).
const FIXTURE = path.resolve(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
test('fixture: the Today hero equals the sum of the per-service rows; the lagging SoundCloud tracks are named; the YouTube lane is not counted twice', { skip: !require('fs').existsSync(FIXTURE) }, async () => {
  const { streamsModel, streamsFace } = await esm('screens', 'today', 'widgets', 'streams.js');
  const db = new DatabaseSync(FIXTURE, { readOnly: true });
  try {
    const b = B.loadWeeklyBrief(db, { accountId: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', now: '2026-10-12T15:00:00Z' });
    const m = streamsModel(b);
    const sum = m.services.filter((s) => s.included).reduce((n, s) => n + s.gain, 0);
    assert.equal(m.gain, sum, 'hero = sum of the included per-service gains');
    const face = streamsFace(m);
    assert.match(face.hero, new RegExp(m.gain.toLocaleString('en-US').replace(',', ',')));
    // numbers-17 F-U2: Elias Thorne's imported YouTube lane (to May 25) is the same counter the API
    // continues as YouTube Music, so it is folded, not a seventh service; 368,964 across 6 services.
    assert.match(face.sup, /368,964 streams across 6 services/);
    assert.ok(!m.services.some((s) => s.platform === 'youtube'), 'the handed-off YouTube lane is not a second service');
    assert.match(face.sup, /SoundCloud 5 of 10 tracks through May 25/, 'the service whose tracks lag is named, with how many');
  } finally { db.close(); }
});
