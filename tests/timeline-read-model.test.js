'use strict';

// Timeline read model tests (S3-T0, DESIGN-SPEC §4.2 / §5 "timeline
// composition — thin").
//
// Exercises loadTimeline(accountId, { startIso, endIso, now? }) from
// timeline-read-model.js. Covers:
//   - EMPTY on missing DB / missing account / malformed window
//   - seeded fixtures per lane (posts/releases/pitching/milestones/imports/goals)
//   - exact window filtering (boundary dates in/out)
//   - eventsByDay counts + engagement-heat parity with the calendar
//     adapter's dayMetricRaw() formula on the same seed
//   - determinism under an injected `now` (now doesn't affect the window)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-read-model-'));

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
const { loadTimeline, EMPTY } = require('../electron/v2/read-models/timeline-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `timeline-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-01T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-000000tline1';

function seedAccount(db, id = A1, name = 'Timeline Artist') {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

let _postCounter = 0;
function seedPost(db, accountId, platformKey, basePlatform, publishedAt, metrics = {}, caption = null) {
  _postCounter++;
  const ext = `${platformKey}-${_postCounter}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, 'post', ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, ext, `ck-${ext}`, caption, publishedAt, NOW);
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
  `).run(
    info.lastInsertRowid, NOW,
    metrics.likes != null ? metrics.likes : null,
    metrics.comments != null ? metrics.comments : null,
    metrics.views != null ? metrics.views : null,
  );
  return info.lastInsertRowid;
}

let _relCounter = 0;
function seedRelease(db, accountId, title, releaseDate, releaseType = 'single') {
  _relCounter++;
  const id = `bbbbbbbb-0000-0000-0000-${String(_relCounter).padStart(12, '0')}`;
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseType, releaseDate, `ck-${title.toLowerCase().replace(/\s+/g, '-')}-${_relCounter}`, NOW, NOW);
  return id;
}

function seedMilestone(db, accountId, id, date, label) {
  db.prepare(`
    INSERT INTO milestones (id, account_id, milestone_date, label, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, accountId, date, label, NOW);
}

let _pitchCounter = 0;
function seedPitchSubmission(db, accountId, { status = 'pending', platformKey = 'groover', curatorName = 'Curator', trackTitle = 'Track A', datePitched = null, dateResolved = null }) {
  _pitchCounter++;
  const info = db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, pitch_type, credits, curator_name, playlist_name,
       track_title, date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, ?, 'playlist', 0, ?, 'Chill Vibes', ?, ?, ?, ?, 'extension', '{}')
  `).run(accountId, platformKey, curatorName, trackTitle, datePitched, dateResolved, status);
  return info.lastInsertRowid;
}

let _eventCounter = 0;
function seedPitchStatusEvent(db, accountId, { platformKey = 'groover', trackTitle = 'Track A', curatorName = 'Curator', oldStatus = 'pending', newStatus = 'accepted', occurredAt }) {
  _eventCounter++;
  const id = `pse-${_eventCounter}`;
  db.prepare(`
    INSERT INTO pitch_status_events
      (id, account_id, platform_key, track_title, playlist_name, curator_name,
       old_status, new_status, occurred_at, seen, payload_json)
    VALUES (?, ?, ?, ?, 'Chill Vibes', ?, ?, ?, ?, 0, '{}')
  `).run(id, accountId, platformKey, trackTitle, curatorName, oldStatus, newStatus, occurredAt);
  return id;
}

function seedStreamImport(db, accountId, service, createdAt) {
  const id = `imp-${accountId}-${service}-${createdAt}`;
  db.prepare(`
    INSERT INTO stream_imports (id, account_id, service, row_count, created_at)
    VALUES (?, ?, ?, 10, ?)
  `).run(id, accountId, service, createdAt);
  return id;
}

let _runCounter = 0;
function seedScrapeRun(db, accountId, platformKey, basePlatform, startedAt, status = 'success') {
  _runCounter++;
  const id = `run-${_runCounter}`;
  db.prepare(`
    INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, ?, ?, 'dashboard', ?, ?, '{}')
  `).run(id, accountId, platformKey, basePlatform, status, startedAt);
  return id;
}

function seedGoal(db, accountId, { type = 'metric_target', title = 'Reach 10k', windowUnit = 'deadline', windowAnchor, status = 'active' }) {
  db.prepare(`INSERT INTO goals
    (account_id, type, title, target, window_unit, window_anchor, marker, platform, metric_key, status, created_at, payload_json)
    VALUES (?,?,?,10000,?,?,'','','followers',?,?,'{}')`)
    .run(accountId, type, title, windowUnit, windowAnchor, status, NOW);
}

// ---------------------------------------------------------------------------
// EMPTY / missing states
// ---------------------------------------------------------------------------

test('timeline: no DB bootstrapped → EMPTY spread', () => {
  closeDatabase();
  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.deepEqual(res.window, EMPTY.window);
  assert.deepEqual(res.lanes, EMPTY.lanes);
  assert.deepEqual(res.eventsByDay, {});
  assert.deepEqual(res.honesty.basedOn, []);
});

test('timeline: missing/unknown accountId → EMPTY spread', () => {
  freshDb();
  const res = loadTimeline('aaaaaaaa-0000-0000-0000-00000000miss', { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.deepEqual(res.lanes.posts, []);
  assert.deepEqual(res.lanes.releases, []);
  assert.deepEqual(res.eventsByDay, {});
  closeDatabase();
});

test('timeline: missing startIso/endIso → EMPTY spread (never an unbounded load)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  assert.deepEqual(loadTimeline(A1).lanes, EMPTY.lanes);
  assert.deepEqual(loadTimeline(A1, {}).lanes, EMPTY.lanes);
  assert.deepEqual(loadTimeline(A1, { startIso: '2026-06-01' }).lanes, EMPTY.lanes);
  assert.deepEqual(loadTimeline(A1, { endIso: '2026-06-30' }).lanes, EMPTY.lanes);
  closeDatabase();
});

test('timeline: startIso after endIso → EMPTY spread', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = loadTimeline(A1, { startIso: '2026-06-30', endIso: '2026-06-01' });
  assert.deepEqual(res.lanes, EMPTY.lanes);
  closeDatabase();
});

test('timeline: empty account (no data at all) → honest empty lanes, no throw', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.deepEqual(res.lanes.posts, []);
  assert.deepEqual(res.lanes.releases, []);
  assert.deepEqual(res.lanes.pitching, []);
  assert.deepEqual(res.lanes.milestones, []);
  assert.deepEqual(res.lanes.imports, []);
  assert.deepEqual(res.lanes.goals, []);
  assert.deepEqual(res.eventsByDay, {});
  assert.deepEqual(res.honesty.basedOn, []);
  assert.equal(res.window.startIso, '2026-06-01');
  assert.equal(res.window.endIso, '2026-06-30');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Seeded fixtures per lane
// ---------------------------------------------------------------------------

test('timeline: posts lane surfaces a social post inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T09:00:00.000Z', { likes: 10, comments: 2, views: 500 }, 'A reel');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.posts.length, 1);
  const p = res.lanes.posts[0];
  assert.equal(p.platform, 'instagram');
  assert.equal(p.basePlatform, 'instagram');
  assert.equal(p.date, '2026-06-15T09:00:00.000Z');
  assert.equal(p.title, 'A reel');
  assert.equal(p.views, 500);
  assert.ok(res.honesty.basedOn.includes('posts'));
  closeDatabase();
});

test('timeline: posts lane EXCLUDES streaming-catalog base platforms (spotify/youtubemusic)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'spotify', 'spotify', '2026-06-15T09:00:00.000Z', { views: 1000 }, 'Track catalog row');
  seedPost(db, A1, 'youtubemusic', 'youtubemusic', '2026-06-16T09:00:00.000Z', { views: 2000 }, 'Track catalog row 2');
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-17T09:00:00.000Z', { likes: 5 }, 'Real post');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.posts.length, 1);
  assert.equal(res.lanes.posts[0].basePlatform, 'instagram');
  closeDatabase();
});

test('timeline: releases lane surfaces a release inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db, A1, 'Glass', '2026-06-10', 'single');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.releases.length, 1);
  assert.equal(res.lanes.releases[0].title, 'Glass');
  assert.equal(res.lanes.releases[0].date, '2026-06-10');
  assert.equal(res.lanes.releases[0].releaseType, 'single');
  assert.ok(res.honesty.basedOn.includes('releases'));
  closeDatabase();
});

test('timeline: pitching lane covers submitted + accepted/rejected, SUBMISSION-PREFERRED on a matched resolution (S3 F7)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  // A submitted pitch inside the window.
  seedPitchSubmission(db, A1, { status: 'pending', trackTitle: 'Track A', curatorName: 'Curator A', datePitched: '2026-06-05' });

  // A pitch that later gets a status-event transition (accepted). Its own
  // date_pitched falls BEFORE the window so only its resolution lands. Per
  // F7 (submission-preferred), the matching status event is SUPPRESSED and
  // the SUBMISSION emits instead, dated on its own date_resolved (not the
  // event's occurred_at) — the submission's resolution date is ground truth.
  seedPitchSubmission(db, A1, { status: 'accepted', trackTitle: 'Track B', curatorName: 'Curator B', datePitched: '2026-05-15', dateResolved: '2026-06-12' });
  seedPitchStatusEvent(db, A1, { trackTitle: 'Track B', curatorName: 'Curator B', oldStatus: 'pending', newStatus: 'accepted', occurredAt: '2026-06-12T00:00:00.000Z' });

  // A pitch resolved WITHOUT a matching status-event row (e.g. resolved
  // during the initial import) → emits from its own date_resolved same as
  // any other resolved submission (no separate "fallback" path needed).
  seedPitchSubmission(db, A1, { status: 'rejected', trackTitle: 'Track C', curatorName: 'Curator C', datePitched: '2026-05-20', dateResolved: '2026-06-20' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const kinds = res.lanes.pitching.map((p) => p.kind).sort();
  assert.deepEqual(kinds, ['accepted', 'rejected', 'submitted']);
  const submitted = res.lanes.pitching.find((p) => p.kind === 'submitted');
  assert.equal(submitted.trackTitle, 'Track A');
  assert.equal(submitted.date, '2026-06-05');
  const accepted = res.lanes.pitching.find((p) => p.kind === 'accepted');
  assert.equal(accepted.trackTitle, 'Track B');
  // F7: dated on the SUBMISSION's date_resolved, not the event's occurred_at —
  // and the event itself must NOT also appear (exactly one 'accepted' marker).
  assert.equal(accepted.date, '2026-06-12');
  assert.ok(accepted.id.startsWith('resolved:'), 'emitted from the submission (id prefix "resolved:"), not the suppressed event');
  const rejected = res.lanes.pitching.find((p) => p.kind === 'rejected');
  assert.equal(rejected.trackTitle, 'Track C');
  assert.equal(rejected.date, '2026-06-20');
  assert.ok(res.honesty.basedOn.includes('pitching'));
  closeDatabase();
});

test('timeline: pitching lane never double-emits a resolution covered by a status event (event suppressed)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitchSubmission(db, A1, { status: 'accepted', trackTitle: 'Track B', curatorName: 'Curator B', datePitched: '2026-06-01', dateResolved: '2026-06-12' });
  seedPitchStatusEvent(db, A1, { trackTitle: 'Track B', curatorName: 'Curator B', oldStatus: 'pending', newStatus: 'accepted', occurredAt: '2026-06-12T00:00:00.000Z' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const accepted = res.lanes.pitching.filter((p) => p.kind === 'accepted' && p.trackTitle === 'Track B');
  assert.equal(accepted.length, 1);
  // The single marker must be the SUBMISSION (id prefix 'resolved:'), not the
  // suppressed event (id prefix 'event:').
  assert.ok(accepted[0].id.startsWith('resolved:'));
  closeDatabase();
});

test('timeline: pitching lane — live date-skew pattern: submission 7/1 + lagging event 7/6, same resolution → ONE marker on 7/1 (S3 F7)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // The live pattern the audit flagged: the status-event notification can lag
  // the true resolution by up to 5 days. Submission resolves 7/1; the event
  // notification arrives 7/6. Per F7 these describe the SAME resolution —
  // exactly one marker, dated on the submission's 7/1.
  seedPitchSubmission(db, A1, { status: 'accepted', trackTitle: 'Skew Track', curatorName: 'Skew Curator', datePitched: '2026-06-01', dateResolved: '2026-07-01' });
  seedPitchStatusEvent(db, A1, { trackTitle: 'Skew Track', curatorName: 'Skew Curator', oldStatus: 'pending', newStatus: 'accepted', occurredAt: '2026-07-06T00:00:00.000Z' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-07-31' });
  const markers = res.lanes.pitching.filter((p) => p.kind === 'accepted' && p.trackTitle === 'Skew Track');
  assert.equal(markers.length, 1, 'exactly one marker for the skewed submission+event pair');
  assert.equal(markers[0].date, '2026-07-01', 'dated on the submission resolution date, not the lagging event date');
  closeDatabase();
});

test('timeline: pitching lane — two DISTINCT resolutions sharing an identity key (different status) BOTH emit on their own dates (S3 F7)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // Same track/curator/platform, but genuinely different outcomes recorded on
  // different dates (e.g. re-pitched and resolved differently the second
  // time) — these must NOT collapse into one marker; each status is its own
  // identity key (platform, track, curator, status).
  seedPitchSubmission(db, A1, { status: 'rejected', trackTitle: 'Re-pitched Track', curatorName: 'Curator X', datePitched: '2026-05-01', dateResolved: '2026-06-05' });
  const secondId = seedPitchSubmission(db, A1, { status: 'accepted', trackTitle: 'Re-pitched Track', curatorName: 'Curator X', datePitched: '2026-06-10', dateResolved: '2026-06-20' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const rejected = res.lanes.pitching.filter((p) => p.kind === 'rejected' && p.trackTitle === 'Re-pitched Track');
  const accepted = res.lanes.pitching.filter((p) => p.kind === 'accepted' && p.trackTitle === 'Re-pitched Track');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].date, '2026-06-05');
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].date, '2026-06-20');
  closeDatabase();
});

test('timeline: pitching lane — rows with null track_title/curator_name are never matched, always emit from their own source (S3 F7 rule a)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // A status event AND a submission-resolution that would otherwise share an
  // identity key, EXCEPT the curator_name is null on both — rule (a) says a
  // null track_title/curator_name never enters the coverage map, so NEITHER
  // suppresses the other; both emit independently.
  seedPitchSubmission(db, A1, { status: 'accepted', trackTitle: 'No Curator Track', curatorName: null, datePitched: '2026-06-01', dateResolved: '2026-06-10' });
  seedPitchStatusEvent(db, A1, { trackTitle: 'No Curator Track', curatorName: null, oldStatus: 'pending', newStatus: 'accepted', occurredAt: '2026-06-11T00:00:00.000Z' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const accepted = res.lanes.pitching.filter((p) => p.kind === 'accepted' && p.trackTitle === 'No Curator Track');
  assert.equal(accepted.length, 2, 'both the submission and the event emit — null curator_name is never matchable');
  const dates = accepted.map((p) => p.date).sort();
  assert.deepEqual(dates, ['2026-06-10', '2026-06-11T00:00:00.000Z']);
  closeDatabase();
});

test('timeline: pitching lane — exact-duplicate status events (same identity + day + status) collapse to ONE marker (S3 F7 rule d)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // Two status-event rows for the same track/curator/status on the SAME day
  // (e.g. a re-delivered notification) with no matching submission-resolution
  // — rule (d) collapses them to one marker.
  seedPitchStatusEvent(db, A1, { trackTitle: 'Dup Track', curatorName: 'Dup Curator', oldStatus: 'pending', newStatus: 'accepted', occurredAt: '2026-06-15T09:00:00.000Z' });
  seedPitchStatusEvent(db, A1, { trackTitle: 'Dup Track', curatorName: 'Dup Curator', oldStatus: 'pending', newStatus: 'accepted', occurredAt: '2026-06-15T14:00:00.000Z' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const accepted = res.lanes.pitching.filter((p) => p.kind === 'accepted' && p.trackTitle === 'Dup Track');
  assert.equal(accepted.length, 1, 'duplicate same-day same-status events collapse to one marker');
  closeDatabase();
});

test('timeline: milestones lane surfaces a milestone inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedMilestone(db, A1, 'ms-1', '2026-06-20', 'Signed to a label');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.milestones.length, 1);
  assert.equal(res.lanes.milestones[0].label, 'Signed to a label');
  assert.equal(res.lanes.milestones[0].date, '2026-06-20');
  assert.ok(res.honesty.basedOn.includes('milestones'));
  closeDatabase();
});

test('timeline: imports lane collapses CSV imports + scrape runs to one row per import/run day-event', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // Two Spotify CSV imports on the SAME day → one 'csv' marker for that day.
  seedStreamImport(db, A1, 'spotify', '2026-06-05T08:00:00.000Z');
  seedStreamImport(db, A1, 'spotify', '2026-06-05T20:00:00.000Z');
  // A successful scrape run on a different day.
  seedScrapeRun(db, A1, 'instagram', 'instagram', '2026-06-10T09:00:00.000Z', 'success');
  // A FAILED scrape run should not surface as an import event.
  seedScrapeRun(db, A1, 'tiktok', 'tiktok', '2026-06-11T09:00:00.000Z', 'failed');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.imports.length, 2);
  const csvEvent = res.lanes.imports.find((e) => e.kind === 'csv');
  assert.equal(csvEvent.date, '2026-06-05');
  assert.equal(csvEvent.service, 'spotify');
  const scrapeEvent = res.lanes.imports.find((e) => e.kind === 'scrape');
  assert.equal(scrapeEvent.date, '2026-06-10');
  assert.equal(scrapeEvent.platform, 'instagram');
  assert.ok(res.honesty.basedOn.includes('imports'));
  closeDatabase();
});

test('timeline: goals lane surfaces an active goal anchored inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedGoal(db, A1, { type: 'metric_target', title: 'Reach 10k followers', windowUnit: 'deadline', windowAnchor: '2026-06-25' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.goals.length, 1);
  assert.equal(res.lanes.goals[0].title, 'Reach 10k followers');
  assert.equal(res.lanes.goals[0].date, '2026-06-25');
  assert.equal(res.lanes.goals[0].type, 'metric_target');
  assert.equal(res.lanes.goals[0].status, 'active');
  assert.ok(res.honesty.basedOn.includes('goals'));
  closeDatabase();
});

test('timeline: archived goals are excluded from the lane', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedGoal(db, A1, { windowAnchor: '2026-06-25', status: 'archived' });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.lanes.goals.length, 0);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Window filtering — exact boundary dates in/out
// ---------------------------------------------------------------------------

test('timeline: window filtering is exact — boundary dates are INCLUDED, outside dates are EXCLUDED', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  // Exactly on the start boundary (inclusive).
  seedRelease(db, A1, 'On Start', '2026-06-01');
  // Exactly on the end boundary (inclusive).
  seedRelease(db, A1, 'On End', '2026-06-30');
  // One day before the window (excluded).
  seedRelease(db, A1, 'Before Window', '2026-05-31');
  // One day after the window (excluded).
  seedRelease(db, A1, 'After Window', '2026-07-01');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const titles = res.lanes.releases.map((r) => r.title).sort();
  assert.deepEqual(titles, ['On End', 'On Start']);
  closeDatabase();
});

test('S3 F8: a post published TODAY at noon UTC is included when endIso is the end-of-day instant (adapter seam contract)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-30T12:00:00.000Z', { likes: 5, comments: 1 }, 'Noon post');

  // The FIXED adapter contract: endIso is an end-of-day instant, not a bare
  // date. With the bare-date form ('2026-06-30' → 00:00:00Z), this same post
  // would have been EXCLUDED (12:00Z > 00:00:00Z) — the exact bug F8 flagged.
  const withEndOfDay = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30T23:59:59.999Z' });
  assert.equal(withEndOfDay.lanes.posts.length, 1, 'noon-UTC post is IN when endIso is end-of-day');

  const withBareDate = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(withBareDate.lanes.posts.length, 0, 'documents the bare-date bug this adapter fix avoids — the read model itself is a pure window-honorer, so a caller-supplied bare date still truncates');
  closeDatabase();
});

test('timeline: narrowing the window drops events that fall outside it', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedMilestone(db, A1, 'ms-1', '2026-06-05', 'Early milestone');
  seedMilestone(db, A1, 'ms-2', '2026-06-25', 'Late milestone');

  const wide = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(wide.lanes.milestones.length, 2);

  const narrow = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-10' });
  assert.equal(narrow.lanes.milestones.length, 1);
  assert.equal(narrow.lanes.milestones[0].id, 'ms-1');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// eventsByDay counts + engagement-heat parity
// ---------------------------------------------------------------------------

test('timeline: eventsByDay counts one entry per lane event on its day', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T09:00:00.000Z', { likes: 3, comments: 1 });
  seedRelease(db, A1, 'Glass', '2026-06-15');
  seedMilestone(db, A1, 'ms-1', '2026-06-15', 'Same-day milestone');

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const day = res.eventsByDay['2026-06-15'];
  assert.ok(day, 'day bucket should exist');
  assert.equal(day.counts.posts, 1);
  assert.equal(day.counts.releases, 1);
  assert.equal(day.counts.milestones, 1);
  assert.equal(day.counts.pitching, 0);
  assert.equal(day.counts.imports, 0);
  assert.equal(day.counts.goals, 0);
  closeDatabase();
});

test('timeline: eventsByDay engagementTotal = likes + comments (the calendar adapter dayMetricRaw formula), honest null when no post carries a value', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // Day with two posts, both carrying likes/comments.
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T09:00:00.000Z', { likes: 10, comments: 2 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T11:00:00.000Z', { likes: 5, comments: 1 });
  // Day with a post carrying NO likes/comments reading at all (never-scraped).
  seedPost(db, A1, 'tiktok', 'tiktok', '2026-06-16T09:00:00.000Z', {});

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.eventsByDay['2026-06-15'].engagementTotal, 18); // (10+2)+(5+1)
  assert.equal(res.eventsByDay['2026-06-16'].engagementTotal, null); // honest — never fabricate a 0 day
  closeDatabase();
});

test('timeline: eventsByDay engagementTotal treats a genuine 0 likes/comments as real data, not absence', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T09:00:00.000Z', { likes: 0, comments: 0 });

  const res = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.equal(res.eventsByDay['2026-06-15'].engagementTotal, 0);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Determinism under an injected `now`
// ---------------------------------------------------------------------------

test('timeline: result is deterministic and independent of injected `now` (window bounds are caller state, not wall-clock)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T09:00:00.000Z', { likes: 3, comments: 1 });
  seedRelease(db, A1, 'Glass', '2026-06-10');

  const a = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30', now: '2026-06-01T00:00:00.000Z' });
  const b = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30', now: '2099-01-01T00:00:00.000Z' });
  assert.deepEqual(a.lanes, b.lanes);
  assert.deepEqual(a.eventsByDay, b.eventsByDay);
  closeDatabase();
});

test('timeline: repeated calls with the same window return identical output', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-15T09:00:00.000Z', { likes: 3, comments: 1 });
  seedRelease(db, A1, 'Glass', '2026-06-10');
  seedMilestone(db, A1, 'ms-1', '2026-06-05', 'M');

  const a = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  const b = loadTimeline(A1, { startIso: '2026-06-01', endIso: '2026-06-30' });
  assert.deepEqual(a, b);
  closeDatabase();
});
