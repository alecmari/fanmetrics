// 2026-09-25 optimize-16 w1b — unit 1.8. DESIGN-1.6 §4.2 "Absent reasons" and
// the honesty law "an absent value is never 0".
//
// Pins, through the passport components (not just the format kernel):
//   · lib/typed-null.js RE-EXPORTS the one ABSENT_REASONS list (same frozen
//     objects as lib/passport-format.js — never a fork);
//   · absent(reason) prints "—" plus a reason from the fixed list, with the
//     short form in cells, and a hero dash always carries its reason line;
//   · no absent input (null, undefined, '', NaN, a typed null, an object) ever
//     renders as "0" — through buildPassport → passportNumber / tile / row /
//     micro / About card; a real 0 still prints "0";
//   · a comparison with a missing end is "Not enough history yet", never +0.
// The §4.2 cases (Amazon per-song listeners, YouTube following, Twitch posts,
// Facebook comment likes, Twitch 0.00% engagement, Apple's reach share,
// Facebook photo views, SoundCloud leading zeros) are exercised as the
// passport sees them: a missing or not-reported value with its reason key.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'renderer', 'social');
const imp = (rel) => import(pathToFileURL(path.join(R, rel)).href);
const NOW = '2026-09-25T17:00:00Z';
const ZERO_TEXT = />\s*[−-]?0(?:[.,]0+)?\s*</; // a "0" (or "-0", "0.0") as a whole text node

test('lib/typed-null.js re-exports the ONE absent vocabulary from the format kernel (identity, not a fork)', async () => {
  const T = await imp('lib/typed-null.js');
  const K = await imp('lib/passport-format.js');
  for (const name of ['ABSENT', 'ABSENT_REASONS', 'ABSENT_REASON_KEYS', 'absentReason', 'fmtAbsent', 'typedNull', 'isTypedNull', 'toNumber', 'isAbsent', 'orAbsent']) {
    assert.equal(T[name], K[name], name + ' is the kernel export');
  }
  assert.deepEqual(T.ABSENT_REASON_KEYS, [
    'not_collected', 'not_a_metric', 'not_for_post_type', 'platform_silent', 'not_captured_yet', 'capture_omits',
    'window_unrecorded', 'stopped', 'no_posts_read', 'held_back', 'removed', 'source_changed', 'too_little_history',
  ]);
  // the legacy typed-null engine is still intact
  assert.equal(typeof T.relPct, 'function');
  assert.equal(typeof T.coverageGlyph, 'function');
});

test('absent(): "—" plus the fixed reason; short form in cells; hero always has its line', async () => {
  const A = await imp('components/absence.js');
  const inline = A.absent('not_collected');
  assert.match(inline, /<span class="pp-ab__dash" aria-hidden="true">—<\/span><span class="pp-ab__why">not collected by this app<\/span>/);
  const cell = A.absent('not_a_metric', { platform: 'Twitch' }, { size: 'cell' });
  assert.match(cell, /aria-label="No value: not a metric on Twitch"/);
  assert.match(cell, /pp-ab__why" aria-hidden="true">not on Twitch</);
  assert.equal(A.absentCell('platform_silent'), A.absent('platform_silent', null, { size: 'cell' }));
  assert.match(A.absent('window_unrecorded', null, { size: 'hero' }), /pp-ab__why">window not recorded</);
  assert.match(A.absent(null, null, { size: 'hero' }), /pp-ab__why">No reason recorded</, 'a hero dash is never bare');
  assert.doesNotMatch(A.absent('an invented reason'), /invented/, 'reasons outside the list are never printed');
  for (const html of [inline, cell]) assert.doesNotMatch(html, /[◇◌]/, '◇ now means stand-in, not absent');
});

const ABSENT_INPUTS = [null, undefined, '', '   ', NaN, Infinity, false, [], {}];

test('no absent input ever renders as 0 through the passport components', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const C = await imp('components/passport.js');
  const AC = await imp('components/about-card.js');
  const K = await imp('lib/passport-format.js');
  const inputs = [...ABSENT_INPUTS, K.typedNull('platform_silent')];
  for (const v of inputs) {
    const p = P.buildPassport({ kind: 'views', platform: 'facebook', value: v, dataDate: '2026-09-21', absentReason: 'not_for_post_type', absentDetail: { platform: 'Facebook', type: 'photo' } });
    assert.equal(P.hasNumber(p), false, JSON.stringify(v));
    assert.equal(p.value.n, null);
    const html = [C.passportNumber(p), C.passportNumber(p, { size: 'row' }), C.passportTile(p), C.passportMicro(p), C.passportRow(p), AC.renderAboutCard(p, { now: NOW })].join('');
    assert.doesNotMatch(html, ZERO_TEXT, 'rendered a 0 for ' + JSON.stringify(v));
    assert.doesNotMatch(html, /data-action="passport:open"/, 'an absent value is not a number button');
    assert.match(html, /—/);
  }
  const t = P.buildPassport({ kind: 'views', value: K.typedNull('not_for_post_type', { platform: 'Facebook', type: 'photo' }), dataDate: '2026-09-21' });
  assert.match(C.passportTile(t), /Facebook doesn&#39;t report this for photos/);
});

test('a real 0 prints "0" (only when the platform reported 0)', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const C = await imp('components/passport.js');
  const p = P.buildPassport({ kind: 'followers', platform: 'soundcloud', value: 0, source: 'exact', dataDate: '2026-09-21' });
  assert.equal(P.hasNumber(p), true);
  assert.match(C.passportNumber(p), /<span class="pp-num__v">0<\/span>/);
});

test('§4.2 cases: each missing value keeps its reason, never 0', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const C = await imp('components/passport.js');
  const cases = [
    ['Amazon per-song listeners', { kind: 'listeners_7d', platform: 'amazon', windowLabel: 'last_7_days', value: null, absentReason: 'not_collected' }, 'not collected by this app'],
    ['YouTube following', { kind: 'followers', platform: 'youtube', value: null, absentReason: 'not_a_metric', absentDetail: { platform: 'YouTube' } }, 'not a metric on YouTube'],
    ['Twitch posts', { kind: 'views', platform: 'twitch', value: null, absentReason: 'platform_silent' }, "the platform didn't report it"],
    ['Facebook comment likes', { kind: 'likes', platform: 'facebook', value: undefined, absentReason: 'capture_omits' }, "this capture doesn't include it"],
    // 2026-09-25 optimize-16 w1b fix round: the STORED 0 is fed, not '' / null —
    // a supplied reason makes a stored 0 absent (§4.2).
    ['Twitch 0.00% engagement', { kind: 'ratio', noun: 'engagement', platform: 'twitch', value: 0, absentReason: 'platform_silent' }, "the platform didn't report it"],
    ["Apple's reach share", { kind: 'ratio', noun: 'share of reach', platform: 'apple', value: NaN, absentReason: 'not_collected' }, 'not collected by this app'],
    ['Facebook photo views (stored 0)', { kind: 'views', platform: 'facebook', value: 0, absentReason: 'not_for_post_type', absentDetail: { platform: 'Facebook', type: 'photo' } }, "Facebook doesn't report this for photos"],
    ['Facebook photo views (stored 0, reason from the post type)', { kind: 'views', platform: 'facebook', value: 0, postType: 'photo' }, "Facebook doesn't report this for photos"],
    ['SoundCloud before the first capture', { kind: 'followers', platform: 'soundcloud', value: null, absentReason: 'not_captured_yet' }, 'not captured yet'],
  ];
  for (const [name, input, words] of cases) {
    const p = P.buildPassport({ dataDate: '2026-09-21', ...input });
    const html = C.passportTile(p);
    assert.ok(html.includes(words.replace(/'/g, '&#39;')), name + ': ' + words);
    assert.doesNotMatch(html, ZERO_TEXT, name);
    assert.equal(P.hasNumber(p), false, name + ': absent, not a number');
    for (const out of [C.passportNumber(p), C.passportMicro(p), C.passportRow(p)]) {
      assert.doesNotMatch(out, ZERO_TEXT, name + ' (number / micro / row)');
    }
  }
});

test('a comparison with a missing end is "Not enough history yet", never +0 or 0%', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const C = await imp('components/passport.js');
  const p = P.buildPassport({
    kind: 'followers', platform: 'instagram', value: 100, dataDate: '2026-09-21',
    points: [{ date: '2026-09-21', value: 100 }, { date: '2026-09-18', value: null }],
  });
  assert.equal(P.compareKind(p), 'too_new');
  const chip = C.deltaChip(p);
  assert.match(chip, /Not enough history yet/);
  assert.doesNotMatch(chip, /\+0|0%/);
});
