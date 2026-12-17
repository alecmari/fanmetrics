'use strict';

// =============================================================================
// golden-fixtures-streaming.test.js — Track A1 expansion
//
// Extends the batch-1 golden-fixture framework to three parsers NOT covered by
// golden-fixture-framework.test.js:
//
//   1. apple    — electron/csv-import/parsers/apple.js (parseSongs)
//      Apple Music for Artists songs CSV.  Covers: accent-normalization merge
//      ("Morning Tea" + "Cafe au Lait" → 1 release), streams SUM, shazams SUM,
//      purchases SUM, avg_daily_listeners MAX, platformKey='applemusic',
//      releaseDate=null, capturedAt sliced to YYYY-MM-DD.
//
//   2. youtube  — electron/csv-import/parsers/youtube.js (parseSongs)
//      YouTube Studio Table data.csv.  Covers: "Total" row skip, decoration
//      stripping from video title (Official Music Video / Official Audio / Live),
//      multi-video merge within one file (views SUM, watch_time SUM, subscribers
//      MAX), video_id/video_title stored as array when >1, releaseDate from
//      publish time field.
//
//   3. submithub — electron/csv-import/parsers/submithub.js (parseSubmitHubCsv)
//      SubmitHub Activity CSV. Covers: "Oct DD, YYYY" date normalization,
//      ISO 8601 date pass-through, status normalization (Accepted→accepted,
//      Declined→rejected), pitchType normalization (Blog→blog / Radio→radio /
//      Playlist→playlist), country + listen_time in payload, null for empty
//      fields, '' sentinels for datePitched / playlistName.
//
// Run:
//   ALLOW_LEGACY_COLLECTION=1 node --test tests/hardening/golden-fixtures-streaming.test.js
//
// GREEN tests = regression drift guards. Every test here should stay green.
// =============================================================================

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('node:fs');
const path   = require('node:path');

// ---------------------------------------------------------------------------
// Parser requires (no Electron / DB needed — these are pure transforms)
// ---------------------------------------------------------------------------
const { parseCsvObjects }  = require('../../electron/csv-import/csv-parse');
const { parseSongs: parseAppleSongs } = require('../../electron/csv-import/parsers/apple');
const { parseSongs: parseYoutubeSongs } = require('../../electron/csv-import/parsers/youtube');
const { parseSubmitHubCsv, isSubmitHubCsv } = require('../../electron/csv-import/parsers/submithub');

// ---------------------------------------------------------------------------
// Fixture infrastructure (mirrors golden-fixture-framework.test.js)
// ---------------------------------------------------------------------------
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

/**
 * Load a fixture directory: parse input.csv and read expected.json.
 * Identical helper contract to the batch-1 framework.
 */
function loadFixture(fixtureName) {
  const dir = path.join(FIXTURES_DIR, fixtureName);
  const csvText = fs.readFileSync(path.join(dir, 'input.csv'), 'utf8');
  const expectedRaw = fs.readFileSync(path.join(dir, 'expected.json'), 'utf8');
  const { headers, rows } = parseCsvObjects(csvText);
  return { headers, rows, expected: JSON.parse(expectedRaw) };
}

/**
 * Assert parser output deep-equals committed expected.json.
 * Shows both sides of a mismatch for easy diff reading.
 */
function assertMatchesFixture(actual, expected, label) {
  assert.deepEqual(
    actual,
    expected,
    `Golden fixture mismatch for "${label}".\n` +
    `Expected: ${JSON.stringify(expected, null, 2)}\n` +
    `Actual:   ${JSON.stringify(actual, null, 2)}`
  );
}

// Stable capturedAt for fixture runs — must match baked values in expected.json.
const CAPTURED_AT = '2026-01-10T12:00:00.000Z';

// ===========================================================================
// 1. APPLE MUSIC FOR ARTISTS — parseSongs
// ===========================================================================

// ---------------------------------------------------------------------------
// GREEN: apple-songs golden fixture — whole-object deep-equal
//
// Fixture: 4 CSV rows; rows 2 ("Morning Tea") and 3 ("Cafe au Lait") collapse
// to the same normalized release key → 3 releases + 3 metric points.
// Streams, shazams, purchases, radioSpins SUM across merged rows;
// avg_daily_listeners is MAX (it is an average, not a cumulative count).
// ---------------------------------------------------------------------------
test('golden: apple-songs — full fixture deep-equal', () => {
  const { rows, expected } = loadFixture('apple-songs');
  const actual = parseAppleSongs(rows, CAPTURED_AT);
  assertMatchesFixture(actual, expected, 'apple-songs');
});

// GREEN: spot-checks on top of the deep-equal (belt-and-suspenders)
test('golden: apple-songs — structure and key invariants', () => {
  const { rows } = loadFixture('apple-songs');
  const actual = parseAppleSongs(rows, CAPTURED_AT);

  assert.equal(actual.errors.length, 0, 'no parse errors');
  assert.equal(actual.format, 'songs', 'format is "songs"');
  assert.equal(actual.releases.length, 3, '4 CSV rows → 3 releases after accent-merge');
  assert.equal(actual.metricPoints.length, 3, '4 CSV rows → 3 metric points after accent-merge');

  // All releases have releaseDate=null (Apple catalog export carries no date).
  for (const r of actual.releases) {
    assert.equal(r.releaseDate, null, `${r.title}: releaseDate must be null`);
    assert.equal(r.releaseType, 'single');
  }

  // All metric points use the correct platform key.
  for (const mp of actual.metricPoints) {
    assert.equal(mp.platformKey, 'applemusic');
    assert.equal(mp.capturedAt, '2026-01-10', 'capturedAt sliced to YYYY-MM-DD');
    assert.equal(mp.source, 'imported');
    assert.equal(mp.payload.source, 'imported');
  }
});

// GREEN: accent-normalization merge — the core regression this fixture guards
test('golden: apple-songs — "Morning Tea" + "Cafe au Lait" merge correctly', () => {
  const { rows } = loadFixture('apple-songs');
  const actual = parseAppleSongs(rows, CAPTURED_AT);

  // There must be exactly ONE release titled "Morning Tea" (first-seen raw title).
  const releases = actual.releases.filter(r => r.title.toLowerCase().replace(/[^\w]/g, '') === 'cafeaulait' || r.title === 'Morning Tea');
  assert.equal(releases.length, 1, 'only one merged release for Café/Cafe au Lait');

  const mp = actual.metricPoints.find(m => m.releaseTitle === 'Morning Tea');
  assert.ok(mp, 'metricPoint found for Morning Tea');
  // streams = 9800 + 200 = 10000
  assert.equal(mp.streams, 10000, 'streams SUM (9800+200)');
  // shazams = 12 + 1 = 13
  assert.equal(mp.shazams, 13, 'shazams SUM (12+1)');
  // purchases = 5 + 0 = 5
  assert.equal(mp.purchases, 5, 'purchases SUM (5+0)');
  // HARD-011: extra signals ride payload.signals.<camelCase> (read by the
  // discography read model), not deprecated top-level snake_case keys.
  // avg_daily_listeners = MAX(71, 10) = 71
  assert.equal(mp.payload.signals.avgDailyListeners, 71, 'avgDailyListeners MAX(71,10)=71');
  // radio_spins = 3 + 0 = 3
  assert.equal(mp.payload.signals.radioSpins, 3, 'radioSpins SUM (3+0)');
});

// ===========================================================================
// 2. YOUTUBE STUDIO TABLE data.csv — parseSongs
// ===========================================================================

// ---------------------------------------------------------------------------
// GREEN: youtube-songs golden fixture — whole-object deep-equal
//
// Fixture: 5 rows (1 "Total" aggregate + 4 video rows).
//   - "Ambersignal (Official Music Video)" + "Ambersignal (Official Audio)"
//     both strip to "Ambersignal" and merge (views=420000+110000=530000,
//     watch_time=20100+5300=25400, video_id becomes an array).
//   - "Midnight Drive - Official Video" strips to "Midnight Drive".
//   - "Solo Acoustic Session - Live" strips to "Solo Acoustic Session".
//   - subscribers=12500 (channel-level, present on all rows → MAX=12500).
//   - "Total" row is skipped.
// ---------------------------------------------------------------------------
test('golden: youtube-songs — full fixture deep-equal', () => {
  const { rows, expected } = loadFixture('youtube-songs');
  const actual = parseYoutubeSongs(rows, CAPTURED_AT);
  assertMatchesFixture(actual, expected, 'youtube-songs');
});

// GREEN: structure + key invariants
test('golden: youtube-songs — structure and key invariants', () => {
  const { rows } = loadFixture('youtube-songs');
  const actual = parseYoutubeSongs(rows, CAPTURED_AT);

  assert.equal(actual.errors.length, 0, 'no parse errors');
  assert.equal(actual.format, 'songs', 'format is "songs"');
  // 4 video rows after skipping Total, 2 merge into Ambersignal → 3 releases
  assert.equal(actual.releases.length, 3, '3 merged releases');
  assert.equal(actual.metricPoints.length, 3, '3 metric points');

  for (const mp of actual.metricPoints) {
    assert.equal(mp.platformKey, 'youtube');
    assert.equal(mp.capturedAt, '2026-01-10', 'capturedAt sliced to YYYY-MM-DD');
    assert.equal(mp.source, 'imported');
    assert.equal(mp.payload.source, 'imported');
  }
});

// GREEN: Ambersignal merge — the decoration-strip + multi-video merge path
test('golden: youtube-songs — Ambersignal videos merge, views SUM, video_id is array', () => {
  const { rows } = loadFixture('youtube-songs');
  const actual = parseYoutubeSongs(rows, CAPTURED_AT);

  const mp = actual.metricPoints.find(m => m.releaseTitle === 'Ambersignal');
  assert.ok(mp, 'Ambersignal metric point found');
  assert.equal(mp.streams, 530000, 'views SUM (420000+110000)');
  assert.equal(mp.payload.watch_time, 25400, 'watch_time SUM (20100+5300)');
  assert.equal(mp.payload.subscribers, 12500, 'subscribers MAX (channel-level)');
  assert.ok(Array.isArray(mp.payload.video_id), 'video_id is array for merged videos');
  assert.equal(mp.payload.video_id.length, 2, '2 video IDs in the array');
  assert.ok(Array.isArray(mp.payload.video_title), 'video_title is array for merged videos');

  const rel = actual.releases.find(r => r.title === 'Ambersignal');
  assert.ok(rel, 'Ambersignal release found');
  assert.equal(rel.releaseDate, '2024-03-15', 'releaseDate from video publish time');
  assert.equal(rel.releaseType, 'single');
});

// GREEN: single-video releases store video_id as a plain string (not array)
test('golden: youtube-songs — single-video release has scalar video_id', () => {
  const { rows } = loadFixture('youtube-songs');
  const actual = parseYoutubeSongs(rows, CAPTURED_AT);

  const midnightMp = actual.metricPoints.find(m => m.releaseTitle === 'Midnight Drive');
  assert.ok(midnightMp, 'Midnight Drive metric point found');
  assert.equal(typeof midnightMp.payload.video_id, 'string', 'video_id is a plain string for single video');
  assert.equal(midnightMp.streams, 350000);
});

// GREEN: "Total" aggregate row is silently skipped
test('golden: youtube-songs — Total row is skipped; count reflects only real videos', () => {
  const { rows } = loadFixture('youtube-songs');
  const actual = parseYoutubeSongs(rows, CAPTURED_AT);
  // 5 input rows, 1 Total skipped, 4 video rows, 2 Ambersignal merge → 3 releases
  assert.equal(actual.releases.length, 3);
});

// ===========================================================================
// 3. SUBMITHUB ACTIVITY CSV — parseSubmitHubCsv + isSubmitHubCsv
// ===========================================================================

// ---------------------------------------------------------------------------
// GREEN: submithub-pitches golden fixture — whole-object deep-equal
//
// Fixture: 5 data rows.
//   - "Ambersignal / Indie Shuffle": status=Accepted→accepted, pitchType=Blog→blog,
//     date "Oct 03, 2025"→2025-10-03, feedback text, country=US, listen_time in payload.
//   - "Ambersignal / SubmitHub Radio": ISO timestamp 2025-10-05T09:30:00Z→2025-10-05,
//     status=Declined→rejected, pitchType=Radio→radio.
//   - "Midnight Drive / The Playlist Plug": pitchType=Playlist→playlist.
//   - "Midnight Drive / SoundCloud Blogs": empty Feedback → feedback=null.
//   - "No Name Track": empty Outlet → curatorName=null; empty listen time → no
//     listen_time key in payload; still produces a submission (row has trackTitle).
// ---------------------------------------------------------------------------
test('golden: submithub-pitches — full fixture deep-equal', () => {
  const { rows, expected } = loadFixture('submithub-pitches');
  const actual = parseSubmitHubCsv(rows);
  assertMatchesFixture(actual, expected, 'submithub-pitches');
});

// GREEN: isSubmitHubCsv detects the header fingerprint
test('golden: submithub-pitches — isSubmitHubCsv returns true for fixture headers', () => {
  const { headers } = loadFixture('submithub-pitches');
  assert.equal(isSubmitHubCsv(headers), true, 'fixture headers recognized as SubmitHub CSV');
});

// GREEN: structure + key invariants
test('golden: submithub-pitches — structure and invariants', () => {
  const { rows } = loadFixture('submithub-pitches');
  const actual = parseSubmitHubCsv(rows);

  assert.equal(actual.errors.length, 0, 'no parse errors');
  assert.equal(actual.submissions.length, 5, '5 submissions from 5 data rows');

  for (const s of actual.submissions) {
    assert.equal(s.platformKey, 'submithub');
    assert.equal(s.source, 'csv');
    assert.equal(s.datePitched, '', 'datePitched sentinel is empty string');
    assert.equal(s.playlistName, '', 'playlistName sentinel is empty string');
    assert.equal(s.playlistUrl, null);
    assert.equal(s.curatorEmail, null);
    assert.equal(s.credits, null);
    assert.equal(s.commentLink, null);
    assert.ok(['accepted', 'rejected', 'pending'].includes(s.status),
      `status "${s.status}" must be a normalized value`);
    assert.ok(['blog', 'radio', 'playlist', 'other'].includes(s.pitchType),
      `pitchType "${s.pitchType}" must be normalized`);
  }
});

// GREEN: date normalization — "Oct 03, 2025" → ISO + ISO passthrough
test('golden: submithub-pitches — date normalization: human-readable and ISO forms', () => {
  const { rows } = loadFixture('submithub-pitches');
  const actual = parseSubmitHubCsv(rows);

  // Row 0: "Oct 03, 2025" → "2025-10-03"
  assert.equal(actual.submissions[0].dateResolved, '2025-10-03',
    '"Oct 03, 2025" normalizes to 2025-10-03');

  // Row 1: "2025-10-05T09:30:00Z" → "2025-10-05"
  assert.equal(actual.submissions[1].dateResolved, '2025-10-05',
    'ISO datetime is sliced to YYYY-MM-DD');

  // Row 2: "Nov 15, 2025" → "2025-11-15"
  assert.equal(actual.submissions[2].dateResolved, '2025-11-15',
    '"Nov 15, 2025" normalizes to 2025-11-15');
});

// GREEN: status + pitchType normalization
test('golden: submithub-pitches — status and pitchType normalization', () => {
  const { rows } = loadFixture('submithub-pitches');
  const actual = parseSubmitHubCsv(rows);

  // Accepted → accepted
  assert.equal(actual.submissions[0].status, 'accepted');
  // Declined → rejected
  assert.equal(actual.submissions[1].status, 'rejected');

  // Blog → blog
  assert.equal(actual.submissions[0].pitchType, 'blog');
  // Radio → radio
  assert.equal(actual.submissions[1].pitchType, 'radio');
  // Playlist → playlist
  assert.equal(actual.submissions[2].pitchType, 'playlist');
});

// GREEN: payload country + listen_time; null for empty feedback
test('golden: submithub-pitches — payload fields and null handling', () => {
  const { rows } = loadFixture('submithub-pitches');
  const actual = parseSubmitHubCsv(rows);

  // Row 0: feedback and listen_time both present
  assert.equal(actual.submissions[0].feedback, 'Great vibe and strong hook.');
  assert.equal(actual.submissions[0].payload.country, 'US');
  assert.equal(actual.submissions[0].payload.listen_time, '0:45');

  // Row 3 (SoundCloud Blogs): empty Feedback → null
  assert.equal(actual.submissions[3].feedback, null, 'empty feedback → null');

  // Row 4 (No Name Track): empty listen time → no listen_time key in payload
  const noNameSub = actual.submissions[4];
  assert.equal(noNameSub.curatorName, null, 'empty Outlet → curatorName null');
  assert.ok(!('listen_time' in noNameSub.payload),
    'empty listen time column → listen_time omitted from payload');
});

// ===========================================================================
// Framework integrity check (extended from batch-1 to include new fixtures)
// ===========================================================================

test('framework: new fixture directories all have input.csv and expected.json', () => {
  const newFixtures = ['apple-songs', 'youtube-songs', 'submithub-pitches'];
  for (const name of newFixtures) {
    const dir = path.join(FIXTURES_DIR, name);
    const files = fs.readdirSync(dir);
    assert.ok(files.includes('input.csv'), `${name}/input.csv missing`);
    assert.ok(files.includes('expected.json'), `${name}/expected.json missing`);
    const raw = fs.readFileSync(path.join(dir, 'expected.json'), 'utf8');
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) {
      assert.fail(`${name}/expected.json is not valid JSON: ${e.message}`);
    }
    assert.ok(parsed !== null && typeof parsed === 'object',
      `${name}/expected.json must be an object`);
  }
});
