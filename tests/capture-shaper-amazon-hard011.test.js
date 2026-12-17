'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// HARD-011 (CRITICAL, confirmed) — Amazon mixed dashboard windows into one
// untagged geo/sources column and stamped rows with the wrong window.
//
// DB evidence that pinned the bug: on the SAME account/date, audience_geo
// under period='last_7_days' summed 534 listeners while daily_snapshots'
// true last_7_days monthly_listeners scalar was 19 — the countries were
// really the LIFETIME list, mislabeled with the account scalar's window
// because state.countries was a plain latest-wins bucket with no per-window
// key (electron/capture/shapers/amazon.js buildPayload used to emit
// `geo: { countries: state.countries, cities: [] }` verbatim).
//
// The fix: countries are now keyed per window (state.countriesByWindow,
// mirroring topTracksByWindow/streamSourcesByWindow), the legacy top-level
// `geo` field is scoped to the SAME window as the account scalar it rides
// alongside (primaryLabel), and the full per-window truth rides in
// signals.tagged.geoByWindow for sync-import to write with each row's own
// true window (see tests/sync-import-amazon-hard011.test.js for the DB half).
//
// This test pins the shaper half: feed one capture containing BOTH a
// lifetime and a last_7_days topCountries bag and assert every emitted geo
// bucket carries the window of the bag it came from.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/amazon');

const REPORT_URL = 'https://reporting.artists.amazon.com/V1/web/report/-';
const ASIN = 'B0HARD011';

test('HARD-011: a lifetime bag and a last_7_days bag never mix into one untagged geo bucket', () => {
  const state = shaper.createState();

  // Bag 1 — the dashboard's "Last 3 Years" (lifetime) view: account scalar AND
  // topCountries both classify as lifetime.
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: ASIN,
      trackStreamsQueryV2: { endTime: '2026-08-17T00:00:00.000Z' }, // endTime-only -> lifetime
      topCountriesQueryV2: { endTime: '2026-08-17T00:00:00.000Z' },
    }),
    json: {
      trackStreamsInfo: { totalCount: 2275 },
      trackListenersInfo: { totalCount: 217 },
      topCountriesInfo: {
        countryInfoList: [
          { countryCode: 'US', listeners: 400 },
          { countryCode: 'DE', listeners: 134 },
        ],
      },
    },
  }, state);

  // Bag 2 — the dashboard's default "Last 7 Days" widget, loaded in the SAME
  // capture session, a genuinely smaller window.
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: ASIN,
      trackStreamsQueryV2: { startTime: '2026-08-10T00:00:00.000Z', endTime: '2026-08-17T00:00:00.000Z' },
      topCountriesQueryV2: { startTime: '2026-08-10T00:00:00.000Z', endTime: '2026-08-17T00:00:00.000Z' },
    }),
    json: {
      trackStreamsInfo: { totalCount: 36 },
      trackListenersInfo: { totalCount: 19 },
      topCountriesInfo: {
        countryInfoList: [
          { countryCode: 'US', listeners: 12 },
          { countryCode: 'DE', listeners: 2 },
        ],
      },
    },
  }, state);

  const payload = shaper.buildPayload(state);

  // Every emitted geo bucket carries the window of the bag it came from.
  const byWindow = payload.signals.tagged.geoByWindow;
  assert.deepEqual(Object.keys(byWindow).sort(), ['last_7_days', 'lifetime']);

  const lifetimeSum = byWindow.lifetime.countries.reduce((n, c) => n + c.listeners, 0);
  const weekSum = byWindow.last_7_days.countries.reduce((n, c) => n + c.listeners, 0);
  assert.equal(lifetimeSum, 534, 'the lifetime bag keeps its own countries');
  assert.equal(weekSum, 14, 'the 7-day bag keeps its own (much smaller) countries');

  // The specific mislabeling the finding indicted: the lifetime countries must
  // NEVER be filed under last_7_days (or vice versa).
  assert.notDeepEqual(byWindow.lifetime.countries, byWindow.last_7_days.countries);
  for (const c of byWindow.last_7_days.countries) assert.notEqual(c.listeners, 400);
  for (const c of byWindow.last_7_days.countries) assert.notEqual(c.listeners, 134);

  // CAP-1 precedence makes last_7_days the primary window here. The LEGACY
  // top-level `geo` field (still consumed by every non-tagged-aware caller)
  // must ride the SAME window as the account scalar beside it — never the
  // lifetime sum wearing the 7-day account's label (the 534-vs-19, 28x
  // DB-evidenced mismatch).
  assert.equal(payload.period.label, 'last_7_days');
  assert.equal(payload.account.monthlyListeners, 19);
  const legacyGeoSum = payload.geo.countries.reduce((n, c) => n + c.listeners, 0);
  assert.equal(legacyGeoSum, 14, 'legacy geo.countries is scoped to the account scalar\'s own window');
  assert.notEqual(legacyGeoSum, 534, 'the lifetime sum must never leak into the last_7_days-labelled field');
});

test('HARD-011: a session with ONLY a lifetime topCountries bag reports it honestly as lifetime, never as the (different) primary window', () => {
  const state = shaper.createState();

  // Account scalar loads under last_7_days...
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: ASIN,
      trackStreamsQueryV2: { startTime: '2026-08-10T00:00:00.000Z', endTime: '2026-08-17T00:00:00.000Z' },
    }),
    json: { trackStreamsInfo: { totalCount: 36 }, trackListenersInfo: { totalCount: 19 } },
  }, state);

  // ...but topCountries is ONLY ever observed under lifetime (e.g. the user
  // never opened the 7-day geography tab this session).
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: ASIN,
      topCountriesQueryV2: { endTime: '2026-08-17T00:00:00.000Z' },
    }),
    json: {
      topCountriesInfo: {
        countryInfoList: [{ countryCode: 'US', listeners: 400 }, { countryCode: 'DE', listeners: 134 }],
      },
    },
  }, state);

  const payload = shaper.buildPayload(state);
  assert.equal(payload.period.label, 'last_7_days', 'account scalar window unaffected by geo');

  // The legacy top-level geo field must NOT silently inherit the lifetime
  // countries under the 7-day label — the primary window never observed its
  // own countries block, so the honest answer is empty, not a mislabeled 534.
  assert.deepEqual(payload.geo.countries, [], 'no lifetime data smuggled under the wrong window label');

  // The true lifetime data is not lost — it rides tagged under its OWN window.
  const byWindow = payload.signals.tagged.geoByWindow;
  assert.deepEqual(Object.keys(byWindow), ['lifetime']);
  assert.equal(byWindow.lifetime.countries.length, 2);
  const lifetimeSum = byWindow.lifetime.countries.reduce((n, c) => n + c.listeners, 0);
  assert.equal(lifetimeSum, 534);
});
