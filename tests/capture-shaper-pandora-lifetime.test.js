'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Wave B — Pandora AMP lifetime + window honesty (CAP-6, CAP-8, NC-26/27/28).
//
// Two census findings drive this file:
//
//   CAP-8  `pandora.js` computed `byLabel['lifetime'] || baseWin`. Pandora's
//          `/insights/time-series` grammar has FIVE windows (28d/90d/365d/
//          quarter/YTD) and NO lifetime, so the fallback fired on every real
//          capture and the "lifetime" streams/thumbs/station-adds headline was
//          in fact whichever window ranked first. A windowed value must never
//          masquerade as lifetime.
//
//   CAP-6  `_windowFromUrl` returned 'l28' whenever startDate/endDate were
//          absent — and `top-tracks`, `top-line`, `sources` and `milestones`
//          carry no date params at all, so four consumed endpoints were
//          unconditionally filed as 28-day data.
//
// Graded against tests/fixtures/capture-replay/pandora/** (APPEND-ONLY).
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');

const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const shaper = require('../electron/capture/shapers/pandora.js');

const AR = 'AR:57398084';
const base = `https://amp.pandora.com/rest/artist/${AR}`;

function replayAll({ skipSpotlights = false } = {}) {
  const state = shaper.createState();
  const coverage = {};
  const degraded = new Set();
  const roles = new Set();
  for (const { envelope } of replayFixtures('pandora')) {
    if (skipSpotlights && envelope.request.url.includes('/insights/spotlights')) continue;
    const res = shaper.shape(toShaperEvent(envelope), state);
    if (!res) continue;
    for (const r of res.roles || []) roles.add(r);
    if (res.coverage) {
      for (const [role, cov] of Object.entries(res.coverage)) {
        coverage[role] = coverage[role] || new Set();
        for (const p of cov.parts || []) coverage[role].add(p);
      }
    }
    if (Array.isArray(res.degraded)) for (const d of res.degraded) degraded.add(d);
  }
  return { state, coverage, degraded, roles, payload: shaper.buildPayload(state) };
}

// ── CAP-6 — the `unwindowed` label ──────────────────────────────────────────

test('pandora/lifetime: a dateless endpoint yields `unwindowed`, never l28', () => {
  assert.equal(shaper._windowFromUrl(`${base}/insights/top-tracks`).label, 'unwindowed');
  assert.equal(
    shaper._windowFromUrl(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/TR:1/top-line?all-versions=false`).label,
    'unwindowed'
  );
  assert.equal(shaper._windowFromUrl('not a url at all').label, 'unwindowed');
  // A dateless URL makes NO date claim either.
  const w = shaper._windowFromUrl(`${base}/insights/top-tracks`);
  assert.equal(w.startDate, null);
  assert.equal(w.endDate, null);
});

test('pandora/lifetime: the five real dated windows still classify exactly as before', () => {
  const at = (s, e) => shaper._windowFromUrl(`${base}/insights/time-series?startDate=${s}&endDate=${e}`).label;
  assert.equal(at('2026-07-18', '2026-08-14'), 'l28');
  assert.equal(at('2026-05-17', '2026-08-14'), 'l90');
  assert.equal(at('2025-08-15', '2026-08-14'), 'l365');
  assert.equal(at('2026-07-01', '2026-09-30'), 'quarter');
  assert.equal(at('2026-01-01', '2026-12-31'), 'ytd');
});

test('pandora/lifetime: top-tracks lands in the `unwindowed` bucket, not in l28', () => {
  const { state, coverage } = replayAll();
  assert.ok(state.windows.unwindowed, 'an unwindowed bucket exists');
  assert.ok(state.windows.unwindowed.topTracks.length > 0, 'top-tracks rows landed there');
  assert.deepEqual([...coverage['top-tracks']], ['unwindowed']);
  // The l28 bucket holds only what a DATED l28 request produced.
  assert.deepEqual(state.windows.l28.topTracks, []);
});

test('pandora/lifetime: an unwindowed dated-endpoint observation degrades the run', () => {
  const state = shaper.createState();
  // A time-series call with no date params — the shape the old default silently
  // relabelled as l28.
  const res = shaper.shape({ url: `${base}/insights/time-series`, json: { metrics: [] } }, state);
  assert.deepEqual(res.coverage['time-series'].parts, ['unwindowed']);
  assert.ok(res.degraded.includes('unknown-window'));
});

// ── CAP-8 — no lifetime substitution, ever ──────────────────────────────────

test('pandora/lifetime: with NO lifetime source, the lifetime scalars are null', () => {
  const { payload, state } = replayAll({ skipSpotlights: true });
  // The recording has no lifetime time-series window and (here) no spotlights.
  assert.ok(!state.windows.lifetime, 'the recorded grammar has no lifetime window');
  assert.equal(payload.signals.listeners, null, 'lifetime listeners null, not a windowed total');
  assert.equal(payload.signals.thumbs, null, 'lifetime thumbs null, not a windowed total');
  assert.equal(payload.account.streamsPerListener, null);
});

test('pandora/lifetime: NO windowed total ever appears in the lifetime slot, for ANY window', () => {
  const { payload, state } = replayAll({ skipSpotlights: true });
  // Collect every windowed total in the fixture, then assert none of them is
  // sitting in a lifetime-implied field. This is the regression that would fire
  // the moment `|| baseWin` came back.
  const windowedTotals = new Set();
  for (const w of Object.values(payload.signals.byWindow)) {
    for (const k of ['streams', 'listeners', 'thumbs', 'stationAdds']) {
      if (w[k] != null) windowedTotals.add(`${k}:${w[k]}`);
    }
  }
  assert.ok(windowedTotals.size > 0, 'the fixture does carry windowed totals');
  for (const field of ['listeners', 'thumbs']) {
    const v = payload.signals[field];
    if (v != null) {
      assert.fail(`lifetime ${field} is ${v} — a windowed value leaked into the lifetime slot`);
    }
  }
  // account.streams may only come from a NAMED lifetime source.
  assert.ok(['catalog-sum', 'spotlights', 'time-series:lifetime', null]
    .includes(payload.signals.lifetimeSource));
  if (payload.account.streams != null) {
    assert.notEqual(payload.signals.lifetimeSource, null,
      'a non-null lifetime streams figure must name its source');
  }
});

test('pandora/lifetime: a windowed-only recording leaves the lifetime slot empty', () => {
  // Replay ONLY the dated artist endpoints from the recording. Without the
  // dateless top-tracks response the base window is a REAL window carrying real
  // time-series metrics — precisely the situation in which `|| baseWin` used to
  // promote a 365-day total to "lifetime".
  const state = shaper.createState();
  for (const { envelope } of replayFixtures('pandora')) {
    const u = envelope.request.url;
    if (!u.includes('/insights/time-series')) continue;
    shaper.shape(toShaperEvent(envelope), state);
  }
  const p = shaper.buildPayload(state);
  const windowed = Object.values(p.signals.byWindow);
  assert.ok(windowed.some((w) => w.streams != null), 'the windows do carry totals');
  assert.equal(p.account.streams, null, 'no window total was promoted to lifetime streams');
  assert.equal(p.signals.listeners, null);
  assert.equal(p.signals.thumbs, null);
  assert.equal(p.signals.stationAdds, null);
  assert.equal(p.signals.lifetimeSource, null);
  for (const w of windowed) {
    for (const [field, lifetimeField] of [['streams', p.account.streams], ['thumbs', p.signals.thumbs],
      ['stationAdds', p.signals.stationAdds], ['listeners', p.signals.listeners]]) {
      if (w[field] != null) {
        assert.notEqual(lifetimeField, w[field],
          `the ${field} window total leaked into the lifetime slot`);
      }
    }
  }
});

test('pandora/lifetime: `lifetimeSource` is null when nothing genuine supplied the slot', () => {
  const state = shaper.createState();
  // A pure 28-day capture: one dated time-series window, nothing else.
  shaper.shape({
    url: `${base}/insights/time-series?startDate=2026-07-18&endDate=2026-08-14&metrics=streams`,
    json: { metrics: [{ metric: 'streams', total: 4200, previousTotal: 3000, percentChange: 40, points: {} }] },
  }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.signals.lifetimeSource, null);
  assert.equal(p.account.streams, null, 'the 28-day 4200 is NOT the lifetime headline');
  assert.equal(p.signals.byWindow.l28.streams, 4200, 'but the value itself still lands, labelled');
});

// ── NC-26 — spotlights is the real lifetime, and outranks everything ────────

test('pandora/lifetime: /insights/spotlights supplies the genuine lifetime figures', () => {
  const { payload, state, roles } = replayAll();
  assert.ok(roles.has('spotlights'));
  assert.deepEqual(state.spotlights, { lifetimeStreams: 766, lifetimeStationAdds: 25 });
  assert.equal(payload.account.streams, 766, 'lifetime streams from spotlights');
  assert.equal(payload.signals.stationAdds, 25, 'lifetime station-adds from spotlights');
  assert.equal(payload.signals.lifetimeSource, 'spotlights');
});

test('pandora/lifetime: the spotlights lifetime is NOT any observed window total', () => {
  const { payload } = replayAll();
  for (const [label, w] of Object.entries(payload.signals.byWindow)) {
    assert.notEqual(w.streams, payload.account.streams,
      `lifetime streams coincide with the ${label} window total`);
  }
});

test('pandora/lifetime: artistDataWithCollaborations is NOT read into the lifetime slot', () => {
  const state = shaper.createState();
  shaper.shape({
    url: `${base}/insights/spotlights`,
    json: {
      artistData: { lifetimeStreams: 766, lifetimeStationAdds: 25 },
      artistDataWithCollaborations: { lifetimeStreams: 99999, lifetimeStationAdds: 999 },
      collaborators: [],
    },
  }, state);
  assert.deepEqual(state.spotlights, { lifetimeStreams: 766, lifetimeStationAdds: 25 });
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, 766);
});

test('pandora/lifetime: an unrecognised spotlights body satisfies no role and is counted', () => {
  const state = shaper.createState();
  const res = shaper.shape({ url: `${base}/insights/spotlights`, json: { somethingElse: 1 } }, state);
  assert.deepEqual(res.roles, []);
  assert.equal(state.spotlights, null);
  assert.equal(state._parseIssues[0].type, 'pandora_spotlights_unrecognised');
});

// ── Item 4/5 — window-keyed catalog, window-tagged zip3 ─────────────────────

test('pandora/lifetime: the catalog is kept per window instead of last-response-wins', () => {
  const { state, coverage } = replayAll();
  assert.deepEqual(Object.keys(state.catalogByWindow).sort(),
    ['l28', 'l365', 'l90', 'quarter', 'ytd']);
  assert.deepEqual([...coverage.catalog].sort(), ['l28', 'l365', 'l90', 'quarter', 'ytd']);
  // The legacy single `state.catalog` still exists (latest wins) and now NAMES
  // the window whose thisPeriod/lastPeriod figures its rows carry.
  assert.ok(state.catalog.window);
  assert.ok(state.catalogByWindow[state.catalog.window]);
});

test('pandora/lifetime: per-track period figures name their window', () => {
  const { payload, state } = replayAll();
  const withPeriod = payload.releases.filter((r) => r.signals && r.signals.thisMonthStreams != null);
  assert.ok(withPeriod.length > 0, 'the corpus does carry per-track period figures');
  for (const r of withPeriod) {
    assert.equal(r.signals.periodWindow, state.catalog.window,
      'a period figure carries the window its request asked for');
    assert.notEqual(r.signals.periodWindow, null);
  }
});

test('pandora/lifetime: zip3 rows carry the window their own request carried', () => {
  const { payload, state } = replayAll();
  assert.deepEqual(state.zip3Windows, ['l28'], 'geography was observed for l28 only');
  assert.ok(payload.geo.countries.length > 0);
  for (const row of payload.geo.countries) {
    assert.equal(row.signals.window, 'l28',
      'geo is tagged l28 because the REQUEST said l28 — not because a page displayed l28');
  }
  // …even though the payload's period is a different, wider window.
  assert.notEqual(payload.period.label, 'l28');
});

test('pandora/lifetime: the period never claims a window that carries no dates', () => {
  const { payload } = replayAll();
  assert.notEqual(payload.period.label, 'unwindowed');
  assert.ok(payload.period.start && payload.period.end,
    'a named period always has the dates its request carried');
});

// ── NC-27/28 — track sources and events ────────────────────────────────────

test('pandora/lifetime: per-track source breakdowns are emitted window-keyed (NC-27)', () => {
  const { payload, roles } = replayAll();
  assert.ok(roles.has('track-sources'));
  const tracked = payload.signals.tagged.trackSourcesByTrack;
  assert.ok(Object.keys(tracked).length >= 2, 'both opened tracks carry a breakdown');
  for (const windows of Object.values(tracked)) {
    assert.ok(windows.includes('lifetime') && windows.includes('l28'),
      'the in-body window keys are preserved, not collapsed');
  }
});

test('pandora/lifetime: the optional events role fires when tour dates arrive (NC-28)', () => {
  const { roles, payload } = replayAll();
  assert.ok(roles.has('events'));
  assert.ok(payload.signals.tagged.events > 0);
  // An empty events feed satisfies no role (observed ≠ has data).
  const s2 = shaper.createState();
  assert.deepEqual(shaper.shape({ url: `${base}/events`, json: [] }, s2).roles, []);
});

// ── §7 dual-emit ───────────────────────────────────────────────────────────

test('pandora/lifetime: legacy payload keys keep their shapes; new data rides under signals.tagged', () => {
  const { payload } = replayAll();
  assert.equal(payload.kind, 'streaming');
  assert.equal(payload.platform, 'pandora');
  for (const k of ['followers', 'monthlyListeners', 'streams', 'superListeners', 'streamsPerListener']) {
    assert.ok(k in payload.account);
  }
  assert.ok(Array.isArray(payload.geo.countries) && Array.isArray(payload.geo.cities));
  assert.ok(Array.isArray(payload.releases));
  assert.ok(payload.releases.every((r) => 'title' in r && 'isrc' in r && 'allTimeStreams' in r));
  const tagged = payload.signals.tagged;
  for (const k of ['catalogWindow', 'catalogWindows', 'zip3Windows', 'spotlights',
    'trackSourcesByTrack', 'events', 'parseIssues']) {
    assert.ok(k in tagged, `signals.tagged.${k}`);
  }
  assert.deepEqual(tagged.parseIssues, []);
});
