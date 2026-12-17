'use strict';

// Groover shaper — track-title fallback from perTrackView + bandStats feedbacks
// numeric-parsing fixture (B3-playlisting-capture, Items 1 & 3).

const test = require('node:test');
const assert = require('node:assert/strict');

const groover = require('../electron/capture/shapers/groover');

// ── Fixture helpers ───────────────────────────────────────────────────────────

function makeDom(override = {}) {
  return {
    bandStats: { feedbacks: 5, shared: 1, share_promise: 0, contacted: 10 },
    tracks: [{ id: 42, name: 'Desert Rain' }],
    campaigns: [],
    cards: [
      { curatorName: 'Radio Host', rawStatus: 'Feedback', body: 'Love the vibe.', dateRaw: 'Jun 10', playlistUrl: null },
    ],
    pathname: '/en/band/dashboard/',
    ...override,
  };
}

// ── Item 1: track-title fallback from perTrackView ────────────────────────────

test('groover fallback: trackTitle resolves from single perTrackView when campaigns is empty', () => {
  const state = groover.createState();

  // Feed the DOM without any campaigns (campaigns: []).
  groover.shapeDom(makeDom(), state);

  // Simulate the user opening the per-track view for track 42.
  groover.shapeDom({ trackView: { trackId: 42 } }, state);

  assert.equal(state.visitedTracks.size, 1, 'one track visited');
  assert.equal(state.campaigns.length, 0, 'no campaigns captured');

  const payload = groover.buildPayload(state);
  assert.equal(payload.submissions.length, 1);
  assert.equal(payload.submissions[0].trackTitle, 'Desert Rain',
    'trackTitle resolved from perTrackView fallback');
});

test('groover fallback: trackTitle is null when NO perTrackView observed and campaigns empty', () => {
  const state = groover.createState();
  groover.shapeDom(makeDom(), state);
  // No trackView observed.

  const payload = groover.buildPayload(state);
  assert.equal(payload.submissions.length, 1);
  assert.equal(payload.submissions[0].trackTitle, null,
    'trackTitle stays null when no fallback available');
});

test('groover fallback: trackTitle is null when two tracks visited (ambiguous)', () => {
  const state = groover.createState();
  groover.shapeDom({
    ...makeDom(),
    tracks: [{ id: 42, name: 'Desert Rain' }, { id: 99, name: 'Another Track' }],
  }, state);
  groover.shapeDom({ trackView: { trackId: 42 } }, state);
  groover.shapeDom({ trackView: { trackId: 99 } }, state);

  assert.equal(state.visitedTracks.size, 2, 'two tracks visited');

  const payload = groover.buildPayload(state);
  // With >= 2 visited tracks we cannot safely assign; fallback must NOT fire.
  for (const sub of payload.submissions) {
    assert.equal(sub.trackTitle, null, 'ambiguous multi-track: no fallback');
  }
});

test('groover fallback: campaign match takes precedence over perTrackView', () => {
  const state = groover.createState();
  groover.shapeDom({
    ...makeDom(),
    tracks: [{ id: 42, name: 'Desert Rain' }, { id: 7, name: 'Amber Signal' }],
    campaigns: [
      { id: 100, track_id: 7, date_sent: '2026-06-01', info: null },
    ],
    cards: [
      { curatorName: 'Radio Host', rawStatus: 'Feedback', body: 'Nice.', dateRaw: 'Jun 10', playlistUrl: null },
    ],
  }, state);
  // Also observe track 42 via perTrackView — should NOT override campaign match.
  groover.shapeDom({ trackView: { trackId: 42 } }, state);

  const payload = groover.buildPayload(state);
  assert.equal(payload.submissions.length, 1);
  // Campaign matched track_id=7 → Amber Signal
  assert.equal(payload.submissions[0].trackTitle, 'Amber Signal',
    'campaign match takes priority over perTrackView fallback');
});

// ── Item 3: bandStats feedbacks numeric parsing ───────────────────────────────

test('groover bandStats: feedbacks integer parses correctly', () => {
  const state = groover.createState();
  groover.shapeDom(makeDom({ bandStats: { feedbacks: 42, shared: 11, share_promise: 2, contacted: 60 } }), state);
  assert.equal(state.bandStats.feedbacks, 42);
  const payload = groover.buildPayload(state);
  assert.deepEqual(payload._bandStats.feedbacks, 42);
});

test('groover bandStats: feedbacks zero is valid and does not suppress the stat', () => {
  const state = groover.createState();
  groover.shapeDom(makeDom({ bandStats: { feedbacks: 0, shared: 0, share_promise: 0, contacted: 0 } }), state);
  // feedbacks: 0 is a number but the guard `typeof feedbacks === 'number'` allows it.
  assert.equal(typeof state.bandStats.feedbacks, 'number');
  assert.equal(state.bandStats.feedbacks, 0);
});

test('groover bandStats: non-numeric feedbacks suppresses bandStats role', () => {
  const state = groover.createState();
  const roles = groover.shapeDom(
    makeDom({ bandStats: { feedbacks: '42', shared: 11 } }),
    state
  );
  // The guard is `typeof result.bandStats.feedbacks === 'number'` — a string fails.
  assert.ok(!roles.roles.includes('bandStats'), 'bandStats role suppressed for string feedbacks');
  assert.equal(state.bandStats, null);
});

test('groover bandStats: missing feedbacks field suppresses bandStats role', () => {
  const state = groover.createState();
  const roles = groover.shapeDom(
    makeDom({ bandStats: { shared: 11 } }),
    state
  );
  assert.ok(!roles.roles.includes('bandStats'), 'bandStats role suppressed when feedbacks absent');
});

// ── G1: bandName multi-source fallbacks ───────────────────────────────────────

test('G1: createState initialises bandNameSource to null', () => {
  const state = groover.createState();
  assert.equal(state.bandNameSource, null, 'bandNameSource starts null');
  assert.equal(state.bandName, null, 'bandName starts null');
});

test('G1: shapeDom records bandName and bandNameSource from result', () => {
  const state = groover.createState();
  groover.shapeDom({ ...makeDom(), bandName: 'Desert Rose', bandNameSource: 'nuxt_bandStats' }, state);
  assert.equal(state.bandName, 'Desert Rose');
  assert.equal(state.bandNameSource, 'nuxt_bandStats');
});

test('G1: bandName from domScript wins; second call does not overwrite (first-wins)', () => {
  const state = groover.createState();
  groover.shapeDom({ ...makeDom(), bandName: 'First Artist', bandNameSource: 'nuxt_bandStats' }, state);
  groover.shapeDom({ ...makeDom(), bandName: 'Second Artist', bandNameSource: 'dom_switcher' }, state);
  assert.equal(state.bandName, 'First Artist', 'first bandName wins');
  assert.equal(state.bandNameSource, 'nuxt_bandStats', 'first source wins');
});

test('G1: bandName without explicit source records bandNameSource null', () => {
  const state = groover.createState();
  groover.shapeDom({ ...makeDom(), bandName: 'Solo Act' }, state);
  assert.equal(state.bandName, 'Solo Act');
  assert.equal(state.bandNameSource, null, 'no bandNameSource passed → stays null');
});

test('G1: shapeDom without bandName leaves state untouched', () => {
  const state = groover.createState();
  groover.shapeDom(makeDom(), state);
  assert.equal(state.bandName, null, 'no bandName in DOM → state.bandName stays null');
  assert.equal(state.bandNameSource, null);
});

// ── G3: responseFeedCount in shapeDom return ──────────────────────────────────

test('G3: shapeDom return includes responseFeedCount equal to unique card count', () => {
  const state = groover.createState();
  const result = groover.shapeDom({
    ...makeDom(),
    cards: [
      { curatorName: 'Alpha Radio', rawStatus: 'Feedback', body: 'Great.', dateRaw: 'Jun 1', playlistUrl: null },
      { curatorName: 'Beta Beats', rawStatus: 'Share', body: 'Added.', dateRaw: 'Jun 2', playlistUrl: null },
    ],
  }, state);
  assert.equal(typeof result.responseFeedCount, 'number', 'responseFeedCount is a number');
  assert.equal(result.responseFeedCount, 2, 'responseFeedCount equals unique card count');
});

test('G3: responseFeedCount is 0 when no cards are present', () => {
  const state = groover.createState();
  const result = groover.shapeDom({ ...makeDom(), cards: [] }, state);
  assert.equal(result.responseFeedCount, 0, 'zero cards → responseFeedCount 0');
});

test('G3: duplicate card keys count once in responseFeedCount', () => {
  const state = groover.createState();
  // Two calls with the same curator to simulate pagination re-upload of the same card.
  groover.shapeDom({
    ...makeDom(),
    cards: [{ curatorName: 'Alpha Radio', rawStatus: 'Feedback', body: 'Nice.', dateRaw: 'Jun 1', playlistUrl: null }],
  }, state);
  const result = groover.shapeDom({
    ...makeDom(),
    cards: [{ curatorName: 'Alpha Radio', rawStatus: 'Feedback', body: 'Nice.', dateRaw: 'Jun 1', playlistUrl: null }],
  }, state);
  assert.equal(result.responseFeedCount, 1, 'duplicate cards collapse to 1 unique key');
});
