'use strict';

// Campaign mode (LEAN variant) — renderer/social/adapters/campaign-lens.js.
//
// Coverage:
//   - loadCampaignLens: no keys → null; partial/corrupt write → null (treated
//     as none); a full valid set round-trips.
//   - startCampaign: persists all five sa_campaign_* keys; defaults lengthDays
//     when omitted/invalid; returns the in-memory lens object.
//   - endCampaign: clears all five keys.
//   - isCampaignActiveForArtist / buildCampaignReframe: the artist-scoping
//     mechanism (LEAN's replacement for the FSM's SUSPENDED state) — a
//     campaign started under artist A reads as inactive under artist B, with
//     zero extra state.
//   - campaignDayN: Day 1 on the start date, increments once per calendar day;
//     null on a missing/invalid startDate.
//   - nearestExportWindow: picks the closest EXPORT_WINDOWS-shaped bucket.
//   - CAMPAIGN_DATA_ROUTES: exactly the 7 data screens (D14) — no ops screens.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function modUrl() {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'campaign-lens.js');
}

function installLocalStorageStub() {
  const store = {};
  globalThis.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  return store;
}

function cleanup() {
  delete globalThis.localStorage;
}

let mod;
test.before(async () => {
  mod = await import(modUrl());
});

// ── loadCampaignLens ─────────────────────────────────────────────────────────

test('loadCampaignLens: no keys at all returns null', () => {
  installLocalStorageStub();
  assert.equal(mod.loadCampaignLens(), null);
  cleanup();
});

test('loadCampaignLens: missing releaseId returns null even if other keys are set', () => {
  const store = installLocalStorageStub();
  store[mod.CAMPAIGN_START_KEY] = '2026-06-01';
  store[mod.CAMPAIGN_LENGTH_KEY] = '21';
  assert.equal(mod.loadCampaignLens(), null);
  cleanup();
});

test('loadCampaignLens: releaseId present but startDate/lengthDays missing (partial write) → null (corrupt, treated as none)', () => {
  const store = installLocalStorageStub();
  store[mod.CAMPAIGN_RELEASE_KEY] = 'rel-1';
  assert.equal(mod.loadCampaignLens(), null, 'no startDate/lengthDays at all');
  store[mod.CAMPAIGN_START_KEY] = '2026-06-01';
  // lengthDays still missing.
  assert.equal(mod.loadCampaignLens(), null, 'lengthDays missing');
  cleanup();
});

test('loadCampaignLens: a full valid set round-trips exactly', () => {
  const store = installLocalStorageStub();
  store[mod.CAMPAIGN_RELEASE_KEY] = 'rel-1';
  store[mod.CAMPAIGN_ARTIST_KEY] = 'artist-1';
  store[mod.CAMPAIGN_START_KEY] = '2026-06-01';
  store[mod.CAMPAIGN_LENGTH_KEY] = '21';
  store[mod.CAMPAIGN_MARKER_KEY] = '#dreamcatcher';
  assert.deepEqual(mod.loadCampaignLens(), {
    releaseId: 'rel-1',
    artistId: 'artist-1',
    startDate: '2026-06-01',
    lengthDays: 21,
    marker: '#dreamcatcher',
  });
  cleanup();
});

test('loadCampaignLens: no localStorage global at all does not throw, returns null', () => {
  cleanup();
  assert.doesNotThrow(() => mod.loadCampaignLens());
  assert.equal(mod.loadCampaignLens(), null);
});

test('loadCampaignLens: absent marker defaults to empty string (not null)', () => {
  const store = installLocalStorageStub();
  store[mod.CAMPAIGN_RELEASE_KEY] = 'rel-1';
  store[mod.CAMPAIGN_START_KEY] = '2026-06-01';
  store[mod.CAMPAIGN_LENGTH_KEY] = '21';
  const lens = mod.loadCampaignLens();
  assert.equal(lens.marker, '');
  cleanup();
});

// ── startCampaign ─────────────────────────────────────────────────────────────

test('startCampaign: persists all five keys and returns the lens', () => {
  const store = installLocalStorageStub();
  const lens = mod.startCampaign({ releaseId: 'rel-9', artistId: 'artist-9', lengthDays: 14, marker: '#launch' });
  assert.equal(lens.releaseId, 'rel-9');
  assert.equal(lens.artistId, 'artist-9');
  assert.equal(lens.lengthDays, 14);
  assert.equal(lens.marker, '#launch');
  assert.equal(typeof lens.startDate, 'string');
  assert.match(lens.startDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(store[mod.CAMPAIGN_RELEASE_KEY], 'rel-9');
  assert.equal(store[mod.CAMPAIGN_ARTIST_KEY], 'artist-9');
  assert.equal(store[mod.CAMPAIGN_LENGTH_KEY], '14');
  assert.equal(store[mod.CAMPAIGN_MARKER_KEY], '#launch');
  assert.equal(store[mod.CAMPAIGN_START_KEY], lens.startDate);
  cleanup();
});

test('startCampaign: invalid/omitted lengthDays defaults to DEFAULT_CAMPAIGN_LENGTH_DAYS', () => {
  installLocalStorageStub();
  const lens = mod.startCampaign({ releaseId: 'rel-1', artistId: 'artist-1' });
  assert.equal(lens.lengthDays, mod.DEFAULT_CAMPAIGN_LENGTH_DAYS);
  const lens2 = mod.startCampaign({ releaseId: 'rel-1', artistId: 'artist-1', lengthDays: -5 });
  assert.equal(lens2.lengthDays, mod.DEFAULT_CAMPAIGN_LENGTH_DAYS);
  cleanup();
});

test('startCampaign: empty marker is not written (removed) rather than stored as ""', () => {
  const store = installLocalStorageStub();
  store[mod.CAMPAIGN_MARKER_KEY] = 'stale-value';
  mod.startCampaign({ releaseId: 'rel-1', artistId: 'artist-1', marker: '' });
  assert.equal(store[mod.CAMPAIGN_MARKER_KEY], undefined);
  cleanup();
});

// ── endCampaign ───────────────────────────────────────────────────────────────

test('endCampaign: clears all five keys', () => {
  const store = installLocalStorageStub();
  mod.startCampaign({ releaseId: 'rel-1', artistId: 'artist-1', marker: '#x' });
  mod.endCampaign();
  assert.equal(store[mod.CAMPAIGN_RELEASE_KEY], undefined);
  assert.equal(store[mod.CAMPAIGN_ARTIST_KEY], undefined);
  assert.equal(store[mod.CAMPAIGN_START_KEY], undefined);
  assert.equal(store[mod.CAMPAIGN_LENGTH_KEY], undefined);
  assert.equal(store[mod.CAMPAIGN_MARKER_KEY], undefined);
  assert.equal(mod.loadCampaignLens(), null);
  cleanup();
});

test('endCampaign: does not throw with no localStorage global', () => {
  cleanup();
  assert.doesNotThrow(() => mod.endCampaign());
});

// ── artist-scoping (the LEAN "suspend" mechanism) ────────────────────────────

test('isCampaignActiveForArtist: true when artistId matches activeArtistId', () => {
  const campaign = { releaseId: 'rel-1', artistId: 'artist-1' };
  assert.equal(mod.isCampaignActiveForArtist(campaign, 'artist-1'), true);
});

test('isCampaignActiveForArtist: false when artistId differs (artist-switch suspend, no event needed)', () => {
  const campaign = { releaseId: 'rel-1', artistId: 'artist-1' };
  assert.equal(mod.isCampaignActiveForArtist(campaign, 'artist-2'), false);
});

test('isCampaignActiveForArtist: false for a null campaign or missing artist ids', () => {
  assert.equal(mod.isCampaignActiveForArtist(null, 'artist-1'), false);
  assert.equal(mod.isCampaignActiveForArtist({ releaseId: 'rel-1', artistId: null }, 'artist-1'), false);
  assert.equal(mod.isCampaignActiveForArtist({ releaseId: 'rel-1', artistId: 'artist-1' }, null), false);
});

test('buildCampaignReframe: null when no campaign', () => {
  assert.equal(mod.buildCampaignReframe(null, 'artist-1'), null);
});

test('buildCampaignReframe: null when the campaign belongs to a DIFFERENT artist', () => {
  const campaign = { releaseId: 'rel-1', artistId: 'artist-1', startDate: '2026-06-01', lengthDays: 21, marker: '#x' };
  assert.equal(mod.buildCampaignReframe(campaign, 'artist-2'), null);
});

test('buildCampaignReframe: returns the reframe object for the matching artist', () => {
  const campaign = { releaseId: 'rel-1', artistId: 'artist-1', startDate: '2026-06-01', lengthDays: 21, marker: '#dreamcatcher' };
  const reframe = mod.buildCampaignReframe(campaign, 'artist-1');
  assert.ok(reframe);
  assert.equal(reframe.releaseId, 'rel-1');
  assert.equal(reframe.marker, '#dreamcatcher');
  assert.equal(reframe.startDate, '2026-06-01');
  assert.equal(reframe.lengthDays, 21);
  assert.equal(typeof reframe.dayN, 'number');
});

test('buildCampaignReframe: null when the lens has no valid startDate (campaignDayN returns null)', () => {
  const campaign = { releaseId: 'rel-1', artistId: 'artist-1', startDate: null, lengthDays: 21, marker: '' };
  assert.equal(mod.buildCampaignReframe(campaign, 'artist-1'), null);
});

// ── campaignDayN (day-N math) ─────────────────────────────────────────────────

test('campaignDayN: Day 1 on the start date itself', () => {
  const today = mod.todayISO();
  assert.equal(mod.campaignDayN({ startDate: today }), 1);
});

test('campaignDayN: increments by exactly 1 per elapsed calendar day', () => {
  // Compute "yesterday" and "3 days ago" from todayISO() using the same
  // UTC-midnight-of-YYYY-MM-DD convention the module uses internally, so this
  // test is immune to local timezone.
  const today = mod.todayISO();
  const todayUtcMs = Date.parse(`${today}T00:00:00Z`);
  const iso = (offsetDays) => new Date(todayUtcMs + offsetDays * 86400000).toISOString().slice(0, 10);
  assert.equal(mod.campaignDayN({ startDate: iso(-1) }), 2, 'yesterday → Day 2');
  assert.equal(mod.campaignDayN({ startDate: iso(-20) }), 21, '20 days ago → Day 21');
});

test('campaignDayN: null for a missing/invalid startDate', () => {
  assert.equal(mod.campaignDayN(null), null);
  assert.equal(mod.campaignDayN({}), null);
  assert.equal(mod.campaignDayN({ startDate: 'not-a-date' }), null);
});

// ── nearestExportWindow ───────────────────────────────────────────────────────

const WINDOWS = [{ days: 7 }, { days: 28 }, { days: 90 }, { days: 0 }];

test('nearestExportWindow: a 21-day span snaps to the 28-day bucket', () => {
  assert.equal(mod.nearestExportWindow(21, WINDOWS).days, 28);
});

test('nearestExportWindow: a 5-day span snaps to the 7-day bucket', () => {
  assert.equal(mod.nearestExportWindow(5, WINDOWS).days, 7);
});

test('nearestExportWindow: a 60-day span snaps to the 90-day bucket', () => {
  assert.equal(mod.nearestExportWindow(60, WINDOWS).days, 90);
});

test('nearestExportWindow: falls back gracefully on an empty/missing windows list', () => {
  assert.doesNotThrow(() => mod.nearestExportWindow(21, []));
  assert.doesNotThrow(() => mod.nearestExportWindow(21, null));
});

// ── CAMPAIGN_DATA_ROUTES (D14) ────────────────────────────────────────────────

test('CAMPAIGN_DATA_ROUTES: exactly the 8 data screens (S5-M4 adds music), no ops screens', () => {
  // S4-U2 (THE HOME SWAP): 'dashboard' → 'today' (Today is Dashboard's direct
  // successor). 'trends'/'calendar' predate this swap and are out of its
  // scope (see campaign-lens.js's own comment). S5-M4 (THE MUSIC SWAP):
  // 'music' is added — 'discography'/'release-detail'/'playlisting' are
  // retired route names left in the Set as harmless historical no-ops (same
  // posture the stale 'trends'/'calendar' entries already had), while
  // 'music' is the live route the campaign strip now actually renders on.
  const routes = [...mod.CAMPAIGN_DATA_ROUTES].sort();
  assert.deepEqual(routes, ['calendar', 'discography', 'music', 'playlisting', 'posts', 'release-detail', 'today', 'trends'].sort());
  for (const opsRoute of ['settings', 'connections', 'health', 'sync', 'scrapers', 'export', 'team', 'roster', 'compare', 'live', 'post-detail']) {
    assert.equal(mod.CAMPAIGN_DATA_ROUTES.has(opsRoute), false, `${opsRoute} must NOT be a campaign data route`);
  }
});
