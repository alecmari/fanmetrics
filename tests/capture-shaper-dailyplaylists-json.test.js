'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WAVE C · Daily Playlists GraphQL promotion — spec §2.2
//
// DP is a Gatsby SPA over exactly ONE endpoint: `POST api.dailyplaylists.com/
// graphql`. The census observed 20 JSON patterns and consumed ZERO — the whole
// submission ledger resolves in a single round trip as `data.allTrackSubmissions[]`
// while the checklist was asking the user to expand every card and scroll every
// table BY HAND to reconstruct it.
//
// Because every request shares one URL, `matches()` cannot tell the queries
// apart; classification happens in `shape()` over the PARSED BODY. The fixture
// corpus stores request bodies as recorder SUMMARIES with long strings
// ellipsis-truncated, so this file asserts on the ROOT OPERATION only and never
// on full query text (fixtures README).
//
// Assertions are mutation-resistant (spec §6); each headline one carries a
// REVERT-DETECTOR note naming what breaks it.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');

const dp = require('../electron/capture/shapers/dailyplaylists');
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const { CaptureRun } = require('../electron/capture/capture-session');
const { ROLE_PARTIAL, ROLE_SATISFIED } = require('../electron/internal-tier/observer/capture-session');

const FIXTURES = replayFixtures('dailyplaylists');
const byName = (re) => FIXTURES.filter((f) => re.test(f.name));
const one = (re) => {
  const hits = byName(re);
  assert.equal(hits.length, 1, `expected exactly one fixture matching ${re}, got ${hits.length}`);
  return hits[0];
};

const SUBMISSIONS_FX = one(/query-alltracksubmissions/);
const ANALYTICS_FX = one(/query-dashboardanalytics/);
const ARTISTS_FX = one(/query-allartists/);
const USER_FX = one(/query-user-/);
const ERRORS_FX = one(/mutation-syncspotifydata/);

const GQL_URL = 'https://api.dailyplaylists.com/graphql';

/** A synthetic GraphQL response event. Built in-test; never an edited fixture. */
function gql(data, opts) {
  const o = opts || {};
  return {
    url: GQL_URL,
    method: 'POST',
    postData: o.postData || null,
    json: o.errors ? { data, errors: o.errors } : { data },
  };
}

function submissionRow(i, over) {
  return {
    spotifyUserId: 'user-1',
    status: 'approved',
    createdAt: `2026-07-${String(10 + (i % 18)).padStart(2, '0')}T12:00:00.000Z`,
    declineReason: null,
    isAutomatedSubmission: false,
    track: {
      spotifyId: `trk${i}`, name: `Track ${i}`, artists: 'Synthetic Artist',
      artistsArr: [{ displayName: 'Synthetic Artist', spotifyId: 'art1' }],
      acceptanceRate: 50, acceptedSubmissions: 3,
    },
    playlist: {
      id: 1000 + i, name: `Playlist ${i}`, ownerName: `Curator ${i}`, ownerSlug: `curator-${i}`,
      spotifyId: `pl${i}`, spotifyOwnerId: `own${i}`, totalTracks: 100 + i, totalFollowers: 500 + i,
    },
    ...(over || {}),
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// §2.2 — one endpoint, classification in shape()
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: matches() claims the single GraphQL POST and nothing else', () => {
  assert.equal(dp.matches(GQL_URL, 'POST'), 'graphql');
  assert.equal(dp.matches(GQL_URL), 'graphql', 'method is optional');
  assert.equal(dp.matches(GQL_URL, 'GET'), null, 'a GET to the same path is not a query response');
  assert.equal(dp.matches('https://api.dailyplaylists.com/token-verify', 'POST'), null);
  assert.equal(dp.matches('https://dailyplaylists.com/dashboard/', 'POST'), null);
  assert.equal(dp.matches('https://evil.example/api.dailyplaylists.com/graphql', 'POST'), null,
    'the host is anchored, not merely contained');
  assert.ok(Array.isArray(dp.matchers) && dp.matchers.length === 1, 'one endpoint, one matcher');
});

test('dailyplaylists: every recorded GraphQL fixture is claimed by the one matcher', () => {
  const gqlFixtures = byName(/^graphql--/);
  assert.ok(gqlFixtures.length >= 11, `expected the recorded graphql family, got ${gqlFixtures.length}`);
  for (const { name, envelope } of gqlFixtures) {
    const evt = toShaperEvent(envelope);
    assert.equal(dp.matches(evt.url, evt.method), 'graphql', name);
  }
});

test('dailyplaylists: the ROOT OPERATION is read off postData (never the full query text)', () => {
  // The corpus truncates long strings inside the recorded request shape, so the
  // operation NAME is the only safe request-side assertion.
  const cases = [
    [SUBMISSIONS_FX, 'allTrackSubmissions'],
    [ANALYTICS_FX, 'dashboardAnalytics'],
    [ARTISTS_FX, 'allArtists'],
    [USER_FX, 'User'],
    [ERRORS_FX, 'syncSpotifyData'],
  ];
  for (const [fx, expected] of cases) {
    const evt = toShaperEvent(fx.envelope);
    assert.equal(dp._rootOperation(evt.postData), expected, fx.name);
  }
  assert.strictEqual(dp._rootOperation(null), null);
  assert.strictEqual(dp._rootOperation('not json and not a query'), null);
  assert.equal(dp._rootOperation('{"operationName":"Explicit","query":"query Explicit { x }"}'), 'Explicit');
});

test('dailyplaylists: classification routes by the data KEYS present, not by the URL', () => {
  const state = dp.createState();
  // Same URL every time — only the body differs.
  assert.deepEqual(dp.shape(gql({ allArtists: [{ displayName: 'A', spotifyId: 'a' }] }), state).roles, ['songCards']);
  assert.deepEqual(dp.shape(gql({ dashboardAnalytics: { songs: 1, submissions: 2, approved: 1, pending: 0, ratings: 0 } }), state).roles, ['headerStats']);
  assert.deepEqual(dp.shape(gql({ allTrackSubmissions: [submissionRow(1)] }), state).roles, ['detailRows']);
  // An unrelated query satisfies nothing.
  assert.strictEqual(dp.shape(gql({ SiteConfig: { creditsPromotion: false } }), state), null);
});

test('dailyplaylists: the recorded corpus produces the three roles across its bodies', () => {
  const state = dp.createState();
  const seen = new Set();
  for (const { envelope } of FIXTURES) {
    const res = dp.shape(toShaperEvent(envelope), state);
    for (const r of (res && res.roles) || []) seen.add(r);
  }
  assert.deepEqual([...seen].sort(), ['detailRows', 'headerStats', 'songCards']);
  assert.ok(state.jsonByKey.size > 0, 'submissions were consumed (0 before the promotion)');
  assert.ok(state.analytics && state.analytics.submissions != null, 'the denominator tile was consumed');
});

// ═════════════════════════════════════════════════════════════════════════════
// errors[] is a DEGRADED signal, never partial data
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: a body carrying errors[] satisfies NO role and counts a parse issue', () => {
  const state = dp.createState();
  const res = dp.shape(toShaperEvent(ERRORS_FX.envelope), state);

  // REVERT-DETECTOR: reading `body.data` before checking `errors[]` would let
  // this envelope satisfy a role from its partial data block.
  assert.deepEqual(res.roles, [], 'an error envelope is not data');
  assert.ok(res.degraded.includes('shaper-errors'));
  assert.equal(state.graphqlErrors, 1);
  assert.equal(state.jsonByKey.size, 0);

  const issue = state._domIssues.find((i) => i.type === 'dp_graphql_error_envelope');
  assert.ok(issue, 'the error envelope is recorded');
  assert.equal(issue.operation, 'syncSpotifyData');
});

test('dailyplaylists: an errors[] body must not partially satisfy a role even when data is present', () => {
  const state = dp.createState();
  const res = dp.shape(gql({ allTrackSubmissions: [submissionRow(1), submissionRow(2)] }, {
    errors: [{ message: 'partial failure' }],
  }), state);
  assert.deepEqual(res.roles, []);
  assert.equal(state.jsonByKey.size, 0, 'not one row was taken from an error envelope');
});

test('dailyplaylists: error envelopes surface as a run-level degradation', () => {
  const run = new CaptureRun('dailyplaylists', { accountId: 'a', runId: 'r' });
  run.handleResponse(toShaperEvent(ERRORS_FX.envelope));
  const st = run.getStatus();
  assert.equal(st.degraded.is, true);
  assert.ok(st.degraded.reasons.includes('shaper-errors'));
});

// ═════════════════════════════════════════════════════════════════════════════
// The DENOMINATOR — dashboardAnalytics.submissions, and the truncation signal
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: TRUNCATION SIGNAL — rows below the analytics total leave detailRows PARTIAL', () => {
  const state = dp.createState();
  dp.shape(toShaperEvent(SUBMISSIONS_FX.envelope), state);
  const res = dp.shape(toShaperEvent(ANALYTICS_FX.envelope), state);

  const cov = res.coverage.detailRows;
  // REVERT-DETECTOR: dropping the denominator (or sourcing it from the row count
  // itself) makes expected null-or-equal and this comparison vacuous.
  assert.equal(cov.expected, state.analytics.submissions, 'the denominator is the analytics tile');
  assert.ok(cov.expected > cov.observed,
    `the recorded body is genuinely short of its own total: ${cov.observed} of ${cov.expected}`);
  assert.ok(res.degraded.includes('denominator-unknown'),
    'a short list is the silent-truncation signal — the run says so');

  const payload = dp.buildPayload(state);
  assert.equal(payload.signals.tagged.detailRows.truncationSuspected, true);
  assert.equal(payload.signals.tagged.detailRows.expected, cov.expected);
});

test('dailyplaylists: TRUNCATION SIGNAL — the run reports detailRows PARTIAL and not complete', () => {
  const run = new CaptureRun('dailyplaylists', { accountId: 'a', runId: 'r' });
  run.handleResponse(toShaperEvent(SUBMISSIONS_FX.envelope));
  run.handleResponse(toShaperEvent(ANALYTICS_FX.envelope));

  const st = run.getStatus();
  const rows = st.steps.find((s) => s.role === 'detailRows');
  assert.equal(rows.state, ROLE_PARTIAL);
  assert.ok(rows.observed < rows.expected);
  assert.match(rows.label, /\d+ of \d+/, 'the step label reads "N of M"');
  assert.equal(st.complete, false);
  assert.equal(st.degraded.is, true);
  assert.ok(st.degraded.reasons.includes('denominator-unknown'));
});

test('dailyplaylists: a list that MEETS its denominator satisfies the role', () => {
  const state = dp.createState();
  const rows = Array.from({ length: 6 }, (_, i) => submissionRow(i));
  dp.shape(gql({ allTrackSubmissions: rows }), state);
  const res = dp.shape(gql({ dashboardAnalytics: { songs: 2, submissions: 6, approved: 6, pending: 0, ratings: 0 } }), state);
  assert.equal(res.coverage.detailRows.observed, 6);
  assert.equal(res.coverage.detailRows.expected, 6);
  assert.ok(!res.degraded, 'a complete list is not degraded');

  const run = new CaptureRun('dailyplaylists', { accountId: 'a', runId: 'r' });
  run.handleResponse(gql({ allTrackSubmissions: rows }));
  run.handleResponse(gql({ dashboardAnalytics: { songs: 2, submissions: 6, approved: 6, pending: 0, ratings: 0 } }));
  assert.equal(run.getStatus().steps.find((s) => s.role === 'detailRows').state, ROLE_SATISFIED);
});

test('dailyplaylists: with NO analytics tile the denominator is an honest UNKNOWN, never zero', () => {
  const state = dp.createState();
  const res = dp.shape(gql({ allTrackSubmissions: [submissionRow(1)] }), state);
  assert.strictEqual(res.coverage.detailRows.expected, null,
    'unknown is null — never 0, and never the row count standing in for itself');
  assert.equal(dp.buildPayload(state).signals.tagged.detailRows.denominatorSource, null);
});

test('dailyplaylists: the JSON analytics tile OVERRIDES the scraped DOM KPI tiles', () => {
  const state = dp.createState();
  dp.shapeDom({ hydrated: true, cardCount: 2, rows: [], headerStats: { songs: 1, submissions: 2, approved: 1, pending: 0 } }, state);
  assert.equal(state.headerStats.submissions, 2);
  dp.shape(gql({ dashboardAnalytics: { songs: 12, submissions: 128, approved: 46, pending: 0, ratings: 0 } }), state);
  assert.equal(state.headerStats.submissions, 128, 'the typed API value wins');
  // A later DOM poll must not clobber it back.
  dp.shapeDom({ hydrated: true, cardCount: 2, rows: [], headerStats: { songs: 1, submissions: 2, approved: 1, pending: 0 } }, state);
  assert.equal(state.headerStats.submissions, 128, 'and it stays won');
});

// ═════════════════════════════════════════════════════════════════════════════
// Row identity — an OPEN QUESTION, kept visible
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: with no row id, rows key by the composite and the gap is recorded ONCE', () => {
  const state = dp.createState();
  dp.shape(gql({ allTrackSubmissions: [submissionRow(1), submissionRow(2)] }), state);
  dp.shape(gql({ allTrackSubmissions: [submissionRow(3)] }), state);

  const issues = state._domIssues.filter((i) => i.type === 'dp_missing_submission_id');
  assert.equal(issues.length, 1, 'recorded once per run, not once per row');
  assert.equal(dp.buildPayload(state)._captureIssues.honesty.some((i) => i.type === 'dp_missing_submission_id'), true,
    'and surfaced in the payload so the open question stays visible');

  const key = dp._submissionKey(submissionRow(1));
  assert.ok(key.startsWith('k:'), 'composite key');
  assert.ok(key.includes('pl1') && key.includes('trk1'), 'playlist + track spotify ids');
});

test('dailyplaylists: a row id, when one appears, TAKES OVER as the key', () => {
  const withId = submissionRow(1, { id: 'sub-42' });
  assert.equal(dp._submissionKey(withId), 'id:sub-42');
  const state = dp.createState();
  dp.shape(gql({ allTrackSubmissions: [withId] }), state);
  assert.equal(state._domIssues.filter((i) => i.type === 'dp_missing_submission_id').length, 0,
    'an id-bearing row raises no missing-id gap');
});

test('dailyplaylists: the composite key deduplicates a re-observed list (no doubling)', () => {
  const state = dp.createState();
  const rows = [submissionRow(1), submissionRow(2), submissionRow(3)];
  dp.shape(gql({ allTrackSubmissions: rows }), state);
  dp.shape(gql({ allTrackSubmissions: rows }), state);
  assert.equal(state.jsonByKey.size, 3, 'the same three submissions, not six');
  assert.equal(dp.buildPayload(state).submissions.length, 3);
});

test('dailyplaylists: two submissions of the SAME track to DIFFERENT playlists stay distinct', () => {
  const state = dp.createState();
  const a = submissionRow(1);
  const b = submissionRow(1);
  b.playlist = { ...b.playlist, spotifyId: 'plOTHER', name: 'Other Playlist', ownerName: 'Other Curator' };
  dp.shape(gql({ allTrackSubmissions: [a, b] }), state);
  assert.equal(state.jsonByKey.size, 2, 'the composite key separates them, as it must');
});

// ═════════════════════════════════════════════════════════════════════════════
// Field mapping + JSON-wins precedence
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: the recorded body maps onto the legacy submission shape', () => {
  const state = dp.createState();
  dp.shape(toShaperEvent(SUBMISSIONS_FX.envelope), state);
  const payload = dp.buildPayload(state);
  assert.ok(payload.submissions.length > 0);

  const LEGACY = ['trackTitle', 'curatorName', 'curatorEmail', 'playlistName', 'playlistUrl',
    'playlistSaves', 'playlistTrackCount', 'pitchType', 'credits', 'status', 'feedback',
    'datePitched', 'dateResolved', 'commentLink'];
  for (const s of payload.submissions) {
    for (const k of LEGACY) assert.ok(Object.prototype.hasOwnProperty.call(s, k), `missing legacy field ${k}`);
    assert.ok(['accepted', 'rejected', 'pending'].includes(s.status));
    assert.match(s.datePitched, /^\d{4}-\d{2}-\d{2}$/, 'dates are ISO days');
    assert.strictEqual(s.feedback, null, 'DP shows no curator feedback to the artist');
    assert.equal(s.pitchType, 'playlist');
  }
});

test('dailyplaylists: statuses map through the frozen contract, not a local table', () => {
  const state = dp.createState();
  dp.shape(gql({
    allTrackSubmissions: [
      submissionRow(1, { status: 'approved' }),
      submissionRow(2, { status: 'declined', declineReason: 'not a fit' }),
      submissionRow(3, { status: 'pending' }),
    ],
  }), state);
  const byTrack = new Map(dp.buildPayload(state).submissions.map((s) => [s.trackTitle, s]));
  assert.equal(byTrack.get('Track 1').status, 'accepted');
  assert.equal(byTrack.get('Track 2').status, 'rejected');
  assert.equal(byTrack.get('Track 3').status, 'pending');
  assert.equal(byTrack.get('Track 2').raw.declineReason, 'not a fit',
    'the decline REASON is a platform code and rides raw, not the feedback field');
});

test('dailyplaylists: a JSON row and a DOM row for the same (track, playlist) collapse to ONE', () => {
  const state = dp.createState();
  dp.shapeDom({
    hydrated: true, cardCount: 1,
    rows: [{
      trackTitle: 'Track 1', playlistName: 'Playlist 1', curatorName: 'Curator 1',
      playlistTrackCount: 100, playlistSaves: 500, rawDate: '10/07/2026', rawStatus: 'accepted',
    }],
  }, state);
  assert.equal(dp.buildPayload(state).submissions.length, 1);

  dp.shape(gql({ allTrackSubmissions: [submissionRow(1)] }), state);
  const payload = dp.buildPayload(state);
  // REVERT-DETECTOR: emitting both stores unconditionally doubles the row here.
  assert.equal(payload.submissions.length, 1, 'no fork');
  assert.equal(payload.submissions[0].raw.source, 'api', 'the JSON row WINS');
  assert.equal(payload.signals.tagged.detailRows.jsonRows, 1);
  assert.equal(payload.signals.tagged.detailRows.domRows, 0);
});

test('dailyplaylists: a DOM row the JSON never covered still lands (fallback intact)', () => {
  const state = dp.createState();
  dp.shape(gql({ allTrackSubmissions: [submissionRow(1)] }), state);
  dp.shapeDom({
    hydrated: true, cardCount: 1,
    rows: [{
      trackTitle: 'A Track The API Never Sent', playlistName: 'Some Playlist', curatorName: 'C',
      playlistTrackCount: 1, playlistSaves: 2, rawDate: '01/01/2026', rawStatus: 'pending',
    }],
  }, state);
  const payload = dp.buildPayload(state);
  assert.equal(payload.submissions.length, 2, 'the uncovered DOM row is NOT dropped');
  assert.equal(payload.signals.tagged.detailRows.domRows, 1);
});

test('dailyplaylists: with NO network traffic the DOM lane behaves exactly as before', () => {
  const state = dp.createState();
  const res = dp.shapeDom({
    hydrated: true, cardCount: 2, expandedCount: 1,
    headerStats: { songs: 2, submissions: 5, approved: 1, pending: 4 },
    rows: [{
      trackTitle: 'T', playlistName: 'P', curatorName: 'C',
      playlistTrackCount: 1, playlistSaves: 2, rawDate: '01/01/2026', rawStatus: 'accepted',
    }],
  }, state);
  assert.deepEqual(res.roles.sort(), ['detailRows', 'headerStats', 'songCards']);
  const payload = dp.buildPayload(state);
  assert.equal(payload.submissions.length, 1);
  assert.deepEqual(payload._headerStats, { songs: 2, submissions: 5, approved: 1, pending: 4 });
});

test('dailyplaylists: parse-quality counters now count JSON field misses too', () => {
  const state = dp.createState();
  dp.shape(gql({
    allTrackSubmissions: [
      // A row the API returned with nulls where the DOM table shows numbers.
      { status: null, createdAt: null, track: { spotifyId: 't', name: 'T' }, playlist: { spotifyId: 'p', name: 'P', totalTracks: null, totalFollowers: null } },
    ],
  }), state);
  assert.equal(state.unresolved.statusParseFails, 1);
  assert.equal(state.unresolved.dateParseFails, 1);
  assert.equal(state.unresolved.trackCountFails, 1);
  assert.equal(state.unresolved.savesFails, 1);
  assert.ok(dp.buildPayload(state)._honesty.unresolved.statusParseFails >= 1,
    'and they surface in the existing _honesty block');
});

// ═════════════════════════════════════════════════════════════════════════════
// §7 dual-emit
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: §7 — _headerStats / _songSummaries / _honesty keep their shapes', () => {
  const state = dp.createState();
  for (const { envelope } of FIXTURES) dp.shape(toShaperEvent(envelope), state);
  const payload = dp.buildPayload(state);
  assert.deepEqual(Object.keys(payload._headerStats).sort(), ['approved', 'pending', 'songs', 'submissions']);
  assert.ok(payload.signals && payload.signals.tagged, 'the extension key exists');
  assert.ok(!('signals' in payload._headerStats), 'nothing was nested into a legacy block');
});

test('dailyplaylists: §7 — the tagged block carries operations and error counts', () => {
  const state = dp.createState();
  for (const { envelope } of FIXTURES) dp.shape(toShaperEvent(envelope), state);
  const tagged = dp.buildPayload(state).signals.tagged;
  assert.ok(tagged.graphql.operations.includes('allTrackSubmissions'));
  assert.ok(tagged.graphql.operations.includes('dashboardAnalytics'));
  assert.ok(tagged.graphql.errorEnvelopes >= 1, 'the recorded corpus contains real error envelopes');
  assert.ok(tagged.userContext, 'the User quota block was captured');
  assert.ok(Array.isArray(tagged.artists) && tagged.artists.length > 0);
});

test('dailyplaylists: replay is order-independent', () => {
  const forward = dp.createState();
  const reverse = dp.createState();
  for (const { envelope } of FIXTURES) dp.shape(toShaperEvent(envelope), forward);
  for (const { envelope } of FIXTURES.slice().reverse()) dp.shape(toShaperEvent(envelope), reverse);
  assert.equal(dp.buildPayload(forward).submissions.length, dp.buildPayload(reverse).submissions.length);
  assert.deepEqual(forward.analytics, reverse.analytics);
});

// ═════════════════════════════════════════════════════════════════════════════
// PASSIVITY LAW
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: PASSIVITY — the DOM script contains no click/submit/fetch/navigation', () => {
  const src = dp.domScript;
  const FORBIDDEN = [
    /\.click\s*\(/, /\.submit\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/,
    /\bWebSocket\b/, /\.send\s*\(/, /location\s*\.\s*(?:href|assign|replace)\s*=/,
    /\.scrollIntoView\s*\(/, /window\s*\.\s*scrollTo\s*\(/, /\.dispatchEvent\s*\(/,
    /navigator\s*\.\s*sendBeacon/, /\.requestSubmit\s*\(/,
  ];
  for (const re of FORBIDDEN) assert.ok(!re.test(src), `dp domScript must not contain ${re}`);
});

test('dailyplaylists: PASSIVITY — the shaper module initiates nothing', () => {
  const src = require('fs').readFileSync(require.resolve('../electron/capture/shapers/dailyplaylists.js'), 'utf8');
  for (const re of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /Network\.replayXHR/, /Runtime\.evaluate/, /Page\.navigate/]) {
    assert.ok(!re.test(src), `dp shaper must not contain ${re}`);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Robustness
// ═════════════════════════════════════════════════════════════════════════════

test('dailyplaylists: malformed bodies never throw and never invent rows', () => {
  const state = dp.createState();
  const bad = [null, undefined, 42, 'string', [], {}, { data: null }, { data: [] },
    { data: { allTrackSubmissions: null } }, { data: { allTrackSubmissions: [null, 3, 'x'] } },
    { data: { dashboardAnalytics: 'nope' } }];
  for (const json of bad) {
    assert.doesNotThrow(() => dp.shape({ url: GQL_URL, method: 'POST', json }, state), JSON.stringify(json));
  }
  assert.equal(state.jsonByKey.size, 0);
  assert.strictEqual(state.analytics, null);
});

test('dailyplaylists: a submission row with neither track nor playlist is skipped', () => {
  assert.strictEqual(dp._normalizeJsonSubmission({ status: 'approved' }), null);
  assert.strictEqual(dp._normalizeJsonSubmission(null), null);
});
