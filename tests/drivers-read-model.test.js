'use strict';

// Tests for electron/v2/read-models/drivers-read-model.js — the potential-drivers
// engine (owner directive §10.6h, 2026-08-27).
//
// Every statistical gate in that file has a fixture AT ITS THRESHOLD here: one
// case just below the bar proving the refusal is typed, one at or above it
// proving the claim is made. The point of a threshold test is that moving the
// constant breaks a test rather than silently changing what the owner is told.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'drivers-read-model-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadDrivers,
  detectRises,
  proximity,
  PROFILES,
  PROFILE_IDS,
  RISE_METRICS,
  MIN_COMPARABLE_INTERVALS,
  MIN_RECURRENCE_EVENTS,
  MIN_TITLE_MATCH_CHARS,
  FACET_WEIGHTS,
  _gapBucket,
  _normalizeTitle,
  _buildRecurrence,
} = require('../electron/v2/read-models/drivers-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `drivers-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW_ISO = '2026-06-01T10:00:00.000Z';
const NOW = '2026-06-01';
const A1 = 'aaaaaaaa-0000-0000-0000-000000driv1';
const DAY = 86400000;

const plus = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY)
  .toISOString().slice(0, 10);

function seedAccount(db, id = A1) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, 'Drivers Artist', NOW_ISO, NOW_ISO);
}

function seedPlatform(db, platformKey, basePlatform) {
  db.prepare(`INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, ?, ?)`).run(A1, platformKey, basePlatform, NOW_ISO, NOW_ISO);
}

function seedListeners(db, startDate, values, stepDays = 1) {
  values.forEach((v, i) => {
    const d = plus(startDate, i * stepDays);
    db.prepare(`INSERT INTO daily_snapshots
        (account_id, platform_key, base_platform, snapshot_date, scraped_at,
         followers, monthly_listeners, listeners, payload_json)
      VALUES (?, 'spotify', 'spotify', ?, ?, NULL, ?, NULL, '{}')`)
      .run(A1, d, `${d}T08:00:00.000Z`, v);
  });
}

let _postCounter = 0;
function seedPost(db, publishedAt, opts = {}) {
  _postCounter++;
  const platformKey = opts.platformKey || 'instagram';
  const basePlatform = opts.basePlatform || 'instagram';
  const ext = `${platformKey}-${_postCounter}`;
  const info = db.prepare(`INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`)
    .run(A1, platformKey, basePlatform, ext, `ck-${ext}`, opts.postType || 'post',
      opts.caption == null ? `Post ${_postCounter}` : opts.caption,
      `${publishedAt}T12:00:00.000Z`, NOW_ISO);
  db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, 1, 0, ?3, '{}')`)
    .run(info.lastInsertRowid, NOW_ISO, opts.views == null ? 100 : opts.views);
  return info.lastInsertRowid;
}

let _relCounter = 0;
function seedRelease(db, title, releaseDate) {
  _relCounter++;
  const id = `bbbbbbbb-0000-0000-0000-${String(_relCounter).padStart(12, '0')}`;
  db.prepare(`INSERT INTO releases
      (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)`)
    .run(id, A1, title, releaseDate, `ck-rel-${_relCounter}`, NOW_ISO, NOW_ISO);
  return id;
}

function seedImport(db, service, createdAt) {
  const id = `cccccccc-0000-0000-0000-${String(Date.now() % 1e12).padStart(12, '0')}`;
  db.prepare(`INSERT INTO stream_imports
      (id, account_id, service, source_file, file_hash, row_count, error_count, payload_json, created_at)
    VALUES (?, ?, ?, 'export.csv', ?, 42, 0, '{}', ?)`)
    .run(id, A1, service, `hash-${id}`, createdAt);
  return id;
}

// A listener series with a steady baseline whose LAST interval is a clean spike.
// `n` baseline intervals + one spike, all one day apart.
function seedSpikeSeries(db, { baselineIntervals = 20, spike = 4000, endDate = '2026-05-20' } = {}) {
  const values = [];
  let level = 10000;
  for (let i = 0; i <= baselineIntervals; i++) {
    level += 40 + ((i * 17) % 25); // deterministic, varied (a non-zero MAD)
    values.push(level);
  }
  values.push(level + spike);
  const start = plus(endDate, -(values.length - 1));
  seedListeners(db, start, values, 1);
  return { spikeEnd: endDate, spikeStart: plus(endDate, -1) };
}

// ---------------------------------------------------------------------------
// Shape + refusal contracts
// ---------------------------------------------------------------------------

test('RISE_METRICS and PROFILE_IDS are the whole surface — no hidden fourth setting', () => {
  assert.deepEqual([...RISE_METRICS], ['monthlyListeners', 'followers', 'streamsTotal']);
  assert.deepEqual([...PROFILE_IDS], ['strict', 'balanced', 'exploratory']);
  for (const id of PROFILE_IDS) {
    const p = PROFILES[id];
    assert.equal(typeof p.riseResidualMin, 'number');
    assert.ok(p.borderlineFloor < p.minConfidence,
      'the borderline lane must sit strictly below the bar, or nothing is browsable');
  }
  // strict must actually be strictest on every axis it controls.
  assert.ok(PROFILES.strict.riseResidualMin > PROFILES.balanced.riseResidualMin);
  assert.ok(PROFILES.balanced.riseResidualMin > PROFILES.exploratory.riseResidualMin);
  assert.ok(PROFILES.strict.lookbackDays < PROFILES.exploratory.lookbackDays);
});

test('no DB / unknown account / no metric data → typed refusals, never an empty success', () => {
  closeDatabase();
  assert.equal(loadDrivers(A1).unavailable.reason, 'no-database-or-account');

  freshDb();
  assert.equal(loadDrivers(A1).unavailable.reason, 'unknown-account');

  const db = freshDb();
  seedAccount(db);
  seedPlatform(db, 'spotify', 'spotify');
  const res = loadDrivers(A1, { now: NOW });
  assert.equal(res.unavailable.reason, 'no-metric-data');
  assert.equal(res.metricKey, 'monthlyListeners');
  assert.equal(res.platform, 'spotify', 'listeners default to Spotify, not a cross-service sum');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// THRESHOLD · MIN_COMPARABLE_INTERVALS
// ---------------------------------------------------------------------------

test(`THRESHOLD MIN_COMPARABLE_INTERVALS (${MIN_COMPARABLE_INTERVALS}): one short refuses, at the bar it scores`, () => {
  // detectRises needs MIN_COMPARABLE_INTERVALS PEERS in the spiking interval's
  // own gap bucket. `baselineIntervals` intervals + the spike = peers = baseline.
  const below = (() => {
    const db = freshDb();
    seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
    seedSpikeSeries(db, { baselineIntervals: MIN_COMPARABLE_INTERVALS - 1 });
    return loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  })();
  assert.ok(below.unavailable, 'below the bar, nothing may be claimed');
  assert.ok(
    ['insufficient-interval-history', 'no-comparable-baseline-for-any-interval']
      .includes(below.unavailable.reason),
    `unexpected reason ${below.unavailable.reason}`,
  );

  const at = (() => {
    const db = freshDb();
    seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
    seedSpikeSeries(db, { baselineIntervals: MIN_COMPARABLE_INTERVALS });
    seedPost(db, '2026-05-19');
    return loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  })();
  assert.equal(at.unavailable, null, 'at the bar the rise is judgeable');
  assert.ok(at.rises.length >= 1);
  assert.equal(at.rises[0].baseline.comparableIntervals, MIN_COMPARABLE_INTERVALS);
  assert.equal(at.rises[0].baseline.unavailable, null);
  closeDatabase();
});

test('THRESHOLD: a gap bucket with ZERO rate variation is typed unavailable, never infinite', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  // A perfectly regular +100/day series, then a jump. Every baseline interval
  // has an identical rate, so the bucket's spread is exactly 0.
  const values = [];
  let level = 10000;
  for (let i = 0; i <= 20; i++) { level += 100; values.push(level); }
  values.push(level + 9000);
  seedListeners(db, plus('2026-05-20', -(values.length - 1)), values, 1);

  const rises = detectRises(
    values.map((v, i) => ({ date: plus(plus('2026-05-20', -(values.length - 1)), i), value: v })),
    'level', PROFILES.exploratory, {},
  );
  assert.deepEqual(rises.rises, [], 'a flat baseline cannot make anything "unusual"');
  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  assert.equal(res.unavailable.reason, 'no-comparable-baseline-for-any-interval');
  assert.equal(JSON.stringify(res).includes('Infinity'), false,
    'a flat baseline has NEVER meant "infinitely unusual"');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// COHORT CENSORING · a platform ENTERING the series is not a rise (audit #2.2)
// ---------------------------------------------------------------------------

test('a platform-entry step is never CROWNED as a rise, and the refusal is disclosed', () => {
  // A quiet +10/day series that a 500,000-follower platform joins on the last
  // capture — the shape of instagram_2's first capture on Elias Thorne's real
  // followers, which pre-fix scored as a +347,096 rise and was handed a ranked
  // list of candidate "drivers" for a movement that never happened.
  const start = '2026-04-01';
  const points = [];
  let level = 10000;
  for (let i = 0; i <= 20; i += 1) {
    level += 10 + (i % 3) * 4; // enough variation that the bucket can score
    points.push({ date: plus(start, i), value: level, cohort: 'spotify' });
  }
  const entryDate = plus(start, 21);
  points.push({ date: entryDate, value: level + 500000, cohort: 'instagram|spotify' });
  points.push({ date: plus(start, 22), value: level + 500012, cohort: 'instagram|spotify' });

  const res = detectRises(points, 'level', PROFILES.strict, {});
  assert.ok(
    !res.rises.some((r) => r.windowEnd === entryDate),
    'the entry interval is not in the rise list under the STRICTEST profile',
  );
  assert.ok(
    !res.rises.some((r) => r.delta >= 500000),
    'and no rise anywhere carries the joining platform\'s whole level as a delta',
  );

  // The refusal is stated, not silent — coverage says what could not be read.
  assert.equal(res.coverage.cohortCensored, 1);
  assert.deepEqual(res.coverage.cohortCensoredWindows, [{
    windowStart: plus(start, 20),
    windowEnd: entryDate,
    reason: 'platform-cohort-changed',
    cohortBefore: 'spotify',
    cohortAfter: 'instagram|spotify',
  }]);

  // Same series with the cohort stripped — i.e. the pre-fix behaviour — DOES
  // crown it. This is what proves the pin is load-bearing rather than vacuous.
  const stripped = detectRises(
    points.map((p) => ({ date: p.date, value: p.value })),
    'level', PROFILES.strict, {},
  );
  assert.ok(
    stripped.rises.some((r) => r.windowEnd === entryDate && r.delta >= 500000),
    'without the cohort stamp the platform entry is crowned — that was the defect',
  );
});

// ---------------------------------------------------------------------------
// Interval censoring — a rise is a WINDOW
// ---------------------------------------------------------------------------

test('a rise is reported as its capture WINDOW and is flagged censored — never as a day', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  // A 12-day-cadence series, the owner's real Delia Marsh shape.
  const values = [];
  let level = 8000;
  for (let i = 0; i <= 14; i++) { level += 90 + ((i * 23) % 40); values.push(level); }
  values.push(level + 5000);
  const start = plus('2026-05-20', -(values.length - 1) * 12);
  seedListeners(db, start, values, 12);
  seedPost(db, '2026-05-12');

  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory', windowDays: 400 });
  assert.equal(res.unavailable, null);
  const rise = res.rises[0];
  assert.equal(rise.censored, true);
  assert.equal(rise.days, 12);
  assert.ok(rise.windowStart && rise.windowEnd && rise.windowStart !== rise.windowEnd,
    'the window has two distinct boundaries — there is no single rise date in this data');
  assert.equal(rise.baseline.gapBucket, '8-14d',
    'a 12-day interval is judged against other 8–14 day intervals, not against 1-day ones');
  closeDatabase();
});

test('every candidate carries a LAG RANGE, never a midpoint', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  seedPost(db, '2026-05-14');
  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const rise = res.rises[0];
  const all = rise.candidates.concat(rise.borderline);
  assert.ok(all.length, 'the fixture must produce a candidate');
  for (const c of all) {
    assert.ok(Array.isArray(c.possibleLagDays) && c.possibleLagDays.length === 2);
    assert.ok(c.possibleLagDays[0] <= c.possibleLagDays[1]);
    assert.equal(c.possibleLagDays[0] >= 0, true);
    assert.equal(c.lagDays, undefined, 'a single-number lag field must not exist at all');
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// COPY LAW
// ---------------------------------------------------------------------------

test('COPY LAW: relation is exactly "preceded" or "co-occurred", and no causal verb appears anywhere', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  seedPost(db, '2026-05-14');
  seedPost(db, '2026-05-19', { caption: 'Inside the window' });
  seedRelease(db, 'Something Longer Than Eight', '2026-05-16');

  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const all = res.rises.flatMap((r) => r.candidates.concat(r.borderline));
  assert.ok(all.length >= 2);
  for (const c of all) {
    assert.ok(['preceded', 'co-occurred'].includes(c.relation), `bad relation "${c.relation}"`);
  }
  const blob = JSON.stringify(res).toLowerCase();
  for (const verb of ['caused', 'drove', 'triggered', 'led to', 'because of', 'responsible for']) {
    assert.equal(blob.includes(verb), false, `causal verb "${verb}" leaked into the read`);
  }
  // A candidate BEFORE the window is 'preceded'; one inside it 'co-occurred'.
  const rise = res.rises[0];
  const inside = all.find((c) => c.at.slice(0, 10) > rise.windowStart);
  if (inside) assert.equal(inside.relation, 'co-occurred');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Imports are measurement context
// ---------------------------------------------------------------------------

test('an import is listed as measurement context with causalEligible:false and is NEVER ranked', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  seedImport(db, 'spotify', '2026-05-17T09:00:00.000Z');

  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const rise = res.rises[0];
  assert.equal(rise.measurementContext.length, 1);
  assert.equal(rise.measurementContext[0].causalEligible, false);
  assert.ok(rise.measurementContext[0].why.length > 20, 'the reason is stated, not implied');
  for (const c of rise.candidates.concat(rise.borderline)) {
    assert.notEqual(c.kind, 'import', 'an import must never enter the ranked or borderline lanes');
    assert.equal(c.causalEligible, true);
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// THRESHOLD · release relatedness (MIN_TITLE_MATCH_CHARS)
// ---------------------------------------------------------------------------

test(`THRESHOLD MIN_TITLE_MATCH_CHARS (${MIN_TITLE_MATCH_CHARS}): a short release title is NOT matched`, () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  // "Home" normalizes to 4 chars — below the bar. A caption containing the word
  // "home" is not evidence of anything.
  seedRelease(db, 'Home', '2020-01-01');
  seedPost(db, '2026-05-14', { caption: 'Heading home after the show' });

  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const post = res.rises[0].candidates.concat(res.rises[0].borderline)
    .find((c) => c.kind === 'post');
  assert.ok(post);
  assert.equal(post.evidence.releaseRelatedness, null);
  assert.ok(post.evidence.missingFacets.includes('releaseRelatedness'),
    'the missing facet is named, and it cost the candidate its weight');
  closeDatabase();
});

test(`THRESHOLD MIN_TITLE_MATCH_CHARS: a title at/over ${MIN_TITLE_MATCH_CHARS} chars matches, with its confidence STATED`, () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  const title = 'Middle of Nowhere'; // normalizes to 16 chars
  assert.ok(_normalizeTitle(title).length >= MIN_TITLE_MATCH_CHARS);
  seedRelease(db, title, '2020-01-01');
  seedPost(db, '2026-05-14', { caption: 'my cover of "Middle of Nowhere" is out everywhere' });

  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const post = res.rises[0].candidates.concat(res.rises[0].borderline)
    .find((c) => c.kind === 'post');
  const rel = post.evidence.releaseRelatedness;
  assert.ok(rel, 'the match is made');
  assert.equal(rel.basis, 'title-match');
  assert.equal(rel.confidence, 'medium',
    'there are zero recorded post-release links in this app, so a title match can only ever '
    + 'be medium confidence and must say so');
  assert.equal(rel.releaseTitle, title);
  closeDatabase();
});

test('a release candidate carries its own identity as the relatedness basis', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  seedRelease(db, 'A Sufficiently Long Title', '2026-05-15');
  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const rel = res.rises[0].candidates.concat(res.rises[0].borderline)
    .find((c) => c.kind === 'release');
  assert.ok(rel);
  assert.equal(rel.evidence.releaseRelatedness.basis, 'is-the-release');
  assert.equal(rel.evidence.releaseRelatedness.confidence, 'high');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// THRESHOLD · recurrence
// ---------------------------------------------------------------------------

test(`THRESHOLD MIN_RECURRENCE_EVENTS (${MIN_RECURRENCE_EVENTS}): one short is typed null; at the bar a lift is stated`, () => {
  const rises = [{ windowStartMs: Date.parse('2026-05-10T00:00:00Z'), windowEndMs: Date.parse('2026-05-11T00:00:00Z') }];
  const mk = (n) => Array.from({ length: n }, (_, i) => ({
    kindKey: 'post:instagram:post',
    atMs: Date.parse('2026-05-09T00:00:00Z') - i * DAY * 30,
  }));

  const below = _buildRecurrence(mk(MIN_RECURRENCE_EVENTS - 1), rises).get('post:instagram:post');
  assert.equal(below.rate, null);
  assert.equal(below.lift, null);
  assert.equal(below.unavailable, 'too-few-comparable-events');
  assert.equal(below.comparableEvents, MIN_RECURRENCE_EVENTS - 1);

  const at = _buildRecurrence(mk(MIN_RECURRENCE_EVENTS), rises).get('post:instagram:post');
  assert.equal(at.comparableEvents, MIN_RECURRENCE_EVENTS);
  assert.equal(at.unavailable, null);
  assert.ok(at.rate != null && at.lift != null);
  assert.ok(at.expectedRate > 0 && at.expectedRate < 1, 'the chance baseline is stated');
});

test('recurrence is CHANCE-CORRECTED: posting constantly does not become evidence', () => {
  // Two event kinds over comparable timelines. Kind A clusters most of its
  // activity on the rise window; kind B is spread evenly. Their raw hit rates
  // differ, and the LIFT is what separates them.
  //
  // W2: both kinds must actually SPAN more than the hit window, because the
  // chance baseline is now measured over each kind's OWN span. A kind whose
  // entire history fits inside one rise's hit window has no within-span
  // contrast left to measure — see the degeneracy test below, which pins that
  // case as a typed refusal rather than letting it fabricate a lift.
  const riseStart = Date.parse('2026-05-10T00:00:00Z');
  const rises = [{ windowStartMs: riseStart, windowEndMs: riseStart + DAY }];
  const clustered = [
    // six inside the hit window …
    ...Array.from({ length: 6 }, (_, i) => ({
      kindKey: 'post:tiktok:post', atMs: riseStart - i * DAY,
    })),
    // … and two far outside it, so the kind's own span is a real timeline.
    { kindKey: 'post:tiktok:post', atMs: riseStart - 100 * DAY },
    { kindKey: 'post:tiktok:post', atMs: riseStart - 200 * DAY },
  ];
  const spread = Array.from({ length: 8 }, (_, i) => ({
    kindKey: 'post:facebook:post', atMs: riseStart - i * 28 * DAY,
  }));
  const rec = _buildRecurrence(clustered.concat(spread), rises);
  const a = rec.get('post:tiktok:post');
  const b = rec.get('post:facebook:post');
  assert.equal(a.unavailable, null);
  assert.equal(b.unavailable, null);
  assert.ok(a.lift > b.lift, 'clustering beats chance by more than spreading does');
  assert.ok(a.lift > 1);
});

test('W2 recurrence: the chance baseline is per-KIND, over that kind\'s OWN span', () => {
  // Two kinds, ONE rise. Kind "near" lives entirely in the recent period the
  // rise sits in; kind "old" lives in a much earlier period the rise cannot
  // reach. Under the OLD pooled-span baseline both were divided by the same
  // coverage fraction of the combined timeline, so "old" — which could not
  // possibly have sat near this rise — was scored against a baseline built from
  // a period it does not occupy. Each kind is now judged against its own span.
  const riseStart = Date.parse('2026-05-10T00:00:00Z');
  const rises = [{ windowStartMs: riseStart, windowEndMs: riseStart + DAY }];
  const near = Array.from({ length: 8 }, (_, i) => ({
    kindKey: 'post:tiktok:post', atMs: riseStart - i * 10 * DAY,
  }));
  const old = Array.from({ length: 8 }, (_, i) => ({
    kindKey: 'post:facebook:post', atMs: riseStart - (600 + i * 10) * DAY,
  }));
  const rec = _buildRecurrence(near.concat(old), rises);
  const n = rec.get('post:tiktok:post');
  const o = rec.get('post:facebook:post');

  // The far-away kind never sits near the rise, and its own span contains none
  // of the rise window — so chance predicts zero and the lift is a typed
  // refusal, not a division by nothing.
  assert.equal(o.hits, 0);
  assert.equal(o.expectedRate, 0);
  assert.equal(o.lift, null);
  assert.equal(o.unavailable, 'no-chance-baseline');

  // The nearby kind is scored against ITS OWN span, which the rise window
  // genuinely overlaps.
  assert.equal(n.unavailable, null);
  assert.ok(n.expectedRate > 0 && n.expectedRate < 1);
  assert.ok(n.spanDays > 0 && n.spanDays < 600, 'scored over its own span, not the pooled one');
});

test('W2 recurrence: a kind whose whole history fits inside one hit window refuses, never fabricates', () => {
  // The self-conditioning degeneracy of a per-kind span: when every event of a
  // kind lies inside a rise's hit window, that kind's own span IS the cluster,
  // so chance "predicts" 100% and there is no contrast left to measure. The
  // honest answer is a typed unavailable — the facet then contributes 0 while
  // KEEPING its weight in the fixed denominator, which lowers confidence rather
  // than inventing evidence.
  const riseStart = Date.parse('2026-05-10T00:00:00Z');
  const rises = [{ windowStartMs: riseStart, windowEndMs: riseStart + DAY }];
  const allInside = Array.from({ length: 8 }, (_, i) => ({
    kindKey: 'post:tiktok:post', atMs: riseStart - i * DAY,
  }));
  const rec = _buildRecurrence(allInside, rises).get('post:tiktok:post');
  assert.equal(rec.rate, 1);
  assert.equal(rec.expectedRate, 1);
  assert.equal(rec.lift, null, 'never a fabricated lift from a fully-covered span');
  assert.equal(rec.unavailable, 'no-chance-baseline');
});

test('W2 recurrence: coverage is counted in CLOSED days, matching the hit test', () => {
  // The hit test is evDay ∈ [riseStart − 14d, riseEnd], a CLOSED day interval.
  // A one-day rise therefore has a 16-day hit window (14 before, plus both
  // endpoints). The old coverage measure subtracted continuous milliseconds and
  // counted 15, systematically understating the chance correction and inflating
  // every lift. Pin the arithmetic directly: over a span of exactly 160 days
  // that the single hit window sits wholly inside, expectedRate must be
  // 16/160 = 0.1.
  const riseStart = Date.parse('2026-05-10T00:00:00Z');
  const rises = [{ windowStartMs: riseStart, windowEndMs: riseStart + DAY }];
  // Events spanning exactly 160 inclusive days, ending 1 day after the rise so
  // the whole 16-day window is inside the span.
  const spanEnd = riseStart + DAY;
  const evs = Array.from({ length: 8 }, (_, i) => ({
    kindKey: 'post:tiktok:post', atMs: spanEnd - i * Math.floor(159 / 7) * DAY,
  }));
  evs.push({ kindKey: 'post:tiktok:post', atMs: spanEnd - 159 * DAY });
  const rec = _buildRecurrence(evs, rises).get('post:tiktok:post');
  assert.equal(rec.spanDays, 160);
  assert.equal(rec.expectedRate, 0.1, '16 closed days over a 160-day span');
});

test('W2 recurrence: an event at NOON on the rise end date is a HIT — the numerator uses the denominator\'s day predicate', () => {
  // Cold audit #2.4. `windowEndMs` is a MIDNIGHT. The coverage denominator has
  // counted the whole end DAY as covered since W2 (dayOf(windowEndMs), a closed
  // day range), but the hit test compared raw milliseconds — so a post at any
  // time after 00:00 on the last day of a rise window fell OUTSIDE the
  // numerator while its day sat INSIDE the denominator. Since almost nothing is
  // published at exactly midnight UTC, that is nearly every real end-day event:
  // on the owner's own data, 13 hits where the day-granular test finds 14, and
  // every lift understated to match.
  //
  // Fixture: a 1-day rise ending 2026-05-11. Ten events, all at noon, spanning
  // exactly 160 inclusive days, of which SEVEN sit on the rise's end date.
  // expectedRate is 16/160 = 0.1 either way (the denominator was already right).
  const riseStart = Date.parse('2026-05-10T00:00:00Z');
  const riseEnd = riseStart + DAY; // 2026-05-11T00:00:00Z
  const rises = [{ windowStartMs: riseStart, windowEndMs: riseEnd }];
  const noonOnEndDate = riseEnd + DAY / 2; // 2026-05-11T12:00:00Z

  const evs = [];
  for (let i = 0; i < 7; i += 1) evs.push({ kindKey: 'post:tiktok:post', atMs: noonOnEndDate });
  // Three anchors far outside the hit window, placing the span at 160 days.
  evs.push({ kindKey: 'post:tiktok:post', atMs: noonOnEndDate - 60 * DAY });
  evs.push({ kindKey: 'post:tiktok:post', atMs: noonOnEndDate - 120 * DAY });
  evs.push({ kindKey: 'post:tiktok:post', atMs: noonOnEndDate - 159 * DAY });

  const rec = _buildRecurrence(evs, rises).get('post:tiktok:post');
  assert.equal(rec.spanDays, 160);
  assert.equal(rec.expectedRate, 0.1, 'the denominator is unchanged — only the numerator was wrong');
  assert.equal(rec.hits, 7, 'all seven noon events on the rise end DATE count; pre-fix this was 0');
  assert.equal(rec.rate, 0.7);
  assert.equal(rec.lift, 7, '0.7 / 0.1 — pre-fix the same fixture scored rate 0 and lift 0');
});

test('W2 recurrence: midnight and 23:59 on the same rise end date score identically', () => {
  // The whole point of a day-granular predicate: time-of-day must not decide
  // whether an event is evidence. Pre-fix, midnight was a hit and 23:59 was not.
  const riseStart = Date.parse('2026-05-10T00:00:00Z');
  const riseEnd = riseStart + DAY;
  const rises = [{ windowStartMs: riseStart, windowEndMs: riseEnd }];
  const anchors = [
    { kindKey: 'k', atMs: riseEnd - 60 * DAY },
    { kindKey: 'k', atMs: riseEnd - 120 * DAY },
    { kindKey: 'k', atMs: riseEnd - 159 * DAY },
  ];
  const atMidnight = _buildRecurrence(
    anchors.concat(Array.from({ length: 5 }, () => ({ kindKey: 'k', atMs: riseEnd }))), rises,
  ).get('k');
  const atLateEvening = _buildRecurrence(
    anchors.concat(Array.from({ length: 5 }, () => ({ kindKey: 'k', atMs: riseEnd + DAY - 60000 }))), rises,
  ).get('k');
  assert.equal(atMidnight.hits, 5);
  assert.equal(atLateEvening.hits, 5, '23:59 on the end date is the same day as 00:00 on it');
  assert.equal(atMidnight.lift, atLateEvening.lift);
});

// ---------------------------------------------------------------------------
// Missing evidence LOWERS confidence (fixed denominator)
// ---------------------------------------------------------------------------

test('MISSING EVIDENCE LOWERS CONFIDENCE: the denominator is fixed, never renormalized', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 12, endDate: '2026-05-20' });
  seedRelease(db, 'A Sufficiently Long Title', '2020-01-01');
  // Two posts published on the SAME day — identical proximity, identical rise
  // magnitude, identical recurrence, identical corroboration. The ONLY
  // difference is that one names the release.
  seedPost(db, '2026-05-14', { caption: 'A Sufficiently Long Title is out now' });
  seedPost(db, '2026-05-14', { caption: 'no release named here' });

  const res = loadDrivers(A1, { now: NOW, profile: 'exploratory' });
  const all = res.rises[0].candidates.concat(res.rises[0].borderline)
    .filter((c) => c.kind === 'post');
  const named = all.find((c) => c.evidence.releaseRelatedness);
  const bare = all.find((c) => !c.evidence.releaseRelatedness);
  assert.ok(named && bare, 'the fixture must produce both');
  assert.ok(named.confidence > bare.confidence,
    'a candidate missing a facet must score LOWER, not the same');

  // The exact gap is the release facet's own weight × (1 − 0) over the FIXED
  // total. Renormalising over "the facets we have" would have made these equal.
  const total = Object.values(FACET_WEIGHTS).reduce((s, v) => s + v, 0);
  const expectedGap = (0.6 * FACET_WEIGHTS.releaseRelatedness) / total; // medium = 0.6
  assert.ok(Math.abs((named.confidence - bare.confidence) - expectedGap) < 0.002,
    `gap ${named.confidence - bare.confidence} should be ${expectedGap}`);
  assert.ok(bare.evidence.missingFacets.includes('releaseRelatedness'));
  closeDatabase();
});

// ---------------------------------------------------------------------------
// proximity — the integrated decay kernel
// ---------------------------------------------------------------------------

test('proximity: integrated over the UNKNOWN rise moment, not evaluated at a made-up one', () => {
  const s = Date.parse('2026-05-10T00:00:00Z');
  const e = s + 8 * DAY;

  assert.equal(Math.round(proximity(s, s, e) * 1000) / 1000, 1,
    'an event exactly at the window edge is the best attainable proximity');
  assert.equal(proximity(e + DAY, s, e), 0,
    'an event AFTER the whole window cannot have preceded it');

  const early = proximity(s - 14 * DAY, s, e);
  const late = proximity(s - 2 * DAY, s, e);
  assert.ok(late > early, 'proximity decays with distance before the window');

  const insideEarly = proximity(s + DAY, s, e);
  const insideLate = proximity(e - DAY, s, e);
  assert.ok(insideEarly < 1, 'an event inside the window can only explain the part after it');
  assert.ok(insideLate < insideEarly,
    'the later inside the window an event sits, the less of that window it could speak to');

  for (const v of [proximity(s, s, e), early, late, insideEarly, insideLate]) {
    assert.ok(v >= 0 && v <= 1);
  }
  assert.equal(proximity(s, s, s), 0, 'a zero-length window yields no proximity, not NaN');
});

// ---------------------------------------------------------------------------
// Sensitivity is a coarse VISIBLE control, and borderline stays browsable
// ---------------------------------------------------------------------------

test('the sensitivity chip moves the BAR, and borderline candidates stay browsable', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 14, endDate: '2026-05-20' });
  for (let i = 1; i <= 20; i++) seedPost(db, plus('2026-05-20', -i));

  const strict = loadDrivers(A1, { now: NOW, profile: 'strict' });
  const exploratory = loadDrivers(A1, { now: NOW, profile: 'exploratory' });

  const countAll = (r) => (r.rises || []).reduce((s, x) => s + x.candidates.length, 0);
  assert.ok(countAll(exploratory) >= countAll(strict),
    'a wider sensitivity can only ever show at least as much');

  for (const res of [strict, exploratory]) {
    if (res.unavailable) continue;
    for (const rise of res.rises) {
      for (const c of rise.borderline) {
        assert.ok(c.confidence < res.profile.minConfidence);
        assert.ok(c.confidence >= res.profile.borderlineFloor,
          'a candidate between the floor and the bar is BROWSABLE, never silently dropped');
      }
    }
  }
  closeDatabase();
});

test("profile:'all' returns every sensitivity from one series read", () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 14, endDate: '2026-05-20' });
  seedPost(db, '2026-05-18');

  const res = loadDrivers(A1, { now: NOW, profile: 'all' });
  assert.equal(res.profile, null);
  assert.deepEqual(Object.keys(res.byProfile).sort(), [...PROFILE_IDS].sort());
  for (const id of PROFILE_IDS) {
    assert.ok(res.byProfile[id], `${id} slice missing`);
    assert.equal(typeof res.byProfile[id].intervalsExamined, 'number');
    assert.equal(res.profiles[id].id, id);
  }
  // Same-metric determinism: an individually-requested profile matches its slice.
  const one = loadDrivers(A1, { now: NOW, profile: 'balanced' });
  assert.equal(one.rises.length, res.byProfile.balanced.rises.length);
  closeDatabase();
});

test('confidence is PROFILE-STABLE: widening the sensitivity never inflates a candidate', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 14, endDate: '2026-05-20' });
  for (let i = 1; i <= 10; i++) seedPost(db, plus('2026-05-20', -i));

  const res = loadDrivers(A1, { now: NOW, profile: 'all' });
  const idx = (slice) => {
    const m = new Map();
    for (const r of slice.rises || []) {
      for (const c of r.candidates.concat(r.borderline)) m.set(`${r.windowEnd}|${c.kind}|${c.id}`, c);
    }
    return m;
  };
  const a = idx(res.byProfile.strict);
  const b = idx(res.byProfile.exploratory);
  let compared = 0;
  for (const [k, c] of a) {
    if (!b.has(k)) continue;
    compared++;
    // The magnitude facet's floor is the profile's own rise bar, so a stricter
    // profile can only ever score a candidate LOWER — never higher. What must
    // not happen is the reverse: a wider net making the same evidence look better.
    assert.ok(b.get(k).confidence >= c.confidence - 1e-9,
      `candidate ${k} scored ${c.confidence} strict vs ${b.get(k).confidence} exploratory`);
  }
  assert.ok(compared > 0, 'the fixture must share at least one candidate across profiles');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Gap buckets + normalization helpers
// ---------------------------------------------------------------------------

test('_gapBucket separates the cadences that must not share a distribution', () => {
  assert.equal(_gapBucket(1), '1d');
  assert.equal(_gapBucket(3), '2-3d');
  assert.equal(_gapBucket(7), '4-7d');
  assert.equal(_gapBucket(12), '8-14d');
  assert.equal(_gapBucket(30), '15-30d');
  assert.equal(_gapBucket(103), '31d+', "Delia's real 103-day gap has a home");
});

test('_normalizeTitle strips the decoration a real release title carries', () => {
  assert.equal(_normalizeTitle('Middle of Nowhere (Live)'), 'middle of nowhere');
  assert.equal(_normalizeTitle('Sweet — Goodbye [Remastered]'), 'sweet goodbye');
  assert.equal(_normalizeTitle(null), '');
});

// ---------------------------------------------------------------------------
// Determinism + never-throws
// ---------------------------------------------------------------------------

test('loadDrivers is deterministic for identical inputs and never throws on junk', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 14, endDate: '2026-05-20' });
  seedPost(db, '2026-05-18');

  const a = loadDrivers(A1, { now: NOW, profile: 'balanced' });
  const b = loadDrivers(A1, { now: NOW, profile: 'balanced' });
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

  assert.doesNotThrow(() => loadDrivers(A1, { metricKey: 'nope', profile: 'nope', now: 'nope' }));
  assert.doesNotThrow(() => loadDrivers('not-an-account'));
  assert.doesNotThrow(() => loadDrivers(null));
  closeDatabase();
});

test('every result carries the timeBasis disclosure — Central day basis (D13)', () => {
  const db = freshDb();
  seedAccount(db); seedPlatform(db, 'spotify', 'spotify');
  seedSpikeSeries(db, { baselineIntervals: 14, endDate: '2026-05-20' });
  const res = loadDrivers(A1, { now: NOW, profile: 'balanced' });
  assert.equal(res.timeBasis.basis, 'central-day'); // 2026-09-27 optimize-16 D13
  assert.equal(res.timeBasis.uncertaintyDays, 0); // 2026-09-27 optimize-16 D13: one Central basis
  closeDatabase();
});
