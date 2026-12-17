'use strict';

// 1.8.4 (owner ruling 2026-11-20, collector mode): the scheduled sweep's pure
// bookkeeping rules in electron/shared/sweep-plan.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../electron/shared/sweep-plan');

test('the period is keyed by the last completed sweep, not the target time', () => {
  assert.equal(P.periodKeyOf({ lastRunDate: '2026-11-19', nextScheduledAtMs: 1 }), 'since:2026-11-19');
  assert.equal(P.periodKeyOf({ lastRunDate: '2026-11-19', nextScheduledAtMs: 2 }), 'since:2026-11-19');
  assert.equal(P.periodKeyOf({}), 'since:never');
  assert.equal(P.periodKeyOf(null), 'since:never');
});

test('done artists are recorded for the period and forgotten in a new one', () => {
  let s = { lastRunDate: '2026-11-19' };
  const k = P.periodKeyOf(s);
  assert.deepEqual(P.doneForPeriod(s, k), []);
  s = P.withArtistDone(s, k, 'a1');
  s = P.withArtistDone(s, k, 'a1');
  s = P.withArtistDone(s, k, 'a2');
  assert.deepEqual(P.doneForPeriod(s, k), ['a1', 'a2'], 'each artist once');
  assert.deepEqual(P.doneForPeriod(s, 'since:2026-11-20'), [], 'a new period starts empty');
  assert.deepEqual(P.doneForPeriod({ period: { key: k, done: 'x' } }, k), [], 'a damaged record reads as nothing done');
});

test('artist outcome: success or partial success is done; network-only failure is not', () => {
  assert.equal(P.artistOutcome({ results: { ig: {} }, errors: {} }), 'done');
  assert.equal(P.artistOutcome({ results: { ig: {} }, errors: { tt: 'net::ERR_INTERNET_DISCONNECTED' } }), 'done');
  assert.equal(P.artistOutcome({ results: {}, errors: { ig: 'getaddrinfo ENOTFOUND www.instagram.com', tt: 'fetch failed' } }), 'network');
  // A real platform error is the period's run: retrying it would raise the frequency.
  assert.equal(P.artistOutcome({ results: {}, errors: { ig: 'Session expired — please log in again' } }), 'done');
  assert.equal(P.artistOutcome({ results: {}, errors: { ig: 'anything' } }, { online: false }), 'network', 'offline at the end: nothing could be collected');
  assert.equal(P.artistOutcome({ skipped: 'done_this_period' }), 'skipped');
});

test('sweep verdict splits network failures from done artists', () => {
  const v = P.sweepVerdict({
    a1: { results: { ig: {} }, errors: {} },
    a2: { results: {}, errors: { ig: 'net::ERR_NAME_NOT_RESOLVED' } },
    a3: { skipped: 'done_this_period' },
  });
  assert.deepEqual(v, { networkFailed: ['a2'], done: ['a1'] });
  assert.deepEqual(P.sweepVerdict(null), { networkFailed: [], done: [] });
});

test('failed retry: 30 minutes for an ordinary failure, sooner for a network failure, never for another day', () => {
  const t0 = 1_000_000_000;
  const base = { date: '2026-11-20', status: 'failed', failedAtMs: t0 };
  const at = (ms) => ({ todayStr: '2026-11-20', nowMs: t0 + ms });
  assert.equal(P.failedRetryDue(base, at(29 * 60e3)), false);
  assert.equal(P.failedRetryDue(base, at(30 * 60e3)), true);
  const net = { ...base, network: true };
  assert.equal(P.failedRetryDue(net, at(P.NETWORK_RETRY_MIN_MS - 1)), false);
  assert.equal(P.failedRetryDue(net, at(P.NETWORK_RETRY_MIN_MS)), true);
  assert.ok(P.NETWORK_RETRY_MIN_MS < P.RETRY_BACKOFF_MS);
  assert.equal(P.failedRetryDue({ ...net, date: '2026-11-19' }, at(P.RETRY_BACKOFF_MS)), false);
  assert.equal(P.failedRetryDue({ ...base, status: 'completed' }, at(P.RETRY_BACKOFF_MS)), false);
});

test('run-now floor: refused within an hour of the last start', () => {
  const now = 10 * 3600e3;
  assert.deepEqual(P.runNowAllowed({ lastStartMs: null, nowMs: now }), { ok: true });
  const r = P.runNowAllowed({ lastStartMs: now - 59 * 60e3, nowMs: now });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_SWEEP_TOO_SOON');
  assert.equal(P.runNowAllowed({ lastStartMs: now - 60 * 60e3, nowMs: now }).ok, true);
});

test('period start: the latest scheduled occurrence at or before now (daily, weekly, manual)', () => {
  const { computeNextScheduledAtMsForCadence: next } = require('../electron/shared/scheduler');
  const now = new Date(2026, 10, 20, 15, 0).getTime(); // Fri 20 Nov 15:00
  const p = (cadence, hour, dayOfWeek) => P.periodStartMs({ nowMs: now, cadence, hour, dayOfWeek, tz: null, computeNext: next });
  assert.equal(p('daily', 11), new Date(2026, 10, 20, 11, 0).getTime());
  assert.equal(p('daily', 18), new Date(2026, 10, 19, 18, 0).getTime());
  assert.equal(p('weekly', 11, 'sun'), new Date(2026, 10, 15, 11, 0).getTime());
  assert.equal(p('weekly', 11, 'fri'), new Date(2026, 10, 20, 11, 0).getTime());
  assert.equal(p('manual', 11), new Date(2026, 10, 20).getTime());
});

test('owed plan: at most one successful sweep per artist and platform per period', () => {
  const accounts = [
    { id: 'a1', name: 'One', platforms: { instagram: { enabled: true, username: 'x' } } },
    { id: 'a2', name: 'Two', platforms: { instagram: { enabled: true, username: 'y' }, tiktok: { enabled: true, username: 'z' }, x: { enabled: false, username: 'q' } } },
    { id: 'a3', name: 'Three', platforms: { instagram: { enabled: true, username: 'w' } } },
  ];
  const since = 1000;
  const plan = P.owedPlan({
    accounts, settings: { autoScrapePerArtist: { a3: false } },
    platformOk: { 'a1|instagram': 1500, 'a2|tiktok': 1200, 'a2|instagram': 900 }, sinceMs: since,
  });
  assert.equal(plan.included, 2);
  assert.deepEqual(plan.skipAccountIds, ['a1']);
  assert.deepEqual(plan.skipPlatforms, { a2: ['tiktok'] });
  assert.deepEqual(plan.owed, [{ id: 'a2', name: 'Two', platforms: ['instagram'] }], 'a success before the period does not count');
  assert.equal(plan.nothingOwed, false);
  const all = P.owedPlan({ accounts: accounts.slice(0, 1), settings: {}, platformOk: { 'a1|instagram': 1500 }, sinceMs: since });
  assert.equal(all.nothingOwed, true);
});

test('platform successes are recorded and old ones pruned', () => {
  let s = P.withPlatformsOk({}, 'a1', ['instagram', 'tiktok'], 100);
  assert.deepEqual(s.platformOk, { 'a1|instagram': 100, 'a1|tiktok': 100 });
  s = P.withPlatformsOk(s, 'a2', ['instagram'], 100 + 22 * 86400e3);
  assert.deepEqual(s.platformOk, { 'a2|instagram': 100 + 22 * 86400e3 });
});

test('1.8.4 fix (round 2): platformOk entries dated in the future are pinned to now — counted this period, owed the next', () => {
  const now = Date.UTC(2026, 10, 22, 12);
  const s = P.withPlatformsOk({ platformOk: { 'a1|instagram': now + 30 * 86400000, 'a2|instagram': now + 3600000, 'a3|tiktok': now - 86400000 } }, 'a4', ['instagram'], now);
  assert.deepEqual(s.platformOk, { 'a1|instagram': now, 'a2|instagram': now, 'a3|tiktok': now - 86400000, 'a4|instagram': now }, 'future entries are pinned to the record time, not dropped');
  assert.deepEqual(P.clampFutureOk({ x: now + 5, y: now - 5 }, now), { platformOk: { x: now, y: now - 5 }, changed: true });
  assert.equal(P.clampFutureOk({ y: now - 5 }, now).changed, false);
  const acct = { id: 'a1', name: 'A1', platforms: { instagram: { enabled: true, username: 'x' } } };
  const future = { 'a1|instagram': now + 2 * 86400000 };
  // The clock went back two days right after a success: not owed again in the period the clock shows…
  assert.equal(P.owedPlan({ accounts: [acct], settings: {}, platformOk: future, sinceMs: now - 3600000, nowMs: now }).nothingOwed, true, 'no re-sweep');
  // …and once pinned, owed in the next period rather than "swept" until the date passes.
  const pinned = P.clampFutureOk(future, now).platformOk;
  assert.equal(P.owedPlan({ accounts: [acct], settings: {}, platformOk: pinned, sinceMs: now + 86400000, nowMs: now + 86400000 + 60000 }).nothingOwed, false, 'owed next period');
  assert.equal(P.owedPlan({ accounts: [acct], settings: {}, platformOk: future, sinceMs: now - 86400000 }).nothingOwed, true, 'without nowMs the old reading holds');
});

test('1.8.4 fix: a permanently dropped platform (twitter) is never owed', () => {
  const acct = { id: 'a1', name: 'A1', platforms: { instagram: { enabled: true, username: 'x' }, twitter: { enabled: true, username: 'x' }, twitter_2: { enabled: true, username: 'y' } } };
  assert.deepEqual(P.eligiblePlatforms(acct), ['instagram']);
  const since = Date.UTC(2026, 10, 22, 9);
  const plan = P.owedPlan({ accounts: [acct], settings: {}, platformOk: { 'a1|instagram': since + 60000 }, sinceMs: since });
  assert.equal(plan.nothingOwed, true, 'instagram done; twitter is not owed');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'shared', 'sweep-plan.js'), 'utf8');
  assert.match(src, /require\('\.\.\/tos-guard'\)\.DROPPED_PLATFORMS/, 'reads the guard\'s own list');
});
