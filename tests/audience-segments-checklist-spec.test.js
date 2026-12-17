'use strict';

// audience-segments-checklist-spec.test.js
//
// Extracted from the former release-detail-segments-donut.test.js during the
// S7-A3 refit (docs/v5-redesign/S7-AUDIENCE-DECISIONS.md): that file's tests
// #1-7 covered a RENDERER view (the Audience-segments donut on Music/
// Catalog's now-retired collapsed "Audience" card) and were honestly retired
// with the card itself. Tests #8-9 below cover BACKEND capture infrastructure
// (electron/internal-tier/observer/checklist-spec, electron/capture/shapers/
// spotify) that has nothing to do with that renderer view — the checklist
// spec and the Spotify shaper's audience-headlines role are still live,
// still checked by the capture-completeness scoring the checklist spec
// feeds, regardless of which renderer surface eventually displays the
// captured segments data. Kept as their own file rather than deleted.

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

// ── Checklist spec: audience-segments rows present ──────────────────────────
test('checklist spec: Spotify has optional audience-headlines item', () => {
  const { getSpec } = require(
    path.resolve(__dirname, '..', 'electron', 'internal-tier', 'observer', 'checklist-spec')
  );
  const spec = getSpec('spotify');
  assert.ok(spec, 'spotify spec present');
  const item = spec.items.find((i) => i.role === 'audience-headlines');
  assert.ok(item, 'audience-headlines item present in spotify spec');
  assert.equal(item.required, false, 'audience-headlines is optional (not required for canImport)');
});

test('checklist spec: Amazon fanTiers item label mentions audience segments', () => {
  const { getSpec } = require(
    path.resolve(__dirname, '..', 'electron', 'internal-tier', 'observer', 'checklist-spec')
  );
  const spec = getSpec('amazon');
  assert.ok(spec, 'amazon spec present');
  const item = spec.items.find((i) => i.role === 'fanTiers');
  assert.ok(item, 'fanTiers item present in amazon spec');
  // Label should mention segments (was updated to mention the donut).
  assert.ok(
    /segment/i.test(item.label) || /fan/i.test(item.label),
    'fanTiers label references fans or segments',
  );
  assert.equal(item.required, false, 'fanTiers is optional');
});

// ── Spotify checklist: audience-headlines role satisfied by shaper ─────────
test('spotify shaper: audience-headlines returns role when segments found', () => {
  const shaper = require(
    path.resolve(__dirname, '..', 'electron', 'capture', 'shapers', 'spotify')
  );
  const ARTIST = 'testArtist123';
  const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
  const state = shaper.createState();
  const r = shaper.shape({
    url: `${AEV}/active-audience-headlines`,
    json: {
      headlines: [
        { key: 'monthlyActive',    percentage: 3,  total: 53415 },
        { key: 'previouslyActive', percentage: 16, total: 53415 },
        { key: 'programmed',       percentage: 81, total: 53415 },
      ],
    },
  }, state);
  assert.ok(r.roles.includes('audience-headlines'), 'audience-headlines role satisfied when segments found');
});

test('spotify shaper: audience-headlines returns empty roles when shape unrecognised', () => {
  const shaper = require(
    path.resolve(__dirname, '..', 'electron', 'capture', 'shapers', 'spotify')
  );
  const ARTIST = 'testArtist456';
  const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
  const state = shaper.createState();
  const r = shaper.shape({
    url: `${AEV}/active-audience-headlines`,
    json: { unknownKey: 42 },
  }, state);
  assert.deepEqual(r.roles, [], 'empty roles when shape not recognised');
});
