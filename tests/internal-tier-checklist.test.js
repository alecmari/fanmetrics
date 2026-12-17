'use strict';

// WU-A2 — partial-capture checklist correctness (TRACK-A §2.7/§3.3, §8.2 #2)
//
// Covers parity criteria:
//   S4A-EMPTY-2 — user opened only the 28d window; checklist shows ☐ for 7d/12mo
//     with hint text; canImport is true because the required subset (stats:28d +
//     demographics + geo + catalog) has NOT all been provided — but the test
//     specifically verifies the 7d/12mo items are ☐ with their hints intact while
//     the 28d item is ☑.
//   AMZ-EMPTY-1 — only windows the page fetched are present; missing windows are
//     absent (not zero-filled); checklist hints which tab to open.
//
// These tests are PURE / OFFLINE:
//   • No live platform / network / browser
//   • No Electron, no IPC
//   • No DB writes (capture-session + checklist-spec are pure Node modules)
//
// The DB-level idempotency requirement for S4A-EMPTY-2 is that re-observing the
// same role a second time must NOT add a duplicate fragment — the session
// overwrites it. This is verified by directly re-observing and checking the
// fragment map retains exactly one entry (no duplication).

const test = require('node:test');
const assert = require('node:assert');

const { CaptureSession } = require('../electron/internal-tier/observer/capture-session');
const { getSpec, listPlatforms } = require('../electron/internal-tier/observer/checklist-spec');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Return items array from getState() filtered to a specific role. */
function itemFor(state, role) {
  return state.items.find((i) => i.role === role) || null;
}

/** Return all unsatisfied required items from a state. */
function missingRequired(state) {
  return state.items.filter((i) => i.required && !i.satisfied);
}

/** Return all satisfied items from a state. */
function satisfied(state) {
  return state.items.filter((i) => i.satisfied);
}

// ─────────────────────────────────────────────────────────────────────────────
// Checklist-spec unit tests
// ─────────────────────────────────────────────────────────────────────────────

test('checklist-spec: getSpec returns null for unknown platforms', () => {
  assert.strictEqual(getSpec('tiktok'), null, 'tiktok is an active exception, not passive spec');
  assert.strictEqual(getSpec('youtubemusic'), null, 'youtubemusic is an active exception, not passive spec');
  assert.strictEqual(getSpec('twitter'), null);
  assert.strictEqual(getSpec(''), null);
  assert.strictEqual(getSpec(undefined), null);
});

test('checklist-spec: listPlatforms returns the 7 passive-capture platforms', () => {
  const platforms = listPlatforms();
  assert.ok(Array.isArray(platforms));
  for (const p of ['spotify', 'apple', 'amazon', 'pandora', 'groover', 'submithub', 'dailyplaylists']) {
    assert.ok(platforms.includes(p), `expected ${p} in listPlatforms()`);
  }
  // Active exceptions are NOT in this list.
  assert.ok(!platforms.includes('tiktok'), 'tiktok (D2) must not be in passive spec list');
  assert.ok(!platforms.includes('youtubemusic'), 'youtubemusic (D4) must not be in passive spec list');
});

test('checklist-spec: each spec has at least one required item', () => {
  for (const p of listPlatforms()) {
    const spec = getSpec(p);
    assert.ok(spec, `getSpec(${p}) must return a spec`);
    assert.ok(Array.isArray(spec.items) && spec.items.length > 0, `${p}: items must be non-empty`);
    const required = spec.items.filter((i) => i.required);
    assert.ok(required.length > 0, `${p}: must have at least one required item`);
  }
});

test('checklist-spec: every item has role, label, required (boolean), hint (string)', () => {
  for (const p of listPlatforms()) {
    const spec = getSpec(p);
    for (const item of spec.items) {
      assert.equal(typeof item.role, 'string', `${p}/${item.role}: role must be a string`);
      assert.ok(item.role.length > 0, `${p}: item role must be non-empty`);
      assert.equal(typeof item.label, 'string', `${p}/${item.role}: label must be a string`);
      assert.equal(typeof item.required, 'boolean', `${p}/${item.role}: required must be boolean`);
      assert.equal(typeof item.hint, 'string', `${p}/${item.role}: hint must be a string`);
      assert.ok(item.hint.length > 0, `${p}/${item.role}: hint must be non-empty`);
    }
  }
});

test('checklist-spec: Spotify has stats:28d, stats:7d, stats:12mo items', () => {
  const spec = getSpec('spotify');
  const roles = spec.items.map((i) => i.role);
  assert.ok(roles.includes('stats:28d'), 'spotify must have stats:28d');
  assert.ok(roles.includes('stats:7d'), 'spotify must have stats:7d');
  assert.ok(roles.includes('stats:12mo'), 'spotify must have stats:12mo');
});

test('checklist-spec: Spotify stats:28d is required; stats:7d and stats:12mo are optional', () => {
  const spec = getSpec('spotify');
  const byRole = Object.fromEntries(spec.items.map((i) => [i.role, i]));
  assert.strictEqual(byRole['stats:28d'].required, true, 'stats:28d must be required');
  assert.strictEqual(byRole['stats:7d'].required, false, 'stats:7d must be optional (user toggles)');
  assert.strictEqual(byRole['stats:12mo'].required, false, 'stats:12mo must be optional (user toggles)');
});

test('checklist-spec: Amazon has streams, listeners, topTracks as required items', () => {
  const spec = getSpec('amazon');
  const byRole = Object.fromEntries(spec.items.map((i) => [i.role, i]));
  assert.strictEqual(byRole['streams'].required, true, 'amazon:streams must be required');
  assert.strictEqual(byRole['listeners'].required, true, 'amazon:listeners must be required');
  assert.strictEqual(byRole['topTracks'].required, true, 'amazon:topTracks must be required');
  // Exotic tabs are optional
  assert.strictEqual(byRole['alexaIndex'].required, false, 'amazon:alexaIndex is optional');
  assert.strictEqual(byRole['fanTiers'].required, false, 'amazon:fanTiers is optional');
});

test('checklist-spec: Groover exposes 6 roles; band/tracks/responses required, campaigns/details/tracks-view optional', () => {
  const spec = getSpec('groover');
  const roles = spec.items.map((i) => i.role);
  for (const r of ['bandStats', 'tracks', 'campaigns', 'responseFeed', 'submissionDetail', 'perTrackView']) {
    assert.ok(roles.includes(r), `groover must expose role ${r}`);
  }
  const byRole = Object.fromEntries(spec.items.map((i) => [i.role, i]));
  assert.strictEqual(byRole['bandStats'].required, true, 'bandStats required');
  assert.strictEqual(byRole['tracks'].required, true, 'tracks required');
  assert.strictEqual(byRole['responseFeed'].required, true, 'responseFeed required');
  // Optional so they never hard-block import (Finish is hard-disabled until all
  // required roles satisfy, with no override) and can populate incompleteSteps.
  assert.strictEqual(byRole['campaigns'].required, false, 'campaigns optional (empty-campaign artists must still import)');
  assert.strictEqual(byRole['submissionDetail'].required, false, 'submissionDetail optional (per-entity gesture)');
  assert.strictEqual(byRole['perTrackView'].required, false, 'perTrackView optional (per-entity gesture)');
});

// ─────────────────────────────────────────────────────────────────────────────
// CaptureSession — initial state
// ─────────────────────────────────────────────────────────────────────────────

test('CaptureSession: initial state is active, nothing satisfied, canImport false', () => {
  const session = new CaptureSession('spotify', 'acc-1');
  const state = session.getState();
  assert.strictEqual(state.session, 'active');
  assert.strictEqual(state.canImport, false);
  assert.ok(Array.isArray(state.items) && state.items.length > 0);
  for (const item of state.items) {
    assert.strictEqual(item.satisfied, false, `${item.role} must start unsatisfied`);
    assert.equal(typeof item.hint, 'string', `${item.role} hint must be a string when unsatisfied`);
  }
});

test('CaptureSession: unknown platform has empty items and canImport false', () => {
  const session = new CaptureSession('tiktok', 'acc-1');
  const state = session.getState();
  assert.deepStrictEqual(state.items, []);
  assert.strictEqual(state.canImport, false);
  assert.strictEqual(state.session, 'active');
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-EMPTY-2 — Spotify: partial capture (only 28d window observed)
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-EMPTY-2: observing only stats:28d — 7d/12mo items show ☐ with hints', () => {
  const session = new CaptureSession('spotify', 'acc-1');

  // Simulate: user opened only the 28d Overview tab
  session.observe('stats:28d', { streams: 12345 });

  const state = session.getState();

  // The 28d item is satisfied
  const item28d = itemFor(state, 'stats:28d');
  assert.ok(item28d, 'stats:28d item must be in the checklist');
  assert.strictEqual(item28d.satisfied, true, 'stats:28d must be ☑ after observing');
  assert.strictEqual(item28d.hint, null, 'satisfied item hint must be null');

  // The 7d item is NOT satisfied and has its hint
  const item7d = itemFor(state, 'stats:7d');
  assert.ok(item7d, 'stats:7d item must be in the checklist');
  assert.strictEqual(item7d.satisfied, false, 'stats:7d must be ☐ (not yet toggled)');
  assert.ok(typeof item7d.hint === 'string' && item7d.hint.length > 0,
    'stats:7d must have a hint when unsatisfied');
  assert.match(item7d.hint, /7.day/i, 'stats:7d hint must mention the 7-day window');

  // The 12mo item is NOT satisfied and has its hint
  const item12mo = itemFor(state, 'stats:12mo');
  assert.ok(item12mo, 'stats:12mo item must be in the checklist');
  assert.strictEqual(item12mo.satisfied, false, 'stats:12mo must be ☐ (not yet toggled)');
  assert.ok(typeof item12mo.hint === 'string' && item12mo.hint.length > 0,
    'stats:12mo must have a hint when unsatisfied');
  assert.match(item12mo.hint, /12.month|12mo/i, 'stats:12mo hint must mention 12 months/12mo');
});

test('S4A-EMPTY-2: canImport false when required items are missing (partial capture)', () => {
  const session = new CaptureSession('spotify', 'acc-1');
  // Observe only the non-required window items; the required items are absent
  session.observe('stats:28d', {});

  const state = session.getState();
  // stats:28d is required and satisfied, but gender/gender-by-age/locations/top-cities/catalog-view
  // are also required and not yet satisfied → canImport must be false
  assert.strictEqual(state.canImport, false,
    'canImport must be false until ALL required items are observed');
  assert.ok(missingRequired(state).length > 0, 'there must be missing required items');
});

test('S4A-EMPTY-2: canImport becomes true only after ALL required items observed', () => {
  const session = new CaptureSession('spotify', 'acc-1');
  const spec = getSpec('spotify');
  const requiredRoles = spec.items.filter((i) => i.required).map((i) => i.role);

  // Observe all required roles
  for (const role of requiredRoles) {
    assert.strictEqual(session.getState().canImport, false,
      `canImport must be false before all required roles are present (observing ${role})`);
    session.observe(role, { role });
  }

  const state = session.getState();
  assert.strictEqual(state.canImport, true, 'canImport must flip to true once all required roles observed');
  assert.strictEqual(missingRequired(state).length, 0, 'no required items should remain missing');
});

test('S4A-EMPTY-2: optional windows (7d/12mo) do not block canImport', () => {
  const session = new CaptureSession('spotify', 'acc-1');
  const spec = getSpec('spotify');
  const requiredRoles = spec.items.filter((i) => i.required).map((i) => i.role);

  // Satisfy all required roles WITHOUT the optional windows
  for (const role of requiredRoles) {
    session.observe(role, {});
  }
  // Do NOT observe stats:7d or stats:12mo

  const state = session.getState();
  assert.strictEqual(state.canImport, true,
    'canImport must be true without optional 7d/12mo windows');

  // The optional items are still ☐ with hints
  const item7d = itemFor(state, 'stats:7d');
  assert.strictEqual(item7d.satisfied, false, 'stats:7d still unsatisfied');
  assert.ok(item7d.hint, 'stats:7d still has hint');
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-EMPTY-2 — DB-level idempotency: re-observing the same role must not
// duplicate the fragment (the session overwrites, never appends).
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-EMPTY-2: re-observing same role overwrites (no fragment duplication)', () => {
  const session = new CaptureSession('spotify', 'acc-1');

  const firstData = { streams: 100 };
  const secondData = { streams: 200 };

  // Write once
  session.observe('stats:28d', firstData);
  // Write again (user re-clicked the tab)
  session.observe('stats:28d', secondData);

  const fragments = session.getFragments();
  // The fragment map must contain exactly ONE entry for stats:28d (overwrite, not append)
  assert.strictEqual(fragments.size, 1, 'fragment map must have exactly 1 entry for stats:28d');
  const stored = fragments.get('stats:28d');
  assert.deepStrictEqual(stored, secondData, 'fragment must be the LATEST observation (no duplicate)');
});

test('S4A-EMPTY-2: fragment count equals distinct observed roles (no duplicates)', () => {
  const session = new CaptureSession('spotify', 'acc-1');
  session.observe('stats:28d', { a: 1 });
  session.observe('stats:28d', { a: 2 }); // re-observe
  session.observe('gender', { male: 60 });
  session.observe('gender', { male: 65 }); // re-observe

  const fragments = session.getFragments();
  assert.strictEqual(fragments.size, 2, 'fragment count must equal 2 distinct observed roles');
  assert.deepStrictEqual(fragments.get('stats:28d'), { a: 2 });
  assert.deepStrictEqual(fragments.get('gender'), { male: 65 });
});

// ─────────────────────────────────────────────────────────────────────────────
// AMZ-EMPTY-1 — Amazon: partial window capture
// Only the pages the user opened are present; missing tabs are absent (not 0).
// Checklist must hint which tabs to open.
// ─────────────────────────────────────────────────────────────────────────────

test('AMZ-EMPTY-1: observing only Overview (streams+listeners+topTracks) — exotic tabs show ☐ with hints', () => {
  const session = new CaptureSession('amazon', 'acc-2');

  // Simulate: user opened only the Overview tab (primary required data)
  session.observe('streams', { streams7d: 5000 });
  session.observe('listeners', { listeners7d: 1000 });
  session.observe('topTracks', [{ title: 'Song A' }]);

  const state = session.getState();

  // Required items are satisfied
  assert.strictEqual(itemFor(state, 'streams').satisfied, true, 'streams ☑');
  assert.strictEqual(itemFor(state, 'listeners').satisfied, true, 'listeners ☑');
  assert.strictEqual(itemFor(state, 'topTracks').satisfied, true, 'topTracks ☑');

  // Optional exotic-tab items are NOT satisfied — they are ABSENT (no 0-filled placeholder)
  const fanTiers = itemFor(state, 'fanTiers');
  assert.ok(fanTiers, 'fanTiers item must be in checklist');
  assert.strictEqual(fanTiers.satisfied, false, 'fanTiers ☐ — user has not opened Fans tab');
  assert.ok(fanTiers.hint && fanTiers.hint.length > 0, 'fanTiers must have a hint');
  assert.match(fanTiers.hint, /fan/i, 'fanTiers hint must mention the Fans tab');

  const streamSources = itemFor(state, 'streamSources');
  assert.ok(streamSources, 'streamSources item must be in checklist');
  assert.strictEqual(streamSources.satisfied, false, 'streamSources ☐');
  assert.ok(streamSources.hint && streamSources.hint.length > 0, 'streamSources must have a hint');

  const alexaIndex = itemFor(state, 'alexaIndex');
  assert.ok(alexaIndex, 'alexaIndex item must be in checklist');
  assert.strictEqual(alexaIndex.satisfied, false, 'alexaIndex ☐ — user has not opened Voice/Alexa tab');
  assert.ok(alexaIndex.hint && alexaIndex.hint.length > 0, 'alexaIndex must have a hint');
  assert.match(alexaIndex.hint, /alexa|voice/i, 'alexaIndex hint must mention Alexa or Voice');
});

test('AMZ-EMPTY-1: canImport is true when only required items are observed (exotic tabs absent)', () => {
  const session = new CaptureSession('amazon', 'acc-2');

  // Observe only the required roles (streams, listeners, topTracks)
  session.observe('streams', {});
  session.observe('listeners', {});
  session.observe('topTracks', []);

  const state = session.getState();
  assert.strictEqual(state.canImport, true,
    'canImport must be true even when optional exotic tabs are absent');
  // All required roles are now present, so the session may be 'active' or 'complete'
  // (auto-transitions to 'complete' when all required roles satisfied).
  assert.ok(['active', 'complete'].includes(state.session),
    'session must be active or complete (not expired) when required roles are satisfied');
});

test('AMZ-EMPTY-1: missing optional windows are absent — NOT zero-filled in fragment map', () => {
  const session = new CaptureSession('amazon', 'acc-2');
  session.observe('streams', { value: 1 });

  const fragments = session.getFragments();
  // Only 'streams' is in the fragment map; fanTiers/streamSources/alexaIndex etc. absent entirely
  assert.strictEqual(fragments.has('streams'), true, 'streams fragment is present');
  assert.strictEqual(fragments.has('fanTiers'), false, 'fanTiers absent (not 0-filled)');
  assert.strictEqual(fragments.has('streamSources'), false, 'streamSources absent (not 0-filled)');
  assert.strictEqual(fragments.has('alexaIndex'), false, 'alexaIndex absent (not 0-filled)');
  assert.strictEqual(fragments.has('topCountries'), false, 'topCountries absent (not 0-filled)');
});

test('AMZ-EMPTY-1: re-observing exotic tab adds it without affecting other fragments', () => {
  const session = new CaptureSession('amazon', 'acc-2');
  session.observe('streams', { value: 100 });
  session.observe('listeners', { value: 50 });
  session.observe('topTracks', []);

  // Now user visits the Stream Sources tab
  session.observe('streamSources', [{ source: 'Playlist', percentage: 44.0 }]);

  const fragments = session.getFragments();
  assert.strictEqual(fragments.size, 4, 'fragment count is now 4');
  assert.ok(fragments.has('streamSources'), 'streamSources now present after user opens that tab');

  // Checklist: streamSources is now ☑
  const state = session.getState();
  const ssItem = itemFor(state, 'streamSources');
  assert.strictEqual(ssItem.satisfied, true, 'streamSources ☑ after observing it');
  assert.strictEqual(ssItem.hint, null, 'hint is null when satisfied');
});

// ─────────────────────────────────────────────────────────────────────────────
// CaptureSession — session lifecycle
// ─────────────────────────────────────────────────────────────────────────────

test('CaptureSession: expire() stops accumulation and state becomes expired', () => {
  const session = new CaptureSession('spotify', 'acc-3');
  session.observe('stats:28d', { a: 1 });
  session.expire();

  // After expiry, new observations are silently ignored
  session.observe('gender', { male: 50 });
  session.observe('stats:7d', { b: 2 });

  const fragments = session.getFragments();
  assert.strictEqual(fragments.size, 1, 'expired session must not accumulate new fragments');
  assert.strictEqual(fragments.has('stats:28d'), true);
  assert.strictEqual(fragments.has('gender'), false, 'gender not added after expiry');

  const state = session.getState();
  assert.strictEqual(state.session, 'expired');
});

test('CaptureSession: reset() clears fragments and returns to active', () => {
  const session = new CaptureSession('spotify', 'acc-3');
  session.observe('stats:28d', { a: 1 });
  session.expire();
  session.reset();

  const state = session.getState();
  assert.strictEqual(state.session, 'active', 'session is active after reset');
  assert.strictEqual(state.canImport, false, 'canImport is false after reset (fragments cleared)');
  assert.strictEqual(session.getFragments().size, 0, 'fragments cleared after reset');
});

test('CaptureSession: auto-transitions to complete when all required roles satisfied', () => {
  const session = new CaptureSession('pandora', 'acc-4');
  const spec = getSpec('pandora');
  const requiredRoles = spec.items.filter((i) => i.required).map((i) => i.role);

  for (const role of requiredRoles) {
    const before = session.getState();
    if (before.session !== 'active') break; // already complete
    session.observe(role, {});
  }

  const state = session.getState();
  assert.strictEqual(state.session, 'complete', 'session auto-transitions to complete when all required roles satisfied');
  assert.strictEqual(state.canImport, true);
});

// ─────────────────────────────────────────────────────────────────────────────
// CaptureSession — capture:state IPC shape
// Verify the object shape matches the §3.4 spec for `capture:state`.
// ─────────────────────────────────────────────────────────────────────────────

test('CaptureSession: getState() shape matches capture:state IPC contract', () => {
  const session = new CaptureSession('spotify', 'acc-5');
  session.observe('stats:28d', {});

  const state = session.getState();

  // Top-level fields
  assert.ok(Array.isArray(state.items), 'state.items must be an array');
  assert.equal(typeof state.canImport, 'boolean', 'state.canImport must be boolean');
  assert.equal(typeof state.session, 'string', 'state.session must be a string');
  assert.ok(['active', 'expired', 'complete'].includes(state.session));

  // Each item shape
  for (const item of state.items) {
    assert.equal(typeof item.role, 'string');
    assert.equal(typeof item.label, 'string');
    assert.equal(typeof item.required, 'boolean');
    assert.equal(typeof item.satisfied, 'boolean');
    // hint is either null (satisfied) or a non-empty string (unsatisfied)
    if (item.satisfied) {
      assert.strictEqual(item.hint, null, `satisfied item ${item.role} must have null hint`);
    } else {
      assert.ok(typeof item.hint === 'string' && item.hint.length > 0,
        `unsatisfied item ${item.role} must have non-empty string hint`);
    }
  }
});

// ---------------------------------------------------------------------------
// S3: SubmitHub 'campaigns' checklist item — optional, must not block canImport
// ---------------------------------------------------------------------------

test('S3: submithub spec includes a campaigns item', () => {
  const spec = getSpec('submithub');
  assert.ok(spec, 'submithub spec exists');
  const campaignsItem = spec.items.find((i) => i.role === 'campaigns');
  assert.ok(campaignsItem, 'campaigns item present in submithub spec');
  assert.equal(campaignsItem.required, false, 'campaigns is optional (required=false)');
  assert.ok(typeof campaignsItem.label === 'string' && campaignsItem.label.length > 0, 'campaigns has a label');
  assert.ok(typeof campaignsItem.hint === 'string' && campaignsItem.hint.length > 0, 'campaigns has a hint');
});

test('S3: submithub canImport without campaigns role satisfied', () => {
  // Satisfy only the required roles (songList + activityBlocks) and confirm canImport flips.
  const session = new CaptureSession('submithub', 'acc-sh-1');
  session.observe('songList', {});
  session.observe('activityBlocks', {});

  const state = session.getState();
  assert.equal(state.canImport, true, 'canImport true with required roles satisfied — campaigns not required');

  const campaignsItem = state.items.find((i) => i.role === 'campaigns');
  assert.ok(campaignsItem, 'campaigns item present in session state');
  assert.equal(campaignsItem.satisfied, false, 'campaigns unsatisfied initially');
  assert.equal(campaignsItem.required, false, 'campaigns is not required');
});

test('S3: campaigns role observed → item becomes satisfied, canImport remains true', () => {
  const session = new CaptureSession('submithub', 'acc-sh-2');
  session.observe('songList', {});
  session.observe('activityBlocks', {});
  session.observe('campaigns', {});

  const state = session.getState();
  assert.equal(state.canImport, true, 'canImport remains true after campaigns satisfied');

  const campaignsItem = state.items.find((i) => i.role === 'campaigns');
  assert.equal(campaignsItem.satisfied, true, 'campaigns item is now satisfied');
});
