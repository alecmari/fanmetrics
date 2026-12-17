// 2026-09-25 optimize-16 w1bi — unit 1.8, the verifier's second-round issues.
//   1. HONESTY (§1.1 "No mark does not mean exact when precision is unknown"):
//      precision is "recorded" only when the stored source states it (exact,
//      graph, manual, rounded), a platform display string, or a known rounding
//      policy. 'unknown', null, '' and 'og_likes' state nothing. The block head
//      prints "Precision not recorded before {date}" with the account's first
//      recorded day, or "Precision not recorded" when no bound is true.
//   2. 2560 widths do not depend on `main` being a container: the passport
//      block is its own container; tile rows, table blocks and the jump card are
//      capped by their own rules.
//   3. The kernel owns `monthly_listeners` (no adapter fork).
//   4. The About card lede is ONE sentence; the change moved to Compared with.
//   5. absentNote() is sentence case.
//
// Real rows, copied verbatim from the CLONE database (sqlite3 -readonly),
// daily_snapshots, account a622d8bb… (Elias Thorne):
//   [snapshot_date, scraped_at, followers, followers_source]
// In the clone, 1,832 of 2,780 daily_snapshots rows carry followers_source
// 'unknown', 399 carry none and 152 carry 'og_likes'. The first day each
// account recorded a precision (MIN(snapshot_date) WHERE followers_source IN
// ('exact','rounded','manual','graph')): Elias instagram 2026-08-11 (exact),
// Elias facebook 2026-05-25 (rounded). The row lists below include those first
// rows and only unknown/untagged rows before them, so precisionSinceFrom over
// them returns the same day as the full history.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'renderer', 'social');
const imp = (rel) => import(pathToFileURL(path.join(R, rel)).href);
const css = (f) => fs.readFileSync(path.join(R, 'styles', f), 'utf8');
const NOW = '2026-09-25T17:00:00Z';
const text = (h) => String(h).replace(/<[^>]*>/g, ' ').replace(/&#39;/g, '\'').replace(/\s+/g, ' ').trim();

const rows = (list) => list.map(([date, at, value, source]) => ({ date, at, value, source }));

const IG = rows([
  ['2026-05-18', '2026-05-25T20:14:07.787772+00:00', 27700, 'unknown'],
  ['2026-07-27', '2026-07-27T15:57:35.867Z', 27831, null],
  ['2026-07-28', '2026-07-28T19:27:12.235Z', 27841, null],
  ['2026-07-30', '2026-07-30T15:56:41.244Z', 27848, null],
  ['2026-08-03', '2026-08-03T17:08:33.672Z', 27852, null],
  ['2026-08-05', '2026-08-05T14:43:06.817Z', 27875, null],
  ['2026-08-06', '2026-08-06T16:43:58.065Z', 27871, null],
  ['2026-08-10', '2026-08-10T15:57:42.156Z', 27885, null],
  ['2026-08-11', '2026-08-11T18:37:57.535Z', 27876, 'exact'],
  ['2026-08-13', '2026-08-13T16:28:32.195Z', 27900, 'exact'],
  ['2026-08-14', '2026-08-14T21:54:43.885Z', 27939, 'exact'],
  ['2026-08-18', '2026-08-18T17:03:39.090Z', 27944, null],
  ['2026-08-24', '2026-08-24T21:07:46.745Z', 27957, 'exact'],
  ['2026-08-25', '2026-08-25T18:16:54.418Z', 27958, 'exact'],
  ['2026-08-31', '2026-08-31T19:07:00.926Z', 27950, 'exact'],
  ['2026-09-08', '2026-09-08T15:36:05.024Z', 27952, 'exact'],
  ['2026-09-14', '2026-09-14T19:04:06.326Z', 27951, 'exact'],
  ['2026-09-21', '2026-09-21T21:01:03.881Z', 36802, 'exact'],
]);
const FB = rows([
  ['2026-05-12', '2026-05-12T18:31:37.404Z', 13000, null],
  ['2026-05-18', '2026-05-25T20:14:07.787772+00:00', 13000, 'unknown'],
  ['2026-05-25', '2026-05-25T17:45:46.230Z', 13000, 'rounded'],
  ['2026-05-28', '2026-05-29T02:34:42.435Z', 13000, 'rounded'],
  ['2026-05-29', '2026-05-29T15:28:35.104Z', 13000, 'rounded'],
  ['2026-05-31', '2026-06-01T04:21:30.600Z', 13659, 'og_likes'],
  ['2026-06-01', '2026-06-02T01:57:54.901Z', 13660, 'og_likes'],
  ['2026-09-14', '2026-09-14T19:03:04.477Z', 13520, 'og_likes'],
  ['2026-09-21', '2026-09-21T18:06:07.911Z', 15845, 'exact'],
]);
const row = (list, d) => list.find((r) => r.date === d);

async function mods() {
  return {
    P: await imp('adapters/_shared/passport.js'),
    C: await imp('components/passport.js'),
    A: await imp('components/about-card.js'),
  };
}

function reading(P, list, date, extra = {}) {
  const r = row(list, date);
  return P.buildPassport({
    field: 'followers', platform: list === IG ? 'instagram' : 'facebook', handle: '@eliasthornemusic', artist: 'Elias Thorne',
    value: r.value, source: r.source, dataDate: r.date, capturedAt: r.at, now: NOW,
    precisionSince: P.precisionSinceFrom(list), ...extra,
  });
}

// ── 1 · honesty ─────────────────────────────────────────────────────────────

test('1a · which stored sources state a precision', async () => {
  const { P } = await mods();
  for (const s of ['exact', 'graph', 'manual', 'rounded']) assert.equal(P.sourceRecordsPrecision(s), true, s);
  for (const s of ['unknown', 'og_likes', null, undefined, '', '  ']) assert.equal(P.sourceRecordsPrecision(s), false, String(s));
  assert.equal(P.precisionSinceFrom(IG), '2026-08-11');
  assert.equal(P.precisionSinceFrom(FB), '2026-05-25');
  assert.equal(P.precisionSinceFrom(IG.filter((r) => r.source !== 'exact')), null, 'never recorded → null');
});

test('1b · the verifier repro: a stored "unknown" is never "exact"', async () => {
  const { P, C, A } = await mods();
  const p = P.buildPassport({ field: 'followers', platform: 'instagram', value: 3284, source: 'unknown', dataDate: '2025-08-12' });
  assert.equal(p.exact.precisionRecorded, false);
  assert.equal(p.exact.mark, null);
  const s = P.sentencePassport(p);
  assert.doesNotMatch(s, /\bexact\b/i);
  assert.match(s, /precision not recorded/);
  assert.match(s, /as of August 12, 2025\.$/, 'no `now` reached it, so the year is spelled, never implied');
  const card = text(A.renderAboutCard(p));
  assert.doesNotMatch(card, /\bExact\b/);
  assert.match(card, /How exact Precision not recorded\./);
  assert.deepEqual(P.blockShared([p]).notes, ['Precision not recorded'], 'no bound was given, so none is claimed');
  assert.match(C.blockHead([p]).html, /<p class="pp-head__note">Precision not recorded<\/p>/);
});

test('1c · real "unknown" row (Instagram May 18): "Precision not recorded before Aug 11"', async () => {
  const { P, A } = await mods();
  const p = reading(P, IG, '2026-05-18');
  assert.equal(p.exact.precisionRecorded, false);
  assert.equal(p.exact.since, '2026-08-11');
  assert.deepEqual(P.precisionGap(p), { dates: ['2026-05-18'], since: '2026-08-11', bound: '2026-08-11' });
  assert.deepEqual(P.blockShared([p], { now: NOW }).notes, ['Precision not recorded before Aug 11']);
  assert.doesNotMatch(P.sentencePassport(p), /\bexact\b/);
  const card = text(A.renderAboutCard(p, { now: NOW }));
  assert.match(card, /How exact Precision not recorded before Aug 11\./);
  // The row was written May 25 (a backfill): the card states the reading's own date.
  assert.match(card, /Instagram showed 27,700 followers on May 18\./);
  assert.doesNotMatch(card, /when the app read it on May 25/);
  assert.match(card, /As of May 18 · read May 25, 3:14 PM CT/);
});

test('1d · real "og_likes" row (Facebook Sep 14): page likes, no "exact", and no false date bound', async () => {
  const { P, A } = await mods();
  const p = reading(P, FB, '2026-09-14');
  assert.equal(p.metric.kind, 'page_likes');
  assert.equal(p.exact.precisionRecorded, false, 'og_likes names a stand-in measure, not a precision');
  assert.equal(p.exact.since, '2026-05-25');
  // Sep 14 is AFTER Facebook first recorded a precision (May 25), so
  // "before May 25" would be false: no date is claimed.
  assert.equal(P.precisionGap(p).bound, null);
  assert.deepEqual(P.blockShared([p], { now: NOW }).notes, ['Precision not recorded']);
  assert.equal(P.sentencePassport(p), '13,520 Facebook page likes, @eliasthornemusic, precision not recorded, as of September 14.');
  assert.match(text(A.renderAboutCard(p, { now: NOW })), /How exact Precision not recorded\./);
  // a real 'unknown' Facebook row BEFORE May 25 does get the bound
  assert.deepEqual(P.blockShared([reading(P, FB, '2026-05-18')], { now: NOW }).notes, ['Precision not recorded before May 25']);
  // and the recorded rows around it stay exact / rounded
  assert.equal(reading(P, FB, '2026-09-21').exact.precisionRecorded, true);
  assert.equal(reading(P, FB, '2026-05-25').exact.mark, 'rounded');
});

test('1e · an exact value compared with an untagged base carries the exception for the base', async () => {
  const { P, A } = await mods();
  const p = reading(P, IG, '2026-09-21', { points: IG, compareOpts: { baseDate: '2026-08-10' } });
  assert.deepEqual([p.compare.from, p.compare.to], [{ n: 27885, date: '2026-08-10' }, { n: 36802, date: '2026-09-21' }]);
  assert.equal(p.exact.precisionRecorded, true);
  assert.equal(p.compare.fromPrecision, false);
  assert.deepEqual(P.blockShared([p], { now: NOW }).notes, ['Precision not recorded before Aug 11']);
  const card = text(A.renderAboutCard(p, { now: NOW }));
  assert.match(card, /How exact Exact, as Instagram showed it\. The Aug 10 reading it is compared with has no recorded precision\./);
  // Aug 18 is untagged but AFTER Aug 11: no date bound is claimed for it
  const q = reading(P, IG, '2026-09-21', { points: IG, compareOpts: { baseDate: '2026-08-18' } });
  assert.equal(q.compare.from.date, '2026-08-18');
  assert.deepEqual(P.blockShared([q], { now: NOW }).notes, ['Precision not recorded']);
  // both readings recorded (Sep 14 → Sep 21): no exception at all
  const ok = reading(P, IG, '2026-09-21', { points: IG });
  assert.equal(ok.compare.from.date, '2026-09-14');
  assert.deepEqual(P.blockShared([ok], { now: NOW }).notes, []);
});

test('1f · a block names the passports it concerns when only some are affected', async () => {
  const { P } = await mods();
  const igOld = reading(P, IG, '2026-05-18');
  const fbOg = reading(P, FB, '2026-09-14');
  const igNow = reading(P, IG, '2026-09-21', { points: IG });
  assert.deepEqual(P.blockShared([igOld, fbOg], { now: NOW }).notes,
    ['Precision not recorded for Instagram before Aug 11 and for Facebook']);
  assert.deepEqual(P.blockShared([igNow, fbOg], { now: NOW }).notes, ['Precision not recorded for Facebook']);
  assert.deepEqual(P.blockShared([igOld, igNow], { now: NOW }).notes, ['Precision not recorded for Instagram before Aug 11']);
});

// ── 2 · widths without `main` ───────────────────────────────────────────────


// ── 3 · the kernel owns monthly_listeners ───────────────────────────────────

test('3 · monthly_listeners is a kernel kind (window never stored); the adapter does not fork', async () => {
  const K = await imp('lib/passport-format.js');
  const { P } = await mods();
  assert.ok(K.METRIC_KINDS.includes('monthly_listeners'));
  assert.ok(K.WINDOW_METRIC_KINDS.includes('monthly_listeners'));
  assert.equal(K.basisVerb('monthly_listeners'), 'through');
  const s = K.fmtAsOf({ kind: 'monthly_listeners', dataDate: '2026-05-25' }, { now: NOW });
  assert.equal(s, 'through May 25');
  assert.deepEqual(K.formatLint(s, { metricKind: 'monthly_listeners' }), []);
  assert.equal(P.PASSPORT_KINDS, K.METRIC_KINDS, 'the same list, not a copy');
  assert.equal(P.PASSPORT_WINDOW_KINDS, K.WINDOW_METRIC_KINDS);
  // clone DB: applemusic monthly_listeners 41 on 2026-05-25, no window_label
  const p = P.buildPassport({ field: 'monthly_listeners', platform: 'applemusic', value: 41, dataDate: '2026-05-25' });
  assert.equal(p.metric.kind, 'monthly_listeners');
  assert.equal(p.period.recorded, false);
  assert.equal(p.asOf.basis, 'through');
});

// ── 4 · the lede is one sentence ────────────────────────────────────────────

test('4 · the About card lede is ONE deterministic sentence; the change is in Compared with', async () => {
  const { P, A } = await mods();
  const sentences = (s) => (String(s).match(/[.!?](\s|$)/g) || []).length;
  const up = reading(P, IG, '2026-09-21', { points: IG });
  const fbSwitch = reading(P, FB, '2026-09-21', { points: FB });
  const kit = P.buildPassport({ field: 'monthly_listeners', platform: 'spotify', value: 12814, windowLabel: 'last_28_days', dataDate: '2026-09-20' });
  const gone = P.buildPassport({ kind: 'views', platform: 'facebook', value: 0, absentReason: 'platform_silent', dataDate: '2026-08-28' });
  for (const p of [up, fbSwitch, kit, gone, reading(P, IG, '2026-05-18')]) {
    const lede = P.aboutLede(p, { now: NOW });
    assert.equal(sentences(lede), 1, lede);
    const html = A.renderAboutCard(p, { now: NOW });
    assert.match(html, new RegExp('<p class="pp-about__lede">' + lede.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, '&#39;') + '</p>'));
  }
  assert.equal(P.aboutLede(up, { now: NOW }), 'Instagram showed 36,802 followers when the app read it on Sep 21 at 4:01 PM.');
  assert.equal(P.compareSentence(up, { now: NOW }), '8,851 more than the reading on Sep 14.');
  const card = A.renderAboutCard(up, { now: NOW });
  const cmp = /<dt data-row="compare">[\s\S]*?<\/dd>/.exec(card);
  assert.ok(cmp);
  assert.match(text(cmp[0]), /8,851 more than the reading on Sep 14\./);
  assert.equal(P.compareSentence(fbSwitch, { now: NOW }), null, 'a measure change is not a change');
  assert.match(text(A.renderAboutCard(fbSwitch, { now: NOW })), /Compared with Not comparable: measure changed Sep 21\./);
});

// ── 5 · absentNote is sentence case ─────────────────────────────────────────

test('5 · absentNote() prints sentence case and never case-maps the caller\'s words', async () => {
  const absence = await imp('components/absence.js');
  const note = absence.absentNote('notify-tier findings', 'The tier is empty.', { stampIso: '2026-08-26' });
  assert.match(note, /^This workspace has no notify-tier findings in this dataset\. The tier is empty\./);
  assert.doesNotMatch(note, /\b[A-Z]{2,}\s+[A-Z]{2,}\b/, 'no all-caps run');
  assert.match(note, /\(as of [^)]+\)\.$/, 'the stamp stays, in parentheses, so no sentence opens in lower case');
  const src = fs.readFileSync(path.join(R, 'components', 'absence.js'), 'utf8');
  const fn = /export function absentNote[\s\S]*?\n\}/.exec(src)[0];
  assert.doesNotMatch(fn, /toUpperCase|THIS WORKSPACE/);
});
