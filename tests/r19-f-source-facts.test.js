'use strict';

// 1.9 Plan F task 1: the shared pieces — four source-fact builders, the
// "stays on this Mac" line and the test world the other read models stand on.

const test = require('node:test');
const assert = require('node:assert/strict');

const SF = require('../electron/v2/read-models/presentation/source-facts');
const { heldHere } = require('../electron/v2/read-models/presentation/held-here');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');
const { world } = require('./helpers/r19-f-world');

const KEYS = ['source', 'capturedAt', 'capturedBy', 'dataThrough', 'dataThroughBasis', 'precision', 'basis'];

test('a window stat says the platform reported it, through its own end day', () => {
  const f = SF.sourceFactsForWindowStat({ platform_key: 'spotify', captured_at: '2026-11-09', period: 'last_28_days',
    from_date: '2026-10-12', to_date: '2026-11-08', source_origin: 'passive' }, { peerLabel: null });
  assert.deepEqual(Object.keys(f).sort(), [...KEYS].sort());
  assert.equal(f.dataThrough, '2026-11-08');
  assert.equal(f.dataThroughBasis, 'reported');
  assert.equal(f.basis, 'last 28 days');
  assert.equal(f.source, 'passive');
  assert.equal(f.precision, 'exact');
  assert.equal(f.capturedAt, null, 'a bare captured_at day is never an instant');
});

test('a window stat names each platform\'s window in words, and an unknown one is null', () => {
  const basis = (period) => SF.sourceFactsForWindowStat({ platform_key: 'apple', period, to_date: '2026-11-08' }).basis;
  assert.equal(basis('l28'), 'last 28 days');
  assert.equal(basis('last_7_days'), 'last 7 days');
  assert.equal(basis('lifetime'), 'all time');
  assert.equal(basis('mystery'), null);
  assert.equal(SF.sourceFactsForWindowStat({ platform_key: 'apple', period: 'l28' }).dataThroughBasis, null);
});

test('an audience row with only source_origin gets the same facts as one with source', () => {
  const a = SF.sourceFactsForAudienceWindow({ platform_key: 'spotify', captured_at: '2026-11-09', period: '', source: 'extension' }, {});
  const b = SF.sourceFactsForAudienceWindow({ platform_key: 'spotify', captured_at: '2026-11-09', period: '', source_origin: 'extension' }, {});
  assert.deepEqual(a, b);
});

test('comment facts say read-day and name this Mac', () => {
  const f = SF.sourceFactsForComments({ newestCapturedAt: '2026-11-10T18:04:00.000Z' });
  assert.deepEqual(Object.keys(f).sort(), [...KEYS].sort());
  assert.equal(f.dataThrough, '2026-11-10');
  assert.equal(f.dataThroughBasis, 'read-day');
  assert.equal(f.source, 'scrape');
  assert.equal(f.capturedBy, null);
  assert.equal(f.basis, 'comments this Mac holds');
});

test('a missing newest capture gives null facts, not today', () => {
  const f = SF.sourceFactsForComments({ newestCapturedAt: null });
  assert.equal(f.capturedAt, null);
  assert.equal(f.dataThrough, null);
  assert.equal(f.dataThroughBasis, null);
});

test('a series point: imported has no read instant, a stepped one is rounded', () => {
  const imp = SF.sourceFactsForSeriesPoint({ day: '2026-11-01', value: 10, source: 'imported', capturedAt: '2026-11-02T00:00:00.000Z' }, { platformKey: 'spotify' });
  assert.deepEqual(Object.keys(imp).sort(), [...KEYS].sort());
  assert.equal(imp.source, 'imported');
  assert.equal(imp.capturedAt, null);
  assert.equal(imp.precision, 'exact');
  const stepped = SF.sourceFactsForSeriesPoint({ day: '2026-11-01', value: 1000, step: 1000, source: 'scrape' }, { platformKey: 'spotify' });
  assert.equal(stepped.precision, 'rounded');
  assert.equal(stepped.dataThrough, '2026-11-01');
  assert.equal(SF.sourceFactsForSeriesPoint({ day: '2026-11-01', value: 5 }, { platformKey: 'youtubemusic' }).precision, 'rounded');
});

test('a series point in the shape weekly-brief seriesPoints builds', () => {
  // A follower reading: { date, at, value, source: followers_source }.
  const read = SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: '2026-11-02T15:00:00.000Z', value: 10040, source: 'exact' }, { platformKey: 'instagram' });
  assert.equal(read.capturedAt, '2026-11-02T15:00:00.000Z');
  assert.equal(read.dataThrough, '2026-11-02');
  assert.equal(read.dataThroughBasis, 'read-day');
  assert.equal(read.source, null, "'exact' does not say how it was read");
  assert.equal(read.precision, 'exact');
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: '2026-11-02T15:00:00.000Z', value: 1, source: 'graph' }).source, 'api');
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', value: 1, source: 'rounded' }).precision, 'rounded');
  // An imported reading: at null, source 'imported'.
  const imp = SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: null, value: 1, source: 'imported' });
  assert.deepEqual([imp.source, imp.capturedAt, imp.dataThroughBasis], ['imported', null, null]);
  // A corrected cell is a typed value.
  const typed = SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: '2026-11-02T15:00:00.000Z', value: 1, source: 'exact', corrected: true });
  assert.deepEqual([typed.source, typed.capturedAt, typed.dataThroughBasis, typed.precision], ['manual', null, null, 'exact']);
  // A stream total: `at` is the stored captured_at; a bare day is not an instant.
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: '2026-11-02', value: 5, source: 'scrape' }).capturedAt, null);
  // A time stored with a space (SQLite's CURRENT_TIMESTAMP style) is a UTC instant.
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: '2026-11-02 15:00:00', value: 5 }).capturedAt, '2026-11-02T15:00:00.000Z');
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', capturedAt: '2026-11-02 03:04', value: 5 }).capturedAt, '2026-11-02T03:04:00.000Z');
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', at: '2026-11-02 99:00:00', value: 5 }).capturedAt, null);
  // The series' rounding gives a value a step: YouTube subscribers at 3 significant figures.
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', value: 12300 }, { platformKey: 'youtube', rounding: 'sig3' }).precision, 'rounded');
  assert.equal(SF.sourceFactsForSeriesPoint({ date: '2026-11-02', value: 120 }, { platformKey: 'youtube', rounding: 'sig3' }).precision, 'exact');
});

test('heldHere speaks only when a local table is read', () => {
  assert.equal(heldHere(['audience_geo']).text, null);
  assert.equal(heldHere(['audience_geo']).thisMacOnly, false);
  assert.match(heldHere(['audience_geo', 'comments']).text, /stay on this Mac/);
  assert.equal(causalVerbIn(heldHere(['events']).text), null);
  for (const t of ['comments', 'events', 'event_contacts', 'event_links', 'journal_notes', 'comment_capture_outcomes', 'place_name_answers']) {
    assert.equal(heldHere([t]).thisMacOnly, true, t);
  }
  assert.deepEqual(heldHere(['comments']).tables, ['comments']);
});

test('the test world builds a migrated database and stores a show the app\'s way', () => {
  const w = world({ now: '2026-11-15T15:00:00.000Z' });
  try {
    w.account('acc-mel', 'Elias Thorne');
    const postId = w.post({ account_id: 'acc-mel', external_post_id: 'p1' });
    w.comment({ account_id: 'acc-mel', post_id: postId, text: 'come to Denver' });
    w.geo({ account_id: 'acc-mel', name: 'Denver', code: 'US', region: 'CO', listeners: 900 });
    const ev = w.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-11-20' });
    assert.equal(ev.city, 'Denver, CO');
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM events WHERE type = \'show\'').get().n, 1);
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM comments').get().n, 1);
    assert.equal(w.db.prepare('SELECT name FROM accounts WHERE id = ?').get('acc-mel').name, 'Elias Thorne');
  } finally { w.close(); }
});
