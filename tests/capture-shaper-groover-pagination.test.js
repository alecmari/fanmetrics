'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WAVE C · Groover network promotion — spec §2.1
//
// The headline defect this file pins is the `3 of 73` class: the old shaper
// took its denominator from a SCRAPED FOOTER STRING, so a run that had read a
// fraction of the feed reported itself complete. The fix is the DRF envelope's
// `count` as the only denominator plus a union over the observed `offset` walk.
//
// Assertions here are MUTATION-RESISTANT (spec §6): they assert the property
// the census proved, not a snapshot. Every one of them fails if the fix is
// reverted — that is checked by hand in the wave report, and each such
// assertion carries a "REVERT-DETECTOR" note naming what breaks it.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');

const groover = require('../electron/capture/shapers/groover');
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const { CaptureRun } = require('../electron/capture/capture-session');
const { ROLE_PARTIAL, ROLE_SATISFIED } = require('../electron/internal-tier/observer/capture-session');

// ── Fixture helpers ──────────────────────────────────────────────────────────

const FIXTURES = replayFixtures('groover');

function fixturesMatching(re) {
  return FIXTURES.filter((f) => re.test(f.name));
}

/** The band-190319 offset 0/20/40 walk, in offset order (the real page walk). */
function submissionWalk() {
  const rows = fixturesMatching(/^submissions-page--\d+-band-id-190319-offset-\d+-all-tracks/);
  return rows.sort((a, b) => {
    const oa = Number((a.name.match(/offset-(\d+)/) || [])[1] || 0);
    const ob = Number((b.name.match(/offset-(\d+)/) || [])[1] || 0);
    return oa - ob;
  });
}

function feedWalk(state) {
  for (const { envelope } of submissionWalk()) groover.shape(toShaperEvent(envelope), state);
  return state;
}

// A SYNTHETIC list envelope, built in-test. The recorded corpus is APPEND-ONLY
// ground truth and is never edited to make a test pass (fixtures README); when a
// case the recordings do not contain is needed — here, a walk that actually
// REACHES the count — it is constructed explicitly and labelled as such.
function syntheticPage({ bandId = '999', offset = 0, limit = 20, count, ids, next = null }) {
  return {
    url: `https://groover.co/core/submission/submissions/?band_id=${bandId}&offset=${offset}&limit=${limit}`,
    method: 'GET',
    json: {
      count,
      next,
      previous: null,
      results: ids.map((id) => ({
        id,
        status: 'Fn',
        progress_status: 'done',
        influencer: 5000 + (id % 7),
        influencer_email: `curator${id}@example.test`,
        influencer_cost: '2.00',
        track: { id: 111, name: 'Synthetic Track', link: null, album_cover: null, release_date: '2026-01-01' },
        campaign: { id: 222, info: 'synthetic pitch text' },
        date_sent: '2026-06-01T00:00:00Z',
        date_answered: '2026-06-02T00:00:00Z',
        status_history: [],
        answer: {
          id: 900 + id,
          feedback: 'synthetic feedback',
          rating: null,
          link: 'https://open.spotify.com/playlist/SYNTH',
          messages: [],
          decisions: [3],
          given_opportunities: [{
            id: id, opportunity: 'spotify-playlist', status: 'done',
            links: ['https://open.spotify.com/playlist/SYNTH'], context: {},
            completed_at: '2026-06-02T00:00:00Z',
          }],
        },
      })),
    },
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// §2.1 — the promotion itself
// ═════════════════════════════════════════════════════════════════════════════

test('groover: is a NETWORK shaper now — matchers exist and matches() classifies the /core surface', () => {
  assert.ok(Array.isArray(groover.matchers) && groover.matchers.length > 0,
    'groover must expose network matchers (it was DOM-only)');

  const cases = [
    ['https://groover.co/core/submission/submissions/?band_id=1&offset=0&limit=20', 'submissions'],
    ['https://groover.co/core/submission/submissions/count/?band_id=1&track_ids=2', 'submissions-count'],
    ['https://groover.co/core/submission/submission/meta/', 'submission-meta'],
    ['https://groover.co/core/track/track/?band_id=1', 'tracks'],
    ['https://groover.co/core/track/track/dashboard/?band_id=1', 'tracks'],
    ['https://groover.co/core/track/track/5470911/', 'tracks'],
    ['https://groover.co/core/submission/filter-campaign/', 'campaigns'],
    ['https://groover.co/core/product/service/sent_for_track/?track=1', 'campaigns'],
    ['https://groover.co/core/band/band/self/', 'band-stats'],
    ['https://groover.co/core/band/band/190319/stats/', 'band-stats'],
    ['https://groover.co/core/influencer/statsv3/?bulk=1,2,3', 'influencers'],
    ['https://groover.co/core/answer/rating-criteria/?answer_id=1', 'rating-criteria'],
  ];
  for (const [url, expected] of cases) {
    assert.equal(groover.matches(url), expected, `matches(${url})`);
  }
  // Order matters: `/submissions/count/` must NOT be swallowed by the list matcher.
  assert.notEqual(groover.matches('https://groover.co/core/submission/submissions/count/?band_id=1'), 'submissions');
  // Non-Groover traffic is never claimed.
  assert.equal(groover.matches('https://example.com/core/submission/submissions/'), 'submissions',
    'the matcher is path-shaped; host scoping is the observer/session boundary');
  assert.equal(groover.matches('https://groover.co/en/band/dashboard/'), null);
});

test('groover: the recorded corpus flows through shape() and produces JSON rows', () => {
  const state = groover.createState();
  let matched = 0;
  for (const { envelope } of FIXTURES) {
    const evt = toShaperEvent(envelope);
    if (groover.matches(evt.url)) matched++;
    assert.doesNotThrow(() => groover.shape(evt, state));
  }
  assert.ok(matched >= 25, `expected most of the 30-fixture corpus to be claimed, got ${matched}`);
  assert.ok(state.jsonById.size > 0, 'JSON submissions were consumed (0 before the promotion)');
  assert.ok(state.influencerById.size > 0, 'the statsv3 curator-identity join was consumed');
});

// ═════════════════════════════════════════════════════════════════════════════
// The 3-of-73 regression — denominator + offset union
// ═════════════════════════════════════════════════════════════════════════════

test('groover: 3-of-73 REGRESSION — a count above the rows fed leaves responseFeed PARTIAL', () => {
  const state = feedWalk(groover.createState());

  // REVERT-DETECTOR: restoring `paginationTotal` (or any scroll heuristic) as the
  // source, or dropping the coverage record, makes `expected` null or equal to
  // `observed` and this assertion fails.
  assert.equal(state.apiCount, 45, 'the denominator is the DRF envelope count, verbatim');

  const cov = groover._feedCoverage(state);
  assert.equal(cov.source, 'api', 'the denominator came from the API, not the DOM');
  assert.equal(cov.expected, 45);
  assert.ok(cov.observed < cov.expected,
    `the recorded walk is a genuine shortfall: ${cov.observed} of ${cov.expected}`);

  const payload = groover.buildPayload(state);
  assert.equal(payload._responseFeed.total, 45);
  assert.equal(payload._responseFeed.captured, cov.observed);
  assert.strictEqual(payload._responseFeed.complete, false,
    'a partial capture must NEVER report complete — this is the whole defect');
});

test('groover: 3-of-73 REGRESSION — the run reports the role PARTIAL, not satisfied', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  for (const { envelope } of submissionWalk()) run.handleResponse(toShaperEvent(envelope));

  const status = run.getStatus();
  const feed = status.steps.find((s) => s.role === 'responseFeed');
  assert.ok(feed, 'responseFeed is a checklist role');
  // REVERT-DETECTOR: without the coverage record `expected` is null and the
  // presence role evaluates to SATISFIED on first sight — the old behaviour.
  assert.equal(feed.state, ROLE_PARTIAL, 'observed < expected must be partial');
  assert.equal(feed.expected, 45);
  assert.ok(feed.observed < 45);
  assert.match(feed.label, /\d+ of 45/, 'the step label reads "N of M"');
  assert.equal(status.complete, false, 'a partial REQUIRED role fails completeness');
  assert.equal(status.degraded.is, true);
  assert.ok(status.degraded.reasons.includes('partial-roles'));
});

test('groover: a walk that feeds EVERY offset reaches satisfied (the union closes)', () => {
  // Synthetic by construction — the recordings contain no complete walk.
  const state = groover.createState();
  const pages = [
    syntheticPage({ offset: 0,  count: 25, ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], next: 'https://groover.co/core/submission/submissions/?offset=10' }),
    syntheticPage({ offset: 10, count: 25, ids: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20], next: 'https://groover.co/core/submission/submissions/?offset=20' }),
    syntheticPage({ offset: 20, count: 25, ids: [21, 22, 23, 24, 25], next: null }),
  ];
  for (const p of pages) groover.shape(p, state);

  const cov = groover._feedCoverage(state);
  assert.equal(cov.expected, 25);
  assert.equal(cov.observed, 25, 'the union over all observed offsets reaches the count');

  const payload = groover.buildPayload(state);
  assert.strictEqual(payload._responseFeed.complete, true);

  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  for (const p of pages) run.handleResponse(p);
  const feed = run.getStatus().steps.find((s) => s.role === 'responseFeed');
  assert.equal(feed.state, ROLE_SATISFIED, 'a closed union satisfies the role');
});

test('groover: re-observing the SAME offset never inflates the union (idempotent)', () => {
  const state = groover.createState();
  const page = syntheticPage({ offset: 0, count: 25, ids: [1, 2, 3, 4, 5] });
  groover.shape(page, state);
  groover.shape(page, state);
  groover.shape(page, state);
  assert.equal(groover._feedCoverage(state).observed, 5,
    'a re-poll of one page is the same five submissions, not fifteen');
});

test('groover: offsets are unioned, not last-page-wins', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ offset: 20, count: 25, ids: [11, 12, 13] }), state);
  assert.equal(groover._feedCoverage(state).observed, 3);
  groover.shape(syntheticPage({ offset: 0, count: 25, ids: [1, 2, 3, 4] }), state);
  assert.equal(groover._feedCoverage(state).observed, 7,
    'an earlier page arriving later ADDS to the union');
});

// ═════════════════════════════════════════════════════════════════════════════
// The scraped footer total is a CROSS-CHECK, never a source
// ═════════════════════════════════════════════════════════════════════════════

test('groover: the API count OVERRIDES the scraped footer total, and the disagreement is recorded', () => {
  const state = groover.createState();
  // The DOM lane scrapes "1 – 20 of 69" first…
  groover.shapeDom({ cards: [], paginationTotal: 69, pathname: '/en/band/dashboard/' }, state);
  assert.equal(state.responseTotal, 69, 'with no API count yet, the footer is all we have');

  // …then the real envelope arrives and disagrees.
  groover.shape(syntheticPage({ offset: 0, count: 73, ids: [1, 2, 3] }), state);

  // REVERT-DETECTOR: restoring `Math.max(responseTotal, paginationTotal)` makes
  // responseTotal 73-or-69 by accident rather than by rule, and drops the issue.
  assert.equal(state.responseTotal, 73, 'the API count is the ONLY source');
  assert.equal(state.domPaginationTotal, 69, 'the footer survives as a cross-check');
  const mismatch = state._domIssues.find((i) => i.type === 'groover_total_mismatch');
  assert.ok(mismatch, 'the disagreement is recorded, not silently resolved');
  assert.equal(mismatch.apiCount, 73);
  assert.equal(mismatch.domPaginationTotal, 69);

  const payload = groover.buildPayload(state);
  assert.equal(payload.signals.tagged.responseFeed.denominatorSource, 'api');
  assert.equal(payload._captureIssues.honesty.some((i) => i.type === 'groover_total_mismatch'), true);
});

test('groover: a track_ids-FILTERED page never becomes the feed denominator', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ bandId: '190319', offset: 0, count: 45, ids: [1, 2, 3] }), state);
  assert.equal(state.apiCount, 45);

  // A per-track page reports THAT TRACK's total. Adopting it would swap in a
  // much smaller denominator and declare the partial capture complete.
  const filtered = syntheticPage({ bandId: '190319', offset: 0, count: 4, ids: [1, 2, 3, 4] });
  filtered.url += '&track_ids=5470911';
  groover.shape(filtered, state);

  assert.equal(state.apiCount, 45, 'the per-track count must not become the feed total');
  assert.strictEqual(groover.buildPayload(state)._responseFeed.complete, false);
});

// ═════════════════════════════════════════════════════════════════════════════
// Curator names REQUIRE the statsv3 join — and are NEVER synthesised
// ═════════════════════════════════════════════════════════════════════════════

test('groover: an influencer id with no statsv3 row keeps a NULL curator name (never a placeholder)', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ offset: 0, count: 3, ids: [1, 2, 3] }), state);

  const payload = groover.buildPayload(state);
  assert.equal(payload.submissions.length, 3);
  for (const s of payload.submissions) {
    // REVERT-DETECTOR: any `|| 'Curator ' + id` style fallback fails here.
    assert.strictEqual(s.curatorName, null,
      'no statsv3 row was observed, so the name is unknown — and stays unknown');
    assert.equal(s.raw.curatorNameUnresolved, true, 'the gap is MARKED, not hidden');
    assert.ok(s.raw.influencerId, 'the id we do know is carried');
  }
  assert.equal(payload.signals.tagged.curatorJoin.unresolved, 3);
});

test('groover: feeding statsv3 AFTERWARDS fills the name without duplicating the row', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ offset: 0, count: 2, ids: [1, 2] }), state);
  const before = groover.buildPayload(state);
  assert.equal(before.submissions.length, 2);
  assert.ok(before.submissions.every((s) => s.curatorName === null));

  // The bulk identity join. NOTE `next` is a BOOLEAN on this endpoint.
  groover.shape({
    url: 'https://groover.co/core/influencer/statsv3/?unfiltered=true&bulk=5001,5002',
    method: 'GET',
    json: {
      count: 2,
      next: false,
      results: [
        { id: 5001, entity: 'Curator One', cost: 2, followers: 100, latest_stats: { acceptation_rate: 0.4 } },
        { id: 5002, entity: 'Curator Two', cost: 3, followers: 200, latest_stats: { acceptation_rate: 0.2 } },
      ],
    },
  }, state);

  const after = groover.buildPayload(state);
  assert.equal(after.submissions.length, 2, 'the join ENRICHES; it never adds a row');
  const names = after.submissions.map((s) => s.curatorName).sort();
  assert.deepEqual(names, ['Curator One', 'Curator Two']);
  assert.ok(after.submissions.every((s) => !s.raw.curatorNameUnresolved),
    'the unresolved marker clears once the name is genuinely known');
  assert.equal(after.signals.tagged.curatorJoin.unresolved, 0);
});

test('groover: a statsv3 row with no `entity` yields a null name, not an empty-string name', () => {
  const inf = groover._normalizeInfluencer({ id: 7, entity: '   ', followers: 5 });
  assert.strictEqual(inf.name, null, 'whitespace is not a name');
  const inf2 = groover._normalizeInfluencer({ id: 8, followers: 5 });
  assert.strictEqual(inf2.name, null);
});

test('groover: the real corpus join leaves unresolved curators NULL and marked', () => {
  const state = groover.createState();
  for (const { name, envelope } of FIXTURES) {
    // Scope to one band — a shared login hosts several, and their counts differ.
    if (/^submissions-page/.test(name) && !/190319/.test(name)) continue;
    groover.shape(toShaperEvent(envelope), state);
  }
  const payload = groover.buildPayload(state);
  const unnamed = payload.submissions.filter((s) => s.curatorName === null);
  assert.ok(unnamed.length > 0, 'the recorded corpus genuinely has unjoined curators');
  assert.ok(unnamed.every((s) => s.raw && s.raw.curatorNameUnresolved === true),
    'every unresolved curator is marked');
  assert.ok(!payload.submissions.some((s) => /^(Curator|Influencer|Unknown|Anonymous)\b/i.test(s.curatorName || '')),
    'no synthesised placeholder name appears anywhere in the payload');
});

// ═════════════════════════════════════════════════════════════════════════════
// TWO pagination conventions coexist — branch on the TYPE of `next`
// ═════════════════════════════════════════════════════════════════════════════

test('groover: `next` as a URL (submissions) and as a BOOLEAN (statsv3) are both handled', () => {
  const asUrl = groover._readEnvelope({ count: 45, next: 'https://groover.co/core/submission/submissions/?offset=20', results: [] });
  assert.equal(asUrl.nextKind, 'url');
  assert.equal(asUrl.hasNext, true);
  assert.equal(asUrl.count, 45);

  const asBoolTrue = groover._readEnvelope({ count: 19, next: true, results: [] });
  assert.equal(asBoolTrue.nextKind, 'bool');
  assert.equal(asBoolTrue.hasNext, true);

  const asBoolFalse = groover._readEnvelope({ count: 19, next: false, results: [] });
  assert.equal(asBoolFalse.nextKind, 'bool',
    'false is a BOOLEAN convention answer, not an absent `next`');
  assert.equal(asBoolFalse.hasNext, false);

  const absent = groover._readEnvelope({ count: 5, next: null, results: [] });
  assert.equal(absent.nextKind, 'none');
  assert.equal(absent.hasNext, false);

  // REVERT-DETECTOR: a reader that does `if (body.next)` collapses `false` and
  // `null` into one state and would report nextKind 'none' for the statsv3 case.
  assert.notEqual(asBoolFalse.nextKind, absent.nextKind);
});

test('groover: neither pagination convention throws on the real recorded bodies', () => {
  const state = groover.createState();
  for (const { name, envelope } of FIXTURES) {
    if (!/submissions-page|influencer-stats/.test(name)) continue;
    assert.doesNotThrow(() => groover.shape(toShaperEvent(envelope), state), name);
  }
  const stats = fixturesMatching(/^influencer-stats/);
  assert.ok(stats.length > 0);
  for (const { envelope } of stats) {
    const env = groover._readEnvelope(envelope.body);
    assert.equal(env.nextKind, 'bool', 'every recorded statsv3 body uses the boolean convention');
  }
  for (const { envelope } of submissionWalk()) {
    const env = groover._readEnvelope(envelope.body);
    assert.ok(env.nextKind === 'url' || env.nextKind === 'none',
      'submissions pages use the URL convention (or have no next on the last page)');
  }
});

test('groover: page params are read off the URL, and an absent param stays null', () => {
  assert.deepEqual(
    groover._pageParamsFromUrl('https://groover.co/core/submission/submissions/?band_id=1&offset=40&limit=20'),
    { limit: 20, offset: 40 },
  );
  assert.deepEqual(
    groover._pageParamsFromUrl('https://groover.co/core/submission/submissions/?band_id=1'),
    { limit: null, offset: null },
    'an absent param is UNKNOWN, never defaulted to 0',
  );
});

// ═════════════════════════════════════════════════════════════════════════════
// Status derivation — from data, not from a guess
// ═════════════════════════════════════════════════════════════════════════════

test('groover: share vs feedback is derived from the COMPLETED opportunity, not the decision codes', () => {
  const shared = {
    progress_status: 'done',
    answer: { given_opportunities: [{ opportunity: 'spotify-playlist', status: 'done' }] },
  };
  const promised = {
    progress_status: 'done',
    answer: { given_opportunities: [{ opportunity: 'spotify-playlist', status: 'pending' }] },
  };
  assert.equal(groover._statusTokenFromJson(shared), 'share');
  assert.equal(groover._statusTokenFromJson(promised), 'feedback',
    'a PROMISED share is not a share — the opportunity is still pending');
  assert.equal(groover._statusTokenFromJson({ progress_status: 'expired' }), 'expired');
  assert.equal(groover._statusTokenFromJson({ progress_status: 'canceled' }), 'expired');
  assert.strictEqual(groover._statusTokenFromJson({ progress_status: 'in_progress' }), null,
    'an unanswered submission is PENDING, not an invented outcome');
});

test('groover: the raw status code AND progress_status both ride the row so drift stays visible', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ offset: 0, count: 1, ids: [1] }), state);
  const s = groover.buildPayload(state).submissions[0];
  assert.equal(s.raw.statusCode, 'Fn', 'the short internal code is preserved verbatim');
  assert.equal(s.raw.progressStatus, 'done', 'the human-readable one is preserved too');
  assert.equal(s.status, 'accepted');
});

test('groover: playlistUrl is only ever a REAL shared link', () => {
  const state = groover.createState();
  const page = syntheticPage({ offset: 0, count: 1, ids: [1] });
  page.json.results[0].progress_status = 'expired';
  delete page.json.results[0].answer;
  groover.shape(page, state);
  const s = groover.buildPayload(state).submissions[0];
  assert.strictEqual(s.playlistUrl, null, 'an expired submission has no playlist to point at');
  assert.equal(s.status, 'rejected');
});

// ═════════════════════════════════════════════════════════════════════════════
// JSON wins over DOM — union, never fork
// ═════════════════════════════════════════════════════════════════════════════

test('groover: a DOM card and a JSON row for the same submission id collapse to ONE row', () => {
  const state = groover.createState();
  groover.shapeDom({
    cards: [{ curatorName: 'Curator One', rawStatus: 'share', dateRaw: '2 June', body: 'nice track', submissionId: '1' }],
    pathname: '/en/band/dashboard/',
  }, state);
  assert.equal(groover.buildPayload(state).submissions.length, 1);

  groover.shape(syntheticPage({ offset: 0, count: 1, ids: [1] }), state);
  const payload = groover.buildPayload(state);
  assert.equal(payload.submissions.length, 1, 'the same submission must not fork into two rows');
  assert.equal(payload.submissions[0].raw.source, 'api', 'the JSON row WINS');
  assert.equal(payload.signals.tagged.responseFeed.jsonRows, 1);
  assert.equal(payload.signals.tagged.responseFeed.domRows, 0);
});

test('groover: a DOM-only card the JSON never covered still lands (fallback intact)', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ offset: 0, count: 2, ids: [1] }), state);
  groover.shapeDom({
    cards: [{ curatorName: 'DOM Only Curator', rawStatus: 'feedback', dateRaw: '3 June', body: 'a response the API page never carried', submissionId: '999' }],
    pathname: '/en/band/dashboard/',
  }, state);

  const payload = groover.buildPayload(state);
  assert.equal(payload.submissions.length, 2, 'the uncovered DOM card is NOT dropped');
  assert.equal(payload.signals.tagged.responseFeed.domRows, 1);
  assert.ok(payload.submissions.some((s) => s.curatorName === 'DOM Only Curator'));
});

test('groover: with NO network traffic at all, the DOM lane behaves exactly as before', () => {
  const state = groover.createState();
  const res = groover.shapeDom({
    bandStats: { feedbacks: 3 },
    tracks: [{ id: 1, name: 'T' }],
    campaigns: [],
    cards: [{ curatorName: 'C', rawStatus: 'share', dateRaw: '2 June', body: 'b' }],
    paginationTotal: 10,
    pathname: '/en/band/dashboard/',
  }, state);
  assert.deepEqual(res.roles.sort(), ['bandStats', 'responseFeed', 'tracks']);
  assert.equal(res.responseFeedCount, 1, 'the legacy G3 field is unchanged');
  const payload = groover.buildPayload(state);
  assert.equal(payload._responseFeed.total, 10, 'with no API count the footer is still used');
  assert.equal(payload._responseFeed.captured, 1);
  assert.strictEqual(payload._responseFeed.complete, false);
});

// ═════════════════════════════════════════════════════════════════════════════
// §7 dual-emit — the legacy payload shape is byte-compatible
// ═════════════════════════════════════════════════════════════════════════════

test('groover: §7 — _responseFeed keeps its three keys and their meanings', () => {
  const state = feedWalk(groover.createState());
  const payload = groover.buildPayload(state);
  assert.deepEqual(Object.keys(payload._responseFeed).sort(), ['captured', 'complete', 'total']);
  assert.equal(typeof payload._responseFeed.total, 'number');
  assert.equal(typeof payload._responseFeed.captured, 'number');
  assert.equal(typeof payload._responseFeed.complete, 'boolean');
});

test('groover: §7 — every emitted submission keeps the legacy field set', () => {
  const state = feedWalk(groover.createState());
  const LEGACY = ['trackTitle', 'artistName', 'curatorName', 'curatorEmail', 'playlistName',
    'playlistUrl', 'playlistSaves', 'pitchType', 'credits', 'status', 'feedback',
    'datePitched', 'dateResolved', 'commentLink'];
  for (const s of groover.buildPayload(state).submissions) {
    for (const k of LEGACY) {
      assert.ok(Object.prototype.hasOwnProperty.call(s, k), `submission is missing legacy field ${k}`);
    }
    assert.ok(['accepted', 'rejected', 'pending'].includes(s.status), `unexpected status ${s.status}`);
  }
});

test('groover: §7 — the new tagged record rides in a SIBLING key, not inside a legacy one', () => {
  const state = feedWalk(groover.createState());
  const payload = groover.buildPayload(state);
  assert.ok(payload.signals && payload.signals.tagged, 'the extension key exists');
  assert.ok(!('signals' in payload._responseFeed), 'nothing was nested into the legacy block');
  assert.equal(payload.signals.tagged.responseFeed.apiCount, 45);
  assert.ok(Array.isArray(payload.signals.tagged.responseFeed.pages));
});

test('groover: replay is order-independent (the union does not depend on arrival order)', () => {
  const forward = groover.createState();
  const reverse = groover.createState();
  const walk = submissionWalk();
  for (const { envelope } of walk) groover.shape(toShaperEvent(envelope), forward);
  for (const { envelope } of walk.slice().reverse()) groover.shape(toShaperEvent(envelope), reverse);
  assert.deepEqual(groover.buildPayload(forward)._responseFeed, groover.buildPayload(reverse)._responseFeed);
});

// ═════════════════════════════════════════════════════════════════════════════
// PASSIVITY LAW — the lane sends nothing
// ═════════════════════════════════════════════════════════════════════════════

test('groover: PASSIVITY — the DOM script contains no click/submit/fetch/navigation/scroll', () => {
  const src = groover.domScript;
  assert.equal(typeof src, 'string');
  const FORBIDDEN = [
    /\.click\s*\(/, /\.submit\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/,
    /\bWebSocket\b/, /\.send\s*\(/, /location\s*\.\s*(?:href|assign|replace)\s*=/,
    /\.scrollIntoView\s*\(/, /window\s*\.\s*scrollTo\s*\(/, /\.dispatchEvent\s*\(/,
    /navigator\s*\.\s*sendBeacon/, /new\s+EventSource/, /\.requestSubmit\s*\(/,
  ];
  for (const re of FORBIDDEN) {
    assert.ok(!re.test(src), `groover domScript must not contain ${re}`);
  }
});

test('groover: PASSIVITY — the shaper module initiates nothing, on any surface', () => {
  const src = require('fs').readFileSync(require.resolve('../electron/capture/shapers/groover.js'), 'utf8');
  for (const re of [/\brequire\(['"]https?['"]\)/, /\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /Network\.replayXHR/, /Runtime\.evaluate/, /Page\.navigate/]) {
    assert.ok(!re.test(src), `groover shaper must not contain ${re}`);
  }
});

test('groover: PASSIVITY — the observer never follows `next`', () => {
  const state = groover.createState();
  const page = syntheticPage({ offset: 0, count: 100, ids: [1, 2] });
  page.json.next = 'https://groover.co/core/submission/submissions/?offset=20';
  groover.shape(page, state);
  // Reaching page 2 is the USER's scroll. Only the two rows actually delivered
  // are in the union — a shaper that followed `next` would have more.
  assert.equal(groover._feedCoverage(state).observed, 2);
  assert.strictEqual(groover.buildPayload(state)._responseFeed.complete, false);
});

// ═════════════════════════════════════════════════════════════════════════════
// Robustness
// ═════════════════════════════════════════════════════════════════════════════

test('groover: malformed and empty bodies never throw and never satisfy a role', () => {
  const state = groover.createState();
  const bad = [null, undefined, 42, 'a string', [], {}, { results: null }, { results: {} }, { count: 'nope', results: [] }];
  for (const json of bad) {
    assert.doesNotThrow(() => {
      groover.shape({ url: 'https://groover.co/core/submission/submissions/?band_id=1', json }, state);
    }, `body ${JSON.stringify(json)}`);
  }
  assert.equal(state.jsonById.size, 0, 'nothing was invented from a malformed body');
  assert.strictEqual(state.apiCount, null, 'a non-numeric count is UNKNOWN, never 0');
});

test('groover: a row with no id is skipped rather than keyed on a guess', () => {
  assert.strictEqual(groover._normalizeJsonSubmission({ status: 'Fn' }), null);
  assert.strictEqual(groover._normalizeJsonSubmission(null), null);
});

test('groover: rows from another band never enter the payload (cross-artist guard)', () => {
  const state = groover.createState();
  groover.shape(syntheticPage({ bandId: '111', offset: 0, count: 3, ids: [1, 2, 3] }), state);
  groover.shape(syntheticPage({ bandId: '222', offset: 0, count: 2, ids: [7, 8] }), state);
  const payload = groover.buildPayload(state);
  assert.equal(state.activeBandId, '222', 'the latest observed band is the active one');
  assert.equal(payload.submissions.length, 2, 'only the active band\'s rows are emitted');
  assert.equal(payload._responseFeed.total, 2, 'and its own count is the denominator');
});
