'use strict';

// UNIT R1 (backend half) — the five new report catalog sections and their
// serializers: audience.geo-movement, audience.conversation-depth,
// pitching.lifecycle, audience.source-mix-shift, audience.super-listeners.
//
// SCOPE: this pins the BACKEND half (electron/v2/report/catalog.js +
// sections/audience.js + sections/pitching.js) against a real seeded SQLite
// database, through composeReport — the same entry point the renderer's
// tests/report-r1-sections.test.js exercises for the block-rendering half.
// Together the two files cover the full contract: this one proves the
// serializers emit the data shape the renderer's block doc comments promise
// (verified against blocks.js verbatim), and honor honest-empty / null-vs-zero
// rules; that one proves renderBlock draws those shapes correctly and safely.
//
// Fixtures cover, per section: a realistic ok case, a null-field/edge case,
// and an empty case — matching this repo's existing report serializer test
// convention (report-compose-engine.test.js's E-8 sweep, report-r1-sections's
// three-state fixtures per block kind).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'report-r1-backend-'));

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
const { composeReport } = require('../electron/v2/report/compose');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceGeo, upsertAudienceSource } = require('../electron/v2/write-models/audience');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedAccount(db, id = 'r1-artist') {
  upsertAccount({ id, name: 'R1 Test Artist' });
  return id;
}

function pick(sectionId, params) { return { sectionId, params: params || {} }; }

function sectionOf(doc, id) {
  return doc.sections.find((s) => s.sectionId === id);
}

// A composition whose ONLY pick resolves to 'empty'/'unavailable' has nothing
// printable, so composeReport REFUSES (the composed-never-ragged law) rather
// than returning a document — see compose.js's REFUSAL_WHY. These single-
// section empty-state tests read the reason off the refusal's own per-section
// account instead of `doc.sections`.
function reasonFor(doc, id) {
  if (doc.ok) {
    const s = sectionOf(doc, id);
    return { status: s.status, why: s.reason && s.reason.why };
  }
  const s = doc.refusal.sections.find((x) => x.sectionId === id);
  return { status: s.status, why: s.why };
}

function blockOf(section, kind) {
  return (section.blocks || []).find((b) => b.kind === kind);
}

// 2026-09-30: an explicit `start` is required. With only days+end, the
// super-listeners section falls back to a wall-clock rangeDays lower bound,
// so the 2026-07-01 seed aged out of a "90 day" window once today passed
// ~Sep 29. start = end - 90 days, so the window no longer moves with the clock.
const WINDOW = { days: 90, start: '2026-05-26', end: '2026-08-24' };

// ── audience.geo-movement ────────────────────────────────────────────────────

test('geo-movement: two country captures produce ranked movers and an unpaired place', () => {
  const db = freshDb();
  const accountId = seedAccount(db);

  upsertAudienceGeo({
    accountId, platformKey: 'spotify', capturedAt: '2026-07-01T00:00:00.000Z',
    scope: 'country', code: 'US', name: 'United States', listeners: 900,
  });
  upsertAudienceGeo({
    accountId, platformKey: 'spotify', capturedAt: '2026-07-01T00:00:00.000Z',
    scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 200,
  });
  upsertAudienceGeo({
    accountId, platformKey: 'spotify', capturedAt: '2026-08-01T00:00:00.000Z',
    scope: 'country', code: 'US', name: 'United States', listeners: 1200,
  });
  // Germany: only in the latest capture, never in the prior one — unpaired 'new'.
  upsertAudienceGeo({
    accountId, platformKey: 'spotify', capturedAt: '2026-08-01T00:00:00.000Z',
    scope: 'country', code: 'DE', name: 'Germany', listeners: 40,
  });

  const doc = composeReport({ accountId, sections: [pick('audience.geo-movement')], window: WINDOW });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'audience.geo-movement');
  assert.strictEqual(s.status, 'ok');
  // Artist-level scope line, matching the streaming precedent (CLAUDE.md:
  // streaming is never persona-scoped, and loadAudienceGeo takes no personaId).
  assert.match(s.honesty.scope, /artist total/);

  const geoBlock = blockOf(s, 'geo-movement');
  assert.ok(geoBlock, 'a geo-movement block is emitted');
  const countryScope = geoBlock.data.scopes.find((sc) => sc.scope === 'country');
  const spotify = countryScope.platforms.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(spotify.available, true);
  // W7: gapDays is the whole-day span between the two compared captures
  // (2026-07-01 -> 2026-08-01 = 31 days) — carried per platform, matching the
  // adapter's own load-bearing gapDays (explore-audience-adapter.js).
  assert.strictEqual(spotify.gapDays, 31);
  const us = spotify.movers.find((m) => m.code === 'US');
  assert.strictEqual(us.value, 1200);
  assert.strictEqual(us.prior, 900);
  assert.strictEqual(us.delta, 300);
  const newPlace = spotify.unpaired.find((u) => u.code === 'DE');
  assert.ok(newPlace, 'Germany is reported as unpaired, not fabricated as a delta from 0');
  assert.strictEqual(newPlace.side, 'new');

  // A city scope with no captures at all still prints, honestly unavailable.
  const cityScope = geoBlock.data.scopes.find((sc) => sc.scope === 'city');
  const spotifyCity = cityScope.platforms.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(spotifyCity.available, false);
  assert.match(spotifyCity.reason, /carried any city rows/i);

  // Movement always diffs the two latest captures regardless of the report
  // period — declared, not silently ignored.
  assert.ok(s.honesty.limits.some((l) => /two most recent captures/.test(l.why)));
});

// Item 3.4 (Codex cold-audit, HIGH-relevant precision fix): movement must
// pair captures of the SAME reporting period, never adjacent-by-time. GB has
// three captures: a 7-day reading (48), then a 28-day reading (50), then the
// latest 7-day reading (53). The old code paired windows[0]/windows[1] by
// capture time alone — 53 vs 50, a 7-day figure against a 28-day figure. The
// honest pair is 53 (latest 7-day) against 48 (nearest EARLIER 7-day), a
// delta of +5, with the 28-day capture skipped entirely for this pairing.
test('geo-movement: movement pairs only captures with the same reporting period', () => {
  const db = freshDb();
  const accountId = seedAccount(db);

  upsertAudienceGeo({
    accountId, platformKey: 'amazon', capturedAt: '2026-06-01T00:00:00.000Z',
    period: 'last_7_days', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 48,
  });
  upsertAudienceGeo({
    accountId, platformKey: 'amazon', capturedAt: '2026-07-01T00:00:00.000Z',
    period: 'last_28_days', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 50,
  });
  upsertAudienceGeo({
    accountId, platformKey: 'amazon', capturedAt: '2026-08-01T00:00:00.000Z',
    period: 'last_7_days', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 53,
  });

  const doc = composeReport({ accountId, sections: [pick('audience.geo-movement')], window: WINDOW });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'audience.geo-movement');
  const geoBlock = blockOf(s, 'geo-movement');
  const countryScope = geoBlock.data.scopes.find((sc) => sc.scope === 'country');
  const amazon = countryScope.platforms.find((p) => p.platformKey === 'amazon');

  assert.strictEqual(amazon.available, true);
  assert.strictEqual(amazon.period, 'last_7_days');
  const gb = amazon.movers.find((m) => m.code === 'GB');
  assert.ok(gb, 'GB pairs against its nearest same-period prior capture');
  assert.strictEqual(gb.value, 53);
  assert.strictEqual(gb.prior, 48, 'must pair against the 7-day prior (48), never the mismatched 28-day capture (50)');
  assert.strictEqual(gb.delta, 5);
  // The mismatched 28-day capture in between is skipped, never surfaced as
  // the prior, and the gap is measured against the TRUE prior capture date
  // (2026-06-01 -> 2026-08-01 = 61 days), not the skipped one.
  assert.strictEqual(amazon.gapDays, 61);
});

// A platform whose only earlier captures never share the latest period gets
// a typed absence, never a mismatched pair.
test('geo-movement: no same-period prior capture is a typed absence, not a mismatched pair', () => {
  const db = freshDb();
  const accountId = seedAccount(db);

  upsertAudienceGeo({
    accountId, platformKey: 'amazon', capturedAt: '2026-07-01T00:00:00.000Z',
    period: 'last_28_days', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 50,
  });
  upsertAudienceGeo({
    accountId, platformKey: 'amazon', capturedAt: '2026-08-01T00:00:00.000Z',
    period: 'last_7_days', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 53,
  });

  const doc = composeReport({ accountId, sections: [pick('audience.geo-movement')], window: WINDOW });
  const r = reasonFor(doc, 'audience.geo-movement');
  // The section as a whole may still refuse/empty if this is the only data —
  // read the raw section either way.
  const s = doc.ok ? sectionOf(doc, 'audience.geo-movement') : null;
  if (s) {
    const geoBlock = blockOf(s, 'geo-movement');
    const countryScope = geoBlock.data.scopes.find((sc) => sc.scope === 'country');
    const amazon = countryScope.platforms.find((p) => p.platformKey === 'amazon');
    assert.strictEqual(amazon.available, false);
    assert.match(amazon.reason, /same reporting window/i);
  } else {
    assert.strictEqual(r.status, 'empty');
  }
});

test('geo-movement: only one stored capture states the reason, never an empty table', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  upsertAudienceGeo({
    accountId, platformKey: 'apple', capturedAt: '2026-08-01T00:00:00.000Z',
    scope: 'country', code: 'US', name: 'United States', listeners: 500,
  });

  const doc = composeReport({ accountId, sections: [pick('audience.geo-movement')], window: WINDOW });
  // Nothing anywhere is available yet — the section reports the honest empty.
  const r = reasonFor(doc, 'audience.geo-movement');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /only one stored capture/i);
});

test('geo-movement: no captures at all', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const doc = composeReport({ accountId, sections: [pick('audience.geo-movement')], window: WINDOW });
  const r = reasonFor(doc, 'audience.geo-movement');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /no streaming service/i);
});

// ── audience.conversation-depth ──────────────────────────────────────────────

function seedPost(db, accountId, id, platformKey, basePlatform) {
  db.prepare(`
    INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id,
      canonical_key, indexed_at, published_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(id, accountId, platformKey, basePlatform, `ext-${id}`, `key-${id}`,
    '2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z');
}

function seedComment(db, accountId, postId, platformKey, basePlatform, opts) {
  db.prepare(`
    INSERT INTO comments (account_id, platform_key, base_platform, post_id,
      external_comment_id, external_post_id, author_name, text, posted_at,
      captured_at, likes, replies, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, postId,
    opts.externalId, String(postId), opts.author || 'fan', opts.text || 'nice!',
    opts.postedAt || null, opts.capturedAt, opts.likes ?? null, opts.replies ?? null);
}

test('conversation-depth: liked share is a percentage, and a never-measured share stays null', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedPost(db, accountId, 1, 'instagram', 'instagram');
  seedPost(db, accountId, 2, 'facebook', 'facebook');

  // Instagram: 4 comments in the same Monday-week, 1 liked (>0), all measured.
  for (let i = 0; i < 4; i += 1) {
    seedComment(db, accountId, 1, 'instagram', 'instagram', {
      externalId: `ig-${i}`, postedAt: '2026-07-06T00:00:00.000Z',
      capturedAt: '2026-07-06T00:00:00.000Z', likes: i === 0 ? 3 : 0,
    });
  }
  // Facebook: likes never captured for this platform (NULL) — must never read as 0%.
  seedComment(db, accountId, 2, 'facebook', 'facebook', {
    externalId: 'fb-0', postedAt: '2026-07-06T00:00:00.000Z',
    capturedAt: '2026-07-06T00:00:00.000Z', likes: null,
  });

  const doc = composeReport({ accountId, sections: [pick('audience.conversation-depth')], window: WINDOW });
  const s = sectionOf(doc, 'audience.conversation-depth');
  assert.strictEqual(s.status, 'ok');

  const depth = blockOf(s, 'comment-depth');
  const ig = depth.data.platforms.find((p) => p.platform === 'instagram');
  assert.strictEqual(ig.label, 'Instagram');
  const igWeek = ig.weeks[0];
  assert.strictEqual(igWeek.likesMeasured, 4);
  assert.strictEqual(igWeek.likedShare, 0.25);

  const fb = depth.data.platforms.find((p) => p.platform === 'facebook');
  const fbWeek = fb.weeks[0];
  assert.strictEqual(fbWeek.likesMeasured, 0);
  assert.strictEqual(fbWeek.likedShare, null, 'never-measured stays null, not a fabricated 0');

  const list = blockOf(s, 'comment-list');
  assert.ok(list, 'top comments are also printed');
  assert.strictEqual(list.data.topComments.length, 5);

  assert.ok(s.honesty.limits.some((l) => l.what === 'comments quoted'));
});

// W1: `loadCommentIntel` takes no personaId — comments are read account-wide
// regardless of any persona filter in force. Before the fix, the scope line
// still printed the persona (a filter the read beneath it never actually
// applied); the fix forces `artistLevel: true` and states the reason in
// `methods` so the report never implies a narrowing that did not happen.
test('W1: conversation-depth forces the artist-level scope line under a persona filter, and states why in methods', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  db.prepare(`
    INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 0, '{}', ?, ?)
  `).run('persona-w1', accountId, 'Solo Project', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z');
  seedPost(db, accountId, 1, 'instagram', 'instagram');
  seedComment(db, accountId, 1, 'instagram', 'instagram', {
    externalId: 'ig-w1', postedAt: '2026-07-06T00:00:00.000Z', capturedAt: '2026-07-06T00:00:00.000Z', likes: 1,
  });

  const doc = composeReport({
    accountId, personaId: 'persona-w1', sections: [pick('audience.conversation-depth')], window: WINDOW,
  });
  const s = sectionOf(doc, 'audience.conversation-depth');
  assert.strictEqual(s.status, 'ok');
  assert.match(
    s.honesty.scope, /artist total/,
    'the scope line must read artist-level even though a persona is in force -- comments are never persona-narrowed',
  );
  assert.ok(
    s.honesty.methods.some((m) => /read account-wide/.test(m) && /persona filter does not narrow/.test(m)),
    'methods must state plainly that a persona filter does not narrow the comment read',
  );
});

test('conversation-depth: no comments captured states absence', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const doc = composeReport({ accountId, sections: [pick('audience.conversation-depth')], window: WINDOW });
  const r = reasonFor(doc, 'audience.conversation-depth');
  assert.strictEqual(r.status, 'empty');
});

// ── pitching.lifecycle ───────────────────────────────────────────────────────

function seedPitchSubmission(db, accountId, opts) {
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, track_title, date_pitched, date_resolved, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(accountId, opts.platformKey, opts.curatorName, opts.trackTitle,
    opts.datePitched || null, opts.dateResolved || null, opts.status);
}

test('pitching.lifecycle: buckets submissions and resolutions by Monday-start week, oldest first', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  // Week of 2026-07-06 (Monday): two submissions, one of them later accepted
  // with a real ZERO reject count for that same week.
  seedPitchSubmission(db, accountId, {
    platformKey: 'groover', curatorName: 'Curator A', trackTitle: 'Song A',
    datePitched: '2026-07-07', status: 'pending',
  });
  seedPitchSubmission(db, accountId, {
    platformKey: 'groover', curatorName: 'Curator B', trackTitle: 'Song B',
    datePitched: '2026-07-08', dateResolved: '2026-07-09', status: 'accepted',
  });
  // Week of 2026-07-13: one submission.
  seedPitchSubmission(db, accountId, {
    platformKey: 'submithub', curatorName: 'Curator C', trackTitle: 'Song C',
    datePitched: '2026-07-14', status: 'pending',
  });

  const doc = composeReport({
    accountId, sections: [pick('pitching.lifecycle')], window: { days: 0, end: '2026-08-24' },
  });
  const s = sectionOf(doc, 'pitching.lifecycle');
  assert.strictEqual(s.status, 'ok');
  assert.match(s.honesty.scope, /artist total/);

  const funnel = blockOf(s, 'pitch-lifecycle');
  const weeks = funnel.data.weeks;
  assert.strictEqual(weeks.length, 2);
  assert.ok(weeks[0].weekStart < weeks[1].weekStart, 'weeks print oldest first');
  const w1 = weeks.find((w) => w.weekStart === '2026-07-06');
  assert.strictEqual(w1.submitted, 2);
  assert.strictEqual(w1.accepted, 1);
  // A real, measured zero rejections for that week — a count, not an absence.
  assert.strictEqual(w1.rejected, 0);
});

// W4: with no explicit `window.end`, the section must anchor on the
// pitching lane's OWN max event date, never the wall clock. Proven by
// seeding a single, long-past event and a SHORT (7-day) window: anchored on
// the wall clock (today, in a real test run, far past this fixture's 2026
// date) the event would fall outside the window and the section would be
// empty; anchored correctly on the lane's own last event date, the window
// sits right around it and the section resolves 'ok'.
test('W4: pitching.lifecycle with no window.end anchors on the lane\'s own max event date, not the wall clock', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedPitchSubmission(db, accountId, {
    platformKey: 'groover', curatorName: 'Curator A', trackTitle: 'Old Song',
    datePitched: '2026-01-10', status: 'pending',
  });

  const doc = composeReport({
    accountId, sections: [pick('pitching.lifecycle')], window: { days: 7 },
  });
  const s = sectionOf(doc, 'pitching.lifecycle');
  assert.strictEqual(
    s.status, 'ok',
    'a 7-day window with no explicit end must still be anchored on the event\'s own date '
    + '(2026-01-10), not on today\'s wall-clock date, or this long-past event would fall '
    + 'outside the window and the section would read empty',
  );
  const funnel = blockOf(s, 'pitch-lifecycle');
  const week = funnel.data.weeks.find((w) => w.submitted > 0);
  assert.ok(week, 'the seeded submission must be counted');
});

// W5: the inclusive [start,end] span must be exactly `days` calendar days,
// not `days + 1`. end='2026-08-24', days=7 -> the window is
// [2026-08-18, 2026-08-24] (7 days). An event on 2026-08-18 (the earliest
// in-window day) must count; an event the day before, 2026-08-17, must NOT
// -- under the pre-fix arithmetic (isoDateNDaysBefore(end, days) instead of
// days-1) the window would have spanned 8 days and wrongly included it.
test('W5: pitching.lifecycle\'s period span is exactly N days, not N+1 (the earliest in-window day counts, the day before does not)', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedPitchSubmission(db, accountId, {
    platformKey: 'groover', curatorName: 'Curator In', trackTitle: 'In Window',
    datePitched: '2026-08-18', status: 'pending',
  });
  seedPitchSubmission(db, accountId, {
    platformKey: 'groover', curatorName: 'Curator Out', trackTitle: 'Out Of Window',
    datePitched: '2026-08-17', status: 'pending',
  });

  const doc = composeReport({
    accountId, sections: [pick('pitching.lifecycle')], window: { days: 7, end: '2026-08-24' },
  });
  const s = sectionOf(doc, 'pitching.lifecycle');
  assert.strictEqual(s.status, 'ok');
  const funnel = blockOf(s, 'pitch-lifecycle');
  const totalSubmitted = funnel.data.weeks.reduce((acc, w) => acc + w.submitted, 0);
  assert.strictEqual(
    totalSubmitted, 1,
    'only the 2026-08-18 submission (inside the 7-day window) should count -- '
    + '2026-08-17 is the 8th day back and must fall outside an exactly-7-day span',
  );
  assert.match(
    s.honesty.methods.join(' '), /period of 7 days/,
    'the stated period must match the actual span now that the arithmetic is fixed',
  );
});

test('pitching.lifecycle: no pitching activity states absence, never an empty table', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const doc = composeReport({ accountId, sections: [pick('pitching.lifecycle')], window: WINDOW });
  const r = reasonFor(doc, 'pitching.lifecycle');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /no pitching activity/i);
});

// ── audience.source-mix-shift ────────────────────────────────────────────────

test('source-mix-shift: signed point change on a persisting source, dash-worthy null on a new one, and a gone source', () => {
  const db = freshDb();
  const accountId = seedAccount(db);

  upsertAudienceSource({ accountId, platformKey: 'spotify', capturedAt: '2026-07-01T00:00:00.000Z', source: 'playlist', percentage: 39.4 });
  upsertAudienceSource({ accountId, platformKey: 'spotify', capturedAt: '2026-07-01T00:00:00.000Z', source: 'radio', percentage: 8 });
  upsertAudienceSource({ accountId, platformKey: 'spotify', capturedAt: '2026-08-01T00:00:00.000Z', source: 'playlist', percentage: 42.5 });
  upsertAudienceSource({ accountId, platformKey: 'spotify', capturedAt: '2026-08-01T00:00:00.000Z', source: 'search', percentage: 12 });

  const doc = composeReport({ accountId, sections: [pick('audience.source-mix-shift')], window: WINDOW });
  const s = sectionOf(doc, 'audience.source-mix-shift');
  assert.strictEqual(s.status, 'ok');
  assert.match(s.honesty.scope, /artist total/);

  const shift = blockOf(s, 'source-mix-shift');
  const spotify = shift.data.platforms.find((p) => p.platformKey === 'spotify');
  const playlist = spotify.change.find((c) => c.source === 'playlist');
  assert.strictEqual(playlist.pct, 42.5);
  assert.strictEqual(playlist.deltaPts, 3.1);
  const search = spotify.change.find((c) => c.source === 'search');
  assert.strictEqual(search.deltaPts, null, 'a source new to the mix has no fabricated rise from 0%');
  const gone = spotify.gone.find((g) => g.source === 'radio');
  assert.ok(gone, 'a source absent from the latest breakdown is reported as gone, not silently dropped');
  assert.strictEqual(gone.priorPct, 8);
});

test('source-mix-shift: only one stored capture is honestly omitted, not diffed against nothing', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  upsertAudienceSource({ accountId, platformKey: 'apple', capturedAt: '2026-08-01T00:00:00.000Z', source: 'algorithmic', percentage: 30 });

  const doc = composeReport({ accountId, sections: [pick('audience.source-mix-shift')], window: WINDOW });
  const r = reasonFor(doc, 'audience.source-mix-shift');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /only one stored discovery capture/i);
});

// ── audience.super-listeners ─────────────────────────────────────────────────

function seedSuperListeners(date, value, extra) {
  upsertDailySnapshot({
    accountId: 'r1-artist', platformKey: 'spotify', basePlatform: 'spotify',
    snapshotDate: date, scrapedAt: `${date}T12:00:00.000Z`,
    snapshot: { super_listeners: value, ...(extra || {}) },
  });
}

test('super-listeners: aggregate strip reports first-in-period/latest, no changePct (W2)', () => {
  const db = freshDb();
  seedAccount(db);
  seedSuperListeners('2026-07-01', 800);
  seedSuperListeners('2026-08-01', 1000);

  const doc = composeReport({ accountId: 'r1-artist', sections: [pick('audience.super-listeners')], window: WINDOW });
  const s = sectionOf(doc, 'audience.super-listeners');
  assert.strictEqual(s.status, 'ok');
  assert.match(s.honesty.scope, /artist total/);
  assert.ok(s.honesty.methods.some((m) => /does not expose which tier/.test(m)));

  const chart = blockOf(s, 'multi-line-chart');
  assert.strictEqual(chart.data.platforms[0].label, 'Spotify super listeners');
  assert.strictEqual(chart.data.platforms[0].points.length, 2);

  const strip = blockOf(s, 'aggregate-strip');
  assert.strictEqual(strip.data.latest, 1000);
  assert.strictEqual(strip.data.firstInPeriod, 800);
  assert.strictEqual('priorLatest' in strip.data, false, 'old key name must not survive the W2 rename');
  assert.strictEqual('changePct' in strip.data, false, 'changePct must be dropped — it rendered as an unlabeled bare number');
});

test('super-listeners: a single point still reports first-in-period equal to latest', () => {
  const db = freshDb();
  seedAccount(db);
  seedSuperListeners('2026-08-01', 500);

  const doc = composeReport({ accountId: 'r1-artist', sections: [pick('audience.super-listeners')], window: WINDOW });
  const s = sectionOf(doc, 'audience.super-listeners');
  assert.strictEqual(s.status, 'ok');
  const strip = blockOf(s, 'aggregate-strip');
  assert.strictEqual(strip.data.latest, 500);
  assert.strictEqual(strip.data.firstInPeriod, 500);
  assert.strictEqual('changePct' in strip.data, false);
});

test('super-listeners: no Spotify connection at all is an honest empty', () => {
  const db = freshDb();
  seedAccount(db);
  const doc = composeReport({ accountId: 'r1-artist', sections: [pick('audience.super-listeners')], window: WINDOW });
  const r = reasonFor(doc, 'audience.super-listeners');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /no spotify connection/i);
});
