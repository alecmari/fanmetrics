'use strict';

/**
 * r19-c-save-parts.test.js — Plan C Task 3 (C2): part states, joins and the
 * Save summary. Part-by-part saving stays off: Save follows the 1.8.3 rule
 * (every required part of the site observed) on every site.
 *
 *   1. Every PART_NEEDS entry is proven on a fresh database and on databases
 *      that already hold the site (R48), the parts that left the map are
 *      pinned in plain sentences, and a search over every ordered pair of
 *      each site's recorded parts finds exactly PART_NEEDS.
 *   2. Gate parity: over the runs of tests/helpers/gate-parity.js, canSave is
 *      the 1.8.3 rule, and the gate, the payload and the stored record equal
 *      what the 1.8.3 code (eb49c067) gave (gate-parity-eb49c067.json), but
 *      for 'waiting' on a part captured while its need was not in.
 *   3. Why no site saves part by part: one pinned contents difference per
 *      site, from two direct imports of the default payload.
 *   4. A single full run writes the 1.8.3 rows (R17).
 *   5. The status shape, the Save label, the empty-run refusal, and which
 *      part is 'not-yet' and which is 'waiting'.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// The replay helper installs the electron stub; require it first.
const {
  replayRun, importReplay, seedFile, answerRoleMap, tableRows, normalisedRows, rowDigests,
  BASELINE_ROWS_PATH, FIXED_NOW,
} = require('./helpers/capture-replay-run.js');
const { replayFixtures, PLATFORMS } = require('./helpers/capture-replay-fixtures.js');
const PARITY = require('./helpers/gate-parity.js');
const { SPECS } = require('../electron/internal-tier/observer/checklist-spec.js');
const { CaptureSession } = require('../electron/internal-tier/observer/capture-session.js');
const { saveSummary } = require('../electron/capture/capture-session.js');
const { normalizeQuality } = require('../electron/capture/run-quality.js');
const {
  PART_NEEDS, needsOf, unmetNeeds, countSave, saveCount,
} = require('../electron/internal-tier/observer/part-needs.js');

// ── Helpers ─────────────────────────────────────────────────────────────────

const specRoles = (platform) => SPECS[platform].items.filter((i) => !i.blocked).map((i) => i.role);

/** The 1.8.3 Save rule, said here on its own: every required part of the spec observed. */
const rule183 = (platform, observed) => SPECS[platform].items
  .filter((i) => i.required)
  .every((i) => observed.has(i.role));

// 1.9 C Task 10: the parts that left the required list since 1.8.3 (each with
// its trace row and contents check, docs/CAPTURE-PART-TRACE-2026-11.md).
// SPECS is HEAD's spec, so rule183 above already leaves them out; the 1.8.3
// rule proper also asked for them.
const NO_LONGER_REQUIRED = Object.freeze({ pandora: Object.freeze(['top-tracks']) });
const rule183Proper = (platform, observed) => rule183(platform, observed)
  && (NO_LONGER_REQUIRED[platform] || []).every((r) => observed.has(r));
/** A run Save now allows that 1.8.3 held back only for a part that left the required list. */
const openedByTierChange = (platform, observed) => rule183(platform, observed) && !rule183Proper(platform, observed);

/**
 * The stored record as the 1.8.3 code wrote it: the parts that left the
 * required list marked required again, and the outcome worked out on that
 * (run-quality.js outcomeOf). Every other field is the record as it is.
 */
function as183Quality(platform, quality) {
  const back = NO_LONGER_REQUIRED[platform] || [];
  if (!quality || !back.length) return quality;
  const q = JSON.parse(JSON.stringify(quality));
  for (const p of q.parts) if (back.includes(p.role)) p.required = true;
  const ok = q.parts.length > 0 && q.parts.filter((p) => p.required).every((p) => p.state === 'got' || p.state === 'not-offered');
  q.outcome = ok ? 'complete' : 'gaps';
  return q;
}
/** run-quality.js outcomeOf, said here on its own. */
const outcomeOf = (parts) => (parts.length > 0 && parts.filter((p) => p.required)
  .every((p) => p.state === 'got' || p.state === 'not-offered') ? 'complete' : 'gaps');

/** PARITY.record, with the stored record read back as the 1.8.3 code wrote it. */
function record183(platform, status, payload) {
  const r = PARITY.record(status, payload);
  if (payload && payload.quality) r.q = PARITY.digest(as183Quality(platform, payload.quality));
  return r;
}

/** The tables whose (normalised) rows differ, sorted. */
function differingTables(rowsA, rowsB) {
  const a = normalisedRows(rowsA);
  const b = normalisedRows(rowsB);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((t) => JSON.stringify(a[t] || []) !== JSON.stringify(b[t] || []))
    .sort();
}

const fixtureIndex = (platform, part) => {
  const i = replayFixtures(platform).findIndex((f) => f.name.includes(part));
  assert.ok(i >= 0, `${platform}: no fixture named like ${part}`);
  return i;
};
const fixturesAt = (platform, idx) => idx.map((i) => JSON.parse(JSON.stringify(replayFixtures(platform)[i])));

/**
 * Two direct imports of the default payload into one database, against one
 * import of everything both held. Each go is { roles } or { fixtures } (and
 * domResults); FULL is the full recorded run.
 */
const FULL = Object.freeze({});
function twoGoesAgainstOne(platform, first, second, oneRun) {
  const opts = (g) => ({
    ...(g.roles ? { onlyRoles: g.roles } : {}),
    ...(g.fixtures ? { fixtures: fixturesAt(platform, g.fixtures) } : {}),
    ...(g.dom ? { onlyRoles: g.roles || (g.fixtures ? undefined : []), domResults: g.dom } : {}),
  });
  const a = importReplay(platform, { ...opts(first), runId: 'pin-go-1' });
  const b = importReplay(platform, { ...opts(second), db: a.db, runId: 'pin-go-2' });
  const rows = tableRows(a.db); // read before the next database opens
  const one = importReplay(platform, { ...opts(oneRun), runId: 'pin-one' });
  return { errors: [a.preview.error, b.preview.error, one.preview.error], rows, oneRows: tableRows(one.db) };
}

// ── 1. Every PART_NEEDS entry is proven, and the search finds no other ──────
//
// The rule (R48, R52). P needs N when, whatever the account's database
// already holds, a run that has P but not N writes exactly the rows the same
// run without P writes (P adds nothing at all, in any table, daily_snapshots
// included), and with N in the run P does add or change rows.
//
// "The same run" is every recorded answer of the site but those that bring N
// (run A), against run A without the answers that bring P (run B). BOTH runs
// must import, and the search checks that each does: a need is a dependence
// of one part on another inside a run that saves. When no run without N
// imports, that is the empty-run guard refusing the whole run, not P waiting
// for N; when A imports and B is refused, P is what makes the run import, so
// P adds something. Every ordered pair falls in exactly one class:
//   need                         both runs import, the rule holds (PART_NEEDS);
//   not a need                   both runs import, the rule fails;
//   no run without N imports     run A is refused as empty;
//   run B refused                run A imports, run B is refused as empty;
//   cannot be built              no recorded run has P without N (one answer
//                                brings both, or P only resolves with N).
//
// The databases a run is imported into:
//   fresh                   a database with nothing of the account saved yet;
//   earlier                 one that already holds one full run of the site,
//                           imported the day before (an account that has its
//                           songs and its other figures saved);
//   earlier-without:P       one that holds the day before's run of every
//                           answer but P's: an account that has its songs but
//                           not yet P's own rows. Needed because the recorded
//                           answers are the same every day: where P's rows are
//                           dated by the data, the full earlier run already
//                           holds the very rows P writes again, and a part
//                           whose rows do land would look as if it added
//                           nothing (Apple song-geo, pinned below).
// P adds nothing without N on all three. "With N, P adds or changes rows" is
// checked on fresh and on earlier-without:P (on `earlier` a full run is the
// run already saved the day before, so what P adds there says whether its
// rows are new that day, not whether they land).

const DAY = 24 * 60 * 60 * 1000;
const EARLIER_DAY = FIXED_NOW - DAY;

/** A site's answers (recorded fixtures, then the page reads of gate-parity.js) and the parts each brings. */
const answersCache = new Map();
function siteAnswers(platform) {
  if (!answersCache.has(platform)) {
    const fixtures = replayFixtures(platform);
    const dom = PARITY.DOM_INPUTS[platform] || [];
    const map = answerRoleMap(platform, { fixtures, domResults: dom });
    const offered = specRoles(platform);
    const parts = [...new Set(map.flat())].filter((r) => offered.includes(r)).sort();
    answersCache.set(platform, {
      all: [...map.keys()],
      parts,
      // Parts the site offers that no recorded answer brings: no pair with
      // them can be tried.
      neverRecorded: offered.filter((r) => !parts.includes(r)).sort(),
      without: (idx, role) => idx.filter((i) => !map[i].includes(role)),
      pick: (idx) => ({
        fixtures: idx.filter((i) => i < fixtures.length).map((i) => JSON.parse(JSON.stringify(fixtures[i]))),
        domResults: idx.filter((i) => i >= fixtures.length).map((i) => JSON.parse(JSON.stringify(dom[i - fixtures.length]))),
      }),
    });
  }
  return answersCache.get(platform);
}

/** The database file a condition starts from (undefined: a fresh one). */
const seedCache = new Map();
function seedFor(platform, db) {
  if (db === 'fresh') return undefined;
  const key = `${platform}\u0000${db}`;
  if (!seedCache.has(key)) {
    const site = siteAnswers(platform);
    const idx = db === 'earlier' ? site.all : site.without(site.all, db.slice('earlier-without:'.length));
    // An earlier run the import refuses as empty (Groover without
    // responseFeed, Daily Playlists without detailRows) leaves the database
    // as fresh: that is what such an account holds.
    seedCache.set(key, seedFile(platform, { ...site.pick(idx), now: EARLIER_DAY, runId: 'earlier-day' }).file);
  }
  return seedCache.get(key);
}

/** One run (a list of answer indexes) imported into one database: did it import, its rows, its parts. */
const landCache = new Map();
function land(platform, idx, db) {
  const key = `${platform}\u0000${db}\u0000${idx.join(',')}`;
  if (!landCache.has(key)) {
    const site = siteAnswers(platform);
    const out = importReplay(platform, { ...site.pick(idx), seed: seedFor(platform, db) });
    const rows = normalisedRows(tableRows(out.db));
    const observed = new Set(replayRun(platform, site.pick(idx)).run._session.getFragments().keys());
    landCache.set(key, { imports: !!out.result, error: out.preview.error, rows, observed });
  }
  return landCache.get(key);
}

const tablesDiffering = (a, b) => [...new Set([...Object.keys(a.rows), ...Object.keys(b.rows)])]
  .filter((t) => JSON.stringify(a.rows[t] || []) !== JSON.stringify(b.rows[t] || []))
  .sort();

/**
 * Runs A and B of the pair on one database (see the classes above):
 * { cls: 'compared', tables } (the tables whose rows differ between A and B;
 * [] = P adds nothing), or { cls: <another class>, why }.
 */
function addsWithout(platform, P, N, db) {
  const site = siteAnswers(platform);
  const A = site.without(site.all, N);
  const B = site.without(A, P);
  if (A.length === B.length) return { cls: 'cannot be built', why: `every answer with ${P} also brings ${N}` };
  const a = land(platform, A, db);
  if (!a.imports) return { cls: 'no run without N imports', why: a.error };
  if (!a.observed.has(P)) return { cls: 'cannot be built', why: `${P} does not resolve without ${N}` };
  if (a.observed.has(N)) return { cls: 'cannot be built', why: `${N} resolves without its own answers` };
  const b = land(platform, B, db);
  if (!b.imports) return { cls: 'run B refused', why: b.error };
  return { cls: 'compared', tables: tablesDiffering(a, b) };
}

/** What P adds to the full run (N in), on one database: the tables whose rows differ. */
function addsToFullRun(platform, P, db) {
  const site = siteAnswers(platform);
  return tablesDiffering(land(platform, site.all, db), land(platform, site.without(site.all, P), db));
}

const DBS = (P) => ['fresh', 'earlier', `earlier-without:${P}`];

/**
 * The class of one ordered pair, the same on all three databases:
 * { cls, why } for a pair that is not compared, else { cls: 'need' | 'not a
 * need', nothingOn: [databases where P adds nothing without N] }.
 */
function pairVerdict(platform, P, N) {
  const per = DBS(P).map((db) => [db, addsWithout(platform, P, N, db)]);
  const classes = [...new Set(per.map(([, r]) => r.cls))];
  assert.equal(classes.length, 1, `${platform} ${P}->${N}: a different class on another database (${classes})`);
  if (classes[0] !== 'compared') return { cls: classes[0], why: per[0][1].why };
  const nothingOn = per.filter(([, r]) => r.tables.length === 0).map(([db]) => db.replace(/:.*$/, ''));
  const needs = nothingOn.length === 3
    && addsToFullRun(platform, P, 'fresh').length > 0
    && addsToFullRun(platform, P, `earlier-without:${P}`).length > 0;
  return { cls: needs ? 'need' : 'not a need', nothingOn };
}

// [site, part, need, the tables the part adds or changes rows in with its need in].
const NEEDS = [
  ['pandora', 'track-detail', 'catalog', ['release_metric_points', 'releases']],
  ['pandora', 'track-sources', 'catalog', ['release_metric_points', 'release_sources']],
  ['spotify', 'song-playlists', 'catalog-view', ['release_insights']],
];
const needKey = ([platform, P, N]) => `${platform} ${P} ${N}`;

test('PART_NEEDS holds exactly the proven needs, frozen through', () => {
  const listed = [];
  for (const [platform, site] of Object.entries(PART_NEEDS)) {
    assert.ok(Object.isFrozen(site), platform);
    for (const [role, needs] of Object.entries(site)) {
      assert.ok(Object.isFrozen(needs), `${platform} ${role}`);
      for (const need of needs) listed.push([platform, role, need]);
    }
  }
  assert.ok(Object.isFrozen(PART_NEEDS));
  assert.deepEqual(listed.map(needKey).sort(), NEEDS.map(needKey).sort());
});

for (const [platform, P, N, withTables] of NEEDS) {
  test(`${platform} ${P} needs ${N}: without ${N} it adds no row, on a fresh database and on one that already holds the site; with ${N} it adds or changes rows`, () => {
    assert.deepEqual(needsOf(platform, P), [N]);
    for (const db of DBS(P)) {
      const r = addsWithout(platform, P, N, db);
      assert.equal(r.cls, 'compared', `${db}: ${r.why}`);
      assert.deepEqual(r.tables, [], `${db}: without ${N}, ${P} changed ${r.tables}`);
    }
    // With N in: the same tables on a fresh database and on one that has
    // everything but P from the day before.
    for (const db of ['fresh', `earlier-without:${P}`]) {
      assert.deepEqual(addsToFullRun(platform, P, db), withTables, `${db}: with ${N}`);
    }
    // Captured without its need it is 'waiting', live and stored; in the full
    // run it is in.
    const site = siteAnswers(platform);
    const caught = replayRun(platform, site.pick(site.without(site.all, N)));
    assert.equal(caught.status.parts.find((p) => p.role === P).state, 'waiting');
    assert.deepEqual(caught.status.parts.find((p) => p.role === P).needs, [N]);
    assert.equal(caught.payload.quality.parts.find((p) => p.role === P).state, 'waiting');
    const full = replayRun(platform, site.pick(site.all));
    assert.ok(['got', 'some'].includes(full.status.parts.find((p) => p.role === P).state));
  });
}

// The parts that left the map in fix round 4 (R48): their rows do not land
// without the need on an account with none of its songs saved, but the import
// also finds the songs among the account's saved releases, so on an account
// that has its songs they land without it. [site, part, need, the tables its
// rows land in on that account, rows added there].
const LAND_WITH_SONGS_SAVED = [
  ['apple', 'song-geo', 'details:songs', { release_geo: 9 }],
  ['spotify', 'song-geo', 'catalog-view', { release_geo: 20 }],
  ['spotify', 'song-info', 'catalog-view', { release_window_stats: 1 }],
  ['spotify', 'song-stats', 'catalog-view', { release_window_stats: 15 }],
];

for (const [platform, P, N, landsIn] of LAND_WITH_SONGS_SAVED) {
  test(`${platform} ${P}: on an account with none of its songs saved yet these rows do not land until ${N} is read; on an account that already has its songs they land without it`, () => {
    assert.deepEqual(needsOf(platform, P), [], `${P} is not listed`);
    // None of its songs saved yet: without N, P adds nothing; with N, it does.
    const fresh = addsWithout(platform, P, N, 'fresh');
    assert.equal(fresh.cls, 'compared', fresh.why);
    assert.deepEqual(fresh.tables, []);
    assert.ok(addsToFullRun(platform, P, 'fresh').length > 0);
    // Its songs saved the day before (every part but P): without N, P's rows land.
    const site = siteAnswers(platform);
    const A = site.without(site.all, N);
    const db = `earlier-without:${P}`;
    const withP = land(platform, A, db);
    const withoutP = land(platform, site.without(A, P), db);
    assert.deepEqual(tablesDiffering(withP, withoutP), Object.keys(landsIn));
    for (const [table, n] of Object.entries(landsIn)) {
      assert.equal(withP.rows[table].length - withoutP.rows[table].length, n, `${table}: rows added without ${N}`);
    }
  });
}

test('why the third database: on the full earlier run Spotify\'s song parts still show, Apple song-geo does not', () => {
  // Spotify's song rows are dated by the capture day, so a later day's rows
  // are new rows. Apple's song geography is dated by its data: the full
  // earlier run already holds those very rows, so the later run writes them
  // again unchanged. Only a database that has the songs but not their
  // geography (earlier-without:song-geo) shows that they land.
  for (const P of ['song-geo', 'song-info', 'song-stats']) {
    assert.ok(addsWithout('spotify', P, 'catalog-view', 'earlier').tables.length > 0, P);
  }
  assert.deepEqual(addsWithout('apple', 'song-geo', 'details:songs', 'earlier').tables, []);
});

test('apple kpi:ltd: without details:songs it changes only the day\'s account row; the period of its song rows needs details:songs', () => {
  assert.deepEqual(needsOf('apple', 'kpi:ltd'), [], 'it adds something without details:songs, so it is not listed');
  const site = siteAnswers('apple');
  // Without details:songs: only daily_snapshots, which gets the lifetime stream total.
  const A = site.without(site.all, 'details:songs');
  const a = land('apple', A, 'fresh');
  const b = land('apple', site.without(A, 'kpi:ltd'), 'fresh');
  assert.deepEqual(tablesDiffering(a, b), ['daily_snapshots']);
  const streams = (l) => l.rows.daily_snapshots.map((r) => JSON.parse(JSON.parse(r).payload_json).streams);
  assert.deepEqual(streams(a), [39330]);
  assert.deepEqual(streams(b), [null]);
  // With details:songs: the songs' 10 release_metric_points rows are filed
  // under the period kpi:ltd names ('ltd'); without kpi:ltd the same rows say 'l28'.
  const c = land('apple', site.all, 'fresh');
  const d = land('apple', site.without(site.all, 'kpi:ltd'), 'fresh');
  assert.deepEqual(tablesDiffering(c, d), ['daily_snapshots', 'release_metric_points']);
  const periods = (l) => l.rows.release_metric_points.map((r) => JSON.parse(JSON.parse(r).payload_json).period);
  assert.deepEqual(periods(c), Array(10).fill('ltd'));
  assert.deepEqual(periods(d), Array(10).fill('l28'));
});

// The search's result, pinned per site, so a new recording or a changed
// import that moves a pair shows here.
const CLASSES = ['need', 'not a need', 'no run without N imports', 'run B refused', 'cannot be built'];
// Per site, how many ordered pairs fall in each class.
const CLASS_COUNTS = {
  amazon: { need: 0, 'not a need': 18, 'no run without N imports': 0, 'run B refused': 10, 'cannot be built': 14 },
  apple: { need: 0, 'not a need': 56, 'no run without N imports': 0, 'run B refused': 0, 'cannot be built': 0 },
  dailyplaylists: { need: 0, 'not a need': 2, 'no run without N imports': 1, 'run B refused': 2, 'cannot be built': 1 },
  groover: { need: 0, 'not a need': 19, 'no run without N imports': 3, 'run B refused': 5, 'cannot be built': 3 },
  pandora: { need: 2, 'not a need': 54, 'no run without N imports': 0, 'run B refused': 0, 'cannot be built': 0 },
  spotify: { need: 1, 'not a need': 209, 'no run without N imports': 0, 'run B refused': 0, 'cannot be built': 0 },
  submithub: { need: 0, 'not a need': 0, 'no run without N imports': 0, 'run B refused': 2, 'cannot be built': 0 },
};
// Every pair that is not compared, by name. Among them:
//   - Groover bandStats, campaigns and submissionDetail -> responseFeed: no
//     run without responseFeed imports (pinned in a sentence below);
//   - "run B refused": run A imports only because of P (Amazon's top tracks,
//     Groover's feed, Daily Playlists' detail rows, SubmitHub's two reads);
//   - "cannot be built": one recorded answer brings both parts (Amazon's
//     report answers; Groover's track list carries the feed).
const NOT_COMPARED = {
  amazon: {
    'no run without N imports': [],
    'run B refused': [
      'topTracks->entityGeo',
      'topTracks->featuredPlaylists',
      'topTracks->listeners',
      'topTracks->streamSources',
      'topTracks->streams',
      'entityGeo->topTracks',
      'featuredPlaylists->topTracks',
      'listeners->topTracks',
      'streamSources->topTracks',
      'streams->topTracks',
    ],
    'cannot be built': [
      'featuredPlaylists->entityGeo: every answer with featuredPlaylists also brings entityGeo',
      'entityGeo->listeners: every answer with entityGeo also brings listeners',
      'featuredPlaylists->listeners: every answer with featuredPlaylists also brings listeners',
      'streamSources->listeners: every answer with streamSources also brings listeners',
      'streams->listeners: every answer with streams also brings listeners',
      'topAlbums->listeners: every answer with topAlbums also brings listeners',
      'featuredPlaylists->streamSources: every answer with featuredPlaylists also brings streamSources',
      'topAlbums->streamSources: every answer with topAlbums also brings streamSources',
      'entityGeo->streams: every answer with entityGeo also brings streams',
      'featuredPlaylists->streams: every answer with featuredPlaylists also brings streams',
      'listeners->streams: every answer with listeners also brings streams',
      'streamSources->streams: every answer with streamSources also brings streams',
      'topAlbums->streams: every answer with topAlbums also brings streams',
      'topAlbums->topTracks: every answer with topAlbums also brings topTracks',
    ],
  },
  apple: {
    'no run without N imports': [],
    'run B refused': [],
    'cannot be built': [],
  },
  dailyplaylists: {
    'no run without N imports': [
      'songCards->detailRows',
    ],
    'run B refused': [
      'detailRows->headerStats',
      'detailRows->songCards',
    ],
    'cannot be built': [
      'headerStats->detailRows: every answer with headerStats also brings detailRows',
    ],
  },
  groover: {
    'no run without N imports': [
      'bandStats->responseFeed',
      'campaigns->responseFeed',
      'submissionDetail->responseFeed',
    ],
    'run B refused': [
      'responseFeed->bandStats',
      'responseFeed->campaigns',
      'responseFeed->perTrackView',
      'responseFeed->submissionDetail',
      'responseFeed->tracks',
    ],
    'cannot be built': [
      'perTrackView->responseFeed: every answer with perTrackView also brings responseFeed',
      'tracks->responseFeed: every answer with tracks also brings responseFeed',
      'perTrackView->tracks: every answer with perTrackView also brings tracks',
    ],
  },
  pandora: {
    'no run without N imports': [],
    'run B refused': [],
    'cannot be built': [],
  },
  spotify: {
    'no run without N imports': [],
    'run B refused': [],
    'cannot be built': [],
  },
  submithub: {
    'no run without N imports': [],
    'run B refused': [
      'songList->activityBlocks',
      'activityBlocks->songList',
    ],
    'cannot be built': [],
  },
};
// Per site, among the pairs compared: how many times P adds nothing without N
// on fresh, on earlier, on earlier-without:P.
const NOTHING_COUNTS = {
  amazon: [1, 1, 1],
  apple: [8, 21, 7],
  dailyplaylists: [1, 1, 1],
  groover: [11, 11, 11],
  pandora: [15, 15, 15],
  spotify: [32, 29, 29],
  submithub: [0, 0, 0],
};
// Offered parts no recorded answer brings: they are in no pair.
const NEVER_RECORDED = {
  amazon: ['alexaIndex', 'fanTiers', 'pitchAlbums', 'topCountries', 'voiceActions', 'voiceRequests'],
  apple: ['age', 'gender', 'kpi:l28', 'kpi:l56', 'kpi:l7', 'kpi:l84', 'kpi:ytd', 'playlists', 'stations', 'territory'],
  dailyplaylists: [],
  groover: [],
  pandora: [],
  spotify: ['release-engagement', 'releases-v2'],
  submithub: ['campaigns', 'resultsStats'],
};

test('the search: every ordered pair of each site\'s recorded parts falls in one class; the needs found are exactly PART_NEEDS', () => {
  const found = [];
  const named = {};
  const classCounts = {};
  const nothingCounts = {};
  const neverRecorded = {};
  for (const platform of PLATFORMS) {
    const { parts, neverRecorded: never } = siteAnswers(platform);
    neverRecorded[platform] = never;
    named[platform] = { 'no run without N imports': [], 'run B refused': [], 'cannot be built': [] };
    const counts = Object.fromEntries(CLASSES.map((c) => [c, 0]));
    const nothing = [0, 0, 0];
    for (const N of parts) {
      for (const P of parts) {
        if (P === N) continue;
        const v = pairVerdict(platform, P, N);
        counts[v.cls] += 1;
        if (v.cls === 'cannot be built') named[platform][v.cls].push(`${P}->${N}: ${v.why}`);
        else if (named[platform][v.cls]) named[platform][v.cls].push(`${P}->${N}`);
        else {
          ['fresh', 'earlier', 'earlier-without'].forEach((db, i) => { if (v.nothingOn.includes(db)) nothing[i] += 1; });
          if (v.cls === 'need') found.push([platform, P, N]);
        }
      }
    }
    classCounts[platform] = counts;
    nothingCounts[platform] = nothing;
  }
  assert.deepEqual(found.map(needKey).sort(), NEEDS.map(needKey).sort());
  assert.deepEqual(classCounts, CLASS_COUNTS);
  assert.deepEqual(named, NOT_COMPARED);
  assert.deepEqual(nothingCounts, NOTHING_COUNTS);
  assert.deepEqual(neverRecorded, NEVER_RECORDED);
});

test('groover: without responseFeed nothing from Groover imports at all; with it bandStats and submissionDetail add rows', () => {
  // So bandStats and submissionDetail are not listed as needing responseFeed:
  // without it the empty-run guard refuses the whole run (R52), it is not
  // the part waiting for responseFeed.
  const site = siteAnswers('groover');
  const withoutFeed = site.without(site.all, 'responseFeed');
  for (const P of ['bandStats', 'submissionDetail']) {
    assert.deepEqual(needsOf('groover', P), []);
    for (const db of DBS(P)) {
      const run = land('groover', withoutFeed, db);
      assert.equal(run.imports, false, `${db}: a run without responseFeed imports`);
      assert.match(run.error, /nothing was captured/i);
    }
  }
  assert.deepEqual(addsToFullRun('groover', 'bandStats', 'fresh'), ['pitch_band_stats', 'pitch_submissions']);
  assert.deepEqual(addsToFullRun('groover', 'submissionDetail', 'fresh'), ['pitch_submissions']);
});

test('SubmitHub activity lands without the song list (page reads)', () => {
  const activity = PARITY.DOM_INPUTS.submithub[1];
  const alone = importReplay('submithub', { onlyRoles: [], domResults: [activity] });
  assert.equal(alone.preview.error, undefined);
  assert.equal(alone.rowCounts.pitch_submissions, 1, 'the response row lands');
  assert.deepEqual(needsOf('submithub', 'activityBlocks'), []);
  const status = replayRun('submithub', { onlyRoles: [], domResults: [activity] }).status;
  assert.equal(status.parts.find((p) => p.role === 'activityBlocks').state, 'got');
});

test('needsOf: a fresh list; [] for an unknown site or part', () => {
  const a = needsOf('spotify', 'song-playlists');
  a.push('x');
  assert.deepEqual(needsOf('spotify', 'song-playlists'), ['catalog-view']);
  assert.deepEqual(needsOf('SPOTIFY', 'song-playlists'), ['catalog-view']);
  assert.deepEqual(needsOf('spotify', 'song-geo'), []);
  assert.deepEqual(needsOf('nowhere', 'song-playlists'), []);
  assert.deepEqual(needsOf(null, null), []);
});

// ── 2. Gate parity with the 1.8.3 code ──────────────────────────────────────
//
// The rule (rule183 above) is the one eb49c067's
// CaptureSession._allRequiredSatisfied() applies: every spec item marked
// required has a fragment, blocked or not. Checked two ways: on the observer
// over subsets of the spec's parts, and on replayed runs against the records
// the 1.8.3 code gave for the same runs.
//
// NEVER regenerate gate-parity-eb49c067.json from HEAD: the check would then
// compare the code with itself and hide any drift in the gate or the stored
// record. The records come from tests/helpers/gen-gate-parity.js run on an
// extracted eb49c067 tree (it refuses any other). On an intended payload
// change, narrow what is compared here (`p`), or regenerate from a pinned
// eb49c067 archive with that script.

const PARITY_RECORDS = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'r19-baseline', 'gate-parity-eb49c067.json'), 'utf8',
)).records;

// Runs per site, and how many of them can be saved. Pinned, so a change in the
// run list or in the gate shows here.
// 1.9 C Task 10: pandora top-tracks is no longer required, so the Pandora runs
// that held every other required part but not it can now be saved (1.8.3:
// pandora [256, 16] on the observer, [184, 64] replayed).
const OBSERVER_COUNTS = {
  amazon: [128, 26], apple: [138, 19], dailyplaylists: [8, 2], groover: [64, 8],
  pandora: [256, 32], spotify: [140, 16], submithub: [32, 8],
};
const REPLAY_COUNTS = {
  amazon: [129, 114], apple: [228, 0], dailyplaylists: [136, 85], groover: [162, 107],
  pandora: [184, 87], spotify: [196, 47], submithub: [16, 4],
};

test('gate parity on the observer: canSave = canImport = every required part observed', () => {
  const counts = {};
  for (const platform of Object.keys(SPECS)) {
    const roles = SPECS[platform].items.map((i) => i.role);
    let runs = 0;
    let open = 0;
    for (const key of PARITY.subsetKeys(roles.length, platform)) {
      const on = key === '' ? [] : key.split(',').map((i) => roles[Number(i)]);
      const s = new CaptureSession(platform, 'acc');
      for (const r of on) s.observe(r, true);
      const st = s.getState();
      const want = rule183(platform, new Set(on));
      assert.equal(st.canSave, want, `${platform} [${on}]`);
      assert.equal(st.canImport, want, `${platform} [${on}]`);
      assert.equal(st.session, want ? 'complete' : 'active');
      // Where HEAD and the 1.8.3 rule differ, it is only for a part that left
      // the required list.
      if (want !== rule183Proper(platform, new Set(on))) assert.ok(openedByTierChange(platform, new Set(on)), `${platform} [${on}]`);
      runs += 1;
      if (want) open += 1;
    }
    counts[platform] = [runs, open];
  }
  assert.deepEqual(counts, OBSERVER_COUNTS);
});

test('gate parity on replayed runs: the gate, the payload and the stored record equal eb49c067\'s', () => {
  const counts = {};
  const waitingRuns = {};
  const openedRuns = {};
  for (const platform of PLATFORMS) {
    const fx = replayFixtures(platform);
    const dom = PARITY.DOM_INPUTS[platform] || [];
    const keys = PARITY.subsetKeys(fx.length + dom.length, platform);
    // (A JSON object lists number-like keys first, so the lists are compared sorted.)
    assert.deepEqual([...keys].sort(), Object.keys(PARITY_RECORDS[platform]).sort(), `${platform}: the run list`);
    let open = 0;
    for (const key of keys) {
      const idx = key === '' ? [] : key.split(',').map(Number);
      const fixtures = idx.filter((i) => i < fx.length).map((i) => JSON.parse(JSON.stringify(fx[i])));
      const domResults = idx.filter((i) => i >= fx.length).map((i) => JSON.parse(JSON.stringify(dom[i - fx.length])));
      const { run, status, payload } = replayRun(platform, { fixtures, domResults });
      const was = PARITY_RECORDS[platform][key];
      const now = PARITY.record(status, payload);
      const at = `${platform} [${key}]`;
      // The gate. 1.9 C Task 10: a run that 1.8.3 held back only for a part
      // that left the required list can now be saved; every other run's gate
      // is 1.8.3's.
      const observed = new Set(run._session.getFragments().keys());
      const want = rule183(platform, observed);
      assert.equal(status.canSave, want, at);
      assert.equal(status.canImport, want, at);
      if (openedByTierChange(platform, observed)) {
        assert.deepEqual([was.c, now.c], [false, true], at);
        openedRuns[platform] = (openedRuns[platform] || 0) + 1;
      } else assert.equal(now.c, was.c, at);
      // HEAD's stored outcome is its own parts' outcome (R89 M-5).
      if (payload && payload.quality) assert.equal(payload.quality.outcome, outcomeOf(payload.quality.parts), at);
      if (want) open += 1;
      // What is sent, but for the stored record.
      assert.equal(now.p, was.p, `${at}: the payload`);
      // The stored record: the same, but 'waiting' for a captured part whose
      // need was not in (1.8.3 stored it as got or some).
      const items = run._session.getState().items;
      const byRole = new Map(items.map((i) => [i.role, i]));
      const unmet = unmetNeeds(platform, items);
      assert.equal(now.s.length, was.s.length, at);
      for (let i = 0; i < now.s.length; i += 1) {
        const role = payload.quality.parts[i].role;
        if (now.s[i] === 'w') {
          assert.ok(was.s[i] === 'g' || was.s[i] === 's', `${at}: ${role} was ${was.s[i]}`);
          assert.ok(unmet.has(role), `${at}: ${role} waits only for a need`);
          const item = byRole.get(role);
          assert.ok(item.state === 'satisfied' || item.state === 'partial', `${at}: ${role} was captured`);
        } else {
          assert.equal(now.s[i], was.s[i], `${at}: ${role}`);
        }
      }
      // 1.9 C Task 10: read back as 1.8.3 wrote it (required restored), the
      // stored record is 1.8.3's.
      if (!now.s.includes('w')) assert.equal(record183(platform, status, payload).q, was.q, `${at}: the stored record`);
      else waitingRuns[platform] = (waitingRuns[platform] || 0) + 1;
      // One count: the live summary, the observer and the stored tally.
      const sc = run._session.getState().saveCount;
      assert.deepEqual([status.save.parts, status.save.total], [sc.parts, sc.total], at);
      assert.deepEqual([payload.quality.saved, payload.quality.total], [sc.parts, sc.total], at);
    }
    counts[platform] = [keys.length, open];
  }
  assert.deepEqual(counts, REPLAY_COUNTS);
  // 1.9 C Task 10: the replayed runs Save now allows that 1.8.3 held back
  // only for pandora top-tracks (64 -> 87 above).
  assert.deepEqual(openedRuns, { pandora: 23 });
  // Runs that hold a part captured without its need (Pandora track-detail or
  // track-sources without catalog; Spotify song-playlists without
  // catalog-view): 18 runs. Before fix round 4 (R48) the map also held Apple
  // song-geo and Spotify song-geo, song-info and song-stats: 38 runs then.
  assert.deepEqual(waitingRuns, { pandora: 10, spotify: 8 });
});

// ── 3. Why no site saves part by part ───────────────────────────────────────
//
// One pinned contents difference per site: two direct imports of the default
// payload into one database against one import of what both held. The day a
// site is switched to part-by-part saving, its pin is where to start.

test('spotify: a song list saved after a full run blanks the songs\' 28-day figures (release_metric_points)', () => {
  const songsAll = fixtureIndex('spotify', 'songs-time-filter-all');
  const { errors, rows, oneRows } = twoGoesAgainstOne('spotify', FULL, { fixtures: [songsAll] }, FULL);
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.deepEqual(differingTables(rows, oneRows), ['daily_snapshots', 'release_metric_points']);
  const filled = (list) => list.filter((r) => JSON.parse(r.payload_json).signals.listeners28d != null).length;
  assert.ok(filled(oneRows.release_metric_points) > 0);
  assert.equal(filled(rows.release_metric_points), 0, 'the later go replaced every row with listeners28d blank');
});

test('spotify: gender and gender-by-age saved apart blank each other\'s shares (audience_demographics)', () => {
  for (const [a, b] of [['gender', 'gender-by-age'], ['gender-by-age', 'gender']]) {
    const { rows, oneRows } = twoGoesAgainstOne('spotify', { roles: [a] }, { roles: [b] }, { roles: [a, b] });
    assert.deepEqual(differingTables(rows, oneRows), ['audience_demographics'], `${a} then ${b}`);
    const blank = (list) => list.filter((r) => r.pct === null).length;
    assert.ok(blank(rows.audience_demographics) > blank(oneRows.audience_demographics), `${a} then ${b}: shares blanked`);
  }
});

test('apple: albums saved alone are dated by the clock, not the data (catalog_album_stats)', () => {
  const { rows, oneRows } = twoGoesAgainstOne('apple', { roles: ['details:albums'] }, FULL, FULL);
  assert.deepEqual(differingTables(rows, oneRows), ['catalog_album_stats', 'daily_snapshots']);
  const dates = (list) => [...new Set(list.map((r) => r.captured_at))].sort();
  assert.deepEqual(dates(oneRows.catalog_album_stats), ['2026-08-15']);
  assert.deepEqual(dates(rows.catalog_album_stats), ['2026-08-15', '2026-08-17'], 'the albums alone are dated by the clock');
});

test('apple: two city windows saved apart leave city rows under both periods (audience_geo)', () => {
  const ltd = 42;
  const [l84, l28] = [33, 27];
  const { errors, rows, oneRows } = twoGoesAgainstOne('apple', { fixtures: [ltd, l84] }, { fixtures: [ltd, l28] }, { fixtures: [ltd, l84, l28] });
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.ok(differingTables(rows, oneRows).includes('audience_geo'));
  const periods = (list) => list.filter((r) => r.scope === 'city').reduce((m, r) => ({ ...m, [r.period]: (m[r.period] || 0) + 1 }), {});
  assert.deepEqual(periods(oneRows.audience_geo), { l28: 10 });
  assert.deepEqual(periods(rows.audience_geo), { l28: 10, l84: 10 });
});

test('amazon: the later go\'s window replaces the one a single run keeps (audience_sources, daily_snapshots)', () => {
  const A = ['topTracks', 'topAlbums'];
  const B = ['entityGeo', 'featuredPlaylists'];
  const { errors, rows, oneRows } = twoGoesAgainstOne('amazon', { roles: A }, { roles: B }, { roles: [...A, ...B] });
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.deepEqual(differingTables(rows, oneRows), ['audience_sources', 'daily_snapshots']);
  // The sources of the day: two goes keep the later go's 'lifetime' window,
  // one run keeps 'last_7_days'.
  const sources = (list) => Object.fromEntries(list.map((r) => [r.source, `${JSON.parse(r.payload_json).window} ${r.percentage}`]));
  assert.deepEqual(sources(rows.audience_sources), {
    Browse: 'lifetime 46', Library: 'lifetime 52', Playlist: 'lifetime 1', Station: 'lifetime 1',
  });
  assert.deepEqual(sources(oneRows.audience_sources), {
    Browse: 'last_7_days 23', Library: 'last_7_days 74', Playlist: 'last_7_days 0', Station: 'last_7_days 3',
  });
  // The day's account row follows the same window.
  const day = (list) => list.map((r) => {
    const p = JSON.parse(r.payload_json);
    return `${r.snapshot_date} ${p.window_label} listeners ${r.listeners} streams ${p.streams}`;
  });
  assert.deepEqual(day(rows.daily_snapshots), ['2026-08-16 lifetime listeners 217 streams 2275']);
  assert.deepEqual(day(oneRows.daily_snapshots), ['2026-08-16 last_7_days listeners 14 streams 36']);
});

test('pandora: a later go with fewer parts replaces the day\'s account stream total (daily_snapshots)', () => {
  const A = ['time-series', 'zip3', 'events', 'spotlights'];
  const B = ['time-series', 'catalog', 'top-tracks', 'track-sources', 'track-detail'];
  const { errors, rows, oneRows } = twoGoesAgainstOne('pandora', { roles: A }, { roles: B }, { roles: [...A, ...B] });
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.deepEqual(differingTables(rows, oneRows), ['daily_snapshots']);
  // One row for the day either way; two goes leave the later go's stream
  // total (183), one run keeps 766. The two-goes row is the later go's alone.
  const day = (list) => list.map((r) => {
    const p = JSON.parse(r.payload_json);
    return `${r.snapshot_date} ${p.window_label} listeners ${r.listeners} streams ${p.streams}`;
  });
  assert.deepEqual(day(rows.daily_snapshots), ['2026-08-16 l365 listeners 6 streams 183']);
  assert.deepEqual(day(oneRows.daily_snapshots), ['2026-08-16 l365 listeners 6 streams 766']);
  const laterAlone = importReplay('pandora', { onlyRoles: B, runId: 'pin-later-alone' });
  assert.deepEqual(normalisedRows(rows).daily_snapshots, normalisedRows(tableRows(laterAlone.db)).daily_snapshots);
});

test('groover: the feed saved early, then the full run, leaves extra submissions and status events (pitch_submissions, pitch_status_events)', () => {
  const { errors, rows, oneRows } = twoGoesAgainstOne('groover', { roles: ['responseFeed', 'tracks'] }, FULL, FULL);
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.deepEqual(differingTables(rows, oneRows), ['pitch_status_events', 'pitch_submissions']);
  assert.equal(rows.pitch_submissions.length - oneRows.pitch_submissions.length, 10);
  assert.equal(rows.pitch_status_events.length - oneRows.pitch_status_events.length, 17);
});

test('submithub: the song list saved alone, then the full run, leaves a stale "pending" row and one status event (pitch_submissions, pitch_status_events)', () => {
  const [list, activity] = PARITY.DOM_INPUTS.submithub;
  const { errors, rows, oneRows } = twoGoesAgainstOne('submithub', { dom: [list] }, { dom: [list, activity] }, { dom: [list, activity] });
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.deepEqual(differingTables(rows, oneRows), ['pitch_status_events', 'pitch_submissions']);
  assert.deepEqual(rows.pitch_submissions.map((r) => `${r.curator_name || ''}|${r.status}`).sort(), ['Synthetic Curator 1|rejected', '|pending']);
  assert.deepEqual(oneRows.pitch_submissions.map((r) => `${r.curator_name || ''}|${r.status}`), ['Synthetic Curator 1|rejected']);
  assert.equal(rows.pitch_status_events.length, 1, 'two goes write one status event');
  assert.equal(oneRows.pitch_status_events.length, 0, 'one run writes none');
});

test('dailyplaylists: two page-read goes leave one status event a single run does not (pitch_status_events)', () => {
  // The verifier's c4-repro (verify-task-3-final/c4-repro.test.js), on the default payload.
  const cards = { artistName: 'Sample Artist A', hydrated: true, cardCount: 2, expandedCount: 1 };
  const mapped = { rows: [{ trackTitle: 'Synthetic Song 2', playlistName: 'Synthetic List 2', curatorName: 'Curator 2', rawDate: '02/08/2026', rawStatus: 'Pending', playlistTrackCount: 10, playlistSaves: 5 }] };
  const raw1 = PARITY.DOM_INPUTS.dailyplaylists[3];
  const { errors, rows, oneRows } = twoGoesAgainstOne('dailyplaylists', { dom: [cards, mapped] }, { dom: [cards, raw1] }, { dom: [cards, mapped, cards, raw1] });
  assert.deepEqual(errors, [undefined, undefined, undefined]);
  assert.deepEqual(differingTables(rows, oneRows), ['pitch_status_events']);
  assert.equal(oneRows.pitch_status_events.length, 0);
  assert.equal(rows.pitch_status_events.length, 1);
});

// ── 4. R17: a single full run keeps the 1.8.3 rows ──────────────────────────
//
// tests/fixtures/r19-baseline/baseline-1.8.3-rows.json holds, per platform, a
// SHA-256 per table of the rows one full replay import writes (rowDigests in
// the replay helper). A mismatch names the table.
// Since the 1.9 merge, release_metric_points digests include Plan E's payload_json dataThrough, dataThroughBasis and readAt.
const ROWS_BASELINE = JSON.parse(fs.readFileSync(BASELINE_ROWS_PATH, 'utf8')).digests;

test('R17: a single full run writes the same rows as 1.8.3, table by table', () => {
  const runs = Object.fromEntries(PLATFORMS.map((p) => [p, () => importReplay(p)]));
  runs['submithub+dom'] = () => importReplay('submithub', { onlyRoles: [], domResults: PARITY.DOM_INPUTS.submithub });
  assert.deepEqual(Object.keys(runs).sort(), Object.keys(ROWS_BASELINE).sort());
  for (const [key, run] of Object.entries(runs)) {
    const one = run();
    const got = rowDigests(tableRows(one.db), one.rowCounts);
    const want = ROWS_BASELINE[key];
    assert.deepEqual(Object.keys(got), Object.keys(want), `${key}: the tables a full run writes`);
    for (const table of Object.keys(want)) {
      assert.equal(got[table], want[table], `${key}: the rows of ${table} differ from 1.8.3`);
    }
  }
});

// ── 5. Status, label, refusal, not-yet and waiting ──────────────────────────

test('getStatus carries canSave, save { parts, total, label } and parts[] with needs and notAsked', () => {
  const { status } = replayRun('dailyplaylists');
  assert.equal(status.canSave, true);
  assert.equal(status.canImport, true);
  assert.deepEqual(status.save, { parts: 3, total: 3, label: 'Save all 3 parts' });
  assert.deepEqual(status.parts.map((p) => p.role), status.steps.map((s) => s.role));
  for (const p of status.parts) {
    // 1.9 C Task 10 adds feeds, skipMeans and dueInDays beside the others.
    assert.deepEqual(Object.keys(p).sort(), ['dueInDays', 'expected', 'feeds', 'label', 'needs', 'notAsked', 'observed', 'reason', 'required', 'role', 'skipMeans', 'state'].sort());
    assert.equal(p.notAsked, false);
    assert.deepEqual(p.needs, needsOf('dailyplaylists', p.role));
  }
  const sp = replayRun('spotify').status;
  assert.deepEqual(sp.parts.find((p) => p.role === 'song-playlists').needs, ['catalog-view']);
  assert.deepEqual(sp.parts.find((p) => p.role === 'song-geo').needs, []);
  assert.equal(sp.parts.find((p) => p.role === 'stream-sources').state, 'not-offered');
  assert.equal(sp.save.total, sp.parts.filter((p) => p.state !== 'not-offered').length);
});

test('the Save label: "Save all 8 parts" and "Save 5 of 8 parts"', () => {
  const all = replayRun('pandora').status;
  assert.equal(all.canSave, true);
  assert.deepEqual(all.save, { parts: 8, total: 8, label: 'Save all 8 parts' });
  const { run, status: some } = replayRun('pandora', { onlyRoles: ['time-series', 'catalog', 'top-tracks', 'zip3', 'events'] });
  assert.deepEqual(some.save, { parts: 5, total: 8, label: 'Save 5 of 8 parts' });
  // The label counts parts; whether Save is on is still the 1.8.3 rule.
  assert.equal(some.canSave, rule183('pandora', new Set(run._session.getFragments().keys())));
});

test('saveSummary (hand-made parts): counts got and some, leaves out not-offered and notAsked', () => {
  const parts = [
    { role: 'a', state: 'got', notAsked: false },
    { role: 'b', state: 'some', notAsked: false },
    { role: 'c', state: 'not-yet', notAsked: false },
    { role: 'd', state: 'not-yet', notAsked: true },
    { role: 'e', state: 'got', notAsked: true },
    { role: 'f', state: 'not-offered', notAsked: false },
    { role: 'g', state: 'waiting', notAsked: false },
  ];
  assert.deepEqual(saveSummary(parts), { parts: 2, total: 4, label: 'Save 2 of 4 parts' });
  assert.deepEqual(saveSummary([{ role: 'a', state: 'got', notAsked: false }]), { parts: 1, total: 1, label: 'Save 1 part' });
  assert.deepEqual(saveSummary([{ role: 'a', state: 'not-yet', notAsked: false }]), { parts: 0, total: 1, label: 'Save 0 of 1 part' });
  assert.deepEqual(saveSummary([]), { parts: 0, total: 0, label: 'Save 0 of 0 parts' });
});

test('the observer\'s saveCount: parts in and not waiting for a need, out of the parts not blocked', () => {
  const s = new CaptureSession('spotify', 'acc');
  s.observe('stats:28d', true);
  s.observe('song-playlists', true);
  const st = s.getState();
  const total = st.items.filter((i) => i.state !== 'blocked').length;
  assert.deepEqual(st.saveCount, { parts: 1, total }, 'song-playlists waits for catalog-view');
  s.observe('catalog-view', true);
  assert.deepEqual(s.getState().saveCount, { parts: 3, total });
  assert.deepEqual(saveCount('spotify', []), { parts: 0, total: 0 });
  assert.deepEqual(new CaptureSession('nowhere', 'acc').getState().saveCount, { parts: 0, total: 0 });
});

test('one count: countSave is what saveSummary, the observer\'s saveCount and the stored tally give; notAsked is left out live and by the observer, and the stored part carries no notAsked yet', () => {
  const parts = [
    { role: 'a', state: 'got' },
    { role: 'b', state: 'some' },
    { role: 'c', state: 'waiting' },
    { role: 'd', state: 'not-yet' },
    { role: 'e', state: 'not-offered' },
    { role: 'f', state: 'got', notAsked: true },
    { role: 'g', state: 'not-yet', notAsked: true },
  ];
  assert.deepEqual(countSave(parts), { parts: 2, total: 4 });
  const { parts: n, total } = saveSummary(parts);
  assert.deepEqual({ parts: n, total }, countSave(parts));
  // The stored tally (run-quality.js) on the same states. A stored part has
  // no notAsked field yet (normalizeQuality keeps known fields only), so the
  // parts not asked for are left out by hand here: a later task that sets
  // notAsked must also store it for the stored tally to leave them out.
  const stored = normalizeQuality({ v: 1, outcome: 'gaps', parts: parts.filter((p) => !p.notAsked) });
  assert.deepEqual([stored.saved, stored.total], [2, 4]);
  const keptAll = normalizeQuality({ v: 1, outcome: 'gaps', parts });
  assert.ok(keptAll.parts.every((p) => !('notAsked' in p)), 'the stored part carries no notAsked yet');
  assert.deepEqual([keptAll.saved, keptAll.total], [3, 6], 'so the stored tally still counts them');
  // The observer's items: an item flagged notAsked is left out of both counts.
  const items = [
    { role: 'stats:28d', state: 'satisfied' },
    { role: 'stats:7d', state: 'partial' },
    { role: 'song-playlists', state: 'satisfied' },
    { role: 'stats:12mo', state: 'missing' },
    { role: 'stream-sources', state: 'blocked' },
    { role: 'gender', state: 'satisfied', notAsked: true },
  ];
  assert.deepEqual(saveCount('spotify', items), { parts: 2, total: 4 });
  assert.deepEqual(countSave([]), { parts: 0, total: 0 });
  assert.deepEqual(countSave(null), { parts: 0, total: 0 });
});

test('a truly empty run is still refused by the import', () => {
  const { status } = replayRun('spotify', { onlyRoles: [] });
  assert.equal(status.canSave, false);
  assert.match(importReplay('spotify', { onlyRoles: [] }).preview.error, /nothing was captured/i);
});

test('a required part that was not read is "not yet" (Apple: kpi:l28 and territory)', () => {
  const { status, payload } = replayRun('apple');
  for (const role of ['kpi:l28', 'territory']) {
    const part = status.parts.find((p) => p.role === role);
    assert.ok(part.required, role);
    assert.equal(part.state, 'not-yet', role);
    assert.equal(payload.quality.parts.find((p) => p.role === role).state, 'not-yet', `${role} stored`);
  }
  assert.equal(status.canSave, false, 'no recording holds them, so the recorded Apple run cannot be saved (1.8.3)');
});

test('waiting: a need not in, before capture and after; stored only when the part was captured', () => {
  // Before capture: song-playlists is not read and catalog-view is not in.
  const before = replayRun('spotify', { onlyRoles: ['stats:28d'] });
  assert.equal(before.status.parts.find((p) => p.role === 'song-playlists').state, 'waiting');
  assert.equal(before.payload.quality.parts.find((p) => p.role === 'song-playlists').state, 'not-yet', 'stored as Task 2 stored it');
  // catalog-view in, song-playlists not read: 'not-yet'.
  const ready = replayRun('spotify', { onlyRoles: ['catalog-view'] }).status;
  assert.equal(ready.parts.find((p) => p.role === 'song-playlists').state, 'not-yet');
  // Captured without its need: 'waiting', live and stored.
  const caught = replayRun('spotify', { onlyRoles: ['stats:28d', 'song-playlists'] });
  assert.equal(caught.status.parts.find((p) => p.role === 'song-playlists').state, 'waiting');
  assert.equal(caught.payload.quality.parts.find((p) => p.role === 'song-playlists').state, 'waiting');
  // Its data is still sent (the payload is the 1.8.3 payload): Pandora's
  // track sources without the catalog.
  const pandora = replayRun('pandora', { onlyRoles: ['time-series', 'track-sources'] });
  assert.equal(pandora.payload.quality.parts.find((p) => p.role === 'track-sources').state, 'waiting');
  assert.ok(Object.keys(pandora.payload.signals.tagged.trackSourcesByTrack).length > 0, 'the captured track sources are still sent');
  // Parts without a need never wait; a part that left the map (song-geo) is 'got' without catalog-view.
  for (const p of before.status.parts) {
    if (needsOf('spotify', p.role).length === 0) assert.notEqual(p.state, 'waiting', p.role);
  }
  const geo = replayRun('spotify', { onlyRoles: ['song-geo'] });
  assert.equal(geo.status.parts.find((p) => p.role === 'song-geo').state, 'got');
  assert.equal(geo.payload.quality.parts.find((p) => p.role === 'song-geo').state, 'got');
});

test('the stored record of a full run is the 1.8.3 record on every site (no need is left unmet)', () => {
  for (const platform of PLATFORMS) {
    // Every recorded answer and every page read of gate-parity.js.
    const fx = replayFixtures(platform);
    const dom = PARITY.DOM_INPUTS[platform] || [];
    const key = [...Array(fx.length + dom.length).keys()].join(',');
    const { status, payload } = replayRun(platform, {
      fixtures: fx.map((f) => JSON.parse(JSON.stringify(f))),
      domResults: dom.map((d) => JSON.parse(JSON.stringify(d))),
    });
    // 1.9 C Task 10: the stored record read back as 1.8.3 wrote it.
    assert.deepEqual(record183(platform, status, payload), PARITY_RECORDS[platform][key], platform);
  }
});
