'use strict';

// tests/opt-w0-2-freshness-model.test.js — optimize-16 wave 0, unit
// w0-2-freshness (2026-09-25).
//
// Pins electron/v2/read-models/presentation/freshness.js, the ONE freshness
// definition (AUDIT-PLAN.md §2.A) — pure functions, no DB access. Fixtures
// are REAL clone-derived rows, read read-only from
// scratchpad/profile/fanmetrics.sqlite:
//
//   connection_freshness (Elias Thorne, a622d8bb-...):
//     soundcloud/twitch/youtubemusic last_captured_synced_at = 2026-08-18,
//     source_origin='scrape'.
//   daily_snapshots (same account/platforms): max(snapshot_date) = 2026-09-21.
//   audience_demographics (Elias Thorne, platform_key='apple'):
//     MAX(captured_at) GROUP BY dimension → age=2026-08-04, gender=2026-08-04.
//     (country/city arrive far more often — not fixtured here since the
//     point is the STALE dimension, not the fresh ones.)
//   audience_demographics (Delia Marsh, 5e92973e-...): age/gender both
//     2026-07-18.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  toIsoDate, newestWrite, laneFreshness, kindFreshness, audienceKindRows, staleKinds, regradeAgainstCadence,
} = require('../electron/v2/read-models/presentation/freshness.js');

test('toIsoDate: truncates a full ISO instant to its UTC calendar day', () => {
  assert.equal(toIsoDate('2026-08-18T17:02:10.636Z'), '2026-08-18');
  assert.equal(toIsoDate('2026-09-21'), '2026-09-21');
});

test('toIsoDate: absent/malformed is null, never coerced', () => {
  assert.equal(toIsoDate(null), null);
  assert.equal(toIsoDate(undefined), null);
  assert.equal(toIsoDate(''), null);
  assert.equal(toIsoDate('not a date'), null);
  assert.equal(toIsoDate('2026-02-31'), null, 'a calendar date that does not exist');
  assert.equal(toIsoDate(0), null, 'a number is never coerced into an epoch date');
});

test('newestWrite: the real SoundCloud row — the stale heartbeat never beats the fresher snapshot', () => {
  const winner = newestWrite([
    { source: 'connection_freshness', date: '2026-08-18T17:02:10.636Z' },
    { source: 'daily_snapshots', date: '2026-09-21' },
  ]);
  assert.deepEqual(winner, { date: '2026-09-21', source: 'daily_snapshots' });
});

test('newestWrite: absent is not 0 — a source with no date never wins and never counts as epoch-old', () => {
  const winner = newestWrite([
    { source: 'api', date: null },
    { source: 'scrape', date: undefined },
    { source: 'passive' }, // no `date` key at all
  ]);
  assert.equal(winner, null, 'nothing here carries a real date, so the answer is null, not a fabricated one');
});

test('newestWrite: a tie keeps the first-listed (more specific) source', () => {
  const winner = newestWrite([
    { source: 'connection_freshness', date: '2026-09-21' },
    { source: 'daily_snapshots', date: '2026-09-21' },
  ]);
  assert.equal(winner.source, 'connection_freshness');
});

test('newestWrite: never fabricates from an empty or malformed list', () => {
  assert.equal(newestWrite([]), null);
  assert.equal(newestWrite(null), null);
  assert.equal(newestWrite([null, {}, { source: 'x', date: 'garbage' }]), null);
});

test('laneFreshness: Elias Thorne · soundcloud — the real fix, end to end', () => {
  const rec = laneFreshness({
    accountId: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7',
    lane: 'streaming:soundcloud',
    sources: [
      { source: 'connection_freshness', date: '2026-08-18T17:02:10.636Z' },
      { source: 'daily_snapshots', date: '2026-09-21' },
    ],
    now: '2026-09-25', // the session's own date
  });
  assert.equal(rec.date, '2026-09-21');
  assert.equal(rec.source, 'daily_snapshots');
  assert.equal(rec.ageDays, 4, 'true gap to the real capture — never the false ~38 days');
  assert.ok(rec.ageDays < 10, 'must not read anywhere near "36-38 days overdue"');
});

test('laneFreshness: no source at all → date/source/ageDays are all null, never zero', () => {
  const rec = laneFreshness({ accountId: 'acct', lane: 'pitching:groover', sources: [], now: '2026-09-25' });
  assert.deepEqual(rec, {
    accountId: 'acct', lane: 'pitching:groover', date: null, source: null, ageDays: null,
  });
});

test('laneFreshness: ageDays is null without a `now` reference — never a fabricated 0d', () => {
  const rec = laneFreshness({
    accountId: 'acct', lane: 'x', sources: [{ source: 'api', date: '2026-09-21' }], now: null,
  });
  assert.equal(rec.date, '2026-09-21');
  assert.equal(rec.ageDays, null, 'dates come from capture data, never the wall clock — an unsupplied "now" measures nothing');
});

test('kindFreshness: Elias Thorne · Apple — age/gender stalled while the platform reads current', () => {
  const rows = [
    { kind: 'age', date: '2026-07-01' },
    { kind: 'age', date: '2026-08-04' }, // the real newest age row
    { kind: 'gender', date: '2026-08-04' },
    { kind: 'country', date: '2026-09-19' },
    { kind: 'city', date: '2026-09-21' },
  ];
  const out = kindFreshness(rows, { now: '2026-09-25' });
  assert.equal(out.age.date, '2026-08-04');
  assert.equal(out.age.ageDays, 52);
  assert.equal(out.gender.date, '2026-08-04');
  assert.equal(out.country.date, '2026-09-19');
  assert.equal(out.city.date, '2026-09-21');
  // The whole point: age/gender is weeks staler than country/city, and this
  // module makes that visible per-kind instead of folding it into one
  // platform-level "Current".
  assert.ok(out.age.ageDays > out.city.ageDays + 30);
});

test('kindFreshness: Delia Marsh · Apple — a different artist, a different stale date, never confused with Elias\'s', () => {
  const rows = [
    { kind: 'age', date: '2026-07-18' },
    { kind: 'gender', date: '2026-07-18' },
  ];
  const out = kindFreshness(rows, { now: '2026-09-25' });
  assert.equal(out.age.date, '2026-07-18');
  assert.notEqual(out.age.date, '2026-08-04', 'must never read as Elias Thorne\'s Apple age/gender date');
});

test('kindFreshness: an unnamed or unparseable kind/date is skipped, never merged into another kind', () => {
  const out = kindFreshness([
    { kind: '', date: '2026-09-01' },
    { kind: null, date: '2026-09-01' },
    { kind: 'age', date: 'not-a-date' },
    { date: '2026-09-01' }, // no `kind` key
  ], { now: '2026-09-25' });
  assert.deepEqual(out, {});
});

test('kindFreshness: absent `now` leaves every ageDays null, never a fabricated day count', () => {
  const out = kindFreshness([{ kind: 'age', date: '2026-08-04' }], { now: null });
  assert.equal(out.age.date, '2026-08-04');
  assert.equal(out.age.ageDays, null);
});

// ── fix round (2026-09-25): the per-kind half built from the EXISTING audience
// read model's payload (v2.audience.load → platforms[] with capturedAt,
// dimensions[] and the opt-in windows[]). Real clone output for Elias Thorne ·
// apple via loadAudienceDemographics(id, { includeWindows: true }): latest
// window 2026-08-04, 8 windows back to 2026-06-10, dimensions age + gender.
test('audienceKindRows + staleKinds: Elias Thorne · Apple age/gender, from the real audience payload shape', () => {
  const dims = [{ dimension: 'age', period: null, buckets: [] }, { dimension: 'gender', period: null, buckets: [] }];
  const windows = ['2026-08-04', '2026-07-31', '2026-07-25', '2026-07-18', '2026-07-13', '2026-07-11', '2026-07-04', '2026-06-10']
    .map((capturedAt) => ({ capturedAt, source: 'extension', dimensions: dims }));
  const apple = { platformKey: 'apple', capturedAt: '2026-08-04', source: 'extension', dimensions: dims, windows };
  const kinds = kindFreshness(audienceKindRows(apple), { now: '2026-09-25' });
  assert.deepEqual(kinds, { age: { date: '2026-08-04', ageDays: 52 }, gender: { date: '2026-08-04', ageDays: 52 } });
  assert.deepEqual(staleKinds(kinds, { cadenceDays: 7 }).map((k) => k.kind), ['age', 'gender']);
  assert.deepEqual(staleKinds(kinds, { cadenceDays: 60 }), [], 'inside the cadence → nothing claimed');
  assert.deepEqual(staleKinds(kinds, { cadenceDays: null }), [], 'no cadence → nothing claimed');
  assert.deepEqual(staleKinds(kindFreshness(audienceKindRows(apple)), { cadenceDays: 7 }), [], 'unmeasurable age → never claimed stale');
});

test('audienceKindRows: absent/malformed payloads give no rows, never a guessed kind', () => {
  assert.deepEqual(audienceKindRows(null), []);
  assert.deepEqual(audienceKindRows({}), []);
  assert.deepEqual(kindFreshness(audienceKindRows({ capturedAt: 'x', dimensions: [{ dimension: 'age' }, {}, null] })), {});
});

test('regradeAgainstCadence: the 3-day browser default, applied to the real 4-day and 1-day gaps', () => {
  const cadence = { days: 3, dueSoonDays: 2.4 };
  assert.equal(regradeAgainstCadence({ gapDays: 4, cadence }), 'error');
  assert.equal(regradeAgainstCadence({ gapDays: 1, cadence }), 'ok');
  assert.equal(regradeAgainstCadence({ gapDays: 3, cadence }), 'warn');
  assert.equal(regradeAgainstCadence({ gapDays: null, cadence }), null);
  assert.equal(regradeAgainstCadence({ gapDays: 4, cadence: null }), null);
});
