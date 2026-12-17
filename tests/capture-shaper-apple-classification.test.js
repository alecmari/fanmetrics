'use strict';

// Phase 0 — Apple KPI strict classification contract.
//
// Every kpi result is routed by its target SCOPE (artist vs song) and FILTER.
// ONLY a clean artist-total — exactly one artist-scoped target, feature=plays,
// no breakout, no filter — may update the artist top-line (account.streams) or
// satisfy a kpi:<period> role. Everything else (per-song scope, gender/age/
// location filters, breakouts) routes to its own bucket and can NEVER clobber
// the artist total. These are the acceptance tests for that contract.

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/apple');

const IDENTITY = 'ami:identity:ea49209ca6778c2e02dce36ba9339fec';
const SONG_ID = '2677178824'; // numeric Apple catalog (adam) id
const BASE = 'https://artists.apple.com';

// Flexible kpi URL builder: artist vs song scope, optional breakout, optional
// viewBy, optional legacy `query` filter, optional REAL top-level gender/age codes.
function kUrl({ period = 'l28', feature = 'plays', breakout, viewBy, targetId = IDENTITY, targetType = 'artist', query, gender, age } = {}) {
  const t = { targetId, targetType, feature, sortKey: 'total', sortOrder: 'desc' };
  if (breakout) { t.breakout = breakout; t.limit = 200; }
  if (viewBy) t.viewBy = viewBy;
  if (query) t.query = query;                 // legacy filter sub-object
  if (gender != null) t.gender = gender;      // REAL Apple shape: top-level code
  if (age != null) t.age = age;
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify([t]))}`;
}
// Multi-target builder (period-comparison) — used to prove the length>1 guard.
function kUrlMulti(targetsArr, period = 'l28') {
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d` +
    `&targets=${encodeURIComponent(JSON.stringify(targetsArr))}`;
}
const body = (results) => ({ kpi: { results } });
const feed = (state, url, json) => shaper.shape({ url, json }, state);

// 1 — Artist unfiltered plays UPDATES account.streams.
test('artist unfiltered plays updates account.streams', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays' }), body([{ kpiTotal: 1900, previousTotal: 1799, change: 5.6 }]));
  const p = shaper.buildPayload(s);
  assert.equal(p.account.streams, 1900);
  assert.equal(p.signals.prevStreams, 1799);
});

// 2 — Song-scoped unfiltered plays does NOT update account.streams.
test('song-scoped unfiltered plays does NOT touch the artist total', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays' }), body([{ kpiTotal: 1900 }]));            // artist total
  feed(s, kUrl({ feature: 'plays', targetType: 'song', targetId: SONG_ID }), body([{ kpiTotal: 235 }]));
  assert.equal(shaper.buildPayload(s).account.streams, 1900, 'song plays must not clobber the artist total');

  const s2 = shaper.createState();
  feed(s2, kUrl({ feature: 'plays', targetType: 'song', targetId: SONG_ID }), body([{ kpiTotal: 235 }]));
  assert.equal(shaper.buildPayload(s2).account.streams, null, 'song plays alone never set the artist total');
});

// 3 — Artist gender/age/location-FILTERED plays does NOT update account.streams.
test('filtered (gender/age/location) plays does NOT touch the artist total', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays' }), body([{ kpiTotal: 1900 }]));            // true total
  feed(s, kUrl({ feature: 'plays', query: { gender: 1 } }), body([{ kpiTotal: 735, query: { gender: 1 } }]));
  feed(s, kUrl({ feature: 'plays', query: { age: 3 } }), body([{ kpiTotal: 272, query: { age: 3 } }]));
  feed(s, kUrl({ feature: 'plays', query: { territory: 143441 } }), body([{ kpiTotal: 132, query: { territory: 143441 } }]));
  assert.equal(shaper.buildPayload(s).account.streams, 1900, 'no filtered total may overwrite the artist top-line');
});

// 4 — Gender/age filter VALUES accumulate into the demographic split.
test('gender/age filter values accumulate into the demographic split', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays', query: { gender: 1 } }), body([{ kpiTotal: 735, query: { gender: 1 } }])); // male
  feed(s, kUrl({ feature: 'plays', query: { gender: 2 } }), body([{ kpiTotal: 675, query: { gender: 2 } }])); // female
  feed(s, kUrl({ feature: 'plays', query: { age: 2 } }), body([{ kpiTotal: 370, query: { age: 2 } }]));       // 18-24
  feed(s, kUrl({ feature: 'plays', query: { age: 3 } }), body([{ kpiTotal: 272, query: { age: 3 } }]));       // 25-34
  const d = shaper.buildPayload(s).demographics;
  assert.ok(d, 'demographics reconstructed from filter selections');
  assert.ok(d.gender.male > d.gender.female, 'male (735) > female (675)');
  assert.ok(d.gender.male > 50 && d.gender.male < 55, `male ~52% (got ${d.gender.male})`);
  assert.ok(d.age['18-24'] > d.age['25-34'], '18-24 (370) > 25-34 (272)');
});

// 5 — Song-scoped breakout=territory|city lands in songGeo[adamId], NOT artist geo.
test('song-scoped territory/city breakout lands in songGeo, not artist geo', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays', breakout: 'territory', targetType: 'song', targetId: SONG_ID }),
    body([{ kpiTotal: 132, query: { territory: 143441 } }]));
  feed(s, kUrl({ feature: 'plays', breakout: 'city', targetType: 'song', targetId: SONG_ID }),
    body([{ kpiTotal: 46, query: { city: 7780 } }]));
  assert.ok(s.songGeo[SONG_ID] && s.songGeo[SONG_ID].l28, 'per-song bucket created');
  assert.equal(s.songGeo[SONG_ID].l28.terrResults.length, 1, 'song territory captured');
  assert.equal(s.songGeo[SONG_ID].l28.cityResults.length, 1, 'song city captured');
  assert.equal((s.windows.l28 && s.windows.l28.terrResults) || null, null, 'artist geo untouched by per-song');
  assert.equal((s.windows.l28 && s.windows.l28.cityResults) || null, null, 'artist geo untouched by per-song');
});

// 6 — Artist breakout=territory|city STILL lands in artist geo.
test('artist territory/city breakout still lands in artist geo', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays', breakout: 'territory' }), body([{ kpiTotal: 900, query: { territory: 143441 } }]));
  feed(s, kUrl({ feature: 'plays', breakout: 'city' }), body([{ kpiTotal: 120, query: { city: 7780 } }]));
  assert.equal(s.windows.l28.terrResults.length, 1, 'artist territory captured');
  assert.equal(s.windows.l28.cityResults.length, 1, 'artist city captured');
  assert.equal(Object.keys(s.songGeo).length, 0, 'no per-song bucket created for artist breakouts');
});

// 7 — A later filtered request in the same window cannot overwrite an earlier true total.
test('a later filtered request cannot overwrite an earlier true artist total', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays' }), body([{ kpiTotal: 1900 }]));            // true total captured first
  // user then steps through Male/Female/age filters in the SAME l28 window
  feed(s, kUrl({ feature: 'plays', query: { gender: 1 } }), body([{ kpiTotal: 735, query: { gender: 1 } }]));
  feed(s, kUrl({ feature: 'plays', query: { gender: 2 } }), body([{ kpiTotal: 675, query: { gender: 2 } }]));
  feed(s, kUrl({ feature: 'plays', query: { age: 3 } }), body([{ kpiTotal: 272, query: { age: 3 } }]));
  assert.equal(shaper.buildPayload(s).account.streams, 1900, 'the artist total survives every filter toggle');
});

// Defense-in-depth: even an UNRECOGNIZED filter URL shape can't clobber, because a
// filtered RESPONSE row carries a `query` sub-object that a true total never has.
test('a filtered response with an unknown URL shape still cannot clobber the total', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays' }), body([{ kpiTotal: 1900 }]));
  // No `query` in the URL targets (unknown filter encoding), but the RESPONSE row
  // carries query:{gender:1} — the response-level guard rejects it as the total.
  feed(s, kUrl({ feature: 'plays' }), body([{ kpiTotal: 735, query: { gender: 1 } }]));
  assert.equal(shaper.buildPayload(s).account.streams, 1900);
});

// ─── REGRESSION FIX: the by-song "All Songs" aggregate is the artist total ──────
// Apple NEVER fires a clean no-breakout artist total. The headline is the All-Songs
// row inside a viewBy:song / breakout:song response (or the SUM of per-song rows).

// T8.1 — viewBy:song with an explicit "all" aggregate row satisfies kpi + streams.
test('T8.1 — by-song (viewBy:song) artist total satisfies kpi:l28 and sets streams', () => {
  const s = shaper.createState();
  const r = feed(s, kUrl({ feature: 'plays', viewBy: 'song' }), body([
    { kpiTotal: 1906, previousTotal: 1799, change: 5.9, query: { song: 'all' } },
    { kpiTotal: 741, query: { song: '2677178824' } },
    { kpiTotal: 235, query: { song: '111' } },
  ]));
  assert.ok(r.roles.includes('kpi:l28'), 'by-song overview satisfies kpi:l28');
  const p = shaper.buildPayload(s);
  assert.equal(p.account.streams, 1906, 'streams = the All-Songs aggregate row');
  assert.equal(p.signals.prevStreams, 1799, 'prev rides the aggregate row');
});

// T8.2 — breakout:song variant also satisfies + sets streams.
test('T8.2 — breakout:song artist total also satisfies kpi:l28 and sets streams', () => {
  const s = shaper.createState();
  const r = feed(s, kUrl({ feature: 'plays', breakout: 'song' }), body([
    { kpiTotal: 1906, query: { song: 'all' } },
    { kpiTotal: 741, query: { song: '2677178824' } },
  ]));
  assert.ok(r.roles.includes('kpi:l28'));
  assert.equal(shaper.buildPayload(s).account.streams, 1906);
});

// T8.3 — no aggregate row: the All-Songs total is the SUM of per-song rows.
test('T8.3 — All-Songs total by SUM when there is no aggregate row', () => {
  const s = shaper.createState();
  const plays = [741, 235, 205, 136, 124, 115, 112, 92, 78, 68]; // ground truth → 1906
  feed(s, kUrl({ feature: 'plays', viewBy: 'song' }),
    body(plays.map((v, i) => ({ kpiTotal: v, query: { song: `s${i}` } }))));
  assert.equal(shaper.buildPayload(s).account.streams, 1906, 'sum of per-song plays');
});

// T8.4 — REAL top-level gender filter accumulates by SUM and emits the gender role.
test('T8.4 — top-level target.gender filter accumulates by SUM + emits gender role', () => {
  const s = shaper.createState();
  const r = feed(s, kUrl({ feature: 'plays', viewBy: 'song', gender: '1' }), body([
    { kpiTotal: 300, query: { song: 'a' } },
    { kpiTotal: 435, query: { song: 'b' } }, // sum 735 (Male)
  ]));
  assert.ok(r.roles.includes('gender'), 'gender filter lights the optional checklist item');
  feed(s, kUrl({ feature: 'plays', viewBy: 'song', gender: '2' }), body([
    { kpiTotal: 675, query: { song: 'a' } }, // Female
  ]));
  const d = shaper.buildPayload(s).demographics;
  assert.ok(d && d.gender.male > d.gender.female, 'male 735 > female 675');
  assert.ok(d.gender.male > 50 && d.gender.male < 55, `male ~52% (got ${d.gender.male})`);
});

// T8.5 — string demographic codes resolve through GENDER_MAP/AGE_MAP.
test('T8.5 — string codes resolve: gender "2"→female, age "4"→35-44', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays', viewBy: 'song', gender: '2' }), body([{ kpiTotal: 500, query: { song: 'a' } }]));
  feed(s, kUrl({ feature: 'plays', viewBy: 'song', age: '4' }), body([{ kpiTotal: 300, query: { song: 'a' } }]));
  const d = shaper.buildPayload(s).demographics;
  assert.ok(d.gender.female != null, 'gender "2" → female bucket');
  assert.ok(d.age['35-44'] != null, 'age "4" → 35-44 bucket');
});

// T8.6 — a SONG-scoped viewBy:song never sets the artist total.
test('T8.6 — song-scoped viewBy:song never sets the artist streams', () => {
  const s = shaper.createState();
  feed(s, kUrl({ feature: 'plays', viewBy: 'song', targetType: 'song', targetId: SONG_ID }),
    body([{ kpiTotal: 235, query: { song: SONG_ID } }]));
  assert.equal(shaper.buildPayload(s).account.streams, null, 'song scope never sets artist total');
});

// T8.7 — multi-target period-comparison plays does NOT set the total (length>1 guard).
test('T8.7 — multi-target period-comparison plays does NOT set the artist total', () => {
  const s = shaper.createState();
  feed(s, kUrlMulti([
    { targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song' },
    { targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song' },
  ]), body([{ kpiTotal: 1906, query: { song: 'all' } }]));
  assert.equal(shaper.buildPayload(s).account.streams, null, 'a 2-target request never sets streams');
});

// T8.8 — an empty by-song body must NOT false-satisfy kpi:l28.
test('T8.8 — empty kpi body (viewBy:song) does not false-satisfy kpi:l28', () => {
  const s = shaper.createState();
  const r = feed(s, kUrl({ feature: 'plays', viewBy: 'song' }), body([]));
  assert.deepEqual(r.roles, [], 'empty Trends overview emits no role');
  assert.equal(shaper.buildPayload(s).account.streams, null);
});
