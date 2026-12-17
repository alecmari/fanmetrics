'use strict';

// Apple shaper — gender:empty / age:empty sentinel emission (B3, Item 6a).
// CaptureSession — tri-state satisfied field (B3, Item 6c).

const test = require('node:test');
const assert = require('node:assert/strict');

const apple = require('../electron/capture/shapers/apple');
const { CaptureSession } = require('../electron/internal-tier/observer/capture-session');

const IDENTITY = 'ami:identity:testartist000';
const BASE = 'https://artists.apple.com';

// Build a kpi URL with a demographic FILTER (target.gender or target.age), which
// is the path that can return null when the account has no demographic data.
// This is distinct from `breakout=gender`, which is the parallel-all-buckets path.
function genderFilterUrl(genderVal) {
  const target = { targetId: IDENTITY, targetType: 'artist', feature: 'plays', gender: String(genderVal) };
  return `${BASE}/api/measure/stats/kpi?period=l28&granularity=d` +
    `&targets=${encodeURIComponent(JSON.stringify([target]))}`;
}

function ageFilterUrl(ageVal) {
  const target = { targetId: IDENTITY, targetType: 'artist', feature: 'plays', age: String(ageVal) };
  return `${BASE}/api/measure/stats/kpi?period=l28&granularity=d` +
    `&targets=${encodeURIComponent(JSON.stringify([target]))}`;
}

// ── Item 6a: Apple shaper emits :empty when no demographic data ───────────────

test('apple: gender:empty emitted when kpi results array is empty (no demographic data)', () => {
  const state = apple.createState();
  // Seed the identity so the target is recognized as artist-scoped.
  apple.shape({ url: `${BASE}/api/measure/user`, json: { identity: IDENTITY } }, state);

  const res = apple.shape({
    url: genderFilterUrl('1'), // filter.gender = '1' (male)
    json: { kpi: { results: [] } },  // empty → _demoFilterTotal returns null
  }, state);

  assert.ok(Array.isArray(res.roles), 'roles array returned');
  assert.ok(res.roles.includes('gender:empty'), 'gender:empty emitted when results empty');
  assert.ok(!res.roles.includes('gender'), 'full gender role NOT emitted');
});

test('apple: age:empty emitted when kpi results array is empty (no demographic data)', () => {
  const state = apple.createState();
  apple.shape({ url: `${BASE}/api/measure/user`, json: { identity: IDENTITY } }, state);

  const res = apple.shape({
    url: ageFilterUrl('3'),  // filter.age = '3' (25-34)
    json: { kpi: { results: [] } },
  }, state);

  assert.ok(res.roles.includes('age:empty'), 'age:empty emitted when results empty');
  assert.ok(!res.roles.includes('age'), 'full age role NOT emitted');
});

test('apple: gender role emitted (not gender:empty) when kpi results have totals', () => {
  const state = apple.createState();
  apple.shape({ url: `${BASE}/api/measure/user`, json: { identity: IDENTITY } }, state);

  const res = apple.shape({
    url: genderFilterUrl('1'),
    json: { kpi: { results: [{ kpiTotal: 735 }] } },
  }, state);

  assert.ok(res.roles.includes('gender'), 'gender role emitted when data present');
  assert.ok(!res.roles.includes('gender:empty'), 'gender:empty NOT emitted when data present');
});

test('apple: age role emitted (not age:empty) when kpi results have totals', () => {
  const state = apple.createState();
  apple.shape({ url: `${BASE}/api/measure/user`, json: { identity: IDENTITY } }, state);

  const res = apple.shape({
    url: ageFilterUrl('2'),
    json: { kpi: { results: [{ kpiTotal: 120 }] } },
  }, state);

  assert.ok(res.roles.includes('age'), 'age role emitted when data present');
  assert.ok(!res.roles.includes('age:empty'), 'age:empty NOT emitted when data present');
});

// ── Item 6c: CaptureSession tri-state satisfied ───────────────────────────────

test('CaptureSession: satisfied=true when role is observed directly', () => {
  const sess = new CaptureSession('apple', 'acc1');
  sess.observe('gender', true);

  const state = sess.getState();
  const genderItem = state.items.find((i) => i.role === 'gender');
  assert.ok(genderItem, 'gender item present in checklist');
  assert.equal(genderItem.satisfied, true, 'satisfied=true when role observed');
  assert.equal(genderItem.hint, null, 'hint suppressed when satisfied');
});

test('CaptureSession: satisfied="empty" when :empty sentinel is observed', () => {
  const sess = new CaptureSession('apple', 'acc1');
  sess.observe('gender:empty', true);  // the shaper emitted the :empty sentinel

  const state = sess.getState();
  const genderItem = state.items.find((i) => i.role === 'gender');
  assert.ok(genderItem, 'gender item present in checklist');
  assert.equal(genderItem.satisfied, 'empty',
    'satisfied="empty" when :empty sentinel observed');
  assert.equal(genderItem.hint, null, 'hint suppressed for empty (already "handled")');
});

test('CaptureSession: satisfied=false when neither role nor :empty observed', () => {
  const sess = new CaptureSession('apple', 'acc1');
  // Do not observe gender at all.

  const state = sess.getState();
  const genderItem = state.items.find((i) => i.role === 'gender');
  assert.ok(genderItem, 'gender item present in checklist');
  assert.equal(genderItem.satisfied, false);
  assert.ok(typeof genderItem.hint === 'string' && genderItem.hint.length > 0,
    'hint present when unsatisfied');
});

test('CaptureSession: :empty sentinel does NOT satisfy required items for canImport', () => {
  const sess = new CaptureSession('apple', 'acc1');
  // gender is OPTIONAL on Apple — observe :empty for it.
  sess.observe('gender:empty', true);
  // Required items remain unsatisfied → canImport = false.
  assert.equal(sess.getState().canImport, false, 'canImport false: required items not met');
});

test('CaptureSession: full vs empty sentinel coexistence — real observation wins', () => {
  const sess = new CaptureSession('apple', 'acc1');
  // Observe both the :empty sentinel AND the real role (race-condition safety).
  sess.observe('gender:empty', true);
  sess.observe('gender', true);

  const state = sess.getState();
  const genderItem = state.items.find((i) => i.role === 'gender');
  // The real role takes precedence because _fragments.has('gender') is checked first.
  assert.equal(genderItem.satisfied, true, 'real observation wins over :empty sentinel');
});
