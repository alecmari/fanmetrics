'use strict';

/**
 * tests/internal-spotify-parser-honesty.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Wave B2 — parser-honesty law (docs/alpha/CAPTURE-REDESIGN-SPEC.md §2.4, §7)
 * applied to electron/internal-tier/observer/shapers/spotify.js, the ARTIST-LEVEL
 * parser layer actually consumed by electron/capture/shapers/spotify.js.
 *
 * Census defects under test:
 *   CAP-26  gender/age renormalised — fabricated precision, and an age
 *           distribution whose denominator counted only the seven bands we have
 *           labels for, inflating the survivors to a fake 100%.
 *   CAP-27  Shape-B count-vs-percentage decided by "largest value <= 100", so a
 *           small artist's genuine listener COUNTS landed in the percentage field.
 *   CAP-28  any key containing 'active' folded into "Monthly active", and the
 *           count branch ADDED (`+=`), so newActive inflated monthly-active.
 *
 * §7 dual-emit: the legacy percentage maps stay byte-compatible (they are pinned
 * by tests/internal-tier-shaper-spotify.test.js S4A-VAL-3 and consumed by
 * sync-import's demographicRows()). The platform's own numbers ride on a
 * NON-ENUMERABLE companion property, so object spread / JSON.stringify /
 * Object.keys — i.e. everything sync-import walks — are byte-identical.
 *
 * Expected values are taken from the owner's recorded capture-replay corpus
 * (tests/fixtures/capture-replay/spotify/**), never from the parser's own output.
 */

const test   = require('node:test');
const assert = require('node:assert');

const parsers = require('../electron/internal-tier/observer/shapers/spotify');
const { replayFixtures } = require('./helpers/capture-replay-fixtures.js');

const {
  _parseDemographicsJson,
  _parseActiveAudienceHeadlines,
  _segmentLabel,
} = parsers;

// ─────────────────────────────────────────────────────────────────────────────
// Real recorded bodies (append-only ground truth — never edited to pass)
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = replayFixtures('spotify');
const bodyOf = (prefix) => {
  const f = FIXTURES.find((x) => x.name.startsWith(prefix));
  assert.ok(f, `capture-replay corpus must contain a "${prefix}" fixture`);
  return f.envelope.body;
};

const GENDER        = bodyOf('gender--');
const GENDER_BY_AGE = bodyOf('gender-by-age--');
const HEADLINES     = bodyOf('audience-headlines--');

// Ground truth read straight off the recorded bodies:
//   gender        female 789 · male 1065 · nonbinary 18 · unknown 83   → 1955
//   gender-by-age 84 · 504 · 698 · 259 · 168 · 136 · 106               → 1955
// The two denominators agreeing is itself the check that the nested
// `age_<band>_gender` objects are NOT being counted as bands.
const GENDER_TOTAL = 1955;

// ─────────────────────────────────────────────────────────────────────────────
// CAP-26 — the platform's own counts survive; nothing is renormalised away
// ─────────────────────────────────────────────────────────────────────────────

test('CAP-26: gender rawCounts are the platform numbers verbatim, with the observed total', () => {
  const demo = _parseDemographicsJson(GENDER, null);
  assert.deepEqual(demo.rawCounts.gender, {
    male: 1065, female: 789, nonBinary: 18, unspecified: 83,
  }, 'gender counts must be the recorded body values, unscaled and unrounded');
  assert.equal(demo.rawCounts.genderTotal, GENDER_TOTAL,
    'the denominator the percentages were derived from must be stored, not discarded');
  assert.equal(demo.rawCounts.source, 'counts');
});

test('CAP-26: age rawCounts are verbatim and the nested age_*_gender objects are not bands', () => {
  const demo = _parseDemographicsJson(GENDER, GENDER_BY_AGE);
  assert.deepEqual(demo.rawCounts.age, {
    '<18': 84, '18-24': 504, '25-34': 698,
    '35-44': 259, '45-54': 168, '55-64': 136, '65+': 106,
  });
  // The live body also carries age_0_17_gender / age_18_24_gender / … OBJECTS.
  // If any of those leaked into the denominator this total would not match the
  // independently-recorded gender total.
  assert.equal(demo.rawCounts.ageTotal, GENDER_TOTAL,
    'age denominator must equal the gender denominator from the same capture (1955)');
  assert.deepEqual(demo.rawCounts.ageExtraBands, {});
  assert.equal(demo.rawCounts.ageDenominatorComplete, true);
});

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Restore the old denominator (sum of ONLY the seven recognised age_* keys) in
// _parseDemographicsJson and this test fails: the unknown band disappears from
// ageExtraBands, ageTotal drops back to 1955, ageDenominatorComplete goes true,
// and every recognised band re-inflates to its pre-fix percentage.
test('CAP-26 (headline): an unrecognised age band stays in the denominator and is surfaced', () => {
  const withNewBand = { ...GENDER_BY_AGE, age_66_plus: '100' };
  const demo = _parseDemographicsJson(null, withNewBand);

  assert.equal(demo.rawCounts.ageTotal, GENDER_TOTAL + 100,
    'an age_* band we have no label for must still count toward the denominator');
  assert.deepEqual(demo.rawCounts.ageExtraBands, { age_66_plus: 100 },
    'the unlabelled band must be surfaced verbatim, not silently dropped');
  assert.equal(demo.rawCounts.ageDenominatorComplete, false,
    'a distribution with unlabelled bands must declare its denominator incomplete');

  // The recognised bands must NOT be inflated to cover the missing band.
  // 504/2055 = 24.5%, not 504/1955 = 25.8%.
  assert.equal(demo.age['18-24'], 24.5,
    'recognised bands must be a share of the WHOLE observed population');
  const recognisedSum = Object.values(demo.age).reduce((s, v) => s + (v ?? 0), 0);
  assert.ok(recognisedSum < 99,
    `labelled bands must not sum to ~100 when an unlabelled band exists (got ${recognisedSum})`);
});

test('CAP-26: an absent gender key is unknown, never a fabricated zero', () => {
  // nonbinary omitted entirely by the platform.
  const demo = _parseDemographicsJson({ male: '60', female: '40', unknown: '0' }, null);
  assert.equal(demo.rawCounts.gender.nonBinary, null, 'absent count must be null');
  assert.equal(demo.gender.nonBinary, null,
    'absent must not render as 0% — 0% asserts a measurement that was never made');
  // A real "0" in the body is a real zero and must survive as one.
  assert.equal(demo.rawCounts.gender.unspecified, 0);
  assert.equal(demo.gender.unspecified, 0);
  assert.equal(demo.rawCounts.genderTotal, 100, 'the absent key must not enter the denominator');
});

// ── §7 dual-emit: legacy payload must be byte-identical ─────────────────────

test('§7: rawCounts is invisible to every path sync-import walks', () => {
  const demo = _parseDemographicsJson(GENDER, GENDER_BY_AGE);
  assert.deepEqual(Object.keys(demo), ['gender', 'age'],
    'demographicRows() turns every enumerable key into a DB dimension — there must be exactly two');
  assert.equal(JSON.stringify(demo).includes('rawCounts'), false,
    'the serialised payload must not carry the companion record');
  assert.equal({ ...demo }.rawCounts, undefined,
    'buildPayload spreads this object — the spread must drop the companion record');
  // …while remaining readable by a test or a future read model.
  assert.equal(demo.rawCounts.genderTotal, GENDER_TOTAL);
});

test('§7: legacy percentage maps still carry the derived view for existing consumers', () => {
  const demo = _parseDemographicsJson(GENDER, GENDER_BY_AGE);
  // 1065/1955 = 54.475…% → 54.5 (1-decimal, as S4A-VAL-3 pins).
  assert.equal(demo.gender.male, 54.5);
  assert.equal(demo.gender.female, 40.4);
  const sum = Object.values(demo.gender).reduce((s, v) => s + (v ?? 0), 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `gender still sums to ~100 (got ${sum})`);
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-27 — counts must not be mistaken for percentages
// ─────────────────────────────────────────────────────────────────────────────

test('CAP-27: small counts with a reported total are counts, not percentages', () => {
  // A new artist: 3 monthly-active, 16 previously-active, 81 programmed of 200.
  // The old "largest value <= 100 ⇒ percentages" rule published 3% / 16% / 81%.
  const r = _parseActiveAudienceHeadlines({
    monthlyActiveListeners: 3, previouslyActive: 16, programmed: 81, totalAudience: 200,
  });
  assert.equal(r.totalAudience, 200);
  assert.equal(r.segments['Monthly active'], 1.5, '3 of 200 is 1.5%, not 3%');
  assert.equal(r.segments['Previously active'], 8);
  assert.equal(r.segments['Programmed'], 40.5);
  assert.equal(r.detail.denominator, 'reported-total');
  assert.deepEqual(r.detail.counts,
    { 'Monthly active': 3, 'Previously active': 16, 'Programmed': 81 });
});

test('CAP-27: in-range values that do not sum to ~100 are counts, not percentages', () => {
  // 40/55/60 — every value <= 100, so the old rule published them as a
  // "distribution" summing to 155%.
  const r = _parseActiveAudienceHeadlines({
    monthlyActiveListeners: 40, previouslyActive: 55, programmed: 60,
  });
  const sum = Object.values(r.segments).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 100) < 0.5,
    `segments must form a real distribution (got ${sum})`);
  assert.equal(r.detail.denominator, 'sum-of-parts',
    'the denominator used must be declared, since the platform reported none');
  assert.deepEqual(r.detail.counts,
    { 'Monthly active': 40, 'Previously active': 55, 'Programmed': 60 });
});

test('CAP-27: values that really are a distribution are left alone', () => {
  const r = _parseActiveAudienceHeadlines({
    monthlyActiveListeners: 3, previouslyActive: 16, programmed: 81,
  });
  assert.equal(r.segments['Programmed'], 81);
  assert.equal(r.detail.denominator, 'reported-percentages');
});

test('CAP-27: one count with no denominator yields no percentage (live headlines body)', () => {
  // The recorded 2026-08-15 body: headlines is an OBJECT carrying
  // monthlyActiveListeners as a raw count, with no audience total anywhere.
  const r = _parseActiveAudienceHeadlines(HEADLINES);
  assert.equal(r.segments, null,
    'a lone count over its own value would be a fabricated 100% — refuse instead');
  assert.equal(r.totalAudience, null);
  assert.equal(r.detail.counts['Monthly active'], 1200,
    'the count itself is real and must be recorded');
  assert.equal(r.detail.denominator, 'none');
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-28 — 'newActive' is not 'Monthly active', and buckets never accumulate
// ─────────────────────────────────────────────────────────────────────────────

test('CAP-28: _segmentLabel refuses new/reactivated keys instead of folding them in', () => {
  assert.equal(_segmentLabel('monthlyactive'), 'Monthly active');
  assert.equal(_segmentLabel('active'), 'Monthly active');
  assert.equal(_segmentLabel('previouslyactive'), 'Previously active');
  assert.equal(_segmentLabel('programmed'), 'Programmed');
  assert.equal(_segmentLabel('passive'), 'Programmed');
  assert.equal(_segmentLabel('newactive'), null, 'newActive is a change measure, not a segment');
  assert.equal(_segmentLabel('newactivelisteners'), null);
  assert.equal(_segmentLabel('newlisteners'), null);
  assert.equal(_segmentLabel('reactivated'), null);
  assert.equal(_segmentLabel(''), null);
  assert.equal(_segmentLabel(undefined), null);
});

test('CAP-28: a newActive headline does not inflate Monthly active (Shape A)', () => {
  const r = _parseActiveAudienceHeadlines({
    headlines: [
      { key: 'monthlyActive', value: 1000, total: 5000 },
      { key: 'newActive',     value: 200,  total: 5000 },
    ],
  });
  // Old behaviour: 1000 + 200 = 1200 of 5000 → 24%.
  assert.equal(r.segments['Monthly active'], 20, '1000 of 5000 is 20%, not 24%');
  assert.equal(r.detail.counts['Monthly active'], 1000,
    'the recorded count must be the monthly-active count alone');
  assert.equal('newActive' in r.detail.counts, false);
  // newActive must be refused at CLASSIFICATION. If it were still folding into
  // 'Monthly active' it would show up here as a first-wins collision instead.
  assert.deepEqual(r.detail.unclassifiedKeys, [],
    'newActive must never reach the Monthly-active bucket, not even to be discarded from it');
});

test('CAP-28: a newActive row does not inflate Monthly active (Shape C)', () => {
  const r = _parseActiveAudienceHeadlines({
    data: [
      { type: 'monthly_active', count: 1000 },
      { type: 'new_active',     count: 200  },
      { type: 'programmed',     count: 4000 },
    ],
  });
  assert.equal(r.detail.counts['Monthly active'], 1000);
  const sum = Object.values(r.segments).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `segments sum to ~100 (got ${sum})`);
  assert.equal(r.segments['Monthly active'], 20, '1000 of the 5000 parts is 20%');
});

test('CAP-28: two headlines mapping to one label do not accumulate; the extra is surfaced', () => {
  const r = _parseActiveAudienceHeadlines({
    headlines: [
      { key: 'monthlyActive',          value: 1000, total: 5000 },
      { key: 'monthlyActiveListeners', value: 1000, total: 5000 },
      { key: 'programmed',             value: 4000, total: 5000 },
    ],
  });
  assert.equal(r.detail.counts['Monthly active'], 1000,
    'a duplicate key must not be added into the bucket');
  assert.ok(r.detail.unclassifiedKeys.length > 0,
    'the ignored duplicate must be reported, not silently dropped');
});

// ─────────────────────────────────────────────────────────────────────────────
// §7 dual-emit for segments — the map handed to sync-import stays clean
// ─────────────────────────────────────────────────────────────────────────────

test('§7: the segments map carries only canonical labels; detail is non-enumerable', () => {
  const r = _parseActiveAudienceHeadlines({
    headlines: [
      { key: 'monthlyActive',    percentage: 3,  total: 53415 },
      { key: 'previouslyActive', percentage: 16, total: 53415 },
      { key: 'programmed',       percentage: 81, total: 53415 },
    ],
  });
  assert.deepEqual(Object.keys(r.segments).sort(),
    ['Monthly active', 'Previously active', 'Programmed']);
  for (const k of Object.keys(r.segments)) {
    assert.equal(k.startsWith('_count_'), false, 'internal scratch keys must never escape');
    assert.equal(typeof r.segments[k], 'number');
  }
  assert.deepEqual(Object.keys(r), ['segments', 'totalAudience'],
    'demographicRows() walks this object — no companion key may be enumerable');
  assert.equal(JSON.stringify(r).includes('detail'), false);
  assert.equal(r.detail.denominator, 'reported-percentages');
});

test('§7: an unrecognised body still degrades to honest nulls', () => {
  const r = _parseActiveAudienceHeadlines({ someOtherKey: 'value', nested: { foo: 1 } });
  assert.equal(r.segments, null);
  assert.equal(r.totalAudience, null);
  assert.deepEqual(_parseActiveAudienceHeadlines(null), { segments: null, totalAudience: null });
  const empty = _parseDemographicsJson(null, null);
  assert.equal(empty.rawCounts.source, 'none');
  assert.equal(empty.rawCounts.genderTotal, null);
  assert.equal(empty.rawCounts.ageTotal, null);
});
