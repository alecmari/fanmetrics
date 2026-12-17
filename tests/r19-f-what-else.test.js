'use strict';

// 1.9 Plan F task 8 (HIGH RISK): X1 "what else happened" — everything on
// record for a window, grouped by kind, each kind with how often it sat next
// to a move before. The base rate is a number nobody can check by eye, so the
// fixture is built to give 9, 12 and 8 exactly, and each way it could go
// wrong (a reading after the window, items cut to the window before the rate,
// a post at the far edge of the 12 weeks) has its own test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { world } = require('./helpers/r19-f-world');
const { loadWeeklyBrief, seriesPoints } = require('../electron/v2/read-models/weekly-brief-read-model');
const { loadWhatElse, WHAT_ELSE_RULES, _rateText, _KINDS } = require('../electron/v2/read-models/what-else-read-model');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');

const NOW = '2026-11-15T15:00:00.000Z';
const FROM = '2026-11-02';
const TO = '2026-11-09';

function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

// Mondays 2026-08-03 .. 2026-11-09: 15 weekly Instagram readings. The base
// rate's 12 hops run 08-10 → 11-02 (the hop to 11-09 is the move itself).
const READING_DAYS = Array.from({ length: 15 }, (_, i) => addDays('2026-08-03', 7 * i));
// The hops (by start day) with a post: every one but 08-10, 09-07 and 10-05.
const POST_HOP_STARTS = ['2026-08-17', '2026-08-24', '2026-08-31', '2026-09-14', '2026-09-21',
  '2026-09-28', '2026-10-12', '2026-10-19', '2026-10-26'];
const JUMP_HOP_START = '2026-09-28'; // +900 against a usual +40

function build({ extraPosts = [] } = {}) {
  const w = world({ now: NOW });
  w.account('acc-mel', 'Elias Thorne');

  const snap = (platform, day, followers, extra = {}) => w.ins('daily_snapshots', {
    account_id: 'acc-mel', platform_key: platform, base_platform: platform, snapshot_date: day,
    scraped_at: `${day}T15:00:00.000Z`, followers, followers_source: 'exact', ...extra,
  });
  let f = 10000;
  READING_DAYS.forEach((d, i) => {
    if (i > 0) f += READING_DAYS[i - 1] === JUMP_HOP_START ? 900 : 40;
    snap('instagram', d, f);
  });
  // SoundCloud weekly to Oct 26, then nothing until Nov 7: a 12-day gap.
  READING_DAYS.filter((d) => d <= '2026-10-26').forEach((d, i) => snap('soundcloud', d, 500 + i));
  snap('soundcloud', '2026-11-07', 520);

  // Posts: one in each of 9 of the 12 earlier weeks (Thursday), one in the window.
  for (const start of POST_HOP_STARTS) {
    w.post({ platform_key: 'instagram', post_type: 'reel', published_at: `${addDays(start, 3)}T18:00:00.000Z` });
  }
  w.post({ platform_key: 'instagram', post_type: 'reel', caption: 'new video', published_at: '2026-11-04T18:00:00.000Z' });
  for (const p of extraPosts) w.post({ platform_key: 'instagram', post_type: 'image', ...p });

  // A release day, a station first seen, an accepted pitch, a show, a note.
  w.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Pantomime', release_type: 'single',
    release_date: '2026-11-06', canonical_key: 'pantomime' });
  const place = (row) => w.ins('platform_placements', { account_id: 'acc-mel', platform_key: 'applemusic',
    subject_key: 'artist', period: 'l28', created_at: NOW, updated_at: NOW, ...row });
  place({ kind: 'radio', external_id: 'kexp', name: 'KEXP', captured_at: '2026-11-05T15:00:00.000Z' });
  // A playlist first seen long before the window is not "first seen" in it.
  place({ kind: 'playlist', external_id: 'chill', name: 'Chill Mix', captured_at: '2026-10-01T15:00:00.000Z' });
  place({ kind: 'playlist', external_id: 'chill', name: 'Chill Mix', captured_at: '2026-11-05T15:00:00.000Z' });
  // A station first seen after the window is not in it.
  place({ kind: 'radio', external_id: 'kcrw', name: 'KCRW', captured_at: '2026-11-12T15:00:00.000Z' });

  w.ins('pitch_submissions', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
    playlist_name: 'Indie Finds', curator_name: 'Ana', status: 'accepted', date_pitched: '2026-10-20', date_resolved: '2026-11-05' });
  w.ins('pitch_submissions', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
    playlist_name: 'Waiting Room', curator_name: 'Bo', status: 'pending', date_pitched: '2026-11-03' });
  w.ins('pitch_submissions', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
    playlist_name: 'Old Gold', curator_name: 'Cy', status: 'accepted', date_pitched: '2026-09-01', date_resolved: '2026-09-10' });

  w.show({ accountId: 'acc-mel', title: 'Leeds show', city: 'Leeds', day: '2026-11-07' });

  const note = (row) => w.ins('journal_notes', { account_id: 'acc-mel', scope_type: 'artist', scope_ref: null,
    pinned: 0, created_at: '2026-11-03T18:00:00.000Z', updated_at: '2026-11-03T18:00:00.000Z', kind: 'note', ...row });
  note({ id: 'n-1', body: 'Changed the bio today' });
  note({ id: 'n-2', body: 'A deleted note', deleted_at: '2026-11-04T10:00:00.000Z' });
  note({ id: 'n-3', body: 'A task, not a note', kind: 'task' });

  // Spotify sources: Search 12% → 19% between the capture on or before the
  // window's start (Nov 1) and the newest on or before its end (Nov 8). The
  // Oct 1 capture is older than the one on or before the start; the Nov 12
  // one is after the window.
  const src = (at, source, percentage) => w.ins('audience_sources', { account_id: 'acc-mel', platform_key: 'spotify',
    captured_at: at, source, percentage, source_origin: 'passive' });
  src('2026-10-01T15:00:00.000Z', 'search', 30);
  src('2026-11-01T15:00:00.000Z', 'search', 12); src('2026-11-01T15:00:00.000Z', 'playlists', 50); src('2026-11-01T15:00:00.000Z', 'other', 38);
  src('2026-11-08T15:00:00.000Z', 'search', 19); src('2026-11-08T15:00:00.000Z', 'playlists', 47); src('2026-11-08T15:00:00.000Z', 'other', 34);
  src('2026-11-12T15:00:00.000Z', 'search', 40);

  // Spotify cities: Leeds 11th on Nov 1, 10th on Nov 8 (Bristol drops to 11th).
  const cities = ['London', 'Manchester', 'Glasgow', 'Liverpool', 'Birmingham', 'Edinburgh', 'Cardiff', 'Belfast', 'Brighton'];
  cities.forEach((name, i) => {
    w.geo({ captured_at: '2026-11-01', name, code: 'GB', listeners: 1000 - i * 50 });
    w.geo({ captured_at: '2026-11-08', name, code: 'GB', listeners: 1000 - i * 50 });
  });
  w.geo({ captured_at: '2026-11-01', name: 'Bristol', code: 'GB', listeners: 300 });
  w.geo({ captured_at: '2026-11-01', name: 'Leeds', code: 'GB', listeners: 280 });
  w.geo({ captured_at: '2026-11-08', name: 'Bristol', code: 'GB', listeners: 290 });
  w.geo({ captured_at: '2026-11-08', name: 'Leeds', code: 'GB', listeners: 330 });
  // Another period with one capture only: never compared.
  w.geo({ captured_at: '2026-11-05', period: 'last_7_days', name: 'Hull', code: 'GB', listeners: 5000 });

  // Comments: 14 in the week to Nov 9 against 12 weeks of 9,2,3,5,3,5,2,3,5,3,5,6
  // (median 4; dropping the oldest or the newest of them would give 3).
  const weekly = [9, 2, 3, 5, 3, 5, 2, 3, 5, 3, 5, 6];
  weekly.forEach((n, k) => {
    const end = addDays(TO, -7 * (12 - k));
    for (let j = 0; j < n; j += 1) w.comment({ posted_at: `${addDays(end, -3)}T12:00:00.000Z`, captured_at: `${end}T20:00:00.000Z` });
  });
  for (let j = 0; j < 14; j += 1) w.comment({ posted_at: '2026-11-05T12:00:00.000Z', captured_at: '2026-11-09T20:00:00.000Z' });

  // A stream file imported inside the window.
  w.ins('stream_imports', { id: 'imp-1', account_id: 'acc-mel', service: 'spotify', source_file: 'spotify.csv', row_count: 120,
    created_at: '2026-11-04T10:00:00.000Z' });
  return w;
}

// One world for every test that only reads.
const shared = build();
test.after(() => shared.close());

function whatElseIn(w, opts = {}) {
  return loadWhatElse(w.db, { accountId: 'acc-mel', from: FROM, to: TO, now: NOW, ...opts });
}
const whatElse = (opts) => whatElseIn(shared, opts);
const group = (r, kind) => r.groups.find((g) => g.kind === kind);
const captureTexts = (r) => group(r, 'capture').items.map((i) => i.text);
function allTexts(r) {
  const out = [];
  if (r.heldHere && r.heldHere.text) out.push(r.heldHere.text);
  for (const g of r.groups) {
    out.push(g.label);
    if (g.baseRate && g.baseRate.text) out.push(g.baseRate.text);
    if (g.baseRateText) out.push(g.baseRateText);
    for (const i of g.items) out.push(i.text);
  }
  return out.filter((t) => typeof t === 'string');
}

// ── the brief's tests, verbatim ─────────────────────────────────────────────

test('every kind on record in the window, capture lines last and marked', () => {
  const r = whatElse({ seriesKey: 'audience:instagram' });
  assert.deepEqual(r.groups.map((g) => g.kind),
    ['posts', 'releases', 'placements', 'pitches', 'shows', 'notes', 'source-shift', 'city-shift', 'comment-jump', 'capture']);
  assert.equal(r.groups.at(-1).measurement, true);
  assert.equal(r.groups.at(-1).baseRate, null);
});

test('the base rate counts the weeks before, not just the window', () => {
  const posts = whatElse({ seriesKey: 'audience:instagram' }).groups[0];
  assert.deepEqual([posts.baseRate.withPosts, posts.baseRate.intervals, posts.baseRate.withPostsNoJump], [9, 12, 8]);
  assert.equal(posts.baseRate.text, 'Posts landed in 9 of the last 12 weeks; 8 of those had no unusual move');
});

test('a reading after the window never enters its base rate', () => {
  const w = build();
  try {
    w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'instagram', base_platform: 'instagram',
      snapshot_date: '2026-11-16', scraped_at: '2026-11-16T15:00:00.000Z', followers: 99999, followers_source: 'exact' });
    assert.equal(whatElseIn(w, { seriesKey: 'audience:instagram' }).groups[0].baseRate.withPosts, 9);
  } finally { w.close(); }
});

test('YouTube Music gets no base rate, and says why', () => {
  const g = whatElse({ seriesKey: 'streams:youtubemusic' }).groups[0];
  assert.deepEqual([g.baseRate, g.baseRateReason], [null, 'rounded-counts']);
});

test('no series: the record is still listed, the rate says why it is missing', () => {
  const g = whatElse({ seriesKey: null }).groups[0];
  assert.deepEqual([g.items.length, g.baseRate, g.baseRateReason], [1, null, 'no-series']);
});

test('a pitch without a resolved day is not dated by the sync clock', () => {
  const w = build();
  try {
    w.ins('pitch_submissions', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
      playlist_name: 'No Day', curator_name: 'Di', status: 'accepted', date_pitched: '2026-11-03', date_resolved: null });
    w.ins('pitch_status_events', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
      playlist_name: 'No Day', curator_name: 'Di', old_status: 'pending', new_status: 'accepted', occurred_at: '2026-11-06T10:00:00.000Z' });
    assert.equal(group(whatElseIn(w, {}), 'pitches').items.length, 1);
  } finally { w.close(); }
});

test('a source shift compares shares and never adds them', () => {
  const s = group(whatElse({}), 'source-shift').items[0];
  assert.deepEqual([s.source, s.before, s.after], ['search', 12, 19]);
  assert.equal('total' in s, false);
});

test('the run-quality seam adds its lines when given, and nothing when not', () => {
  assert.equal(captureTexts(whatElse({})).some((t) => /missed/.test(t)), false);
  const r = whatElse({ runQuality: () => [{ text: 'This reading came from a run that missed Places' }] });
  assert.ok(captureTexts(r).includes('This reading came from a run that missed Places'));
});

test('timing words only', () => {
  for (const t of allTexts(whatElse({ seriesKey: 'audience:instagram' }))) assert.equal(causalVerbIn(t), null, t);
});

test('a span over 120 days is refused', () => {
  assert.deepEqual(loadWhatElse(shared.db, { accountId: 'acc-mel', from: '2026-01-01', to: '2026-11-09', now: NOW }), { available: false, reason: 'span' });
});

// The weekly brief's module compiled again from its own source with the Task 8
// block (seriesPoints and its helper, and the require only they use) stubbed
// out. If that block, or anything it changes in the module, alters what
// loadWeeklyBrief returns, the two briefs differ.
const BRIEF_FILE = path.join(__dirname, '../electron/v2/read-models/weekly-brief-read-model.js');
function briefWithoutTask8() {
  const src = fs.readFileSync(BRIEF_FILE, 'utf8');
  // Task 8's readingSource shares the one reading-source require (final review
  // m8); with the block taken out it is imported and unused, which changes nothing.
  const start = src.indexOf('/**\n * seriesPoints(db, { accountId, key, until })');
  const end = src.indexOf('// ── cumulative streams');
  assert.ok(start > 0 && end > start && src.indexOf('/**\n * seriesPoints(db', start + 1) < 0, 'the Task 8 block is where this test expects it');
  const stubbed = src.slice(0, start) + 'function seriesPoints() { return null; }\n\n' + src.slice(end);
  const m = new Module(BRIEF_FILE, module);
  m.filename = BRIEF_FILE;
  m.paths = Module._nodeModulePaths(path.dirname(BRIEF_FILE));
  m._compile(stubbed, BRIEF_FILE);
  return m.exports;
}

test('fix 8: the Task 8 block changes nothing loadWeeklyBrief returns', () => {
  const w = build();
  try {
    streamReadings(w, 'soundcloud', { sourceOf: (d) => (d < '2026-10-01' ? ['api', '{"source":"scraped"}'] : ['scrape', '{}']) });
    streamReadings(w, 'spotify');
    w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'spotify', base_platform: 'spotify', snapshot_date: '2026-11-09',
      scraped_at: '2026-11-09T15:00:00.000Z', followers: 800, monthly_listeners: 4200, followers_source: 'exact' });
    for (const pk of ['instagram', 'soundcloud', 'spotify']) {
      w.ins('account_platforms', { account_id: 'acc-mel', platform_key: pk, base_platform: pk, username: 'eliasthorne', enabled: 1 });
    }
    const stub = briefWithoutTask8();
    assert.equal(stub.seriesPoints(), null, 'the stub took the block out');
    const args = [w.db, { accountId: 'acc-mel', now: NOW }];
    // The real module, with seriesPoints run over every key first.
    for (const key of ['audience:instagram', 'audience:soundcloud', 'audience:spotify', 'gauge:spotify_ml', 'gauge:apple_plays_28d',
      'streams:soundcloud', 'streams:spotify', 'streams:youtubemusic']) seriesPoints(w.db, { accountId: 'acc-mel', key, until: TO });
    const real = JSON.parse(JSON.stringify(loadWeeklyBrief(...args)));
    assert.deepEqual(real, JSON.parse(JSON.stringify(stub.loadWeeklyBrief(...args))));
    const text = JSON.stringify(real);
    assert.ok(text.includes('streams:soundcloud') && text.includes('audience:instagram'), 'the fixture reaches the brief\'s audience and stream series');
  } finally { w.close(); }
});

// ── the edges the brief names ───────────────────────────────────────────────

test('the rules are the brief\'s', () => {
  assert.deepEqual({ ...WHAT_ELSE_RULES }, { MAX_SPAN_DAYS: 120, SOURCE_SHIFT_POINTS: 5, CITY_TOP: 10, COMMENT_JUMP_TIMES: 2, COMMENT_JUMP_MIN: 5 });
  assert.ok(Object.isFrozen(WHAT_ELSE_RULES));
});

test('a post at the far edge of the 12 weeks counts in the rate', () => {
  // 08-13 sits in the oldest hop (08-10 → 08-17), more than 12 weeks before `to`.
  const w = build({ extraPosts: [{ published_at: '2026-08-13T18:00:00.000Z' }] });
  try {
    const posts = whatElseIn(w, { seriesKey: 'audience:instagram' }).groups[0];
    assert.equal(posts.baseRate.withPosts, 10);
    assert.equal(posts.items.length, 1, 'the far-edge post is not in the window');
  } finally { w.close(); }
});

test('the window holds its first and last day, on the Central day, and nothing outside', () => {
  const w = build({ extraPosts: [
    { external_post_id: 'before', published_at: '2026-11-01T18:00:00.000Z' },
    { external_post_id: 'first', published_at: '2026-11-02T18:00:00.000Z' },
    { external_post_id: 'last', published_at: '2026-11-10T03:00:00.000Z' }, // 9 PM Nov 9, Central
    { external_post_id: 'after', published_at: '2026-11-10T18:00:00.000Z' },
  ] });
  try {
    const items = whatElseIn(w, {}).groups[0].items;
    assert.deepEqual(items.map((i) => i.day), ['2026-11-02', '2026-11-04', '2026-11-09']);
  } finally { w.close(); }
});

test('the span edge: 120 days is allowed, 121 and a reversed window are not', () => {
  assert.equal(loadWhatElse(shared.db, { accountId: 'acc-mel', from: addDays(TO, -120), to: TO, now: NOW }).available, true);
  assert.deepEqual(loadWhatElse(shared.db, { accountId: 'acc-mel', from: addDays(TO, -121), to: TO, now: NOW }), { available: false, reason: 'span' });
  assert.deepEqual(loadWhatElse(shared.db, { accountId: 'acc-mel', from: TO, to: FROM, now: NOW }), { available: false, reason: 'span' });
});

test('every rounded key goes without a rate, and an unknown key has no series', () => {
  for (const key of ['streams:youtubemusic', 'audience:youtubemusic']) {
    for (const g of whatElse({ seriesKey: key }).groups) {
      if (g.kind === 'capture') continue;
      assert.deepEqual([g.baseRate, g.baseRateReason], [null, 'rounded-counts'], `${key} ${g.kind}`);
    }
  }
  assert.deepEqual([whatElse({ seriesKey: 'audience:nope' }).groups[0].baseRate, whatElse({ seriesKey: 'audience:nope' }).groups[0].baseRateReason], [null, 'no-series']);
  // A series with no readings at all also has no series.
  assert.equal(whatElse({ seriesKey: 'gauge:spotify_ml' }).groups[0].baseRateReason, 'no-series');
});

test('the capture group never gets a rate, even with a series', () => {
  const g = group(whatElse({ seriesKey: 'audience:instagram' }), 'capture');
  assert.equal(g.baseRate, null);
  assert.equal(g.baseRateReason, 'measurement');
  assert.equal(g.measurement, true);
  for (const k of ['posts', 'releases', 'notes']) assert.equal(group(whatElse({}), k).measurement, false);
});

test('every kind but capture gets a rate from the same series, each with its own words', () => {
  const r = whatElse({ seriesKey: 'audience:instagram' });
  for (const g of r.groups) {
    if (g.kind === 'capture') continue;
    assert.ok(g.baseRate, g.kind);
    assert.equal(g.baseRate.intervals, 12, g.kind);
    assert.equal(g.baseRateReason, null, g.kind);
  }
  assert.equal(group(r, 'releases').baseRate.text, 'Too few weeks with release days to compare yet');
});

test('the capture group: the import, the 12-day SoundCloud gap', () => {
  const r = whatElse({});
  const g = group(r, 'capture');
  const imp = g.items.find((i) => i.type === 'import');
  assert.equal(imp.day, '2026-11-04');
  assert.equal(imp.importId, 'imp-1');
  assert.equal(imp.sourceFacts.source, 'imported');
  const gap = g.items.find((i) => i.type === 'gap');
  assert.deepEqual([gap.seriesKey, gap.from, gap.to, gap.days], ['audience:soundcloud', '2026-10-26', '2026-11-07', 12]);
  assert.equal(gap.text, 'SoundCloud followers: no reading for 12 days, between the Oct 26 and Nov 7 readings');
});

test('the run-quality seam is asked once per import, with the import id', () => {
  const asked = [];
  whatElse({ runQuality: (id) => { asked.push(id); return null; } });
  assert.deepEqual(asked, ['imp-1']);
  // A line that names a cause is not said; a seam that throws says nothing.
  const r = whatElse({ runQuality: () => [{ text: 'Plays rose because of the import' }, { text: 'Read from the file' }] });
  assert.deepEqual(group(r, 'capture').items.filter((i) => i.type === 'run-quality').map((i) => i.text), ['Read from the file']);
  assert.equal(group(whatElse({ runQuality: () => { throw new Error('x'); } }), 'capture').items.some((i) => i.type === 'run-quality'), false);
});

test('outages and quiet spans from the run ledger are capture lines, in day order', () => {
  const w = build();
  try {
    w.ins('account_platforms', { account_id: 'acc-mel', platform_key: 'instagram', base_platform: 'instagram', enabled: 1 });
    const run = (day, status) => w.ins('scrape_runs', { account_id: 'acc-mel', platform_key: 'instagram', base_platform: 'instagram',
      run_type: 'manual', status, started_at: `${day}T15:00:00.000Z`, finished_at: `${day}T15:02:00.000Z` });
    for (let d = '2026-10-20'; d <= '2026-11-02'; d = addDays(d, 1)) run(d, 'success');
    run('2026-11-03', 'failed'); run('2026-11-04', 'failed'); run('2026-11-05', 'success'); run('2026-11-09', 'success');
    const g = group(whatElseIn(w, {}), 'capture');
    const outage = g.items.find((i) => i.type === 'outage');
    assert.deepEqual([outage.from, outage.to], ['2026-11-03', '2026-11-05']);
    assert.match(outage.text, /^Instagram down 2 days/);
    const quiet = g.items.find((i) => i.type === 'quiet');
    assert.deepEqual([quiet.from, quiet.to, quiet.text], ['2026-11-06', '2026-11-08', 'No runs recorded Nov 6–8']);
    const days = g.items.map((i) => i.day);
    assert.deepEqual(days, days.slice().sort());
    assert.equal(g.baseRate, null);
  } finally { w.close(); }
});

test('a source switch between adjacent readings is a capture line', () => {
  const w = build();
  try {
    w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'soundcloud', base_platform: 'soundcloud',
      snapshot_date: '2026-11-09', scraped_at: '2026-11-09T15:00:00.000Z', followers: 530, followers_source: 'graph' });
    const seam = group(whatElseIn(w, {}), 'capture').items.find((i) => i.type === 'seam');
    assert.deepEqual([seam.seriesKey, seam.from, seam.to, seam.seam], ['audience:soundcloud', '2026-11-07', '2026-11-09', 'source_changed']);
    assert.equal(seam.sourceFacts.source, 'api');
  } finally { w.close(); }
});

test('a station is first seen in the window only when the app never saw it before', () => {
  const items = group(whatElse({}), 'placements').items;
  assert.deepEqual(items.map((i) => i.name), ['KEXP']);
  assert.equal(items[0].day, '2026-11-05');
  assert.equal(items[0].sourceFacts.source, 'passive');
});

test('pitches: accepted and resolved in the window only', () => {
  const items = group(whatElse({}), 'pitches').items;
  assert.deepEqual(items.map((i) => [i.day, i.playlist]), [['2026-11-05', 'Indie Finds']]);
});

test('shows, the release day and the one live note', () => {
  const r = whatElse({});
  assert.deepEqual(group(r, 'shows').items.map((i) => [i.day, i.type, i.city]), [['2026-11-07', 'show', 'Leeds']]);
  assert.deepEqual(group(r, 'releases').items.map((i) => [i.day, i.title]), [['2026-11-06', 'Pantomime']]);
  const notes = group(r, 'notes').items;
  assert.deepEqual(notes.map((i) => [i.day, i.body]), [['2026-11-03', 'Changed the bio today']]);
});

test('a source shift: the capture on or before the start, the newest on or before the end, 5 points or more', () => {
  const items = group(whatElse({}), 'source-shift').items;
  assert.equal(items.length, 1, 'playlists moved 3 and other 4: below 5 points');
  const s = items[0];
  assert.deepEqual([s.platformKey, s.beforeDay, s.afterDay, s.change], ['spotify', '2026-11-01', '2026-11-08', 7]);
  assert.equal(s.text, 'Spotify: Search 12% → 19%');
});

test('city shift: Leeds entered Spotify\'s top 10 and Bristol left it; a one-capture period is never compared', () => {
  const items = group(whatElse({}), 'city-shift').items;
  assert.deepEqual(items.map((i) => [i.city, i.change, i.period]).sort(), [['Bristol', 'left', 'last_28_days'], ['Leeds', 'entered', 'last_28_days']]);
  assert.equal(items.find((i) => i.city === 'Leeds').text, 'Leeds entered the top 10 cities on Spotify');
  assert.ok(items.every((i) => i.city !== 'Hull'));
});

test('a comment jump: 14 against a median of 4', () => {
  const items = group(whatElse({}), 'comment-jump').items;
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].day, items[0].count, items[0].median], ['2026-11-09', 14, 4]);
  assert.equal(items[0].text, '14 comments in the week to Nov 9 (a usual week had 4)');
  assert.equal(items[0].sourceFacts.basis, 'comments this Mac holds');
});

test('comments, events and notes stay on this Mac, and the model says so', () => {
  const r = whatElse({});
  assert.equal(r.heldHere.thisMacOnly, true);
  assert.deepEqual(r.heldHere.tables, ['events', 'journal_notes', 'comments']);
  assert.deepEqual(r.window, { from: FROM, to: TO });
  assert.equal(r.available, true);
});

test('every item carries its source facts', () => {
  const keys = ['basis', 'capturedAt', 'capturedBy', 'dataThrough', 'dataThroughBasis', 'precision', 'source'];
  for (const g of whatElse({ seriesKey: 'audience:instagram' }).groups) {
    for (const i of g.items) assert.deepEqual(Object.keys(i.sourceFacts).sort(), keys, `${g.kind} ${i.text}`);
  }
});

test('a kind with nothing in the window is left out', () => {
  const r = loadWhatElse(shared.db, { accountId: 'acc-mel', from: '2026-07-01', to: '2026-07-20', now: NOW });
  assert.deepEqual(r.groups.map((g) => g.kind), []);
});

// ── fix round 1 ─────────────────────────────────────────────────────────────

// Weekly Instagram readings at 15:00Z on the Mondays Aug 3 .. Nov 9, the hop
// 09-28 → 10-05 unusual (+900 against +40). Only the readings; a test adds
// what it needs.
function readingsOnly() {
  const w = world({ now: NOW });
  w.account('acc-mel', 'Elias Thorne');
  let f = 10000;
  READING_DAYS.forEach((d, i) => {
    if (i > 0) f += READING_DAYS[i - 1] === JUMP_HOP_START ? 900 : 40;
    w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'instagram', base_platform: 'instagram', snapshot_date: d,
      scraped_at: `${d}T15:00:00.000Z`, followers: f, followers_source: 'exact' });
  });
  return w;
}

test('fix 1: a post is filed at its real instant, so one posted after a morning reading sits in the hop that starts that day', () => {
  const w = readingsOnly();
  try {
    // 2 PM Central on reading days (after the 10 AM reading), and a Thursday
    // post in the hop before each; one post in the window.
    for (const d of ['2026-08-17', '2026-09-28', '2026-10-12']) {
      w.post({ platform_key: 'instagram', post_type: 'reel', published_at: `${d}T20:00:00.000Z` });
      w.post({ platform_key: 'instagram', post_type: 'reel', published_at: `${addDays(d, -4)}T18:00:00.000Z` });
    }
    w.post({ platform_key: 'instagram', post_type: 'reel', published_at: '2026-11-04T18:00:00.000Z' });
    const posts = whatElseIn(w, { seriesKey: 'audience:instagram' }).groups[0];
    assert.deepEqual([posts.baseRate.withPosts, posts.baseRate.intervals, posts.baseRate.withPostsNoJump], [6, 12, 5]);
    assert.equal(posts.items[0].at, '2026-11-04T18:00:00.000Z');
  } finally { w.close(); }
});

test('fix 1: a record with a stored time keeps it, a record with only a day has none', () => {
  const r = whatElse({});
  assert.equal(group(r, 'notes').items[0].at, '2026-11-03T18:00:00.000Z', 'an artist note: when it was written');
  assert.equal(group(r, 'placements').items[0].at, '2026-11-05T15:00:00.000Z', 'first seen at a capture instant');
  assert.equal(group(r, 'source-shift').items[0].at, '2026-11-08T15:00:00.000Z');
  assert.equal(group(r, 'comment-jump').items[0].at, '2026-11-05T12:00:00.000Z', 'the newest comment of the week');
  assert.equal(group(r, 'releases').items[0].at, null, 'a release day is a day');
  assert.equal(group(r, 'shows').items[0].at, null, 'an all-day show is a day');
  assert.equal(group(r, 'pitches').items[0].at, null, 'a resolved day is a day');
  assert.equal(group(r, 'city-shift').items[0].at, null, 'a city capture stored as a day');
});

test('fix 2: a comment week is in the window only when 4 or more of its days are', () => {
  const w = readingsOnly();
  try {
    // 20 weeks of 3 comments, 12 more on Oct 29 (the week Oct 27 – Nov 2), 3 on Nov 5.
    for (let k = 1; k <= 20; k += 1) {
      const end = addDays('2026-11-02', -7 * k);
      for (let j = 0; j < 3; j += 1) w.comment({ posted_at: `${addDays(end, -2)}T12:00:00.000Z`, captured_at: `${end}T20:00:00.000Z` });
    }
    for (let j = 0; j < 12; j += 1) w.comment({ posted_at: '2026-10-29T12:00:00.000Z', captured_at: '2026-11-01T20:00:00.000Z' });
    for (let j = 0; j < 3; j += 1) w.comment({ posted_at: '2026-11-05T12:00:00.000Z', captured_at: '2026-11-09T20:00:00.000Z' });
    const jumps = (from) => (group(whatElseIn(w, { from }), 'comment-jump') || { items: [] }).items.map((i) => i.weekTo);
    assert.deepEqual(jumps('2026-11-02'), [], 'one of its seven days is in Nov 2 – 9');
    assert.deepEqual(jumps('2026-10-31'), [], 'three days in');
    assert.deepEqual(jumps('2026-10-30'), ['2026-11-02'], 'four days in');
  } finally { w.close(); }
});

test('fix 2: a window shorter than 4 days lists only the week that holds its last day', () => {
  for (const from of ['2026-11-09', '2026-11-07']) {
    assert.deepEqual(group(whatElse({ from }), 'comment-jump').items.map((i) => i.weekTo), ['2026-11-09'], from);
  }
});

// Weekly stream readings of one song on `platform`, Aug 3 .. `lastDay`, with
// `source` (and payload) per reading day.
function streamReadings(w, platform, { lastDay = TO, skip = [], sourceOf = () => ['scrape', '{}'] } = {}) {
  const id = `rel-${platform}`;
  w.ins('releases', { id, account_id: 'acc-mel', title: `Song on ${platform}`, release_date: '2026-01-01', canonical_key: id });
  READING_DAYS.filter((d) => d <= lastDay && !skip.includes(d)).forEach((d, i) => {
    const [source, payload] = sourceOf(d);
    w.ins('release_metric_points', { release_id: id, account_id: 'acc-mel', platform_key: platform, captured_at: `${d}T15:00:00.000Z`,
      streams: 1000 + i * 37, source, payload_json: payload });
  });
}

test('fix 3: a scraped stream reading says scrape, never api, at the top and on its capture lines', () => {
  const w = readingsOnly();
  try {
    w.post({ platform_key: 'instagram', post_type: 'reel', published_at: '2026-11-04T18:00:00.000Z' });
    // SoundCloud: the 1.8.3 pair (api + payload scraped) before October, 'scrape' after; no reading Oct 26 to Nov 9.
    streamReadings(w, 'soundcloud', { skip: ['2026-11-02'],
      sourceOf: (d) => (d < '2026-10-01' ? ['api', '{"source":"scraped"}'] : ['scrape', '{}']) });
    streamReadings(w, 'youtubemusic');
    const sc = whatElseIn(w, { seriesKey: 'streams:soundcloud' });
    assert.equal(sc.sourceFacts.source, 'scrape');
    const gap = group(sc, 'capture').items.find((i) => i.type === 'gap' && i.seriesKey === 'streams:soundcloud');
    assert.equal(gap.sourceFacts.source, 'scrape');
    assert.equal(group(sc, 'capture').items.some((i) => i.type === 'seam' && i.seriesKey === 'streams:soundcloud'), false,
      'the old pair and the new word are one source');
    assert.equal(whatElseIn(w, { seriesKey: 'streams:youtubemusic' }).sourceFacts.source, 'scrape');
    const pts = seriesPoints(w.db, { accountId: 'acc-mel', key: 'streams:soundcloud', until: TO }).points;
    assert.deepEqual([...new Set(pts.map((p) => p.source))], ['scrape']);
  } finally { w.close(); }
});

test('fix 3: a stream reading whose source was not recorded says null', () => {
  const w = readingsOnly();
  try {
    streamReadings(w, 'soundcloud', { sourceOf: () => ['mystery', '{}'] });
    const pts = seriesPoints(w.db, { accountId: 'acc-mel', key: 'streams:soundcloud', until: TO }).points;
    assert.deepEqual([...new Set(pts.map((p) => p.source))], [null]);
  } finally { w.close(); }
});

test('fix 4: a pitch resolved at an instant is filed on its US Central day; a bare day stays', () => {
  const w = build();
  try {
    w.ins('pitch_submissions', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
      playlist_name: 'Late Night', curator_name: 'Ed', status: 'accepted', date_pitched: '2026-11-03', date_resolved: '2026-11-10T03:00:00.000Z' });
    const items = group(whatElseIn(w, {}), 'pitches').items;
    const late = items.find((i) => i.playlist === 'Late Night');
    assert.ok(late, 'the 03:00Z answer is the evening of Nov 9 in Central time');
    assert.deepEqual([late.day, late.at], ['2026-11-09', '2026-11-10T03:00:00.000Z']);
    assert.deepEqual(items.find((i) => i.playlist === 'Indie Finds').day, '2026-11-05');
  } finally { w.close(); }
});

test('fix 5: a series with no reading near the window gives no rate, says so, and dates its last reading', () => {
  const w = build();
  try {
    const snap = (platform, day, followers) => w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: platform,
      base_platform: platform, snapshot_date: day, scraped_at: `${day}T15:00:00.000Z`, followers, followers_source: 'exact' });
    // TikTok stops on Sep 28 (42 days before Nov 9). Facebook stops on Nov 2:
    // its newest hop is Oct 26 to Nov 2, whose base is 14 days before Nov 9 (still near).
    READING_DAYS.filter((d) => d <= '2026-09-28').forEach((d, i) => snap('tiktok', d, 2000 + 40 * i));
    READING_DAYS.filter((d) => d <= '2026-11-02').forEach((d, i) => snap('facebook', d, 3000 + 40 * i));

    const stale = whatElseIn(w, { seriesKey: 'audience:tiktok' });
    for (const g of stale.groups.filter((x) => !x.measurement)) {
      assert.deepEqual([g.baseRate, g.baseRateReason], [null, 'no-recent-reading'], g.kind);
      assert.equal(g.baseRateText, 'No recent weekly readings to compare against', g.kind);
    }
    assert.ok(allTexts(stale).every((t) => !/last \d+ weeks/.test(t)), 'no "last 12 weeks" about weeks long gone');
    const line = group(stale, 'capture').items.find((i) => i.type === 'no-reading-in-window');
    assert.ok(line, 'a capture line dates the last reading');
    assert.deepEqual([line.seriesKey, line.lastBefore, line.text],
      ['audience:tiktok', '2026-09-28', 'TikTok followers: no reading in this window; the last before it was Sep 28']);
    assert.equal(causalVerbIn(line.text), null);
    assert.equal(stale.sourceFacts.capturedAt, '2026-09-28T15:00:00.000Z');

    // 14 days before `to` is still near: the rate is given, and the line still
    // says the window itself (Nov 3 to 9) holds no reading.
    const near = whatElseIn(w, { seriesKey: 'audience:facebook', from: '2026-11-03' });
    assert.equal(near.groups[0].baseRateReason, null);
    assert.equal(near.groups[0].baseRate.window.to, '2026-10-26');
    assert.equal(group(near, 'capture').items.find((i) => i.type === 'no-reading-in-window').lastBefore, '2026-11-02');

    // A series with a reading inside the window gets no such line.
    assert.equal(group(whatElseIn(w, { seriesKey: 'audience:instagram' }), 'capture').items.some((i) => i.type === 'no-reading-in-window'), false);
  } finally { w.close(); }
});

test('fix 6: the owner\'s own words come back unchanged in their data fields and never inside a built sentence', () => {
  const caption = 'thanks to everyone, this drove so many streams';
  const body = 'The radio spot caused the jump';
  const title = 'What Drove Me Home';
  const playlist = 'Songs That Boosted Us';
  const w = build({ extraPosts: [{ caption, published_at: '2026-11-06T18:00:00.000Z' }] });
  try {
    w.ins('journal_notes', { id: 'n-cause', account_id: 'acc-mel', scope_type: 'artist', scope_ref: null, pinned: 0,
      created_at: '2026-11-05T18:00:00.000Z', updated_at: '2026-11-05T18:00:00.000Z', kind: 'note', body });
    w.ins('releases', { id: 'rel-cause', account_id: 'acc-mel', title, release_type: 'single', release_date: '2026-11-08', canonical_key: 'drove' });
    w.ins('pitch_submissions', { account_id: 'acc-mel', platform_key: 'submithub', track_title: 'Pantomime',
      playlist_name: playlist, curator_name: 'Fi', status: 'accepted', date_pitched: '2026-11-01', date_resolved: '2026-11-07' });
    const r = whatElseIn(w, { seriesKey: 'audience:instagram' });
    const post = group(r, 'posts').items.find((i) => i.caption === caption);
    const note = group(r, 'notes').items.find((i) => i.id === 'n-cause');
    const rel = group(r, 'releases').items.find((i) => i.id === 'rel-cause');
    const pitch = group(r, 'pitches').items.find((i) => i.playlist === playlist);
    // Half one: the data field is the stored text, word for word.
    assert.deepEqual([post && post.caption, note && note.body, rel && rel.title, pitch && pitch.playlist], [caption, body, title, playlist]);
    // Half two: no sentence the model builds carries it, or any cause word.
    for (const t of allTexts(r)) {
      assert.equal(causalVerbIn(t), null, t);
      for (const own of [caption, body, title, playlist]) assert.equal(t.includes(own), false, t);
    }
    assert.ok(causalVerbIn(caption) && causalVerbIn(body) && causalVerbIn(title) && causalVerbIn(playlist), 'each holds a cause word');
  } finally { w.close(); }
});

test('fix 7: each kind has its own plain timing phrase; "landed" is for posts only', () => {
  const want = {
    posts: 'Posts landed in 4 of the last 12 weeks',
    releases: 'Releases came out in 4 of the last 12 weeks',
    placements: 'New playlists and stations turned up in 4 of the last 12 weeks',
    pitches: 'Pitch answers came in 4 of the last 12 weeks',
    shows: 'Shows and press fell in 4 of the last 12 weeks',
    notes: 'You wrote notes in 4 of the last 12 weeks',
    'source-shift': 'The source mix shifted in 4 of the last 12 weeks',
    'city-shift': 'The top cities shifted in 4 of the last 12 weeks',
    'comment-jump': 'Comments jumped in 4 of the last 12 weeks',
  };
  const br = { intervals: 12, withPosts: 4, withPostsNoJump: null, enough: true, window: { weeks: 12 } };
  const short = { ...br, intervals: 10 };
  for (const meta of _KINDS.filter((m) => m.kind !== 'capture')) {
    const text = _rateText(meta, br);
    assert.equal(text, want[meta.kind], meta.kind);
    assert.equal(_rateText(meta, short), want[meta.kind].replace('of the last 12 weeks', 'of 10 weekly intervals in the last 12 weeks'));
    assert.equal(causalVerbIn(text), null, text);
    if (meta.kind !== 'posts') assert.equal(/landed/.test(text), false, text);
  }
  // On the real path: notes written in three earlier weeks.
  const w = build();
  try {
    ['2026-08-20', '2026-08-27', '2026-09-03'].forEach((d, i) => w.ins('journal_notes', { id: `n-old-${i}`, account_id: 'acc-mel',
      scope_type: 'artist', scope_ref: null, pinned: 0, created_at: `${d}T18:00:00.000Z`, updated_at: `${d}T18:00:00.000Z`, kind: 'note', body: 'x' }));
    assert.match(group(whatElseIn(w, { seriesKey: 'audience:instagram' }), 'notes').baseRate.text, /^You wrote notes in 3 of the last 12 weeks/);
  } finally { w.close(); }
});

test('fix 10: a song set that only grows is its own capture line; one that loses a song keeps the seam', () => {
  const song = (w, id, days) => {
    w.ins('releases', { id, account_id: 'acc-mel', title: id, release_date: '2026-01-01', canonical_key: id });
    days.forEach((d, i) => w.ins('release_metric_points', { release_id: id, account_id: 'acc-mel', platform_key: 'spotify',
      captured_at: `${d}T15:00:00.000Z`, streams: 1000 + i * 37, source: 'scrape', payload_json: '{}' }));
  };
  const spotifyLines = (w) => group(whatElseIn(w, {}), 'capture').items.filter((i) => i.seriesKey === 'streams:spotify');
  // Two songs join on Nov 9.
  const grow = readingsOnly();
  try {
    song(grow, 'song-a', READING_DAYS);
    song(grow, 'song-b', ['2026-11-09']);
    song(grow, 'song-c', ['2026-11-09']);
    const lines = spotifyLines(grow);
    assert.deepEqual(lines.map((l) => [l.type, l.day, l.added, l.text]),
      [['songs-added', '2026-11-09', 2, 'Spotify plays: 2 more songs counted from Nov 9']]);
    assert.equal(causalVerbIn(lines[0].text), null);
    assert.equal(lines[0].sourceFacts.source, 'scrape');
  } finally { grow.close(); }
  // One song joins: the singular.
  const one = readingsOnly();
  try {
    song(one, 'song-a', READING_DAYS);
    song(one, 'song-b', ['2026-11-09']);
    assert.deepEqual(spotifyLines(one).map((l) => l.text), ['Spotify plays: 1 more song counted from Nov 9']);
  } finally { one.close(); }
  // A song stops being read on Nov 9: still counted a different way.
  const lose = readingsOnly();
  try {
    song(lose, 'song-a', READING_DAYS);
    song(lose, 'song-b', READING_DAYS.filter((d) => d < '2026-11-09'));
    assert.deepEqual(spotifyLines(lose).map((l) => [l.type, l.seam, l.text]),
      [['seam', 'method_seam', 'Spotify plays: counted a different way between the Nov 2 and Nov 9 readings']]);
  } finally { lose.close(); }
});

test('fix2 1: the rate\'s own weeks must end near the window too', () => {
  // Instagram read weekly Jun 1 to Aug 31, then once on Nov 9; a post every week.
  const w = world({ now: NOW });
  try {
    w.account('acc-mel', 'Elias Thorne');
    const days = Array.from({ length: 14 }, (_, i) => addDays('2026-06-01', 7 * i)).concat(['2026-11-09']);
    days.forEach((d, i) => w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'instagram', base_platform: 'instagram',
      snapshot_date: d, scraped_at: `${d}T15:00:00.000Z`, followers: 10000 + 40 * i, followers_source: 'exact' }));
    for (let d = '2026-06-04'; d <= '2026-11-05'; d = addDays(d, 7)) {
      w.post({ platform_key: 'instagram', post_type: 'reel', published_at: `${d}T18:00:00.000Z` });
    }
    const r = whatElseIn(w, { seriesKey: 'audience:instagram' });
    const posts = group(r, 'posts');
    assert.deepEqual([posts.baseRate, posts.baseRateReason, posts.baseRateText],
      [null, 'no-recent-reading', 'No recent weekly readings to compare against']);
    assert.ok(allTexts(r).every((t) => !/last \d+ weeks/.test(t)), 'no "last 12 weeks" about weeks that ended in August');
    // Control: one more reading on Nov 2 brings the rate's last week up to the window.
    w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'instagram', base_platform: 'instagram',
      snapshot_date: '2026-11-02', scraped_at: '2026-11-02T15:00:00.000Z', followers: 10700, followers_source: 'exact' });
    const ok = group(whatElseIn(w, { seriesKey: 'audience:instagram' }), 'posts');
    assert.equal(ok.baseRateReason, null);
    assert.equal(ok.baseRate.window.to, '2026-11-02');
  } finally { w.close(); }
});

test('fix2 2: the no-reading line is true in a past window, and when nothing came before either', () => {
  // Instagram is read every Monday through Nov 9; Oct 13 to 17 holds no Monday.
  const past = whatElse({ seriesKey: 'audience:instagram', from: '2026-10-13', to: '2026-10-17' });
  const line = group(past, 'capture').items.find((i) => i.seriesKey === 'audience:instagram');
  assert.deepEqual([line.type, line.lastBefore, line.text],
    ['no-reading-in-window', '2026-10-12', 'Instagram followers: no reading in this window; the last before it was Oct 12']);
  assert.ok(allTexts(past).every((t) => !/\bsince\b/.test(t)), 'no "since" while later readings exist');
  assert.equal(causalVerbIn(line.text), null);
  // A window before the first reading (Aug 3).
  const before = whatElse({ seriesKey: 'audience:instagram', from: '2026-07-01', to: '2026-07-20' });
  const none = group(before, 'capture').items.find((i) => i.seriesKey === 'audience:instagram');
  assert.deepEqual([none.type, none.lastBefore, none.text],
    ['no-reading-in-window', null, 'Instagram followers: no reading in or before this window']);
  assert.deepEqual([none.sourceFacts.capturedAt, none.sourceFacts.dataThrough], [null, null]);
});

test('fix2 3: a song read before, missed once and read again is counted again, not new', () => {
  const w = readingsOnly();
  try {
    const song = (id, days) => {
      w.ins('releases', { id, account_id: 'acc-mel', title: id, release_date: '2026-01-01', canonical_key: id });
      days.forEach((d, i) => w.ins('release_metric_points', { release_id: id, account_id: 'acc-mel', platform_key: 'spotify',
        captured_at: `${d}T15:00:00.000Z`, streams: 1000 + i * 37, source: 'scrape', payload_json: '{}' }));
    };
    song('song-a', READING_DAYS);
    song('song-b', READING_DAYS.filter((d) => d !== '2026-11-02')); // missed on Nov 2 only
    song('song-c', ['2026-11-09']); // new on Nov 9
    const lines = group(whatElseIn(w, {}), 'capture').items.filter((i) => i.seriesKey === 'streams:spotify');
    assert.deepEqual(lines.map((l) => [l.type, l.day, l.text]), [
      ['seam', '2026-11-02', 'Spotify plays: counted a different way between the Oct 26 and Nov 2 readings'],
      ['songs-added', '2026-11-09', 'Spotify plays: 1 more song counted from Nov 9'],
      ['songs-counted-again', '2026-11-09', 'Spotify plays: 1 song counted again from Nov 9'],
    ]);
    assert.deepEqual([lines[1].added, lines[2].again], [1, 1]);
    for (const l of lines) assert.equal(causalVerbIn(l.text), null);
  } finally { w.close(); }
  // Only songs read again: one line, no "more".
  const back = readingsOnly();
  try {
    for (const [id, days] of [['song-a', READING_DAYS], ['song-b', READING_DAYS.filter((d) => d !== '2026-11-02')]]) {
      back.ins('releases', { id, account_id: 'acc-mel', title: id, release_date: '2026-01-01', canonical_key: id });
      days.forEach((d, i) => back.ins('release_metric_points', { release_id: id, account_id: 'acc-mel', platform_key: 'spotify',
        captured_at: `${d}T15:00:00.000Z`, streams: 1000 + i * 37, source: 'scrape', payload_json: '{}' }));
    }
    const texts = group(whatElseIn(back, {}), 'capture').items.filter((i) => i.seriesKey === 'streams:spotify' && i.day === '2026-11-09').map((i) => i.text);
    assert.deepEqual(texts, ['Spotify plays: 1 song counted again from Nov 9']);
  } finally { back.close(); }
});

// ── seriesPoints ────────────────────────────────────────────────────────────

test('seriesPoints: the brief\'s keys, cut at until, and null for an unknown key', () => {
  const ig = seriesPoints(shared.db, { accountId: 'acc-mel', key: 'audience:instagram', until: '2026-10-05' });
  assert.equal(ig.kind, 'audience');
  assert.equal(ig.points.at(-1).date, '2026-10-05');
  assert.ok(ig.points.every((p) => p.date <= '2026-10-05'));
  assert.equal(seriesPoints(shared.db, { accountId: 'acc-mel', key: 'gauge:spotify_ml', until: TO }).kind, 'rolling');
  assert.equal(seriesPoints(shared.db, { accountId: 'acc-mel', key: 'gauge:apple_plays_28d', until: TO }).kind, 'rolling');
  const ytm = seriesPoints(shared.db, { accountId: 'acc-mel', key: 'streams:youtubemusic', until: TO });
  assert.deepEqual([ytm.kind, ytm.rounding], ['cumulative', 'k_display']);
  assert.equal(seriesPoints(shared.db, { accountId: 'acc-mel', key: 'streams:nope', until: TO }), null);
  assert.equal(seriesPoints(shared.db, { accountId: 'acc-mel', key: 'what', until: TO }), null);
});

test('seriesPoints: a stream reading after until is dropped', () => {
  const w = build();
  try {
    w.ins('releases', { id: 'rel-2', account_id: 'acc-mel', title: 'Song', release_date: '2026-01-01', canonical_key: 'song' });
    for (const [d, v] of [['2026-11-01', 100], ['2026-11-08', 200], ['2026-11-12', 900]]) {
      w.ins('release_metric_points', { release_id: 'rel-2', account_id: 'acc-mel', platform_key: 'spotify', captured_at: `${d}T15:00:00.000Z`, streams: v, source: 'scrape' });
    }
    const s = seriesPoints(w.db, { accountId: 'acc-mel', key: 'streams:spotify', until: TO });
    assert.deepEqual(s.points.map((p) => [p.date, p.value]), [['2026-11-01', 100], ['2026-11-08', 200]]);
  } finally { w.close(); }
});

test('final F1: a platform whose only follower readings are typed corrections is still a series', () => {
  const w = world({ now: NOW });
  try {
    w.account('acc-mel', 'Elias Thorne');
    // TikTok's stored readings of Oct 20 and Nov 5 hold no follower figure; the owner typed both.
    for (const [d, v] of [['2026-10-20', 2400], ['2026-11-05', 2500]]) {
      w.ins('daily_snapshots', { account_id: 'acc-mel', platform_key: 'tiktok', base_platform: 'tiktok', snapshot_date: d,
        scraped_at: `${d}T15:00:00.000Z`, followers: null });
      w.db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
                    VALUES ('value', 'acc-mel', 'tiktok', 'followers', ?, NULL, ?, ?)`).run(d, v, NOW);
    }
    const capture = group(whatElseIn(w, {}), 'capture');
    const line = capture && capture.items.find((i) => i.seriesKey === 'audience:tiktok');
    assert.ok(line, 'the corrected series is read');
    assert.deepEqual([line.type, line.from, line.to], ['gap', '2026-10-20', '2026-11-05']);
  } finally { w.close(); }
});
