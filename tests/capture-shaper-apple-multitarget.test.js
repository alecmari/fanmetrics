'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Wave B — Apple Music for Artists multi-target classification + period honesty
// (CAP-7, CAP-13, CAP-15, CAP-19, NC-11/12/13).
//
// The headline defect: `apple.js` set `primary = targets[0]` and classified the
// whole response from it. The real per-song geo request has targets[0] with NO
// breakout and targets[1] WITH `breakout: territory|city`, so `primary.breakout`
// was undefined, the breakout branch was skipped, and execution fell through to
// `if (isSong) return { roles: [] }` — the entire per-song geo payload was
// discarded. 93 kpi requests across 28 target signatures were observed; this is
// the one that mattered most.
//
// Graded against tests/fixtures/capture-replay/apple/** (APPEND-ONLY).
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');

const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const shaper = require('../electron/capture/shapers/apple.js');

const IDENTITY = 'ami:identity:ea49209ca6778c2e02dce36ba9339fec';
const KPI = 'https://artists.apple.com/api/measure/stats/kpi';

const kpiUrl = (period, targets, extra = '') =>
  `${KPI}?period=${period}&granularity=d${extra}&targets=${encodeURIComponent(JSON.stringify(targets))}`;

function replayAll() {
  const state = shaper.createState();
  const roles = {};
  const coverage = {};
  for (const { envelope } of replayFixtures('apple')) {
    const res = shaper.shape(toShaperEvent(envelope), state);
    if (!res) continue;
    for (const r of res.roles || []) roles[r] = (roles[r] || 0) + 1;
    if (res.coverage) for (const [k, v] of Object.entries(res.coverage)) coverage[k] = v;
  }
  return { state, roles, coverage, payload: shaper.buildPayload(state) };
}

// ── CAP-15 — the two-target song-geo request ────────────────────────────────

test('apple/multitarget: a two-target song-geo kpi request produces per-song geo rows', () => {
  const { state, roles } = replayAll();
  assert.ok(roles['song-geo'] > 0, 'the song-geo role fires at all');
  const bucket = state.songGeo['2677178824'];
  assert.ok(bucket, 'the recording opened one song (adamId 2677178824)');
  assert.ok(bucket.ltd, 'its geo arrived under the ltd period');
  // Row COUNT, not a serialized blob (spec §6).
  assert.ok(bucket.ltd.terrResults.length > 0, 'territory rows landed');
  assert.equal(bucket.ltd.terrResults.length, 9);
});

test('apple/multitarget: per-song geo carries the real recorded numbers', () => {
  const { payload } = replayAll();
  assert.ok(payload.releaseGeo, 'releaseGeo is emitted');
  const song = payload.releaseGeo.byAdamId['2677178824'].ltd;
  const byCode = Object.fromEntries(song.countries.map((c) => [c.code, c.listeners]));
  assert.equal(byCode.USA, 7348);
  assert.equal(byCode.JPN, 611);
  assert.equal(byCode.GBR, 448);
  assert.equal(song.countries.length, 9);
});

test('apple/multitarget: targets[0] loses its monopoly — a breakout on targets[1] is honoured', () => {
  const state = shaper.createState();
  // The exact live shape: targets[0] has viewBy but NO breakout.
  const targets = [
    { targetId: '2677178824', targetType: 'song', feature: 'plays', song: '2677178824', viewBy: 'territory', artistId: IDENTITY },
    { targetId: '2677178824', targetType: 'song', feature: 'plays', song: '2677178824', breakout: 'territory', viewBy: 'territory', limit: '200', artistId: IDENTITY },
  ];
  const res = shaper.shape({
    url: kpiUrl('ltd', targets),
    json: {
      kpi: {
        startDate: '2015-06-30T00:00:00Z',
        endDate: '2026-08-15T23:59:59Z',
        results: [
          { kpiTotal: 10288, isRollup: true, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', song: '2677178824' } },
          { kpiTotal: 7348, query: { targetType: 'song', targetId: '2677178824', feature: 'plays', song: '2677178824', territory: 'USA' }, meta: { geo: { name: 'United States', countryCode: 'USA' } } },
        ],
      },
    },
  }, state);
  assert.deepEqual(res.roles, ['song-geo']);
  assert.equal(state.songGeo['2677178824'].ltd.terrResults.length, 1,
    'the ROLLUP row is not mistaken for a territory row');
});

test('apple/multitarget: per-song geo NEVER merges into artist-level geo', () => {
  const { payload, state } = replayAll();
  // The recording contains song- and album-scoped territory breakouts but no
  // artist-scoped one, so the artist country block must be honestly empty.
  assert.deepEqual(payload.geo.countries, []);
  assert.equal(state.windows.ltd.terrResults, null, 'no entity rows leaked into the ltd artist window');
  assert.ok(Object.keys(state.songGeo).length > 0, '…while the per-entity buckets are populated');
});

test('apple/multitarget: the strict artist-total contract is preserved', () => {
  const state = shaper.createState();
  // A two-target artist by-song request: the rollup IS the artist total.
  const res = shaper.shape({
    url: kpiUrl('ltd', [
      { targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song', artistId: IDENTITY },
      { targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'song', viewBy: 'song', artistId: IDENTITY },
    ]),
    json: {
      kpi: {
        results: [
          { kpiTotal: 39330, isRollup: true, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays' } },
          { kpiTotal: 10288, query: { targetType: 'song', targetId: '2677178824', feature: 'plays' } },
        ],
      },
    },
  }, state);
  assert.deepEqual(res.roles, ['kpi:ltd']);
  assert.equal(state.windows.ltd.streams, 39330, 'the rollup, not the per-song row, is the total');
});

test('apple/multitarget: a song-scoped breakout never sets the artist top-line', () => {
  const { state } = replayAll();
  // 7348 is a per-song, per-territory figure. It must appear in no window total.
  for (const [period, w] of Object.entries(state.windows)) {
    assert.notEqual(w.streams, 7348, `song geo leaked into ${period}.streams`);
  }
});

// ── CAP-7 — derived period label, l56 / ytd accepted ────────────────────────

test('apple/multitarget: l56 and ytd are accepted period tokens', () => {
  assert.ok(shaper.ACCEPTED_PERIODS.includes('l56'));
  assert.ok(shaper.ACCEPTED_PERIODS.includes('ytd'));
  for (const p of ['l28', 'l7', 'l84', 'ltd']) {
    assert.ok(shaper.ACCEPTED_PERIODS.includes(p), `${p} still accepted`);
  }
});

test('apple/multitarget: a session whose only window is l56 is labelled l56, never l28', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: kpiUrl('l56', [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song', artistId: IDENTITY }]),
    json: {
      kpi: {
        startDate: '2026-06-21T00:00:00Z',
        endDate: '2026-08-15T23:59:59Z',
        results: [{ kpiTotal: 907, isRollup: true, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays' } }],
      },
    },
  }, state);
  assert.deepEqual(res.roles, ['kpi:l56'], 'the l56 role is satisfiable at all');
  const p = shaper.buildPayload(state);
  assert.equal(p.period.label, 'l56');
  assert.notEqual(p.period.label, 'l28');
  assert.equal(p.signals.tagged.accountWindow, 'l56');
  assert.equal(p.account.streams, 907);
});

test('apple/multitarget: a ytd-only session is labelled ytd', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: kpiUrl('ytd', [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song', artistId: IDENTITY }]),
    json: { kpi: { results: [{ kpiTotal: 1543, isRollup: true, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays' } }] } },
  }, state);
  assert.deepEqual(res.roles, ['kpi:ytd']);
  assert.equal(shaper.buildPayload(state).period.label, 'ytd');
});

test('apple/multitarget: the period label equals the window _pickWindow selected', () => {
  const { payload, state } = replayAll();
  assert.equal(payload.period.label, payload.signals.tagged.accountWindow);
  assert.ok(Object.keys(state.windows).includes(payload.period.label),
    'the label names a window that was genuinely observed');
  // The recording's account block comes from ltd — the old hardcode said l28.
  assert.equal(payload.period.label, 'ltd');
});

test('apple/multitarget: an empty session claims no window', () => {
  const p = shaper.buildPayload(shaper.createState());
  assert.equal(p.period.label, 'unknown', 'no data ⇒ no window claim, not a default');
});

// ── CAP-13 — ltd-first for the country scope only ──────────────────────────

test('apple/multitarget: the country scope prefers ltd; other scopes keep WINDOW_PREF', () => {
  assert.equal(shaper.COUNTRY_WINDOW_PREF[0], 'ltd');
  assert.equal(shaper.WINDOW_PREF[0], 'l28', 'WINDOW_PREF itself is untouched');
  const state = shaper.createState();
  const terr = (period, name, total) => shaper.shape({
    url: kpiUrl(period, [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'territory' }]),
    json: { kpi: { results: [{ kpiTotal: total, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', territory: 'USA' }, meta: { geo: { name, countryCode: 'USA' } } }] } },
  }, state);
  // Both windows carry countries; ltd must win even though l28 leads WINDOW_PREF.
  terr('l28', 'United States', 10);
  terr('ltd', 'United States', 4083);
  const p = shaper.buildPayload(state);
  assert.equal(p.geo.countries[0].listeners, 4083, 'the ltd territory result is the one that ships');
  assert.equal(p.signals.tagged.countriesWindow, 'ltd');
  // Cities are unaffected — they keep the l28-first preference.
  assert.equal(shaper._pickWindowKey({ l28: 1, ltd: 2 }, () => true), 'l28');
});

test('apple/multitarget: an ltd territory result is accepted (not dropped for being ltd)', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: kpiUrl('ltd', [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'territory' }]),
    json: { kpi: { results: [{ kpiTotal: 7, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', territory: 'USA' }, meta: { geo: { name: 'United States', countryCode: 'USA' } } }] } },
  }, state);
  assert.deepEqual(res.roles, ['territory']);
});

// ── CAP-19 — the row's own geo meta beats the dictionary and the placeholder ─

test('apple/multitarget: a city name comes from the row, not from a `City <id>` placeholder', () => {
  const { payload } = replayAll();
  assert.ok(payload.geo.cities.length > 0);
  for (const c of payload.geo.cities) {
    assert.ok(!/^City \d+$/.test(c.name), `synthesised placeholder leaked: ${c.name}`);
  }
  assert.equal(payload.geo.cities[0].name, 'Kansas City');
  assert.equal(payload.geo.cities[0].country, 'USA');
});

test('apple/multitarget: the row meta wins even when no dictionary was ever loaded', () => {
  const state = shaper.createState(); // territoryDict / cityDict deliberately empty
  shaper.shape({
    url: kpiUrl('l28', [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'city' }]),
    json: { kpi: { results: [{ kpiTotal: 105, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', city: '4393217' }, meta: { geo: { name: 'Kansas City', areaShortName: 'MO', countryCode: 'USA' } } }] } },
  }, state);
  const p = shaper.buildPayload(state);
  assert.deepEqual(
    { name: p.geo.cities[0].name, region: p.geo.cities[0].region, country: p.geo.cities[0].country },
    { name: 'Kansas City', region: 'MO', country: 'USA' }
  );
});

test('apple/multitarget: a territory keyed by ISO3 resolves its name from the row', () => {
  // The dictionary is keyed by NUMERIC id while kpi rows key territories by
  // ISO3, so a dictionary-only lookup can never resolve one.
  assert.deepEqual(
    shaper._rowGeoMeta({ meta: { geo: { name: 'Japan', countryCode: 'JPN' } } }),
    { name: 'Japan', countryCode: 'JPN', region: null }
  );
  assert.equal(shaper._rowGeoMeta({ kpiTotal: 1 }), null, 'no meta ⇒ null, never a fabricated name');
});

// ── NC-11 — Milestones un-no-op'd ──────────────────────────────────────────

test('apple/multitarget: insights/filter emits milestone items instead of returning []', () => {
  const { roles, state, coverage } = replayAll();
  assert.ok(roles.milestones > 0, 'the milestones role fires');
  assert.equal(state.milestones.length, 13);
  assert.equal(coverage.milestones.observed, 13);
  assert.equal(coverage.milestones.source, 'api');
});

test('apple/multitarget: milestone text is stored VERBATIM and no number is re-derived', () => {
  const { state } = replayAll();
  const artistCard = state.milestones.find((m) => m.dataSet === 'ARTIST');
  assert.ok(artistCard, 'an artist-scoped milestone exists');
  // Apple's own copy, markup and all — untouched.
  assert.ok(artistCard.insightText.includes('<strong>'));
  assert.equal(typeof artistCard.insightTextForCard, 'string');
  assert.equal(artistCard.insightType, 'TM1A_MILESTONES_CUMULATIVE');
  // Nothing numeric was parsed OUT of the copy into a metric field.
  assert.ok(!('plays' in artistCard) && !('total' in artistCard) && !('value' in artistCard));
  // The structured query block IS read (it is data, not copy).
  assert.equal(artistCard.query.feature, 'PLAYS');
  assert.ok(artistCard.geo.isoCodeCountry);
});

test('apple/multitarget: all four insights/filter request variants merge by insight id', () => {
  const { state } = replayAll();
  const ids = state.milestones.map((m) => m.insightId);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate cards across the 8 responses');
  // Song- and artist-scoped cards both survive (the ?songId and ?geoId variants).
  const sets = new Set(state.milestones.map((m) => m.dataSet));
  assert.ok(sets.has('ARTIST') && sets.has('SONG'));
});

test('apple/multitarget: an unrecognised insights body satisfies no role and is counted', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: `https://artists.apple.com/api/measure/insights/filter/${IDENTITY}?period=l28`,
    json: { somethingElse: true },
  }, state);
  assert.deepEqual(res.roles, []);
  assert.equal(state.milestones.length, 0);
  assert.equal(state._parseIssues[0].type, 'apple_insights_no_items');
});

test('apple/multitarget: a milestone with no insightId is dropped, never keyed on a guess', () => {
  assert.deepEqual(shaper._parseMilestones({ data: { insights: [{ insightText: 'x' }] } }, 'l28'), []);
});

// ── §2.5 item 6 — the new optional roles ───────────────────────────────────

test('apple/multitarget: details:albums is read as its own entity with a denominator', () => {
  const { roles, coverage, state, payload } = replayAll();
  assert.ok(roles['details:albums'] > 0);
  assert.equal(coverage['details:albums'].observed, 6);
  assert.equal(coverage['details:albums'].expected, 6);
  assert.equal(state.albumDetails.ltd.rows.length, 6);
  // Albums must NOT be merged into the song release set: replaying WITHOUT the
  // album responses must produce exactly the same releases.
  const bare = shaper.createState();
  for (const { envelope } of replayFixtures('apple')) {
    if (envelope.request.url.includes('/details/albums')) continue;
    shaper.shape(toShaperEvent(envelope), bare);
  }
  const barePayload = shaper.buildPayload(bare);
  assert.deepEqual(
    payload.releases.map((r) => r.title).sort(),
    barePayload.releases.map((r) => r.title).sort(),
    'the album grid changed the song release set — it must be a distinct entity'
  );
  assert.equal(barePayload.signals.tagged.albumDetails.ltd, undefined);
});

test('apple/multitarget: shazam and regions fire when observed', () => {
  const { roles, state } = replayAll();
  assert.ok(roles.shazam > 0);
  assert.ok(roles.regions > 0);
  assert.ok(state.regionDict.size > 0);
});

test('apple/multitarget: an EMPTY playlist/station breakout satisfies no role', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: kpiUrl('l28', [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'playlist', limit: '6' }]),
    json: { kpi: { startDate: 'x', endDate: 'y', results: [] } },
  }, state);
  assert.deepEqual(res.roles, [], 'observed-but-empty is not satisfied');
  assert.deepEqual(state.playlistsByWindow, {});
});

test('apple/multitarget: a populated playlist / station breakout fires its role', () => {
  const state = shaper.createState();
  const pl = shaper.shape({
    url: kpiUrl('l28', [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'playlist' }]),
    json: { kpi: { results: [{ kpiTotal: 12, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', playlist: 'pl.1' } }] } },
  }, state);
  assert.deepEqual(pl.roles, ['playlists']);
  const st = shaper.shape({
    url: kpiUrl('l28', [{ targetId: IDENTITY, targetType: 'artist', feature: 'spins', breakout: 'station' }]),
    json: { kpi: { results: [{ kpiTotal: 3, query: { targetType: 'artist', targetId: IDENTITY, feature: 'spins', station: 's1' } }] } },
  }, state);
  assert.deepEqual(st.roles, ['stations']);
  assert.equal(state.playlistsByWindow.l28.length, 1);
  assert.equal(state.stationsByWindow.l28.length, 1);
});

// ── §4 / §7 ────────────────────────────────────────────────────────────────

test('apple/multitarget: details:songs reports its data.total denominator', () => {
  const { coverage } = replayAll();
  assert.equal(coverage['details:songs'].source, 'api');
  // 2026-09-24 optimize-16 (U13a): was 6 — that was the /details/nri COLLECTION
  // count (6 singles/EPs) wrongly reported as the song-grid denominator. The
  // song grid's own data.total is 11.
  assert.equal(coverage['details:songs'].expected, 11);
  assert.ok(coverage['details:songs'].observed >= 1);
});

test('apple/multitarget: legacy payload keys keep their shapes; new data rides under signals.tagged', () => {
  const { payload } = replayAll();
  assert.equal(payload.kind, 'streaming');
  assert.equal(payload.platform, 'apple');
  assert.equal(payload.artistRef.id, IDENTITY);
  for (const k of ['followers', 'monthlyListeners', 'streams', 'saves', 'playlistAdds']) {
    assert.ok(k in payload.account);
  }
  assert.ok(Array.isArray(payload.geo.countries) && Array.isArray(payload.geo.cities));
  assert.ok(payload.signals.windows, 'the legacy per-window signal block survives');
  assert.ok(payload.releaseGeo.byAdamId, 'the canonical releaseGeo contract name is unchanged');
  const tagged = payload.signals.tagged;
  for (const k of ['accountWindow', 'countriesWindow', 'citiesWindow', 'demographicsWindow',
    'observedPeriods', 'windowSpans', 'milestones', 'playlistsByWindow', 'stationsByWindow',
    'albumDetails', 'shazam', 'parseIssues']) {
    assert.ok(k in tagged, `signals.tagged.${k}`);
  }
  assert.deepEqual(tagged.parseIssues, []);
  assert.deepEqual(tagged.observedPeriods.sort(), ['l28', 'l56', 'l7', 'l84', 'ltd', 'ytd']);
});
