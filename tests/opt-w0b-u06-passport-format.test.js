// 2026-09-25 optimize-16 w0b — unit 0.6, the format kernel.
//
// Invariants of renderer/social/lib/passport-format.js (DESIGN-1.6 §4.2, §1.1):
// the seven date formats (a dash is a window, an arrow is a comparison), the
// Central copy-level day basis, the as-of/through verb from metric.kind, the
// number registers, the absent vocabulary with short forms, the typed null,
// the one relative-age ladder, and the §4.2 lint run over every formatter's
// output. Every clock-reading call pins `now`, so these never drift by date.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const KERNEL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', 'lib', 'passport-format.js')).href;
const load = () => import(KERNEL);

// Fri Sep 25 2026, 12:00 PM Central (17:00 UTC).
const NOW = '2026-09-25T17:00:00Z';
const O = { now: NOW };
const THIN = ' ';
const MINUS = '−';

const ABSENT_INPUTS = [null, undefined, NaN, Infinity, -Infinity, '', '   ', 'abc', false, true, [], {}];

// ── dates ──────────────────────────────────────────────────────────────────

test('fmtDay: year only when it is not the current year; a bare day is printed as stored', async () => {
  const K = await load();
  assert.equal(K.fmtDay('2026-09-21', O), 'Sep 21');
  assert.equal(K.fmtDay('2025-09-21', O), 'Sep 21, 2025');
  assert.equal(K.fmtDay('2026-01-01', O), 'Jan 1');
  assert.equal(K.fmtDay('2026-09-21', { ...O, year: 'always' }), 'Sep 21, 2026');
  assert.equal(K.fmtDay('2026-09-21', { currentYear: null }), 'Sep 21, 2026', 'unknown current year → the year always prints');
  assert.equal(K.fmtDay('2026-02-30', O), '—', 'an impossible calendar day is absent, not rolled over');
  for (const v of [null, undefined, '', 'not a date', false, 0, -5]) assert.equal(K.fmtDay(v, O), '—', String(v));
  assert.equal(K.fmtDay(null, { ...O, absent: 'Never' }), 'Never');
});

test('day basis (copy-level): instants land on the Central calendar; UTC-midnight stamps are bare days', async () => {
  const K = await load();
  assert.equal(K.DAY_TZ, 'America/Chicago');
  assert.equal(K.DAY_BASIS_NOTE, 'Days are Central time');
  // 02:30 UTC on Jun 1 is the evening of May 31 in Chicago.
  assert.equal(K.fmtDay('2026-06-01T02:30:00Z', O), 'May 31');
  assert.equal(K.dayKey('2026-06-01T02:30:00Z'), '2026-05-31');
  // …unless the caller keeps the UTC day (legacy UTC-bucketed surfaces).
  assert.equal(K.fmtDay('2026-06-01T02:30:00Z', { ...O, tz: 'UTC' }), 'Jun 1');
  // A stored UTC midnight is the stores' encoding of a bare day: never shifted.
  assert.equal(K.fmtDay('1995-08-01T00:00:00Z', O), 'Aug 1, 1995');
  assert.equal(K.fmtDay('2026-08-01T00:00:00.000Z', O), 'Aug 1');
  // basis 'literal' reads the date portion as written.
  assert.equal(K.fmtDay('2026-06-01T02:30:00Z', { ...O, basis: 'literal' }), 'Jun 1');
  // DST both ways: the Central offset is applied per instant.
  assert.equal(K.dayKey('2026-03-08T05:30:00Z'), '2026-03-07'); // CST, UTC-6
  assert.equal(K.dayKey('2026-07-01T04:30:00Z'), '2026-06-30'); // CDT, UTC-5
  assert.equal(K.dayKey('2026-07-01T05:30:00Z'), '2026-07-01');
  assert.equal(K.dayBasisNote({ readings: 'central', posts: 'utc' }), 'Readings: Central days · posts: UTC days');
  assert.equal(K.dayBasisNote(), 'Days are Central time');
});

test('fmtMoment: "Sep 21, 4:01 PM"; "CT" only on request; a bare day never gets an invented time', async () => {
  const K = await load();
  assert.equal(K.fmtMoment('2026-09-21T21:01:00Z', O), 'Sep 21, 4:01 PM');
  assert.equal(K.fmtMoment('2026-09-21T21:01:00Z', { ...O, zone: true }), 'Sep 21, 4:01 PM CT');
  assert.equal(K.fmtMoment('2025-01-02T05:05:00Z', O), 'Jan 1, 2025, 11:05 PM');
  assert.equal(K.fmtMoment('2026-09-21T05:00:00Z', O), 'Sep 21, 12:00 AM');
  assert.equal(K.fmtMoment('2026-09-21T17:00:00Z', O), 'Sep 21, 12:00 PM');
  assert.equal(K.fmtMoment('2026-09-21', O), 'Sep 21', 'no time is invented for a day');
  assert.equal(K.fmtMoment(null, O), '—');
});

test('fmtWindow: a dash means a covered period (en dash; thin spaces across months)', async () => {
  const K = await load();
  assert.equal(K.fmtWindow('2026-09-01', '2026-09-20', O), 'Sep 1–20');
  assert.equal(K.fmtWindow('2026-08-24', '2026-09-20', O), `Aug 24${THIN}–${THIN}Sep 20`);
  assert.equal(K.fmtWindow('2025-12-20', '2026-01-05', O), `Dec 20, 2025${THIN}–${THIN}Jan 5`);
  assert.equal(K.fmtWindow('2025-03-01', '2025-03-20', O), 'Mar 1–20, 2025', 'the year prints once, at the end');
  assert.equal(K.fmtWindow('2026-09-21', '2026-09-21', O), 'Sep 21', 'a one-day window is a day');
  assert.equal(K.fmtWindow('2026-09-21', '2026-09-01', O), '—', 'from after to is not a window');
  assert.equal(K.fmtWindow(null, '2026-09-01', O), '—');
  for (const w of [K.fmtWindow('2026-09-01', '2026-09-20', O), K.fmtWindow('2026-08-24', '2026-09-20', O)]) {
    assert.ok(!w.includes('→'), 'a window never uses the comparison arrow');
    assert.ok(!/ - |\d-[A-Z]/.test(w), 'never an ASCII hyphen between dates');
    assert.ok(!/\bto\b/.test(w), 'never "to <date>" in a window label');
  }
});

test('fmtCompare: an arrow means from one reading to another, never collapsed', async () => {
  const K = await load();
  assert.equal(K.fmtCompare('2026-09-14', '2026-09-21', O), 'Sep 14 → Sep 21 · 7 days');
  assert.equal(K.fmtCompare('2026-09-20', '2026-09-21', O), 'Sep 20 → Sep 21 · 1 day');
  assert.equal(K.fmtCompare('2026-09-21', '2026-09-21', O), 'Sep 21 → Sep 21 · same day');
  assert.equal(K.fmtCompare('2025-12-28', '2026-01-04', O), 'Dec 28, 2025 → Jan 4 · 7 days');
  assert.equal(K.fmtCompare('2026-09-01', '2026-09-21', { ...O, gapAfterDays: 10 }), 'Sep 1 → Sep 21 · 20 days (gap)');
  assert.equal(K.fmtCompare('2026-09-14', '2026-09-21', { ...O, gapAfterDays: 10 }), 'Sep 14 → Sep 21 · 7 days');
  assert.equal(K.fmtCompare('2026-09-21', '2026-09-14', O), '—');
  assert.ok(!K.fmtCompare('2026-09-01', '2026-09-20', O).includes('–'), 'a comparison never uses the window dash');
  assert.equal(K.daysApart('2026-09-14', '2026-09-21'), 7);
  assert.equal(K.daysApart('2026-03-01', '2026-03-15'), 14, 'DST does not bend a day count');
});

test('the one age ladder, always paired with its date', async () => {
  const K = await load();
  const words = (iso) => K.fmtAgeWords(iso, O);
  assert.equal(words('2026-09-25T16:59:30Z'), 'just now');
  assert.equal(words('2026-09-25T16:58:30Z'), 'just now', 'under 2 minutes');
  assert.equal(words('2026-09-25T16:55:00Z'), '5 minutes ago');
  assert.equal(words('2026-09-25T15:30:00Z'), '1 hour ago');
  assert.equal(words('2026-09-24T18:00:00Z'), '23 hours ago', 'under a day, hours beat the calendar');
  assert.equal(words('2026-09-24T12:00:00Z'), 'yesterday');
  assert.equal(words('2026-09-21T17:00:00Z'), '4 days ago');
  assert.equal(words('2026-07-27'), '60 days ago');
  assert.equal(words('2026-07-26'), null, 'past 60 days: the date alone');
  assert.equal(words('2026-09-25'), 'today', 'a bare day has no time: today, not "just now"');
  assert.equal(words('2026-09-24'), 'yesterday');
  assert.equal(words('2026-09-25T17:05:00Z'), 'just now', 'minor clock skew');
  assert.equal(words('2026-09-26T17:00:00Z'), null, 'a real future instant has no age');
  assert.equal(K.fmtAge('2026-09-21', O), 'Sep 21 · 4 days ago');
  assert.equal(K.fmtAge('2026-09-25T16:30:00Z', O), 'Sep 25 · 30 minutes ago');
  assert.equal(K.fmtAge('2026-05-01', O), 'May 1', 'the date alone past 60 days');
  assert.equal(K.fmtAge('2025-09-21', O), 'Sep 21, 2025');
  assert.equal(K.fmtAge(null, O), '—');
  for (const iso of ['2026-09-25T16:55:00Z', '2026-09-21', '2026-09-24T12:00:00Z']) {
    assert.match(K.fmtAge(iso, O), /^[A-Z][a-z]{2} \d{1,2}(, \d{4})? · /, 'every age carries its absolute date');
    assert.doesNotMatch(K.fmtAge(iso, O), /\b\d+[dhmw]\b/, 'no bare Nd / Nh ages');
  }
});

test('fmtDayOnly and fmtAxis', async () => {
  const K = await load();
  assert.equal(K.fmtDayOnly('2026-09-19', O), '~Sep 19 (day only)');
  assert.equal(K.fmtDayOnly('2026-09-16', { ...O, estimatedFrom: '5d' }), '~Sep 16 · estimated from "5d"');
  assert.equal(K.fmtDayOnly('2025-09-19', O), '~Sep 19, 2025 (day only)');
  assert.equal(K.fmtAxis('2026-07-01'), 'Jul 1');
  assert.equal(K.fmtAxis('2026-07-01', { unit: 'month' }), 'Jul');
  assert.equal(K.fmtAxis('2026-01-01', { unit: 'month' }), 'Jan 2026', 'the year boundary names its year');
  assert.equal(K.fmtAxis('2026-07-01', { unit: 'month', withYear: true }), 'Jul 2026');
  assert.equal(K.fmtAxis('2026-07-01', { unit: 'year' }), '2026');
});

test('as of / through comes from metric.kind, never from the platform; "captured" only on an unusual lag', async () => {
  const K = await load();
  for (const k of ['monthly_listeners_28d', 'listeners_7d', 'listeners_28d', 'listeners_365d']) {
    assert.equal(K.basisVerb(k), 'through', k);
  }
  for (const k of K.METRIC_KINDS.filter((x) => !K.WINDOW_METRIC_KINDS.includes(x))) {
    assert.equal(K.basisVerb(k), 'as of', k);
  }
  assert.equal(K.basisVerb(undefined), 'as of');
  assert.equal(K.fmtAsOf({ kind: 'followers', dataDate: '2026-09-21' }, O), 'as of Sep 21');
  assert.equal(K.fmtAsOf({ kind: 'followers', dataDate: '2026-09-21' }, { ...O, withAge: true }), 'as of Sep 21 · 4 days ago');
  assert.equal(K.fmtAsOf({ kind: 'listeners_28d', dataDate: '2026-09-20', capturedAt: '2026-09-21T15:00:00Z', lagNormalDays: 1 }, O),
    'through Sep 20', 'the normal lag prints no capture date');
  assert.equal(K.fmtAsOf({ kind: 'listeners_28d', dataDate: '2026-09-20', capturedAt: '2026-09-23T15:00:00Z', lagNormalDays: 1 }, O),
    'through Sep 20 · captured Sep 23');
  assert.equal(K.fmtAsOf({ kind: 'listeners_28d', dataDate: '2026-09-20', capturedAt: '2026-09-23T15:00:00Z' }, O),
    'through Sep 20', 'no normal lag on record → no claim that this one differs');
  assert.equal(K.fmtAsOf({ kind: 'followers', dataDate: null }, O), '—');
});

// ── numbers ────────────────────────────────────────────────────────────────

test('absent is never 0: every numeric formatter returns the absent form; a real 0 prints "0"', async () => {
  const K = await load();
  const fns = [K.fmtCount, K.fmtCompact, K.fmtSigned, K.fmtPct, K.fmtRatio, K.fmtRounded];
  for (const fn of fns) {
    for (const v of [...ABSENT_INPUTS, K.typedNull('not_collected')]) {
      const out = fn(v);
      assert.equal(out, '—', `${fn.name}(${String(v)})`);
    }
  }
  assert.equal(K.fmtCount(0), '0');
  assert.equal(K.fmtCompact(0), '0');
  assert.equal(K.fmtSigned(0), '0', 'zero is unsigned');
  assert.equal(K.fmtPct(0), '0%');
  assert.equal(K.fmtCount(null, { absent: null }), null, 'the absent form is the caller\'s to choose');
  assert.equal(K.fmtAvg(null, 20), null);
});

test('the typed null carries its reason and can never be counted', async () => {
  const K = await load();
  const t = K.typedNull('platform_silent', { platform: 'Facebook' });
  assert.ok(K.isTypedNull(t));
  assert.ok(Object.isFrozen(t));
  assert.equal(K.toNumber(t), null);
  assert.equal(K.isAbsent(t), true);
  assert.equal(K.orAbsent(12, 'not_collected'), 12);
  assert.equal(K.orAbsent('0', 'not_collected'), 0, 'a stored "0" is a real zero');
  const o = K.orAbsent(null, 'not_collected');
  assert.ok(K.isTypedNull(o));
  assert.equal(o.reason, 'not_collected');
  assert.equal(K.orAbsent(t, 'not_collected'), t, 'an existing typed null keeps its own reason');
  for (const v of ABSENT_INPUTS) assert.equal(K.toNumber(v), null, String(v));
  assert.equal(K.toNumber('1500'), 1500);
});

test('number registers: exact in headlines, compact only at micro size, U+2212 minus', async () => {
  const K = await load();
  assert.equal(K.fmtCount(36802), '36,802');
  assert.equal(K.fmtCount(-269), `${MINUS}269`);
  assert.equal(K.fmtCount(36802, { unit: 'followers' }), '36,802 followers');
  const ladder = [
    [999, '999'], [1000, '1K'], [36802, '36.8K'], [999_949, '999.9K'], [999_950, '1M'],
    [1_240_000, '1.24M'], [10_000_000, '10M'], [999_995_000, '1B'], [1_240_000_000, '1.24B'],
    [-1500, `${MINUS}1.5K`],
  ];
  for (const [v, want] of ladder) assert.equal(K.fmtCompact(v), want, String(v));
  assert.equal(K.fmtSigned(8851), '+8,851');
  assert.equal(K.fmtSigned(-269), `${MINUS}269`);
  assert.equal(K.fmtSigned(-1500, { compact: true }), `${MINUS}1.5K`);
  assert.equal(K.fmtRounded(13000, { display: '13K' }), `≈${THIN}13K`, 'the platform\'s own string, with ≈ and a thin space');
  assert.equal(K.fmtRounded(13400), `≈${THIN}13.4K`);
  for (const s of [K.fmtCount(-5), K.fmtCompact(-5), K.fmtSigned(-5)]) assert.ok(!s.includes('-'), `hyphen minus in ${s}`);
  // Fix round 2026-09-25: the transitional `asciiMinus` opt-out is gone; the
  // option is ignored, so no caller can print a hyphen minus through the kernel.
  assert.equal(K.fmtCount(-2400, { asciiMinus: true }), `${MINUS}2,400`);
  assert.equal(K.fmtCompact(-1500, { asciiMinus: true }), `${MINUS}1.5K`);
});

test('zero is unsigned: -0 and values that print as zero carry no sign (fix round 2026-09-25)', async () => {
  const K = await load();
  assert.equal(K.fmtCount(-0), '0');
  assert.equal(K.fmtCount(-0.0001), '0', 'rounds to zero at display precision');
  assert.equal(K.fmtCompact(-0), '0');
  assert.equal(K.fmtCompact(-0.0001), '0');
  assert.equal(K.fmtSigned(0), '0');
  assert.equal(K.fmtSigned(-0), '0');
  assert.equal(K.fmtSigned(0.0001), '0');
  assert.equal(K.fmtSigned(-0.0001), '0');
  assert.equal(K.fmtSigned(0.0001, { compact: true }), '0');
  assert.equal(K.fmtSigned(0.001), '+0.001', 'a printable change keeps its sign');
  assert.equal(K.fmtSigned(-0.001), `${MINUS}0.001`);
  // A change below display precision is not an "up".
  const tiny = K.describeChange({ from: 1000, to: 1000.0001 });
  assert.equal(tiny.kind, 'unmeasurable');
  assert.equal(tiny.text, 'No measurable change');
  assert.equal(K.describeChange({ from: 1000, to: 999.9999 }).kind, 'unmeasurable');
  assert.equal(K.describeChange({ from: 1000, to: 1000 }).kind, 'same');
  // Compact values under 1,000 are grouped with at most three decimals (no float noise).
  assert.equal(K.fmtCompact(0.1 + 0.2), '0.3');
  assert.equal(K.fmtCompact(12.5), '12.5');
});

test('percent to one decimal; <0.1% unsigned; whole ≈ percent between rounded values', async () => {
  const K = await load();
  assert.equal(K.fmtPct(2.43), '2.4%');
  assert.equal(K.fmtPct(2), '2.0%');
  assert.equal(K.fmtPct(-3.21, { signed: true }), `${MINUS}3.2%`);
  assert.equal(K.fmtPct(3.21, { signed: true }), '+3.2%');
  assert.equal(K.fmtPct(0.04, { signed: true }), '<0.1%');
  assert.equal(K.fmtPct(-0.04, { signed: true }), '<0.1%');
  assert.equal(K.fmtPct(1234.56), '1,234.6%');
  assert.equal(K.fmtPct(7.4, { signed: true, rounded: true }), `≈${THIN}+7%`);
  // Fix round 2026-09-25: the rounded register groups thousands like the exact one.
  assert.equal(K.fmtPct(1234.56, { signed: true }), '+1,234.6%');
  assert.equal(K.fmtPct(1234.56, { signed: true, rounded: true }), `≈${THIN}+1,235%`);
  assert.equal(K.fmtPct(-1234.56, { signed: true, rounded: true }), `≈${THIN}${MINUS}1,235%`);
});

test('ratios and averages', async () => {
  const K = await load();
  assert.equal(K.fmtRatio(220.4), '220×');
  assert.equal(K.fmtRatio(3), '3.0×');
  assert.equal(K.fmtRatio(12.3), '12×');
  assert.equal(K.fmtRatio(0.47), 'about half');
  assert.equal(K.fmtRatio(0.33), 'about a third');
  assert.equal(K.fmtRatio(0.25), 'about a quarter');
  assert.equal(K.fmtRatio(0.62), '0.62×');
  assert.equal(K.fmtRatio(1234), '1,200×');
  assert.equal(K.fmtAvg(80.66, 18), '80.7 over 18 posts');
  assert.equal(K.fmtAvg(80.66, 9), null, 'no average line when n < 10');
});

test('describeChange: small base, no change, no measurable change, rounded', async () => {
  const K = await load();
  assert.deepEqual(K.describeChange({ from: 77, to: 186 }).text, '+109 vs 77', 'under 100: absolute change and the base, no percent');
  assert.equal(K.describeChange({ from: 0, to: 5 }).text, '+5 vs 0', 'a zero base is a small base, never +Infinity%');
  assert.equal(K.describeChange({ from: 36713, to: 45564 }).text, '+8,851 (+24.1%)');
  assert.equal(K.describeChange({ from: 2465, to: 2196 }).text, `${MINUS}269 (${MINUS}10.9%)`);
  assert.equal(K.describeChange({ from: 500, to: 500 }).text, 'No change');
  assert.equal(K.describeChange({ from: 13000, to: 13000, rounded: true, toDisplay: '13K' }).text, 'No measurable change');
  assert.equal(K.describeChange({ from: 12950, to: 13000, rounded: true }).kind, 'unmeasurable', 'under one step of 100');
  const r = K.describeChange({ from: 12000, to: 13000, rounded: true, toDisplay: '13K' });
  assert.equal(r.text, `≈${THIN}+1,000 (+8%)`);
  assert.equal(r.pctText, `≈${THIN}+8%`);
  // YouTube Music rounds to 1,000 at 10,000 and above: +600 is not measurable.
  assert.equal(K.describeChange({ from: 24000, to: 24600, rounded: true, platform: 'youtube_music' }).text, 'No measurable change');
  assert.equal(K.describeChange({ from: null, to: 5 }).kind, 'absent');
  assert.equal(K.describeChange({ from: null, to: 5 }).text, null, 'nothing is guessed');
  assert.equal(K.inferStep(13000, { display: '13K' }), 1000);
  assert.equal(K.inferStep(13400, { display: '13.4K' }), 100);
  assert.equal(K.inferStep(1_200_000, { display: '1.2M' }), 100_000);
  assert.equal(K.inferStep(9000, { platform: 'youtube_music' }), 100);
});

// ── absent vocabulary ──────────────────────────────────────────────────────

test('absent vocabulary: the fixed list, a full form and a short form of 3 words or fewer', async () => {
  const K = await load();
  assert.deepEqual(K.ABSENT_REASON_KEYS, [
    'not_collected', 'not_a_metric', 'not_for_post_type', 'platform_silent', 'not_captured_yet',
    'capture_omits', 'window_unrecorded', 'stopped', 'no_posts_read', 'held_back', 'removed',
    'source_changed', 'too_little_history',
  ]);
  const vars = { platform: 'Twitch', type: 'photo', step: 'Open Spotify for Artists', date: '2026-09-01', cause: 'login expired', k: 2, now: NOW };
  for (const key of K.ABSENT_REASON_KEYS) {
    const full = K.absentReason(key, vars);
    const bare = K.absentReason(key);
    const short = K.absentReason(key, { platform: 'Twitch', date: '2026-09-01', now: NOW }, { short: true });
    for (const s of [full, bare, short]) {
      assert.equal(typeof s, 'string', key);
      assert.ok(s.length > 0, key);
      assert.ok(!/\{|\}|undefined|null/.test(s), `${key}: no placeholder leaks: ${s}`);
      assert.ok(!s.includes('—'), `${key}: the em dash is the mark, never prose`);
    }
    // Platform names and display dates count as one word each.
    const words = short.replace('Twitch', 'P').replace(/[A-Z][a-z]{2} \d{1,2}(, \d{4})?/, 'D').split(/\s+/);
    assert.ok(words.length <= 3, `${key} short form is ${words.length} words: ${short}`);
  }
  assert.equal(K.absentReason('stopped', vars), 'collection stopped Sep 1 (login expired)');
  assert.equal(K.absentReason('not_for_post_type', vars), "Twitch doesn't report this for photos");
  assert.equal(K.absentReason('not_captured_yet', vars), 'not captured yet · next: Open Spotify for Artists');
  assert.equal(K.absentReason('too_little_history', vars), 'not enough history yet (2 of 4)');
  assert.equal(K.absentReason('not_a_metric', vars, { short: true }), 'not on Twitch');
  assert.equal(K.absentReason('made_up_reason'), null, 'an invented reason is refused');
  assert.equal(K.fmtAbsent('not_collected'), '— not collected by this app');
  assert.equal(K.fmtAbsent('not_collected', null, { short: true }), '— not collected');
  assert.equal(K.fmtAbsent('made_up_reason'), '—');
  assert.equal(K.fmtAbsent(), '—');
  assert.equal(K.fmtAbsent(K.typedNull('platform_silent')), "— the platform didn't report it");
  assert.equal(K.fmtAbsent(K.typedNull('not_a_metric', { platform: 'Amazon Music' })), '— not a metric on Amazon Music',
    'a typed null\'s detail supplies the vars');
});

// ── the §4.2 lint, over every formatter's output ───────────────────────────

test('lint: the rules fire on the dialects they ban', async () => {
  const K = await load();
  const rules = (s, o) => K.formatLint(s, o).map((x) => x.rule);
  assert.deepEqual(rules('as of 2026-09-21'), ['iso-date']);
  assert.deepEqual(rules('09/21'), ['slash-date']);
  assert.deepEqual(rules('synced 3d ago'), ['bare-age']);
  assert.deepEqual(rules('SEP 21'), ['upper-month']);
  assert.deepEqual(rules('Sep 1 - Sep 20'), ['hyphen-window']);
  assert.deepEqual(rules('Sep 14 → Sep 21 (28-day)'), ['arrow-window-suffix']);
  assert.deepEqual(rules('last 28 days to Sep 20', { window: true }), ['to-in-window']);
  assert.deepEqual(rules('through Sep 20', { metricKind: 'followers' }), ['through-on-point']);
  assert.deepEqual(rules('through Sep 20', { metricKind: 'listeners_28d' }), []);
  assert.deepEqual(rules('~Sep 16 · estimated from "5d"'), [], 'a quoted platform label is not our dialect');
});

test('lint: nothing the kernel prints trips its own lint', async () => {
  const K = await load();
  const days = ['2026-09-21', '2025-12-28', '2026-01-01', '2026-09-25T16:55:00Z', '2026-06-01T02:30:00Z', '2026-07-27', '2025-02-03T10:00:00Z'];
  const outs = [];
  for (const d of days) {
    outs.push(K.fmtDay(d, O), K.fmtMoment(d, O), K.fmtAge(d, O), K.fmtDayOnly(d, O), K.fmtAxis(d),
      K.fmtAxis(d, { unit: 'month' }), K.fmtDayOnly(d, { ...O, estimatedFrom: '5d' }));
    for (const e of days) {
      outs.push(K.fmtCompare(d, e, O), K.fmtCompare(d, e, { ...O, gapAfterDays: 10 }));
      const w = K.fmtWindow(d, e, O);
      assert.deepEqual(K.formatLint(w, { window: true }), [], `window ${d}..${e}: ${w}`);
    }
  }
  for (const k of K.METRIC_KINDS) {
    const s = K.fmtAsOf({ kind: k, dataDate: '2026-09-20', capturedAt: '2026-09-24T12:00:00Z', lagNormalDays: 1 }, { ...O, withAge: true });
    assert.deepEqual(K.formatLint(s, { metricKind: k }), [], `${k}: ${s}`);
  }
  for (const key of K.ABSENT_REASON_KEYS) outs.push(K.fmtAbsent(key, { platform: 'Twitch', date: '2026-09-01', now: NOW }));
  for (const v of [0, 5, -269, 36802, 999_950, 1_240_000_000]) {
    outs.push(K.fmtCount(v), K.fmtCompact(v), K.fmtSigned(v), K.fmtRounded(v));
  }
  for (const s of outs) assert.deepEqual(K.formatLint(s), [], s);
});
