'use strict';

// Equivalence coverage for the SQL candidate windows in timeline-read-model.
// The old implementation fetched each lane for the account and applied this
// inclusive millisecond predicate in JS. SQL now narrows by indexed calendar
// day, while the read model keeps this predicate as the exact authority for
// mixed bare-date/full-ISO storage and instant boundaries.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-window-predicates-'));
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
} catch (_) { /* electron-log is optional in the node test process */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadTimeline } = require('../electron/v2/read-models/timeline-read-model');

const ACCOUNT = 'aaaaaaaa-0000-0000-0000-000000tw001';
const NOW = '2026-06-01T10:00:00.000Z';
const START = '2026-06-10T00:00:00.000Z';
const END = '2026-06-20T23:59:59.999Z';
const BOUNDARIES = [
  { key: 'before', instant: '2026-06-09T23:59:59.999Z', inside: false },
  { key: 'at-start', instant: '2026-06-10T00:00:00.000Z', inside: true },
  { key: 'inside', instant: '2026-06-15T12:34:56.000Z', inside: true },
  { key: 'at-end', instant: END, inside: true },
  { key: 'after', instant: '2026-06-21T00:00:00.000Z', inside: false },
];
let setupCounter = 0;

function oldMs(value) {
  if (!value) return NaN;
  const input = String(value).length <= 10 ? `${value}T00:00:00Z` : value;
  return new Date(input).getTime();
}

function oldInWindow(value) {
  const ms = oldMs(value);
  return Number.isFinite(ms) && ms >= oldMs(START) && ms <= oldMs(END);
}

function day(value) {
  return value.slice(0, 10);
}

function addEvent(expected, date, lane) {
  const key = day(date);
  if (!expected.eventsByDay[key]) {
    expected.eventsByDay[key] = {
      counts: { posts: 0, releases: 0, pitching: 0, milestones: 0, imports: 0, goals: 0 },
      engagementTotal: null,
    };
  }
  expected.eventsByDay[key].counts[lane] += 1;
}

function seedAccount(db) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(ACCOUNT, 'Window Artist', NOW, NOW);
}

function seedPost(db, key, publishedAt) {
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, 'instagram', 'instagram', ?, ?, 'post', ?, ?, ?, '{}')
  `).run(ACCOUNT, `post-${key}`, `post-${key}`, `post-${key}`, publishedAt, NOW);
  return {
    id: info.lastInsertRowid,
    externalPostId: `post-${key}`,
    platform: 'instagram',
    basePlatform: 'instagram',
    date: publishedAt,
    title: `post-${key}`,
    views: null,
    postType: 'post',
  };
}

function seedRelease(db, key, releaseDate) {
  const id = `release-${key}`;
  db.prepare(`
    INSERT INTO releases
      (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, ACCOUNT, `release-${key}`, releaseDate, `release-${key}`, NOW, NOW);
  return { id, title: `release-${key}`, date: releaseDate, releaseType: 'single' };
}

function seedPitch(db, key, datePitched, dateResolved = null) {
  const status = dateResolved ? 'accepted' : 'pending';
  const info = db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, pitch_type, credits, curator_name, playlist_name,
       track_title, date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, 'groover', 'playlist', 0, ?, 'Playlist', ?, ?, ?, ?, 'extension', '{}')
  `).run(ACCOUNT, `curator-${key}`, `pitch-${key}`, datePitched, dateResolved, status);
  return { id: info.lastInsertRowid, datePitched, dateResolved, status, key };
}

function seedStatusEvent(db, key, occurredAt) {
  const id = `event-${key}`;
  db.prepare(`
    INSERT INTO pitch_status_events
      (id, account_id, platform_key, track_title, playlist_name, curator_name,
       old_status, new_status, occurred_at, seen, payload_json)
    VALUES (?, ?, 'groover', ?, 'Playlist', ?, 'pending', 'accepted', ?, 0, '{}')
  `).run(id, ACCOUNT, `event-${key}`, `curator-event-${key}`, occurredAt);
  return id;
}

function seedMilestone(db, key, milestoneDate) {
  const id = `milestone-${key}`;
  db.prepare(`
    INSERT INTO milestones (id, account_id, milestone_date, label, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, ACCOUNT, milestoneDate, `milestone-${key}`, NOW);
  return { id, date: milestoneDate, label: `milestone-${key}` };
}

function seedImport(db, key, createdAt) {
  const id = `import-row-${key}`;
  db.prepare(`
    INSERT INTO stream_imports (id, account_id, service, row_count, created_at)
    VALUES (?, ?, 'spotify', 1, ?)
  `).run(id, ACCOUNT, createdAt);
  return { id: `import:${day(createdAt)}:spotify`, date: day(createdAt), kind: 'csv', service: 'spotify', provenance: 'stream_imports' };
}

function seedScrape(db, key, startedAt) {
  const id = `scrape-row-${key}`;
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, 'instagram', 'instagram', 'dashboard', 'success', ?, '{}')
  `).run(id, ACCOUNT, startedAt);
  return { id: `scrape:${day(startedAt)}:instagram`, date: day(startedAt), kind: 'scrape', platform: 'instagram', provenance: 'scrape_runs' };
}

function seedGoal(db, key, windowAnchor) {
  const info = db.prepare(`
    INSERT INTO goals
      (account_id, type, title, target, window_unit, window_anchor, marker, platform,
       metric_key, status, created_at, payload_json)
    VALUES (?, 'metric_target', ?, 10, 'deadline', ?, '', '', 'followers', 'active', ?, '{}')
  `).run(ACCOUNT, `goal-${key}`, windowAnchor, NOW);
  return { id: info.lastInsertRowid, date: windowAnchor, title: `goal-${key}`, type: 'metric_target', status: 'active' };
}

function setup() {
  closeDatabase();
  setupCounter++;
  bootstrap(path.join(TEST_BASE, `window-equivalence-${setupCounter}.sqlite`));
  const db = getDb();
  seedAccount(db);
  const expected = {
    window: { startIso: START, endIso: END },
    lanes: { posts: [], releases: [], pitching: [], milestones: [], imports: [], goals: [] },
    eventsByDay: {},
    honesty: { basedOn: ['posts', 'releases', 'pitching', 'milestones', 'imports', 'goals'], windowClamped: false },
  };

  for (const boundary of BOUNDARIES) {
    const post = seedPost(db, boundary.key, boundary.instant);
    if (boundary.inside) {
      expected.lanes.posts.push(post);
      addEvent(expected, post.date, 'posts');
    }

    const releaseDate = day(boundary.instant);
    const release = seedRelease(db, boundary.key, releaseDate);
    if (oldInWindow(release.date)) {
      expected.lanes.releases.push(release);
      addEvent(expected, release.date, 'releases');
    }

    const submitted = seedPitch(db, `submitted-${boundary.key}`, boundary.instant);
    if (oldInWindow(submitted.datePitched)) {
      const event = {
        id: `submitted:${submitted.id}`,
        kind: 'submitted',
        date: submitted.datePitched,
        platform: 'groover',
        trackTitle: `pitch-submitted-${boundary.key}`,
        curator: `curator-submitted-${boundary.key}`,
      };
      expected.lanes.pitching.push(event);
      addEvent(expected, event.date, 'pitching');
    }

    const resolved = seedPitch(db, `resolved-${boundary.key}`, null, boundary.instant);
    if (oldInWindow(resolved.dateResolved)) {
      const event = {
        id: `resolved:${resolved.id}`,
        kind: 'accepted',
        date: resolved.dateResolved,
        platform: 'groover',
        trackTitle: `pitch-resolved-${boundary.key}`,
        curator: `curator-resolved-${boundary.key}`,
      };
      expected.lanes.pitching.push(event);
      addEvent(expected, event.date, 'pitching');
    }

    const statusEventId = seedStatusEvent(db, boundary.key, boundary.instant);
    if (oldInWindow(boundary.instant)) {
      const event = {
        id: `event:${statusEventId}`,
        kind: 'accepted',
        date: boundary.instant,
        platform: 'groover',
        trackTitle: `event-${boundary.key}`,
        curator: `curator-event-${boundary.key}`,
      };
      expected.lanes.pitching.push(event);
      addEvent(expected, event.date, 'pitching');
    }

    const milestoneDate = releaseDate;
    const milestone = seedMilestone(db, boundary.key, milestoneDate);
    if (oldInWindow(milestone.date)) {
      expected.lanes.milestones.push(milestone);
      addEvent(expected, milestone.date, 'milestones');
    }

    const imported = seedImport(db, boundary.key, boundary.instant);
    if (oldInWindow(boundary.instant)) {
      expected.lanes.imports.push(imported);
      addEvent(expected, imported.date, 'imports');
    }
    const scraped = seedScrape(db, boundary.key, boundary.instant);
    if (oldInWindow(boundary.instant)) {
      expected.lanes.imports.push(scraped);
      addEvent(expected, scraped.date, 'imports');
    }

    const goal = seedGoal(db, boundary.key, releaseDate);
    if (oldInWindow(goal.date)) {
      expected.lanes.goals.push(goal);
      addEvent(expected, goal.date, 'goals');
    }
  }

  // Nullable date rows are not candidates under the documented old predicate.
  seedPost(db, 'null-date', null);
  seedRelease(db, 'null-date', null);
  seedPitch(db, 'null-submitted', null);
  seedPitch(db, 'null-resolved', null, null);

  expected.lanes.pitching.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const rank = (id) => id.startsWith('submitted:') ? 0 : id.startsWith('event:') ? 1 : 2;
    return rank(a.id) - rank(b.id);
  });
  return { db, expected };
}

test('timeline SQL windows are byte-equivalent to inclusive old JS semantics for every lane', () => {
  const { expected } = setup();
  const actual = loadTimeline(ACCOUNT, { startIso: START, endIso: END });
  assert.deepEqual(actual, expected);
  closeDatabase();
});

test('posts window predicate uses the account/published_at index', () => {
  const { db } = setup();
  const plan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT p.id
      FROM posts p
     WHERE p.account_id = ?
       AND p.published_at IS NOT NULL
       AND p.published_at >= ?
       AND p.published_at <= ?
       AND p.base_platform NOT IN (?, ?)
  `).all(ACCOUNT, '2026-06-10', '2026-06-20T23:59:59.999Z', 'spotify', 'youtubemusic');
  const details = plan.map((row) => row.detail).join('\n');
  assert.match(details, /SEARCH p USING INDEX idx_posts_account_published/);
  assert.doesNotMatch(details, /SCAN p/);
  closeDatabase();
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* closeDatabase is best-effort during teardown */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best-effort cleanup */ }
});

// Regression pin for the read-model-audit BLOCKER (2026-08-31): the live DB
// stores a THIRD date representation in pitch_submissions.date_resolved —
// human-format strings like "Jun 15, 2026" written when parseDateToISO
// returned null. A lexical SQL window predicate silently rejects them
// (measured: 58 of 867 lifetime pitching markers lost). The pitching lane
// must therefore stay on the JS _inWindow filter, which parses them fine.
test('pitching lane keeps human-format date_resolved rows (no lexical SQL predicate)', () => {
  const db = setup().db || getDb();
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, pitch_type, credits, curator_name, playlist_name,
       track_title, date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, 'groover', 'playlist', 0, 'curator-human', 'Playlist',
            'pitch-human-date', '2026-06-01', 'Jun 15, 2026', 'accepted', 'extension', '{}')
  `).run(ACCOUNT);
  const vm = loadTimeline(ACCOUNT, { startIso: START, endIso: END });
  const marker = vm.lanes.pitching.find((e) => e.trackTitle === 'pitch-human-date' && e.kind === 'accepted');
  assert.ok(marker, 'human-format date_resolved resolution must appear in the windowed pitching lane');
  assert.equal(marker.date, 'Jun 15, 2026');
});
