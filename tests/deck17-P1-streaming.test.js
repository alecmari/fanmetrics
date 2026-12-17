'use strict';

// deck-17 P1 — streaming slides polish: one lifetime number on both slides, a
// cropped round-tick lifetime plot, 7-day-normalised weekly bars with gaps and a
// solid current bar, ISO-free footers, and release artwork on the song rows.
// Real-fixture checks run on a private COPY of the frozen fixture and skip when
// it is absent; the synthetic checks always run.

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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'deck17-p1-'));
let db = null;
let DS = null;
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
  const { composeReport } = require('../electron/v2/report/compose');
  const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
  for (const id of [MAX, DELIA]) {
    const doc = composeReport({ preset: 'weekly', accountId: id, window: { days: 7 }, sections: SECTIONS });
    const brief = loadWeeklyBrief(db, { accountId: id, now: '2026-10-12T15:00:00Z' });
    built[id] = { doc, brief, slides: DS.build(db, doc, brief, { accountId: id }) };
  }
} else {
  DS = require('../electron/v2/report/deck-streaming');
}
test.after(() => {
  try { if (db) db.close(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});
const pick = (id, kind) => built[id].slides.find((s) => s.kind === kind);

let SL = null;
async function slides() {
  if (!SL) SL = (await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/present/slides/streaming.js')).href)).SLIDES;
  return SL;
}
const CTX = { artistName: 'Elias Thorne', weekText: 'Sep 29 – Oct 5', countText: '4 / 9' };

test('P1 · the lifetime number is the same on stream-total and stream-cumulative', { skip }, async () => {
  const S = await slides();
  for (const id of [MAX, DELIA]) {
    const t = pick(id, 'stream-total');
    const c = pick(id, 'stream-cumulative');
    assert.ok(!t.skip && !c.skip);
    assert.equal(c.hero.valueText, t.lifetime.valueText);
    assert.equal(c.hero.figure, t.lifetime.figure);
    const html = S['stream-cumulative'](c, CTX);
    assert.ok(html.includes(t.lifetime.valueText));
    // The aligned-chart end is never presented as a second lifetime figure.
    if (c.end && c.end.valueText !== t.lifetime.valueText) assert.ok(!html.includes(c.end.valueText + '<'), 'no second big number');
    assert.ok(!html.includes('pr-st-end'), 'no duplicated end label');
    assert.equal(c.reconcileText, null);
  }
});

test('P1 · cumulative axis is round, the line fills the width, no ISO in the footer', { skip }, async () => {
  const S = await slides();
  for (const id of [MAX, DELIA]) {
    const c = pick(id, 'stream-cumulative');
    const ticks = c.plot.yTicks.map((t) => Number(t.label.replace(/,/g, '')));
    assert.ok(ticks.length >= 3);
    const step = ticks[1] - ticks[0];
    assert.ok(step > 0 && [1, 2, 5].includes(Number((step / Math.pow(10, Math.floor(Math.log10(step)))).toFixed(6))), 'step is 1/2/5 x 10^k');
    ticks.forEach((v, i) => assert.equal(v, ticks[0] + i * step));
    assert.equal(c.plot.total[0].x, 0);
    assert.equal(c.plot.total[c.plot.total.length - 1].x, 1);
    // the line fills the plot's height, not a sliver
    const ys = c.plot.total.map((p) => p.y);
    assert.ok(Math.max(...ys) - Math.min(...ys) > 0.4, 'the line uses most of the height');
    if (c.earlier) assert.ok(c.earlier.text.length < 48, 'a short marker, not a list');
    const html = S['stream-cumulative'](c, CTX);
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(html), 'no ISO date drawn');
    assert.ok(html.includes('pr-st-cumcols'), 'per-service breakdown');
    assert.equal(c.breakdown.length, pick(id, 'stream-total').segments.length);
  }
});

test('P1 · weekly bars are per-7-day, gaps are not quiet weeks, the current bar is solid', { skip }, async () => {
  const S = await slides();
  for (const id of [MAX, DELIA]) {
    const s = pick(id, 'stream-weekly-spike');
    assert.ok(!s.skip);
    const cur = s.weeks[s.weeks.length - 1];
    assert.equal(cur.hatch, false);
    for (const w of s.weeks) {
      if (w.sparse) { assert.equal(w.gain, null); assert.equal(w.heightPct, null); }
      if (w.gain != null && !w.longSpan) assert.equal(w.gain, w.rawGain);
    }
    const prior = s.weeks.filter((w) => !w.current && w.gain != null).map((w) => w.gain).sort((a, b) => a - b);
    const mid = prior.length >> 1;
    const med = prior.length % 2 ? prior[mid] : (prior[mid - 1] + prior[mid]) / 2;
    assert.ok(Math.abs(s.hero.ratio - cur.gain / med) < 0.01, 'ratio is per-7-day gain over the usual');
    const html = S['stream-weekly-spike'](s, CTX);
    const curLi = html.split('<li class="').find((x) => x.startsWith('pr-st-bar12 is-current'));
    assert.ok(curLi && !/is-long/.test(curLi.split('"')[0]), 'current bar never hatched');
    assert.ok(/pr-st-barlab/.test(curLi), 'the current label sits on the bar');
    assert.equal((html.match(/is-gap/g) || []).length, s.weeks.filter((w) => w.sparse).length);
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(html));
  }
});

function lane(readings) {
  return { id: 'r', owner: 'r', platform: 'spotify', readings: readings.map(([day, value]) => ({ day, at: day, value, seg: 0 })) };
}

test('P1 · synthetic: a near-zero week is a gap and stays out of the usual', () => {
  const gains = [1000, 1100, 1000, 2, 1050, 1000, 1100, 1200];
  let v = 10000;
  const r = [['2026-08-03', v]];
  const start = Date.parse('2026-08-03T00:00:00Z');
  gains.forEach((g, i) => { v += g; r.push([new Date(start + (i + 1) * 7 * 86400000).toISOString().slice(0, 10), v]); });
  const s = DS.buildSpike({ lanes: [lane(r)], endDay: r[r.length - 1][0], byRelease: new Map() });
  assert.ok(!s.skip, s.skip);
  const gap = s.weeks.filter((w) => w.sparse);
  assert.equal(gap.length, 1);
  assert.equal(gap[0].gain, null);
  assert.equal(gap[0].heightPct, null);
  assert.equal(s.usual.median, 1025);
  assert.equal(s.hero.ratioText, '1.2×');
});

test('P1 · synthetic: 14-day span is scaled to 7 days in the bar and in the ratio', () => {
  // weekly lane + a lane read every 14 days (+1400 per read = 700 per 7 days)
  const wk = []; let a = 5000;
  const start = Date.parse('2026-07-06T00:00:00Z');
  for (let i = 0; i <= 13; i += 1) { wk.push([new Date(start + i * 7 * 86400000).toISOString().slice(0, 10), a]); a += 1000; }
  const bi = []; let b = 2000;
  for (let i = 0; i <= 13; i += 2) { bi.push([new Date(start + i * 7 * 86400000).toISOString().slice(0, 10), b]); b += 1400; }
  const l2 = { ...lane(bi), id: 'x', owner: 'x', platform: 'applemusic' };
  const s = DS.buildSpike({ lanes: [lane(wk), l2], endDay: wk[wk.length - 1][0], byRelease: new Map() });
  assert.ok(!s.skip, s.skip);
  for (const w of s.weeks) if (w.longSpan) assert.ok(w.gain <= w.rawGain, 'scaled down, never inflated');
  const cur = s.weeks[s.weeks.length - 1];
  assert.ok(cur.gain <= 1000 + 700 + 1, 'about 1,700 per 7 days at most');
});

test('P1 · renderer: gap bars draw a dotted stub, current label sits right-edge, no raw ISO in any footer', async () => {
  const S = await slides();
  const html = S['stream-weekly-spike']({
    kind: 'stream-weekly-spike', headline: 'Weekly streams', state: 'usual', stateText: 'Usual week',
    hero: { ratioText: '1.0×', unitText: 'a usual week', gainText: '≈ +4,305', weekText: 'Sep 28–Oct 5', label: '2026-10-05' },
    weeks: [
      { current: false, gain: 4000, heightPct: 80, endText: 'Sep 21', label: 'a', valueText: '+4,000', hatch: true, longSpan: true },
      { current: false, gain: null, heightPct: null, sparse: true, endText: 'Sep 28', label: 'b', valueText: null },
      { current: true, gain: 4305, heightPct: 86, endText: 'Oct 5', label: 'c', valueText: '≈ +4,305', hatch: false, longSpan: true },
    ],
    usual: { medianPct: 80, loPct: 70, hiPct: 90, medianText: '4,000' }, coverage: null, info: [],
  }, { ...CTX, weekText: '2026-09-29 to 2026-10-05' });
  assert.match(html, /is-gap/);
  assert.match(html, /too few readings/);
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(html));
  assert.match(html, /Sep 29 to Oct 5/);
  assert.ok(!/is-current[^"]*is-long/.test(html));
});

test('P1 · stream-songs rows get release artwork: adapter warms and attaches cover src', async () => {
  const A = await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/present/adapter.js')).href);
  const deck = { slides: [{ kind: 'stream-songs', rows: [{ title: 'A', coverUrl: 'https://i.example/a.jpg' }, { title: 'B', coverUrl: null }] }, { kind: 'stream-total' }] };
  assert.deepEqual(A.collectCoverUrls(deck), ['https://i.example/a.jpg']);
  const out = A.applyCoverSrc(deck, new Map([['https://i.example/a.jpg', 'sa-cover://x/a']]));
  assert.equal(out.slides[0].rows[0].coverSrc, 'sa-cover://x/a');
  assert.equal(out.slides[0].rows[1].coverSrc, undefined);
  const S = await slides();
  const html = S['stream-songs']({ kind: 'stream-songs', headline: 'Songs', weekText: 'Week to Oct 5', shown: 1, of: 1, rows: [out.slides[0].rows[0]], info: [] }, CTX);
  assert.match(html, /<img src="sa-cover:\/\/x\/a"/);
});
