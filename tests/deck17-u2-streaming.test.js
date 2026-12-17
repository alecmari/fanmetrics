'use strict';

// deck-17 U2 — the streaming slides of the weekly deck in the meeting order
// (electron/v2/report/deck-streaming.js + screens/present/slides/streaming.js).
// Real-fixture checks on a private COPY of the frozen 2026-10-08 fixture
// (Elias Thorne a622d8bb…, Delia Marsh 5e92973e…); skips when it is absent.
//
//   · the combined gain equals the sum of the included per-service gains;
//   · the cumulative total exists only on dates every included service has a
//     stored reading within 7 days of (nothing carried forward);
//   · "this week" is written only when every span is exactly the window;
//   · songs carry baseline fields (a baseline only with enough prior weeks);
//   · the renderer escapes values and prints a dash, never 0, for a missing one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const skip = fs.existsSync(FIXTURE) ? false : 'the frozen fixture is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const SECTIONS = ['period.what-changed', 'streaming.totals-trends', 'streaming.catalog-momentum'].map((sectionId) => ({ sectionId, params: {} }));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'deck17-u2-'));
let db = null;
let DS = null;
let WS = null;
const built = {};

if (!skip) {
  const copy = path.join(TMP, 'f.sqlite');
  fs.copyFileSync(FIXTURE, copy);
  fs.chmodSync(copy, 0o644);
  db = new DatabaseSync(copy);
  const connPath = require.resolve('../electron/v2/db/connection.js');
  require.cache[connPath] = {
    id: connPath, filename: connPath, loaded: true,
    exports: { initDatabase: () => db, getDb: () => db, getDatabasePath: () => copy, checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {} },
  };
  DS = require('../electron/v2/report/deck-streaming');
  WS = require('../electron/v2/read-models/presentation/weekly-streams');
  const { composeReport } = require('../electron/v2/report/compose');
  const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
  for (const id of [MAX, DELIA]) {
    const doc = composeReport({ preset: 'weekly', accountId: id, window: { days: 7 }, sections: SECTIONS });
    const brief = loadWeeklyBrief(db, { accountId: id, now: '2026-10-12T15:00:00Z' });
    built[id] = { doc, brief, slides: DS.build(db, doc, brief, { accountId: id }) };
  }
} else {
  // The synthetic-lane tests below need only the module's pure helpers
  // (serviceSeries, buildSpike), not the fixture: load it so they still run.
  DS = require('../electron/v2/report/deck-streaming');
}
test.after(() => {
  try { if (db) db.close(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const kindsOf = (id) => built[id].slides.map((s) => s.kind);
const pick = (id, kind) => built[id].slides.find((s) => s.kind === kind);

test('contract · build returns the four kinds in order, each a slide or a titled skip', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    assert.deepEqual(kindsOf(id), ['stream-total', 'stream-cumulative', 'stream-weekly-spike', 'stream-songs']);
    for (const s of built[id].slides) {
      if (s.skip) assert.ok(s.title && typeof s.skip === 'string', 'a skip carries a title and a reason');
      else assert.ok(s.key === s.kind && s.title);
    }
  }
});

test('stream-total · combined gain equals the sum of the included per-service gains (Elias)', { skip }, () => {
  const t = pick(MAX, 'stream-total');
  assert.ok(!t.skip, t.skip);
  const sum = t.segments.filter((g) => g.included).reduce((a, g) => a + g.gain, 0);
  assert.equal(t.combined.figure, sum);
  assert.equal(t.hero.figure, sum);
  // The catalog's own pooled lanes give the same figure (one definition).
  const data = DS.loadLanes(db, MAX, built[MAX].brief.week.to);
  const pooled = WS.weeklyStreamsChange(data.lanes, { windowDays: 7, owners: Array.from(data.byRelease.keys()) });
  assert.equal(pooled.combined.gain, sum);
  assert.equal(t.lifetime.figure, pooled.lifetimeTotal.value);
});

test('stream-total · segments carry platform, gain, colour token, included flag; shares add to 1', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const t = pick(id, 'stream-total');
    assert.ok(t.segments.length > 0);
    for (const g of t.segments) {
      assert.equal(typeof g.platform, 'string');
      assert.equal(typeof g.included, 'boolean');
      assert.match(g.token, /^pf-[a-z0-9]+$/);
      if (g.included) assert.equal(typeof g.gain, 'number');
      else { assert.equal(g.gain, null); assert.equal(g.share, 0); assert.ok(g.statusText); }
    }
    const shares = t.segments.reduce((a, g) => a + g.share, 0);
    assert.ok(Math.abs(shares - 1) < 0.01, `shares add to 1 (${shares})`);
    assert.equal(t.coverage.n, t.segments.filter((g) => g.included).length);
    assert.equal(t.coverage.of, t.segments.length);
    assert.equal(t.coverage.dots.length, t.segments.length);
    assert.equal(t.coverage.dots.filter((d) => d.filled).length, t.coverage.n);
  }
  assert.equal(DS.colourToken('applemusic'), 'pf-apple');
  assert.equal(DS.colourToken('apple'), 'pf-apple');
});

test('wording · "this week" appears only when every span is exactly the window', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const t = pick(id, 'stream-total');
    const said = /this week/i.test(JSON.stringify(t));
    assert.equal(said, t.combined.everySpanIsWindow, `${id}: "this week" iff everySpanIsWindow`);
    if (!t.combined.everySpanIsWindow) assert.match(t.hero.label, /^over \d/);
    const sp = pick(id, 'stream-weekly-spike');
    if (!sp.skip) assert.equal(/this week/i.test(sp.hero.label), !!sp.weeks[sp.weeks.length - 1].everySpanIsWindow);
  }
});

test('stream-total · Spotify 7-day figure is a labelled cross-check, never part of the gain', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const t = pick(id, 'stream-total');
    if (!t.spotifyCheck) continue;
    assert.match(t.spotifyCheck.label, /own 7-day figure/i);
    assert.ok(t.info.some((l) => /cross-check/i.test(l)));
    const sum = t.segments.filter((g) => g.included).reduce((a, g) => a + g.gain, 0);
    assert.equal(t.combined.figure, sum);
  }
});

function readingDays(lanes, platform) {
  const days = [];
  for (const l of lanes) if (l.platform === platform) for (const r of l.readings) days.push(Math.round(Date.parse(r.day + 'T00:00:00Z') / 86400000));
  return days;
}

test('stream-cumulative · a total point exists only where every included service has a reading within 7 days', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const c = pick(id, 'stream-cumulative');
    assert.ok(!c.skip, c.skip);
    const data = DS.loadLanes(db, id, built[id].brief.week.to);
    const inTotal = c.plot.lines.filter((l) => l.inTotal).map((l) => l.platform);
    assert.ok(inTotal.length > 0);
    const dates = c.plot.total.map((p) => p.date);
    assert.deepEqual(dates, dates.slice().sort(), 'ascending');
    assert.equal(new Set(dates).size, dates.length, 'one total per date');
    for (const p of c.plot.total) {
      const d = Math.round(Date.parse(p.date + 'T00:00:00Z') / 86400000);
      for (const pk of inTotal) {
        const near = Math.min(...readingDays(data.lanes, pk).map((x) => Math.abs(x - d)));
        assert.ok(near <= DS.ALIGN_DAYS, `${id} ${p.date} ${pk}: nearest reading ${near} days away`);
      }
      assert.ok(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1.2);
    }
    // never past the newest real reading of the service read least recently + the window
    const newest = Math.max(...inTotal.map((pk) => Math.max(...readingDays(data.lanes, pk))));
    for (const p of c.plot.total) assert.ok(Math.round(Date.parse(p.date + 'T00:00:00Z') / 86400000) <= newest);
    // the stacked area has one layer per service in the total, on the same dates
    for (const a of c.plot.areas) {
      assert.equal(a.top.length, c.plot.total.length);
      assert.equal(a.bottom.length, c.plot.total.length);
    }
    // a service's strip marks real reading dates only
    for (const l of c.plot.lines) assert.equal(l.xs.length, l.count);
  }
});

test('stream-cumulative · serviceSeries never carries a value forward or counts a track before it was read', () => {
  const lane = (owner, readings) => ({ id: owner, owner, platform: 'spotify', readings: readings.map(([day, value]) => ({ day, at: day, value, seg: 0 })) });
  // Track B first read Oct 3: the series starts there, Sep 26 has no point.
  const s = DS.serviceSeries([
    lane('a', [['2026-09-26', 100], ['2026-10-03', 150], ['2026-10-10', 190]]),
    lane('b', [['2026-10-03', 40], ['2026-10-10', 55]]),
  ]);
  assert.deepEqual(s.points.map((p) => p.value), [190, 245]);
  // A lane not read for weeks is dropped (stale), not held at its old value.
  const t = DS.serviceSeries([
    lane('a', [['2026-09-26', 100], ['2026-10-03', 150], ['2026-10-10', 190]]),
    lane('old', [['2026-05-18', 30], ['2026-05-25', 31]]),
  ]);
  assert.equal(t.stale, 1);
  assert.deepEqual(t.points.map((p) => p.value), [100, 150, 190]);
});

test('stream-weekly-spike · last 12 weeks, ratio to the median of prior weeks, outlier-rule label', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const s = pick(id, 'stream-weekly-spike');
    assert.ok(!s.skip, s.skip);
    assert.ok(s.weeks.length <= DS.SPIKE_WEEKS && s.weeks.length >= 2);
    assert.equal(s.weeks[s.weeks.length - 1].current, true);
    const prior = s.weeks.filter((w) => !w.current && w.gain != null).map((w) => w.gain).sort((a, b) => a - b);
    assert.ok(prior.length >= DS.MIN_PRIOR_WEEKS);
    const mid = Math.floor(prior.length / 2);
    const med = prior.length % 2 ? prior[mid] : (prior[mid - 1] + prior[mid]) / 2;
    assert.equal(s.usual.median, Math.round(med));
    const cur = s.weeks[s.weeks.length - 1].gain;
    assert.ok(Math.abs(s.hero.ratio - cur / med) < 0.01);
    const want = cur / med >= 2 ? 'spike' : (cur / med <= 0.5 ? 'quiet' : 'usual');
    assert.equal(s.state, want);
    for (const w of s.weeks) if (w.gain != null) assert.ok(w.heightPct >= 0 && w.heightPct <= 100);
    assert.ok(s.usual.loPct <= s.usual.medianPct && s.usual.medianPct <= s.usual.hiPct);
  }
});

test('stream-weekly-spike · fewer than 4 prior weeks says "not enough weeks" and gives no ratio', () => {
  const lane = (platform, readings) => ({ id: platform, owner: 'r', platform, readings: readings.map(([day, value]) => ({ day, at: day, value, seg: 0 })) });
  const lanes = [lane('spotify', [['2026-09-14', 1000], ['2026-09-21', 1100], ['2026-09-28', 1250], ['2026-10-05', 1500]])];
  const s = DS.buildSpike({ lanes, endDay: '2026-10-05', byRelease: new Map() });
  assert.ok(!s.skip, s.skip);
  assert.equal(s.state, 'not-enough-weeks');
  assert.equal(s.stateText, 'Not enough weeks');
  assert.equal(s.hero.ratio, null);
  assert.equal(s.hero.ratioText, null);
  assert.equal(s.usual, null);
  assert.equal(s.hero.gainText, '+250');
});

test('stream-songs · up to 6 songs, each with a gain, a baseline only from enough prior weeks, bars on one scale', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const s = pick(id, 'stream-songs');
    assert.ok(!s.skip, s.skip);
    assert.ok(s.rows.length >= 1 && s.rows.length <= DS.MAX_SONGS);
    const gains = s.rows.map((r) => r.gain);
    assert.deepEqual(gains, gains.slice().sort((a, b) => b - a), 'ordered by gain');
    for (const r of s.rows) {
      assert.equal(typeof r.gain, 'number');
      assert.ok(r.title);
      assert.ok(r.barPct >= 0 && r.barPct <= 100);
      if (r.baseline) {
        assert.equal(r.young, false);
        assert.ok(r.baseline.weeksUsed >= DS.MIN_PRIOR_WEEKS && r.baseline.weeksUsed <= DS.SONG_BASELINE_WEEKS);
        assert.equal(r.chip.kind, 'ratio');
        assert.ok(['up', 'flat', 'down'].includes(r.dir));
        assert.ok(r.tickPct >= 0 && r.tickPct <= 100);
        assert.ok(Math.abs(r.ratio - r.gain / r.baseline.value) < 0.02);
      } else {
        assert.equal(r.tickPct, null);
        assert.equal(r.ratio, null);
        assert.notEqual(r.chip.kind, 'ratio');
        assert.ok(r.chip.text, 'a song without a baseline says why in a chip');
      }
    }
    // not-yet-released titles never appear
    for (const r of s.rows) assert.ok(!r.releaseDate || r.releaseDate <= built[id].brief.week.to);
  }
});

test('stream-songs · each bar is the per-7-day figure, not the raw multi-week gain (Elias, Paper Lanterns)', { skip }, () => {
  const s = pick(MAX, 'stream-songs');
  assert.ok(!s.skip, s.skip);
  const data = DS.loadLanes(db, MAX, built[MAX].brief.week.to);
  for (const r of s.rows) {
    const hist = WS.weeklyGainHistory(data.byRelease.get(r.releaseId), { windowDays: 7, endDay: data.endDay });
    const c = hist.get(0).combined;
    const want = c.everySpanIsWindow ? c.gain : c.perWeek;
    assert.equal(r.gain, want, r.title + ': bar = combined per-7-day rate');
    assert.equal(r.rawGain, c.gain);
    if (!c.everySpanIsWindow) assert.ok(r.valueText.startsWith('≈ '), r.title + ': a scaled bar is marked ≈');
  }
  const ctm = s.rows.find((r) => r.title === 'Paper Lanterns');
  assert.ok(ctm, 'Paper Lanterns is on the slide');
  assert.equal(ctm.rawGain, 1531);
  assert.ok(Math.abs(ctm.gain - 1358.5) < 1, 'per 7 days ≈ 1,359, not the raw +1,531');
  assert.equal(ctm.valueText, '≈ +1,359');
  assert.match(s.weekText, /^Per 7 days, week to /);
});

// ── the renderer ────────────────────────────────────────────────────────────

let SL = null;
async function slides() {
  if (!SL) SL = (await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/present/slides/streaming.js')).href)).SLIDES;
  return SL;
}
const CTX = { artistName: 'Elias Thorne', weekText: 'Sep 28 to Oct 5', countText: '2 / 9' };

test('renderer · draws every kind for both artists, escapes values, no <script, no raw 0 for a missing figure', { skip }, async () => {
  const S = await slides();
  assert.deepEqual(Object.keys(S).sort(), ['stream-cumulative', 'stream-songs', 'stream-total', 'stream-weekly-spike']);
  for (const id of [MAX, DELIA]) {
    for (const s of built[id].slides) {
      if (s.skip) continue;
      const html = S[s.kind](s, CTX);
      assert.ok(html.startsWith('<div class="pr-safe pr-st'), s.kind);
      assert.ok(html.includes('class="pr-foot"'));
      assert.ok(!/<script/i.test(html));
      // the this-week rule holds in what is drawn too
      if (s.kind === 'stream-total') assert.equal(/this week/i.test(html), s.combined.everySpanIsWindow);
    }
  }
});

test('renderer · hostile text is escaped and missing figures print a dash, not 0', async () => {
  const S = await slides();
  const bad = '<img src=x onerror=alert(1)>"\'&';
  const total = S['stream-total']({
    kind: 'stream-total', headline: bad, hero: { valueText: null, label: bad, whyNone: bad },
    lifetime: null, combined: {}, info: [bad],
    segments: [
      { platform: 'spotify', name: bad, token: 'pf-spotify"onmouseover="x', included: false, share: 0, statusText: bad, throughText: bad },
      { platform: 'amazon', name: 'Amazon Music', token: 'pf-amazon', included: true, gain: 12, valueText: '+12', share: 1, spanText: '7 days' },
    ],
    coverage: { n: 1, of: 2, text: '1 of 2 services', dots: [{ platform: 'spotify', token: 'pf-spotify', filled: false }, { platform: 'amazon', token: 'pf-amazon', filled: true }] },
  }, CTX);
  assert.ok(!total.includes('<img src=x'), 'markup is escaped');
  assert.ok(!total.includes('onmouseover="x'), 'a token is validated before it reaches a style');
  assert.ok(total.includes('&lt;img'));
  assert.ok(total.includes('—'), 'the missing hero prints a dash');
  assert.ok(!/>0</.test(total), 'no bare 0');

  const spike = S['stream-weekly-spike']({
    kind: 'stream-weekly-spike', headline: 'Weekly streams', state: 'not-enough-weeks', stateText: 'Not enough weeks',
    hero: { ratioText: null, unitText: null, gainText: '+250', weekText: 'Sep 28–Oct 5', label: 'week to Oct 5' },
    weeks: [{ current: false, gain: null, heightPct: null, endText: 'Sep 28', label: 'x', valueText: null }, { current: true, gain: 250, heightPct: 100, endText: 'Oct 5', label: 'y', valueText: '+250' }],
    usual: null, coverage: null, info: [],
  }, CTX);
  assert.ok(spike.includes('—'));
  assert.ok(spike.includes('is-missing'));
  assert.ok(!/>0</.test(spike));

  const songs = S['stream-songs']({
    kind: 'stream-songs', headline: 'Songs', weekText: bad, shown: 1, of: 1,
    rows: [{ title: bad, coverSrc: 'javascript:alert(1)', valueText: null, barPct: 0, tickPct: null, chip: { kind: 'none', text: 'Not enough weeks' }, dir: null, playlistAdds: null }], info: [],
  }, CTX);
  assert.ok(!songs.includes('javascript:'), 'an unsafe cover is never put in an <img>');
  assert.ok(!songs.includes('<img src=x'));
  assert.ok(songs.includes('—'));
});
