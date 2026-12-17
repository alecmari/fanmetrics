'use strict';

// visual-17 r3-release: the per-service chip in the "Against a usual week" panel is
// drawn from the lane's verdict (page-model laneVerdict), never from "any words
// exist". A stale lane looks stale (ringed + dimmed logo, no verdict chip, a signed
// change with its unit), exactly as in the streams breakdown above it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const T0 = Date.parse('2026-07-05T00:00:00Z');
const dayAt = (i) => new Date(T0 + i * 7 * 86400000).toISOString().slice(0, 10);

// n weekly readings; the first (n-1) hops add `usual` each, the last hop adds `last`.
function lane(key, label, n, usual, last, start = 1000, from = 0) {
  const dates = []; const pts = [];
  let v = start;
  for (let i = 0; i < n; i += 1) {
    dates.push(dayAt(from + i));
    if (i > 0) v += i === n - 1 ? last : usual;
    pts.push(v);
  }
  return { key, label, dates, pts };
}

function vm() {
  const L = [
    lane('spotify', 'Spotify', 10, 800, 790, 12000),     // about usual
    lane('applemusic', 'Apple Music', 2, 40, 40, 400, 8),     // not enough history
    // 1.9 Plan D R1 fix wave (I1): the "above" lane was YouTube Music; a rounded
    // service has no weekly change on this page, so the lane is plain YouTube.
    lane('youtube', 'YouTube', 10, 100, 300),              // 3x a usual week
    lane('pandora', 'Pandora', 10, 500, 10),               // far below (a material gap)
    lane('amazonmusic', 'Amazon Music', 10, 20, 20),       // about usual
  ];
  const dates = Array.from({ length: 10 }, (_, i) => dayAt(i));
  const series = L.map((l) => {
    const byDate = new Map(l.dates.map((d, i) => [d, l.pts[i]]));
    return { platformKey: l.key, points: dates.map((d) => (byDate.has(d) ? byDate.get(d) : null)), measured: dates.map((d) => byDate.has(d)) };
  });
  // SoundCloud: four old readings ending May 25, never read since (stale)
  const sc = ['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25'];
  const lastDay = dayAt(9);
  const per = L.map((l) => {
    const i = l.pts.length - 1;
    return { platform: l.key, gain: l.pts[i] - l.pts[i - 1], fromDate: l.dates[i - 1], toDate: l.dates[i], spanDays: 7, lifetime: l.pts[i], priorLifetime: l.pts[i - 1] };
  });
  per.push({ platform: 'soundcloud', gain: 0, fromDate: '2026-05-18', toDate: '2026-05-25', spanDays: 7, lifetime: 2, priorLifetime: 2 });
  const allDates = sc.concat(dates).sort();
  const scSeries = { platformKey: 'soundcloud', points: allDates.map((d) => (sc.includes(d) ? 2 : null)), measured: allDates.map((d) => sc.includes(d)) };
  const fullSeries = series.map((s) => ({ ...s, points: allDates.map((d) => { const i = dates.indexOf(d); return i >= 0 ? s.points[i] : null; }), measured: allDates.map((d) => dates.indexOf(d) >= 0 && s.measured[dates.indexOf(d)]) }));
  fullSeries.push(scSeries);
  const by = per.map((p) => ({ platform: p.platform, label: p.platform, lifetime: p.lifetime, dataThrough: p.toDate, gain: p.platform === 'soundcloud' ? null : p.gain, spanDays: 7, fromDate: p.fromDate, toDate: p.toDate, included: p.platform !== 'soundcloud', excludedReason: p.platform === 'soundcloud' ? 'not-read-recently' : null }));
  return {
    id: 'rel-x', title: 'Fixture Song', releaseType: 'Single', releaseDate: '2026-04-01T00:00:00Z', artworkUrl: null, placements: [],
    sparkChart: { hasData: true, dates: allDates, series: fullSeries },
    lanesWeekly: { perPlatform: per, notCaptured: [], joined: [], basisChanged: [], unconfirmed: [] },
    combinedGain: {
      gain: per.filter((p) => p.platform !== 'soundcloud').reduce((a, p) => a + p.gain, 0), perWeek: null, pct: null, fromDate: dayAt(8), toDate: lastDay, spanRange: { min: 7, max: 7 }, everySpanIsWindow: true,
      coverage: { n: 5, of: 6 }, tracks: null, includedPlatforms: L.map((l) => l.key),
      excludedPlatforms: [{ platform: 'soundcloud', label: 'SoundCloud', reason: 'not-read-recently', dataThrough: '2026-05-25' }],
    },
    combinedLifetime: { value: 1, services: 6, coverage: { n: 6, of: 6 }, dataThroughFrom: '2026-05-25', dataThroughTo: lastDay, dataThroughByPlatform: by.map((b) => ({ platform: b.platform, label: b.label, dataThrough: b.dataThrough })), tracks: { withReading: 1, total: 1 } },
    lifetimeByPlatform: by,
    tracksCoverage: { n: 1, of: 1 },
    lanesTable: per.map((p) => ({ platformKey: p.platform, total: p.lifetime, basisChange: null })),
  };
}

// usual.js materialityFloor for streams: 100 a week, or a tenth of the usual week.
const floorOf = (med) => Math.max(100, 0.1 * Math.abs(med));
// the independent, numeric reading of the verdict (the §4.4 bands, under the materiality floor)
function expected(l) {
  if (!l.usual.ok) return 'nohistory';
  if (Math.abs(l.change.perWeek - l.usual.median) < floorOf(l.usual.median)) return 'usual';
  const r = l.change.perWeek / l.usual.median;
  if (r > 1.5) return 'above';
  if (r < 0.67) return 'below';
  return 'usual';
}

test('every measured lane: model verdict == numbers, and the words agree', async () => {
  const { buildReleasePageModel } = await import(url('screens/music/release/page-model.js'));
  const m = buildReleasePageModel(vm(), { today: '2026-09-14' });
  const seen = new Set();
  for (const l of m.lanes) {
    if (l.status !== 'measured') continue;
    const want = expected(l);
    assert.equal(l.verdict, want, `${l.key} verdict`);
    seen.add(want);
    const words = l.words || l.usualSentence || '';
    if (want === 'nohistory') assert.match(words, /Not enough history/);
    if (want === 'usual') assert.match(words, /about usual/i);
    if (want === 'above') assert.match(words, /higher than|× a usual|times a usual|a usual week/i);
    if (want === 'below') assert.match(words, /below a usual week|a usual week/i);
  }
  for (const k of ['usual', 'nohistory', 'above', 'below']) assert.ok(seen.has(k), `fixture covers ${k}`);
});

test('page: each lane chip == its verdict; a baseline sentence alone never reads "Usual"', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const { buildReleasePageModel } = await import(url('screens/music/release/page-model.js'));
  const v = vm();
  const m = buildReleasePageModel(v, { today: '2026-09-14' });
  const html = renderReleasePage(v, { activeArtistId: 'a', artistName: 'X', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-09-14', releases: [], report: { rows: [] } } });
  const label = { above: '▲ Above', below: '▼ Below', usual: 'Usual', nohistory: 'No usual yet', unclear: 'No verdict', stale: 'Stale' };
  const rows = [...html.matchAll(/<tr class="rp-lane[^"]*" data-dir="[^"]*" data-verdict="(\w+)" title="([^":]+):[^"]*">[\s\S]*?<span class="rp-chip rp-chip--(\w+)" aria-hidden="true">([^<]+)<\/span>/g)];
  assert.ok(rows.length >= 5, 'lane rows are drawn');
  for (const [, verdict, name, cls, text] of rows) {
    assert.equal(cls, verdict, `${name} chip class`);
    assert.equal(text, label[verdict], `${name} chip text`);
    if (text === 'Usual') {
      const lane = m.lanes.find((l) => l.name === name);
      assert.equal(lane.verdict, 'usual', `${name} says Usual only when the numbers do`);
    }
  }
  assert.ok(rows.some((r) => r[1] === 'nohistory'), 'Apple Music: no usual yet');
});

test('stale lane: ringed + dimmed logo, Stale not Usual, signed change with unit', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm(), { activeArtistId: 'a', artistName: 'X', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-09-14', releases: [], report: { rows: [] } } });
  const lanes = /<table class="rp-table rp-lanes">[\s\S]*?<\/table>/.exec(html);
  assert.ok(lanes, 'lanes table');
  const sc = /<tr class="rp-lane rp-lane--stale"[\s\S]*?<\/tr>/.exec(lanes[0]);
  assert.ok(sc, 'stale SoundCloud lane');
  assert.match(sc[0], /sv-logo sv-logo--dim sv-logo--stale/);
  assert.match(sc[0], /rp-chip--stale" aria-hidden="true">Stale</);
  assert.doesNotMatch(sc[0], />Usual</);
  assert.match(sc[0], /<span class="rp-diff n"><span [^>]*data-num-value="0"[^>]*>0<\/span> <span class="rp-unit">plays<\/span>/);
});

// ── the real Elias + Delia fixture: chip == verdict == numbers, every lane of every release ──
const fs = require('fs');
const FIXTURE = path.resolve(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const skip = fs.existsSync(FIXTURE) ? false : 'the frozen fixture is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const TODAY = '2026-10-12';

test('fixture · every lane chip on every Elias and Delia release equals its verdict and agrees with the numbers',
  { skip }, async () => {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(FIXTURE, { readOnly: true });
    try {
      const connPath = require.resolve('../electron/v2/db/connection.js');
      require.cache[connPath] = {
        id: connPath, filename: connPath, loaded: true,
        exports: { initDatabase: () => db, getDb: () => db, getDatabasePath: () => FIXTURE, checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {} },
      };
      const DRM = require('../electron/v2/read-models/discography-read-model');
      const prev = globalThis.window;
      globalThis.window = { api: { v2: { discography: { releaseDetail: async (a, r) => JSON.parse(JSON.stringify(DRM.loadReleaseDetail(a, r))) } } } };
      try {
        const A = await import(url('screens/music/release/adapter.js'));
        const PM = await import(url('screens/music/release/page-model.js'));
        const PG = await import(url('screens/music/release/page.js'));
        const label = { above: '▲ Above', below: '▼ Below', usual: 'Usual', nohistory: 'No usual yet', unclear: 'No verdict', stale: 'Stale' };
        const seen = new Set();
        let lanesChecked = 0;
        for (const acc of [MAX, DELIA]) {
          for (const rel of DRM.loadDiscography(acc, {}).releases) {
            const vm = await A.loadReleaseDetailVM(acc, rel.id);
            if (!vm) continue;
            const m = PM.buildReleasePageModel(vm, { today: TODAY });
            const html = PG.renderReleasePage(vm, { activeArtistId: acc, artistName: 'X', collectRole: 'writer', mediaCache: {}, discography: { today: TODAY, releases: [], report: { rows: [] } } });
            const table = /<table class="rp-table rp-lanes">[\s\S]*?<\/table>/.exec(html);
            if (!table) continue;
            const rows = [...table[0].matchAll(/<tr class="rp-lane[^"]*"(?: data-dir="[^"]*" data-verdict="(\w+)")? title="([^":]+):[^"]*">[\s\S]*?<span class="rp-chip rp-chip--(\w+)" aria-hidden="true">([^<]+)<\/span>/g)];
            for (const [, verdict, name, cls, text] of rows) {
              const lane = m.lanes.find((l) => l.name === name);
              assert.ok(lane, `${rel.title}/${name}: a lane`);
              if (lane.status !== 'measured') { assert.equal(cls, 'none'); continue; }
              lanesChecked += 1;
              assert.equal(cls, verdict, `${rel.title}/${name}: chip class == data-verdict`);
              assert.equal(text, label[verdict], `${rel.title}/${name}: chip text`);
              seen.add(verdict);
              if (verdict === 'stale') { assert.doesNotMatch(text, /Usual/); continue; }
              // the chip is the model's verdict, never "any words exist"
              assert.equal(verdict, lane.verdict || 'unclear', `${rel.title}/${name}: chip == model verdict`);
              const words = lane.words || lane.usualSentence || '';
              const med = lane.usual && lane.usual.ok ? lane.usual.median : null;
              const r = med && Math.round(med) !== 0 && lane.change.perWeek != null ? lane.change.perWeek / med : null;
              if (verdict === 'nohistory') { assert.ok(!lane.usual.ok, `${rel.title}/${name}: no usual week yet`); assert.match(words, /Not enough history/); }
              const immaterial = med != null && lane.change.perWeek != null && Math.abs(lane.change.perWeek - med) < floorOf(med);
              if (verdict === 'usual') { if (r != null && !immaterial) assert.ok(r >= 0.67 && r <= 1.5, `${rel.title}/${name}: usual needs a ratio near 1 (got ${r})`); assert.match(words, /about usual|within a usual/i); }
              if (verdict === 'above') { if (r != null && !lane.change.unusual) assert.ok(r > 1.5, `${rel.title}/${name}: above needs ratio > 1.5 (got ${r})`); assert.doesNotMatch(words, /below a usual/i); }
              if (verdict === 'below') { if (r != null && !lane.change.unusual) assert.ok(r < 0.67 || r < 0, `${rel.title}/${name}: below needs ratio < 0.67 (got ${r})`); assert.doesNotMatch(words, /about usual|higher than/i); }
              if (r != null && r > 10) { assert.equal(verdict, 'above'); assert.match(words, /^Far above a usual week/, `${rel.title}/${name}: the far band is worded`); }
            }
          }
        }
        assert.ok(lanesChecked > 40, `many lanes checked (${lanesChecked})`);
        for (const k of ['usual', 'nohistory', 'above', 'below', 'unclear']) assert.ok(seen.has(k), `fixture covers ${k}`);
      } finally { globalThis.window = prev; }
    } finally { try { db.close(); } catch (_) {} }
  });

test('rolling usual week: "within a usual week\u2019s swing" reads Usual, an unusual move reads its direction', async () => {
  const { laneVerdict } = await import(url('screens/music/release/page-model.js'));
  const u = { ok: true, kind: 'rolling', median: 50, allWithinStep: false };
  const c = (x) => ({ ok: true, perWeek: x, perWeekLo: x, perWeekHi: x });
  assert.equal(laneVerdict(c(20), u, { unusual: false }), 'usual');
  assert.equal(laneVerdict(c(80), u, { unusual: false }), 'unclear');
  assert.equal(laneVerdict(c(80), u, { unusual: true, direction: 'up' }), 'above');
  assert.equal(laneVerdict(c(20), { ok: true, kind: 'cumulative', median: 0, allWithinStep: false }, { unusual: false }), 'unclear');
});

test('materiality floor: Pandora +0 against a usual +1 is about usual, never "Below"; a material drop still is', async () => {
  const { laneVerdict } = await import(url('screens/music/release/page-model.js'));
  const u = (median) => ({ ok: true, kind: 'cumulative', median, allWithinStep: false });
  const c = (x) => ({ ok: true, kind: 'cumulative', perWeek: x, perWeekLo: x, perWeekHi: x, new: { value: 5000, step: 0 } });
  assert.equal(laneVerdict(c(0), u(1), { unusual: false }), 'usual', '0 vs +1 is under the floor');
  assert.equal(laneVerdict(c(30), u(80), { unusual: false }), 'usual', 'a 50-stream gap is under the 100/week floor');
  assert.equal(laneVerdict(c(100), u(1000), { unusual: false }), 'below', 'a 900-stream gap is material');
  assert.equal(laneVerdict(c(3000), u(1000), { unusual: false }), 'above');
});
