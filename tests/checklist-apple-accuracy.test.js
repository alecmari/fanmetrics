'use strict';

// Stage D — Apple checklist accuracy guard. Pins the walkthrough copy so the
// known-wrong instructions ("90 day" window, a nonexistent "Demographics tab")
// can't silently come back, and the required set / "See All" guidance stays put.

const test = require('node:test');
const assert = require('node:assert/strict');

const { getSpec } = require('../electron/internal-tier/observer/checklist-spec');

const apple = getSpec('apple');
const byRole = Object.fromEntries(apple.items.map((i) => [i.role, i]));
const allText = apple.items.map((i) => `${i.label} ${i.hint}`).join(' \n ');

test('apple checklist: required set is exactly overview + geo + songs', () => {
  const required = apple.items.filter((i) => i.required).map((i) => i.role).sort();
  assert.deepEqual(required, ['city', 'details:songs', 'kpi:l28', 'territory']);
});

test('apple checklist: gender + age are OPTIONAL (Apple only shows them for some accounts)', () => {
  assert.equal(byRole.gender.required, false);
  assert.equal(byRole.age.required, false);
});

test('apple checklist: the mid window is 12 weeks (l84), never a "90 day" option', () => {
  assert.ok(byRole['kpi:l84'], 'tracks the 12-week (l84) window');
  assert.ok(!byRole['kpi:l90'], 'must NOT track a fictional l90 window');
  assert.doesNotMatch(allText, /90[\s-]?day|last 90/i, 'no copy may mention a 90-day option');
});

test('apple checklist: no hint references a nonexistent "Demographics tab"', () => {
  assert.doesNotMatch(allText, /demographics tab/i, 'Apple has no Demographics tab — geo is under Places');
});

test('apple checklist: Top Songs step tells the user to click "See All" + go Lifetime', () => {
  const songs = byRole['details:songs'];
  assert.match(songs.hint, /see all/i, 'must surface the See All click');
  assert.match(songs.hint, /lifetime/i, 'must tell the user to use Lifetime (Apple\'s label) for lifetime totals');
});

test('apple checklist: window labels use Apple\'s real terms (Past 12 Weeks / Lifetime, not 12-week/All Time)', () => {
  assert.match(byRole['kpi:l84'].hint, /past 12 weeks/i);
  assert.match(byRole['kpi:ltd'].hint, /lifetime/i);
  assert.doesNotMatch(allText, /all time/i, 'Apple labels the lifetime window "Lifetime", never "All Time"');
});

test('apple checklist: demographics hints point at the Trends Gender/Age controls', () => {
  assert.match(byRole.gender.hint, /trends/i);
  assert.match(byRole.gender.hint, /gender/i);
  assert.match(byRole.age.hint, /age/i);
});

test('apple checklist: geo step points at Places and says no scroll/See All needed', () => {
  assert.match(byRole.territory.hint, /places/i);
  assert.match(byRole.territory.hint, /one go|no scroll|without scroll/i);
});
