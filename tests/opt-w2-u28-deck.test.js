'use strict';

// optimize-16 · w2b2 · u28 (2026-09-25) — THE REPORT ENGINE FOR PRESENT.
// DESIGN-1.6 §1.4 Q7, §5.7.
//
//   1 · presets: five picker segments; Weekly is extended (no new preset) with
//       period.coming-up, streaming.totals-trends and audience.reference.
//   2 · period.coming-up: dated facts after the capture clock, seeded DB.
//   3 · the cover: 2×2 figures, "Where these numbers come from" from stored
//       provenance (connection_freshness.source_origin + a named device), the
//       brief sentence with its caveat, the footer — dates in words.
//   4 · the deck serializer's phrases (pure, from passport fixtures).
//   5 · DB-anchored on the cloned real profile (skipped when the clone is not
//       on this machine): every printed phrase of Elias Thorne's week and
//       Delia Marsh's week, recomputed from the database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w2-u28-deck-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* best effort */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { composeReport, reportCatalog, COVER_FIGURE_CAP } = require('../electron/v2/report/compose');
const { REPORT_PRESETS, PICKER_PRESET_IDS, presetWindowDays } = require('../electron/v2/report/presets');
const { SECTIONS } = require('../electron/v2/report/catalog');
const { SERIALIZERS } = require('../electron/v2/report/sections');
const { loadComingUp } = require('../electron/v2/report/sections/period');
const { loadCoverProvenance, deviceName } = require('../electron/v2/report/provenance');
const D = require('../electron/v2/report/deck');

const NOW = '2026-09-25T04:56:50.000Z';
const ACC = 'u28-acc-1';

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(ACC, 'Test Artist', NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, 'instagram', 'instagram', 1, NULL, ?, ?)`).run(ACC, NOW, NOW);
  for (const [d, v] of [['2026-09-07', 1000], ['2026-09-14', 1010], ['2026-09-21', 1020]]) {
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
      VALUES (?, 'instagram', 'instagram', ?, ?, ?, '{}')`).run(ACC, d, `${d}T20:00:00.000Z`, v);
  }
}
let _r = 0;
function seedRelease(db, title, date) {
  _r += 1;
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)`).run(`r${_r}`, ACC, title, date, `ck${_r}`, NOW, NOW);
}

// ── 1 · presets ─────────────────────────────────────────────────────────────

test('u28 presets: five picker segments with their periods; Weekly is the deck, extended not forked', () => {
  assert.deepEqual(PICKER_PRESET_IDS, ['weekly', 'monthly', 'quarterly', 'release', 'pitching']);
  const labels = PICKER_PRESET_IDS.map((id) => REPORT_PRESETS.find((p) => p.id === id).label);
  assert.deepEqual(labels, ['Weekly', 'Last 30 days', 'Last 90 days', 'Release recap', 'Pitching recap']);
  assert.equal(presetWindowDays('weekly'), 7);
  assert.equal(presetWindowDays('monthly'), 30);
  assert.equal(presetWindowDays('quarterly'), 90);
  assert.equal(presetWindowDays('release'), null, 'the release recap keeps the reader’s period');
  const weekly = REPORT_PRESETS.find((p) => p.id === 'weekly').sections;
  for (const id of ['period.coming-up', 'streaming.totals-trends', 'audience.reference']) assert.ok(weekly.includes(id), id);
  assert.ok(!REPORT_PRESETS.some((p) => p.id === 'sweep'), 'no new sweep preset (§1.4 Q7)');
  assert.deepEqual(reportCatalog().pickerPresets, PICKER_PRESET_IDS);
});

test('u28 catalog: period.coming-up is catalogued and serialized (registry equality holds)', () => {
  assert.ok(SECTIONS.some((s) => s.id === 'period.coming-up' && s.arc === 'period'));
  assert.equal(typeof SERIALIZERS['period.coming-up'], 'function');
  assert.equal(COVER_FIGURE_CAP, 4, 'the cover is a 2×2 grid');
});

// ── 2 · coming up ───────────────────────────────────────────────────────────

test('u28 coming-up: only facts dated after the capture clock, tombstones and cleared windows excluded', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'Blue Fields', '2026-11-13T00:00:00Z');
  seedRelease(db, 'Old Song', '2026-01-01T00:00:00Z');
  seedRelease(db, 'Gone Song', '2026-10-01T00:00:00Z');
  db.prepare(`INSERT INTO deleted_releases (id, account_id, normalized_title, platform_key, deleted_at, payload_json)
    VALUES ('t1', ?, 'gone song', '*', ?, '{}')`).run(ACC, NOW);
  db.prepare(`INSERT INTO release_windows (id, account_id, release_ref, release_title, start_day, end_day, source, created_at, updated_at, cleared_at, payload_json)
    VALUES ('w1', ?, 'r1', 'Blue Fields', '2026-11-13', '2026-12-11', 'owner', ?, ?, NULL, '{}')`).run(ACC, NOW, NOW);
  db.prepare(`INSERT INTO release_windows (id, account_id, release_ref, release_title, start_day, end_day, source, created_at, updated_at, cleared_at, payload_json)
    VALUES ('w2', ?, 'r9', 'Cleared', '2026-10-01', '2026-10-20', 'owner', ?, ?, ?, '{}')`).run(ACC, NOW, NOW, NOW);
  db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, created_at)
    VALUES (?, 'metric_target', '40k followers', 40000, 'deadline', '2026-12-31', ?)`).run(ACC, NOW);
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, created_at, updated_at, kind, due)
    VALUES ('j1', ?, 'artist', 'Send the press kit\nsecond line', ?, ?, 'task', '2026-10-02')`).run(ACC, NOW, NOW);
  const { items } = loadComingUp(db, ACC, '2026-09-21');
  assert.deepEqual(items.map((i) => [i.kind, i.day, i.title]), [
    ['task', '2026-10-02', 'Send the press kit'],
    ['release', '2026-11-13', 'Blue Fields'],
    ['window', '2026-11-13', 'Blue Fields'],
    ['goal', '2026-12-31', '40k followers'],
  ]);
  const doc = composeReport({ accountId: ACC, sections: [{ sectionId: 'period.coming-up', params: {} }], window: { days: 7 }, preset: '' });
  const sec = doc.sections.find((s) => s.sectionId === 'period.coming-up');
  assert.equal(sec.status, 'ok');
  const rows = sec.blocks[0].data;
  assert.equal(rows.find((r) => r.kind === 'release').line, 'Blue Fields · Nov 13');
  assert.equal(rows.find((r) => r.kind === 'window').dayText, 'Nov 13 – Dec 11');
  assert.equal(sec.headline.figure, null, 'a list of dates is never a figure');
});

test('u28 coming-up: nothing ahead is an empty section with its reason, never an invented item', () => {
  const db = freshDb();
  seedAccount(db);
  const doc = composeReport({ accountId: ACC, sections: [{ sectionId: 'period.coming-up', params: {} }, { sectionId: 'data.coverage', params: {} }], window: { days: 7 } });
  const sec = doc.sections.find((s) => s.sectionId === 'period.coming-up');
  assert.equal(sec.status, 'empty');
  assert.match(sec.reason.why, /Nothing saved in this app is dated after Sep 21/);
});

// ── 3 · the cover ───────────────────────────────────────────────────────────

test('u28 cover: provenance rows read connection_freshness.source_origin and a NAMED device', () => {
  const db = freshDb();
  seedAccount(db);
  db.prepare(`INSERT INTO sync_peers (peer_id, org_id, device_label, first_seen_at) VALUES ('p1', 'o1', 'Alecs-MacBook-Pro-5.local', ?)`).run(NOW);
  db.prepare(`INSERT INTO connection_freshness (account_id, platform_key, peer_id, persona_id, base_platform, last_captured_synced_at, source_tier, source_origin, capture_outcome, row_count, updated_synced_at)
    VALUES (?, 'instagram', 'p1', NULL, 'instagram', '2026-09-21T21:01:03.947Z', 'social', 'scrape', 'ok', 20, ?)`).run(ACC, NOW);
  const rows = loadCoverProvenance(db, ACC, [
    { platformKey: 'instagram', label: 'Instagram', through: '2026-09-21', behindDays: 0 },
    { platformKey: 'spotify', label: 'Spotify', through: '2026-09-19', behindDays: 2 },
  ], '2026-09-21');
  assert.equal(rows[0].howText, 'automatic, signed-in browser on Alecs-MacBook-Pro-5');
  assert.equal(rows[0].throughText, 'Sep 21');
  assert.equal(rows[1].throughText, 'Sep 19 (about 2 days behind)', 'Data through is always a date');
  assert.equal(rows[1].howText, 'not recorded', 'no stored provenance → not recorded, never guessed');
  assert.ok(!rows.some((r) => /this Mac/.test(r.howText)));
  assert.equal(deviceName('Studio.local'), 'Studio');
});

test('u28 cover: footer and figure notes print dates in words; the weekly cover carries a brief slot', () => {
  const db = freshDb();
  seedAccount(db);
  const doc = composeReport({ accountId: ACC, sections: [{ sectionId: 'data.coverage', params: {} }, { sectionId: 'period.what-changed', params: {} }], window: { days: 7 }, preset: 'weekly' });
  assert.equal(doc.cover.footer, 'Fanmetrics · from captures through Sep 21, 2026 · days are Central time');
  assert.ok(Array.isArray(doc.cover.provenance));
  assert.ok('brief' in doc.cover);
  for (const n of doc.cover.figureNotes) assert.ok(!/\d{4}-\d{2}-\d{2}/.test(n), n);
});

// ── 4 · deck phrases (pure) ─────────────────────────────────────────────────

const P = (over = {}) => ({
  metric: { kind: 'monthly_listeners', noun: 'monthly listeners' },
  whose: { platform: 'spotify', scope: 'artist', handle: 'Elias Thorne III' },
  asOf: { dataDate: '2026-09-20' },
  period: { kind: 'window', recorded: false },
  exact: { mark: null, precisionRecorded: false },
  compare: { from: { n: 2196, date: '2026-09-12' }, to: { n: 2558, date: '2026-09-20' }, delta: 362, pct: 16.484517304189435, days: 8, basisLabel: 'Sep 12 → Sep 20 · 8 days', reason: null },
  ...over,
});

test('u28 deck: the delta line is "Up 362 (16.5%) since Sep 12 · 8 days earlier", split for narrow tiles', () => {
  const d = D.deltaFrom(P());
  assert.equal(d.text, 'Up 362 (16.5%) since Sep 12 · 8 days earlier');
  assert.equal(d.head, 'Up 362 (16.5%)');
  assert.equal(d.basis, 'since Sep 12 · 8 days earlier');
  assert.equal(d.span, 'over 8 days');
  assert.equal(d.dir, 'up');
});

test('u28 deck: small base, rounding, under-0.05%, no change and not comparable all say so', () => {
  assert.equal(D.deltaFrom(P({ compare: { from: { n: 77, date: '2026-09-14' }, to: { n: 186, date: '2026-09-21' }, delta: 109, pct: 141.5, days: 7 } })).head, 'Up 109', 'no percent under a base of 100');
  const r = D.deltaFrom(P({ exact: { mark: 'rounded', step: 10 }, whose: { platform: 'youtube' }, compare: { from: { n: 6260, date: '2026-09-14' }, to: { n: 6720, date: '2026-09-21' }, delta: 460, pct: 7.35, days: 7 } }));
  assert.equal(r.head, 'Up ≈ 460 (≈ 7%)');
  assert.equal(D.deltaFrom(P({ compare: { from: { n: 878172, date: '2026-09-14' }, to: { n: 877854, date: '2026-09-21' }, delta: -318, pct: -0.036, days: 7 } })).head, 'Down 318 (under 0.1%)');
  assert.equal(D.deltaFrom(P({ compare: { from: { n: 5, date: '2026-09-14' }, to: { n: 5, date: '2026-09-21' }, delta: 0, pct: 0, days: 7 } })).dir, 'flat');
  const nc = D.deltaFrom(P({ compare: { from: { n: 1, date: '2026-09-14' }, to: { n: 2, date: '2026-09-21' }, delta: null, reason: 'source_changed' } }), { vsText: 'Not comparable: measure changed Sep 21' });
  assert.equal(nc.dir, null);
  assert.equal(nc.text, 'Not comparable: measure changed Sep 21');
});

test('u28 deck: one passport grammar — what it counts · as of/through · exactness (unknown precision never reads exact)', () => {
  assert.equal(D.passportLine(P()), 'Spotify monthly listeners · through Sep 20 · precision not recorded');
  assert.equal(D.passportLine(P({ metric: { kind: 'followers', noun: 'followers' }, whose: { platform: 'instagram', scope: 'account', handle: 'eliasthornemusic' }, period: { kind: 'point' }, asOf: { dataDate: '2026-09-21' }, exact: { precisionRecorded: true } })),
    'Instagram followers on @eliasthornemusic · as of Sep 21 · exact');
  assert.equal(D.exactWords({ exact: { mark: 'rounded', step: 10 }, whose: { platform: 'youtube' } }), 'rounded by YouTube (nearest 10)');
});

test('u28 deck: windows use the thin-spaced en dash across months and a bare en dash inside one', () => {
  assert.equal(D.windowText('2026-09-15', '2026-09-21', 2026), 'Sep 15–21');
  assert.equal(D.windowText('2026-08-31', '2026-09-14', 2026), 'Aug 31 – Sep 14');
  assert.equal(D.pctText(0.04), 'under 0.1%');
});

test('u28 deck: the week headline names movers without figures, at most three, and never says why', () => {
  const brief = {
    ledger: [{ key: 'social:instagram', passport: { metric: { noun: 'followers' }, whose: { platform: 'instagram', handle: 'eliasthornemusic' } } }],
    whatChanged: { total: 8 },
    cards: [
      { kind: 'post', platform: 'facebook', kicker: { platformName: 'Facebook' }, post: { typeWord: 'video' } },
      { kind: 'audience', accountKey: 'instagram', platform: 'instagram', kicker: { platformName: 'Instagram' } },
      { kind: 'release', platform: 'spotify', kicker: { platformName: 'Spotify' }, headline: '"Paper Lanterns" had 1,238 Spotify plays' },
      { kind: 'audience', accountKey: 'youtube', platform: 'youtube', kicker: { platformName: 'YouTube' } },
    ],
  };
  const h = D.weekHeadline(brief);
  assert.equal(h, 'Moved more than usual: a Facebook video, Instagram followers, “Paper Lanterns” on Spotify and 5 more.');
  assert.ok(!/\d{2,}/.test(h.replace('5 more', '')), 'no tile figure is restated');
  assert.ok(!/because|drove|caused|thanks to|boosted|led to/i.test(h));
  assert.equal(D.weekHeadline({ cards: [] }), 'A steady week: nothing moved more than usual.');
});

// ── 5 · DB-anchored on the cloned real profile ──────────────────────────────

// 2026-09-27 optimize-16 held-writes: read the frozen fixture, not the live
// clone (which has since applied data changes 060-063 and would drift the
// deck's pinned printed phrases out from under the test). Copied once via
// VACUUM INTO because the fixture is a plain checkpointed file. Override
// with SA_U28_CLONE_DB.
// Absent clone = a VISIBLE skip with its reason, never a silent pass.
const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_U28_CLONE_DB || CLONE_FIXTURE;
const HAVE_CLONE = fs.existsSync(CLONE);
const CLONE_SKIP = HAVE_CLONE ? false : (process.env.SA_U28_CLONE_DB ? `SKIPPED — clone DB not found at ${CLONE} (set SA_U28_CLONE_DB)` : CLONE_FIXTURE_SKIP);
if (!HAVE_CLONE) process.stderr.write(`[u28 deck] ${CLONE_SKIP}\n`);
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';
const FIXTURE_NOW = '2026-09-27T18:00:00.000Z'; // the frozen fixture's dataset day (newest scrape run 2026-09-27T16:02Z)

function cloneDoc(accountId) {
  closeDatabase();
  const copy = path.join(TEST_BASE, `clone-${accountId.slice(0, 4)}.sqlite`);
  if (!fs.existsSync(copy)) {
    const { DatabaseSync } = require('node:sqlite');
    const src = new DatabaseSync(CLONE, { readOnly: true });
    try { src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { src.close(); }
  }
  bootstrap(copy);
  const weekly = REPORT_PRESETS.find((p) => p.id === 'weekly');
  // 2026-09-30 optimize-16: composeReport reads the brief with the WALL clock
  // (`now: new Date()`), so every source in the frozen 2026-09-27 fixture aged
  // out of "current" as real time passed (cover lost "Sources through ...",
  // coverage read "0 sources current"). Pin the clock to the fixture's own
  // dataset day so the pinned printed phrases stay a function of the fixture.
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['Date'], now: new Date(FIXTURE_NOW) });
  try {
    return composeReport({ accountId, sections: weekly.sections.map((sectionId) => ({ sectionId, params: {} })), window: { days: 7 }, preset: 'weekly' });
  } finally { mock.timers.reset(); }
}

test('u28 clone · Elias Thorne: the deck’s printed phrases, recomputed from the database', { skip: CLONE_SKIP }, () => {
  const doc = cloneDoc(MAX);
  const deck = doc.deck;
  assert.ok(deck && deck.ok, 'the Weekly document carries its deck');
  const keys = deck.slides.map((s) => s.key);
  assert.deepEqual(keys.filter((k) => !/^(stream-|posts-|post-|followers-board)/.test(k)), ['cover', 'trend', 'geography', 'best-post', 'followers:Elias Thorne III', 'followers:MrSynthman', 'week', 'coming-up', 'sources']);
  const by = Object.fromEntries(deck.slides.map((s) => [s.key, s]));
  assert.equal(by.cover.periodText, 'Sep 15–21');
  assert.equal(by.cover.sourcesLine, 'Sources through Sep 20–21 · captured Sep 21');
  const tiles = by.week.tiles;
  assert.deepEqual(tiles.map((t) => [t.label, t.valueText]), [
    ['Spotify monthly listeners', '2,558'],
    ['Apple Music plays, last 28 days', '1,947'],
    ['TikTok followers · @eliasthornemusic', '87,479'],
  ]);
  assert.equal(tiles[0].delta.text, 'Up 362 (16.5%) since Sep 12 · 8 days earlier');
  // 2026-09-27 optimize-16 held-writes: the frozen fixture carries the
  // owner-approved Groover move (Delia -> Elias), which adds one more
  // needs-a-capture source to Elias's coverage line — 3 -> 4.
  assert.equal(by.week.coverage.text, '14 sources current (through Sep 20–21) · 4 need a capture · 1 stopped');
  assert.equal(by.sources.coverage.text, by.week.coverage.text, 'The week and Sources and limits share one coverage payload');
  assert.equal(by.trend.headline, 'Spotify monthly listeners: 2,558 on Sep 20, vs 2,196 on Sep 12');
  // 2026-09-27 optimize-16 (u28 integration): the trend draws the STORED
  // readings over its 12 weeks (not the 12 weekly spark buckets), recomputed
  // here from daily_snapshots on the same copy.
  {
    const rows = getDb().prepare(`SELECT snapshot_date AS d, monthly_listeners AS v FROM daily_snapshots
      WHERE account_id = ? AND platform_key = 'spotify' AND monthly_listeners IS NOT NULL
        AND snapshot_date >= ? AND snapshot_date <= ? ORDER BY snapshot_date`).all(MAX, by.trend.points[0].date, '2026-09-20');
    assert.deepEqual(by.trend.points.map((p) => [p.date, p.value]), rows.map((r) => [String(r.d).slice(0, 10), r.v]));
    assert.equal(by.trend.points[by.trend.points.length - 1].date, '2026-09-20');
    assert.ok(Date.parse('2026-09-20') - Date.parse(by.trend.points[0].date) >= 11 * 7 * 86400000, 'the trend spans 12 weeks');
  }
  // deck-17: the legacy top-songs slides give way to the meeting-order stream-songs slide.
  if (by['top-songs-spotify']) assert.deepEqual(by['top-songs-spotify'].rows.slice(0, 2).map((r) => [r.title, r.valueText]), [['Paper Lanterns', '+1,324'], ['The Daydreamer', '+1,125']]);
  const bp = by['best-post'];
  assert.equal(bp.reference, 'Facebook video, ~Sep 16');
  assert.equal(bp.heroText, '154,657');
  assert.equal(bp.ratioText, '136× usual');
  assert.equal(bp.baseText, 'usual ≈\u20091,137 views at 5 days');
  assert.equal(bp.evidence.mode, 'bars', 'a ratio over 20 draws two bars from zero');
  assert.ok(!/audition/i.test(JSON.stringify(bp)));
  assert.equal(by['followers:Elias Thorne III'].hero.handle, '@eliasthornemusic');
  assert.equal(by['followers:Elias Thorne III'].hero.delta.head, 'Up 8,851 (31.7%)');
  assert.equal(by.geography.headline, 'Where Spotify listeners are, last 28 days');
  assert.deepEqual(by.geography.rows[0], { rank: 1, name: 'United States', valueText: '1,016', value: 1016 });
  assert.equal(by['coming-up'].rows[0].line, 'Blue Fields · Nov 13');
  for (const line of D.STANDING_LINES) assert.ok(by.sources.standing.includes(line), 'both standing lines, every deck');
  if (deck.slides.some((x) => x.kind === 'release') || by.sources.skipped.some((t) => /^Release:/.test(t))) assert.ok(by.sources.skipped.some((t) => /^Release: nothing was released in the 8 weeks to Sep 21/.test(t)), 'the skipped slide says why');
  assert.ok(by.sources.notes.some((t) => /No capture Aug 25 – Sep 8 \(14 days\): YouTube @eliasthornemusic, Twitch @eliasthornemusic/.test(t)), 'the YouTube/Twitch gap is named from the stored readings (Sep 8 rows exist)');
  // 2026-09-27: no gap is ever drawn across a stored reading.
  for (const s of deck.slides.filter((x) => x.kind === 'followers')) {
    for (const p of [s.hero, ...(s.others || [])].filter(Boolean)) {
      for (const g of p.gaps || []) {
        const n = getDb().prepare('SELECT COUNT(*) n FROM daily_snapshots WHERE account_id = ? AND platform_key = ? AND snapshot_date > ? AND snapshot_date < ? AND followers IS NOT NULL').get(MAX, p.accountKey, g.from, g.to).n;
        assert.equal(n, 0, `${p.handle}: ${g.text} has a stored reading inside it`);
        const edges = getDb().prepare('SELECT COUNT(*) n FROM daily_snapshots WHERE account_id = ? AND platform_key = ? AND snapshot_date IN (?, ?) AND followers IS NOT NULL').get(MAX, p.accountKey, g.from, g.to).n;
        assert.equal(edges, 2, `${p.handle}: ${g.text} is bounded by two stored readings`);
      }
    }
  }
  assert.ok(!/Aug 31\s*.\s*Sep 14|Sep 14 \(20 days\)/.test(JSON.stringify(deck)), 'the weekly-spark phantom gap is gone everywhere');
  // The deck prints no orientation total and no causal verb anywhere.
  const all = JSON.stringify(deck);
  assert.ok(!/orientation/i.test(JSON.stringify(deck.slides.filter((s) => s.kind !== 'top-songs' || s.mode === 'same-source'))));
  assert.ok(!/\b(drove|caused|because|thanks to|boosted|led to)\b/i.test(all.replace(/nothing here says one caused the other/g, '')));
  // The cover sentence carries its caveat inline.
  assert.equal(doc.cover.brief.sentence, 'Instagram followers on @eliasthornemusic rose +8,851, from 27,951 on Sep 14 to 36,802 on Sep 21 (+31.7%), around the same time as the Sep 15 reel and the Sep 17 photo (timing only; readings are a week apart).');
  assert.ok(deck.notes.week.some((n) => /^Did the post cause it\? The data can’t say\./.test(n)), 'one "did the post cause it?" answer is seeded');
  // 2026-09-27 (u28 integration): the cover leads with a same-source figure;
  // the cross-service streams sum is withheld from the cover (orientation only).
  assert.equal(doc.cover.figures[0].sectionId, 'week.listeners');
  assert.equal(doc.cover.figures[0].valueText, '2,558');
  assert.ok(doc.cover.figures.every((f) => !/added together|orientation/i.test(String(f.caption || '') + String(f.unit || ''))), 'no cross-platform sum on the cover');
  assert.ok(doc.cover.withheldFigures.some((f) => f.sectionId === 'period.what-changed' && f.reason === 'orientation'));
});

test('u28 clone · Delia Marsh: skips say why and the count covers rendered slides only', { skip: CLONE_SKIP }, () => {
  const doc = cloneDoc(KIT);
  const deck = doc.deck;
  assert.deepEqual(deck.slides.map((s) => s.key).filter((k) => !/^(stream-|posts-|post-|followers-board)/.test(k)), ['cover', 'trend', 'geography', 'best-post', 'followers:Delia Marsh', 'week', 'sources']);
  assert.deepEqual(deck.skipped.map((s) => s.title).filter((t) => t !== 'Top comments' && t !== 'Release'), ['Coming up']);
  const bp = deck.slides.find((s) => s.key === 'best-post');
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved Delia's anchor to Sep 27, so the Sep 22 Facebook post's
  // figure is now captured on Sep 27 (70 likes) against the same 5-day-old
  // usual (≈28); recomputed directly from loadWeeklyBrief/deck on the
  // fixture: 70/28 = 2.5×, matching opt-w1c-u21a-weekly-brief-fix.test.js's
  // same post card.
  assert.equal(bp.ratioText, '2.5× usual');
  assert.equal(bp.evidence.mode, 'range');
  assert.equal(bp.evidence.values, null, 'post-performance lists no peer values, so none are drawn');
  assert.match(bp.evidence.rangeNote, /own figure isn’t listed, so the band shows their range/);
  assert.match(bp.unitLine, /^likes \(Facebook doesn't report views for photos and text posts\)/);
  const fb = deck.slides.find((s) => s.key === 'followers:Delia Marsh').hero;
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved the capture clock to Sep 27, so the 7-day weekly window is
  // now Sep 21 → Sep 27; recomputed directly from composeReport on the
  // fixture — the base reading (fb.delta.fromDate) is Sep 21 itself, the
  // switch date, so the switch already happened AT the window's base
  // reading rather than strictly inside it, and switchAt is correctly null
  // (no in-window transition to mark). The switch-breaks-the-line behavior
  // itself is still covered on synthetic fixtures elsewhere (e.g.
  // tests/opt-w2-u210-roster-view.test.js, tests/opt-w1b-u18-passport.test.js).
  assert.equal(fb.switchAt, null, 'the switch predates this window\'s base reading');
});
