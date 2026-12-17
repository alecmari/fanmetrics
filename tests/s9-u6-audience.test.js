'use strict';

// S9 · U6 — THE AUDIENCE SEGMENT, REBUILT AS SEVEN SECTIONS.
//
// Authority: docs/v5-redesign/S9-EXPLORE-REDESIGN.md §3A (the seven sections),
// §3 (honesty repairs), §8 (the thin-data no-go thresholds as BUILD GATES).
//
// What this file pins, in the spec's own order:
//   1. all SEVEN sections render, each with a typed state rather than silence;
//   2. MOVEMENT MODE honesty — a delta exists only for the same place, the same
//      platform and the same scope across two captures, the capture gap is
//      printed, and a place present in only one capture gets NO delta;
//   3. the super-listeners line is pinned to ONE platform and never pooled;
//   4. comment DEPTH over time is refused with its reason, and the Facebook
//      capture-date fallback is labelled;
//   5. the "collected, not yet readable" register names no PROMOTED item;
//   6. the orientation total stays LABELLED, dated, counted and openable
//      (the H-10 regression guard);
//   7. every external string is escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', ...p));

async function loadSegment() {
  const view = await esm('renderer', 'social', 'screens', 'explore', 'view.js');
  await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  return view;
}

// 2026-09-24 optimize-16 (audR) — the segment now builds ONLY the active tab
// panel (no hidden panels). Section-level pins below still want every
// section, so with no explicit `exploreAudTab` this helper renders each tab
// and stitches the five panels back into one string, in tab order.
const AUD_TAB_ORDER = ['growth', 'who', 'where', 'arrive', 'say'];
function render(view, aud, ctx) {
  const one = (tab) => view.renderExploreView({ audience: aud },
    { exploreSeg: 'audience', ...(ctx || {}), ...(tab ? { exploreAudTab: tab } : {}) });
  if (ctx && ctx.exploreAudTab) return one();
  const base = one('growth');
  const cut = (h) => {
    const a = h.indexOf('<div class="xa-panel"');
    const z = h.indexOf('<details class="xa-more">');
    return a < 0 || z < 0 ? '' : h.slice(a, z);
  };
  const i = base.indexOf('<details class="xa-more">');
  if (i < 0) return base;
  return base.slice(0, i) + AUD_TAB_ORDER.slice(1).map((t) => cut(one(t))).join('') + base.slice(i);
}

// ── A REALISTIC loadExploreAudienceVM() PAYLOAD ─────────────────────────────
//
// Every leg is present and populated, because the point of most of these rows
// is that a populated leg renders its FACTS; the absence cases override one leg
// at a time.

function geoWindowPlatform(over) {
  return {
    platformKey: 'spotify',
    capturedAt: '2026-08-20',
    source: 'extension',
    countries: {
      period: 'last_28_days',
      rows: [
        { code: 'US', name: 'United States', region: null, value: 900, activePct: 0.61 },
        { code: 'DE', name: 'Germany', region: null, value: 300, activePct: null },
        { code: 'PL', name: 'Poland', region: null, value: 40, activePct: null },
      ],
    },
    cities: {
      period: 'last_28_days',
      rows: [
        { code: 'US', name: 'Chicago', region: 'Illinois', value: 120, activePct: null },
        { code: 'NO', name: 'Oslo', region: null, value: 60, activePct: null },
      ],
    },
    movement: {
      country: {
        available: true,
        reason: null,
        fromDate: '2026-08-06',
        toDate: '2026-08-20',
        gapDays: 14,
        rows: [
          { code: 'US', name: 'United States', region: null, activePct: null, value: 900, prior: 700, delta: 200 },
          { code: 'DE', name: 'Germany', region: null, activePct: null, value: 300, prior: 340, delta: -40 },
        ],
        unpaired: [{ code: 'PL', name: 'Poland', value: 40, side: 'new' }],
      },
      city: {
        available: false,
        reason: 'No city appears in both captures, so no movement can be measured.',
        fromDate: '2026-08-06',
        toDate: '2026-08-20',
        gapDays: 14,
        rows: [],
        unpaired: [],
      },
    },
    windowCount: 2,
    ...(over || {}),
  };
}

function fixture(over) {
  return {
    unread: false,
    historyUnread: false,
    accounts: [
      {
        platformKey: 'instagram',
        basePlatform: 'instagram',
        label: 'Instagram',
        username: 'eliasthorne',
        who: '@eliasthorne',
        kind: 'followers',
        persona: 'Elias Thorne III',
        series: [
          { date: '2026-05-01', value: 4000 },
          { date: '2026-08-01', value: 5204556 },
        ],
        latest: { date: '2026-08-01', value: 5204556 },
        delta90: { change: 5200556, pctChange: 130013.9, fromDate: '2026-05-01' },
      },
      {
        platformKey: 'spotify',
        basePlatform: 'spotify',
        label: 'Spotify',
        username: 'Elias Thorne III',
        who: 'Spotify',
        kind: 'listeners',
        persona: ' none',
        series: [
          { date: '2026-05-01', value: 900 },
          { date: '2026-08-01', value: 1200 },
        ],
        latest: { date: '2026-08-01', value: 1200 },
        delta90: null,
      },
    ],
    personaMap: { byPlatformKey: { instagram: 'Elias Thorne III' }, names: ['Elias Thorne III'] },
    demographics: [{
      platformKey: 'spotify',
      capturedAt: '2026-08-18',
      source: 'extension',
      gender: {
        period: 'last_28_days',
        rows: [
          { label: 'male', pct: 61.2, listeners: 600 },
          { label: 'female', pct: 38.8, listeners: 380 },
          { label: 'nonBinary', pct: null, listeners: null },
        ],
      },
      age: {
        period: 'last_28_days',
        rows: [
          { label: '18-22', pct: 22.5, listeners: 220 },
          { label: '23-27', pct: 44.0, listeners: 440 },
          { label: '60+', pct: null, listeners: null },
        ],
      },
    }],
    geo: [geoWindowPlatform()],
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'instagram', demographics: 'not-provided-by-platform', geoCountry: 'not-provided-by-platform', geoCity: 'not-provided-by-platform' },
    ],
    superListeners: {
      unread: false,
      connected: true,
      points: [
        { date: '2026-05-01', value: 310 },
        { date: '2026-06-01', value: 380 },
        { date: '2026-08-01', value: 421 },
      ],
      gaps: 1,
      latest: 421,
      coverage: { firstDate: '2026-05-01', lastDate: '2026-08-01', observedDays: 3, spanDays: 92, malformedRows: 0 },
    },
    twitch: {
      unread: false,
      connected: true,
      current: { lane: 'live', capturedAt: '2026-08-19', isLive: true, viewers: 42 },
      viewerPoints: [
        { capturedAt: '2026-08-17', viewers: null, isLive: false },
        { capturedAt: '2026-08-19', viewers: 42, isLive: true },
      ],
      liveDays: [{ date: '2026-08-19', isLive: true }],
      basis: { services: 1, benchmarkable: false, reason: 'one service' },
    },
    sourceMix: {
      unread: false,
      platforms: [{
        platformKey: 'amazonmusic',
        sourceOrigin: 'extension',
        windows: [
          {
            capturedAt: '2026-06-01',
            sourceOrigin: 'extension',
            segments: [{ source: 'search', pct: 60 }, { source: 'playlist', pct: 40 }],
          },
          {
            capturedAt: '2026-08-01',
            sourceOrigin: 'extension',
            segments: [
              { source: 'search', pct: 52 },
              { source: 'playlist', pct: 33 },
              { source: 'library', pct: 15 },
            ],
          },
        ],
        change: [
          { source: 'search', pct: 52, deltaPts: -8 },
          { source: 'playlist', pct: 33, deltaPts: -7 },
          { source: 'library', pct: 15, deltaPts: null },
        ],
        fromDate: '2026-06-01',
        toDate: '2026-08-01',
      }],
    },
    comments: {
      unread: false,
      volume: [
        { date: '2026-07-01', count: 3 },
        { date: '2026-07-02', count: 9 },
        { date: '2026-08-01', count: 4 },
      ],
      topComments: [{
        id: 'c1',
        platform: 'instagram',
        author: 'listener',
        text: 'love this',
        likes: 12,
        replies: 1,
        postedAt: '2026-07-02',
      }],
      repeatCommenters: [{
        author: 'regular',
        count: 4,
        platforms: ['instagram'],
        lastSeen: '2026-08-01',
      }],
      replyStats: {
        withReplies: 2,
        totalWithReplyData: 10,
        note: 'Reply counts are only available for 10 of 16 comments — coverage varies by platform.',
      },
      totals: { comments: 16, postsWithComments: 5 },
      // S9 micro-unit (commit eca22e2d): opt-in weekly depth, per platform,
      // never pooled. Instagram is dated by POSTING (`posted`); Facebook is
      // ALWAYS dated by capture (`captured-fallback`) — the read model's own
      // rule — so the fixture carries one of each to exercise both notes.
      depthByPlatform: [
        {
          platform: 'instagram',
          dateBasis: 'posted',
          weeks: [
            { weekStart: '2026-06-29', comments: 9, withLikes: 6, likedShare: 0.667, withReplies: 1, repliedShare: 0.111 },
            { weekStart: '2026-07-27', comments: 4, withLikes: 4, likedShare: 1, withReplies: 0, repliedShare: 0 },
          ],
        },
        {
          platform: 'facebook',
          dateBasis: 'captured-fallback',
          weeks: [
            { weekStart: '2026-07-27', comments: 3, withLikes: 1, likedShare: 0.333, withReplies: 1, repliedShare: 0.333 },
          ],
        },
      ],
    },
    tiers: {
      unread: false,
      byPlatformKey: {
        instagram: { source: 'rounded', graphError: false, capturedAt: '2026-08-01' },
        facebook: { source: 'manual', graphError: false, capturedAt: '2026-07-30' },
      },
    },
    ...(over || {}),
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 1 · SEVEN SECTIONS, EACH WITH A TYPED STATE
// ═════════════════════════════════════════════════════════════════════════════

const SECTION_IDS = Object.freeze([
  'xa-orient', 'xa-growth', 'xa-who', 'xa-where', 'xa-arrive', 'xa-say', 'xa-prospects',
]);

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · all seven sections render, in the spec\')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · every section states a TYPED absence rather than vanishing when its leg is empty')

test('U6 · a completely unread audience payload is a route absence, not an empty screen', async () => {
  const view = await loadSegment();
  const html = view.renderExploreView({}, { exploreSeg: 'audience' });
  assert.match(html, /has not been read for this screen yet/);
  assert.ok(!/id="xa-orient-h"/.test(html), 'nothing is drawn on a read that has not happened');
});

// ═════════════════════════════════════════════════════════════════════════════
// 2 · ORIENTATION — THE H-10 REGRESSION GUARD
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the orientation total stays LABELLED, dated and counted (H-10 / §3 repair 1)')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the orientation total opens onto its addends AND onto what it leaves out')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · an unrecorded provenance tier says it is unrecorded — never "rounded" by default')

// ═════════════════════════════════════════════════════════════════════════════
// 3 · GROWTH — THE SUPER-LISTENERS PIN AND THE PER-DAY TIER GAP
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · super listeners is pinned to ONE platform and never pooled')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a single super-listener capture draws no trajectory')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · Spotify not connected and Spotify silent are DIFFERENT sentences')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the per-day capture tier is drawn LIVE, per point, from the history read\')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a point with no recorded source draws NO shape, never one guessed from the latest tier')

// ═════════════════════════════════════════════════════════════════════════════
// 4 · WHERE — MOVEMENT MODE HONESTY (§3A.4, the audit's rules verbatim)
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · movement mode prints the capture gap and states its comparison rule')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a movement delta exists only where the SAME place appears in both captures')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a scope with no place in both captures refuses, and says why')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · with only one stored capture the Movement seat is present and INERT')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · MOVEMENT is a MODE of the Where instrument — one read, one instrument, no second door')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · in movement mode the map is weighted by MAGNITUDE and says so')

// ═════════════════════════════════════════════════════════════════════════════
// 5 · HOW THEY ARRIVE — SHARE OF THE MEASURED MIX, NEVER VOLUME
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the source mix is labelled share-of-measured-mix, with its windows dated')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a source with no earlier share gets NO change, not a rise from zero')

// ═════════════════════════════════════════════════════════════════════════════
// 6 · WHAT THEY SAY — THE FB DATE FALLBACK AND THE DEPTH REFUSAL
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the Facebook capture-date fallback is LABELLED wherever comments are dated')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · reply coverage is stated per-service and NEVER pooled')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · depth over time is drawn LIVE, per platform, never pooled ')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a platform with no depth-by-week data is refused honestly, not silently dropped')

// ═════════════════════════════════════════════════════════════════════════════
// 7 · THE TWO ABSENCE REGISTERS
// ═════════════════════════════════════════════════════════════════════════════

test('U6 · the prospects register names NO promoted item (Twitch and super listeners are live)', async () => {
  const view = await loadSegment();
  const html = render(view, fixture());
  const block = html.slice(html.indexOf('id="xa-prospects-h"'));
  assert.ok(block.length, 'the section renders');
  assert.ok(!/Twitch/i.test(block),
    'B2 promoted Twitch — it renders as a real section and must not also be listed as unreadable');
  assert.ok(!/super listener/i.test(block),
    'B4 promoted super listeners — same rule');
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the two registers are kept apart and each says which it is')

// ═════════════════════════════════════════════════════════════════════════════
// 8 · TWITCH — POINT READINGS ONLY, AND AN OFFLINE CAPTURE IS NOT A ZERO
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · Twitch renders its current state and prints its basis, computing no trend')

// ═════════════════════════════════════════════════════════════════════════════
// 9 · SUPPRESSED BUCKETS ARE GAPS, NEVER 0%
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · a suppressed demographic bucket renders as a gap and never as a 0%-wide segment')

// ═════════════════════════════════════════════════════════════════════════════
// 10 · ESCAPING AND THE INTERACTION CONTRACT
// ═════════════════════════════════════════════════════════════════════════════

const XSS = '<img src=x onerror=alert(1)>"&';

test('U6 · every external string is escaped, in text AND in attributes', async () => {
  const view = await loadSegment();
  const nasty = fixture({
    accounts: [{
      platformKey: 'instagram',
      basePlatform: 'instagram',
      label: XSS,
      username: XSS,
      who: XSS,
      kind: 'followers',
      persona: XSS,
      series: [{ date: '2026-05-01', value: 10 }, { date: '2026-08-01', value: 20 }],
      latest: { date: '2026-08-01', value: 20 },
      delta90: null,
    }],
    personaMap: { byPlatformKey: { instagram: XSS }, names: [XSS] },
    geo: [geoWindowPlatform({
      countries: { period: 'l28', rows: [{ code: XSS, name: XSS, region: XSS, value: 5, activePct: null }] },
      cities: { period: 'l28', rows: [{ code: XSS, name: XSS, region: XSS, value: 3, activePct: null }] },
    })],
    comments: {
      unread: false,
      volume: [{ date: '2026-07-01', count: 1 }, { date: '2026-07-05', count: 2 }],
      topComments: [{ id: XSS, platform: 'instagram', author: XSS, text: XSS, likes: 1, replies: 0, postedAt: '2026-07-01' }],
      repeatCommenters: [{ author: XSS, count: 3, platforms: ['instagram'], lastSeen: '2026-08-01' }],
      replyStats: { withReplies: 1, totalWithReplyData: 1, note: XSS },
      totals: { comments: 2, postsWithComments: 1 },
      depthByPlatform: [
        { platform: XSS, dateBasis: 'captured-fallback', weeks: [
          { weekStart: '2026-07-27', comments: 2, withLikes: 1, likedShare: 0.5, withReplies: 0, repliedShare: 0 },
        ] },
      ],
    },
    sourceMix: {
      unread: false,
      platforms: [{
        platformKey: 'amazonmusic',
        sourceOrigin: XSS,
        windows: [{ capturedAt: '2026-08-01', sourceOrigin: XSS, segments: [{ source: XSS, pct: 100 }] }],
        change: [{ source: XSS, pct: 100, deltaPts: null }],
        fromDate: null,
        toDate: '2026-08-01',
      }],
    },
  });
  const html = render(view, nasty, { exploreAudPersona: XSS });
  assert.ok(!html.includes('<img src=x'), 'no raw tag from external data reaches the output');
  // An `on*=` in real ATTRIBUTE-NAME position. The bare string `onerror=` also
  // survives inside the safely-escaped text and inside `title="…"` values,
  // which is exactly the point — the payload is neutered as text, not deleted —
  // so quoted values are blanked before the check rather than the check being
  // loosened.
  const tags = html.replace(/"[^"]*"/g, '""').match(/<[^>]*>/g) || [];
  const handlers = tags.filter((t) => /\son[a-z]+\s*=/i.test(t));
  assert.deepEqual(handlers, [], 'and no event attribute either');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'it is escaped, not stripped');
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · the segment carries zero inline handlers and routes every control through data-action')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U-53/S9 seven-panel segment (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6 · every disclosure door this segment emits opens onto a real body')

// ═════════════════════════════════════════════════════════════════════════════
// 11 · THE ADAPTER'S MOVEMENT BUILDER — THE ONE PLACE TWO CAPTURES MEET
// ═════════════════════════════════════════════════════════════════════════════

async function movement() {
  const m = await esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
  return m.buildGeoMovement;
}

const win = (capturedAt, entries) => ({
  capturedAt,
  scopes: [{ scope: 'country', period: 'l28', entries }],
});

test('U6 · buildGeoMovement differences the two most recent captures, same place only', async () => {
  const build = await movement();
  const mv = build({
    windows: [
      win('2026-08-20', [
        { code: 'US', name: 'United States', listeners: 900 },
        { code: 'DE', name: 'Germany', listeners: 300 },
      ]),
      win('2026-08-06', [
        { code: 'US', name: 'United States', listeners: 700 },
        { code: 'DE', name: 'Germany', listeners: 340 },
      ]),
      win('2026-07-01', [{ code: 'US', name: 'United States', listeners: 100 }]),
    ],
  }, 'country');
  assert.equal(mv.available, true);
  assert.equal(mv.gapDays, 14, 'the gap is measured between the two captures actually used');
  assert.equal(mv.fromDate, '2026-08-06');
  assert.equal(mv.toDate, '2026-08-20');
  // Sorted by the SIZE of the change, and each delta is against its own place.
  assert.deepEqual(mv.rows.map((r) => [r.code, r.delta]), [['US', 200], ['DE', -40]]);
  // The third window is never reached into — a delta is a two-capture fact.
  assert.ok(mv.rows.every((r) => r.prior !== 100));
});

test('U6 · a place in only one capture is UNPAIRED, never a delta against zero', async () => {
  const build = await movement();
  const mv = build({
    windows: [
      win('2026-08-20', [{ code: 'US', name: 'United States', listeners: 900 }, { code: 'PL', name: 'Poland', listeners: 40 }]),
      win('2026-08-06', [{ code: 'US', name: 'United States', listeners: 700 }, { code: 'FR', name: 'France', listeners: 55 }]),
    ],
  }, 'country');
  assert.deepEqual(mv.rows.map((r) => r.code), ['US']);
  assert.deepEqual(
    mv.unpaired.map((u) => [u.code, u.side]).sort(),
    [['FR', 'gone'], ['PL', 'new']],
  );
  assert.ok(mv.rows.every((r) => r.prior != null), 'a paired row always has both readings');
});

test('U6 · one capture, or none, refuses with a typed reason rather than an empty list', async () => {
  const build = await movement();
  const one = build({ windows: [win('2026-08-20', [{ code: 'US', name: 'United States', listeners: 900 }])] }, 'country');
  assert.equal(one.available, false);
  assert.match(one.reason, /nothing earlier to compare it against/);
  const none = build({ windows: [] }, 'country');
  assert.equal(none.available, false);
  assert.match(none.reason, /No capture windows are stored/);
  const missing = build({}, 'country');
  assert.equal(missing.available, false, 'a platform with no windows key never throws');
});

test('U6 · scopes never cross: a country delta is never taken against a city row', async () => {
  const build = await movement();
  const platform = {
    windows: [
      {
        capturedAt: '2026-08-20',
        scopes: [
          { scope: 'country', period: 'l28', entries: [{ code: 'US', name: 'United States', listeners: 900 }] },
          { scope: 'city', period: 'l28', entries: [{ code: 'US', name: 'Chicago', listeners: 120 }] },
        ],
      },
      {
        capturedAt: '2026-08-06',
        scopes: [
          { scope: 'country', period: 'l28', entries: [{ code: 'US', name: 'United States', listeners: 700 }] },
          { scope: 'city', period: 'l28', entries: [{ code: 'US', name: 'Chicago', listeners: 100 }] },
        ],
      },
    ],
  };
  const c = build(platform, 'country');
  const t = build(platform, 'city');
  assert.deepEqual(c.rows.map((r) => [r.name, r.delta]), [['United States', 200]]);
  assert.deepEqual(t.rows.map((r) => [r.name, r.delta]), [['Chicago', 20]]);
  // The city key is the CITY'S OWN NAME — never the country code it is nested
  // under, which would collide every US city into one series.
  const { geoMovementKey } = await esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
  assert.equal(geoMovementKey({ code: 'US', name: 'Chicago' }, 'city'), 'chicago');
  assert.equal(geoMovementKey({ code: 'US', name: 'United States' }, 'country'), 'us');
});

// ═════════════════════════════════════════════════════════════════════════════
// 12 · NO POOLING IN THE ADAPTER (E-9)
// ═════════════════════════════════════════════════════════════════════════════

test('U6 · the audience adapter pools nothing of its own', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'explore-audience-adapter.js'),
    'utf8',
  );
  // The pooled demographics/geo come from the read model's own `pooled` leg.
  assert.match(src, /pooled: true/, 'the pooled read is requested, not recomputed');
  assert.match(src, /includeWindows: true/, 'and the movement windows come from the same read');
  // Nothing here averages or re-weights across platforms.
  assert.ok(!/\/\s*platforms\.length/.test(src), 'no cross-platform average is composed here');
  assert.ok(!/weightedBy|reduce\(\(acc[\s\S]{0,60}pct/.test(src),
    'no listener-weighted pooling math in the renderer');
});
