'use strict';

// ---------------------------------------------------------------------------
// optimize-16 wave 0 · unit 0.5 — the renderer findings adapter reads the
// lane's presentation block (today-digest-not-since-last-visit,
// today-findings-redundancy, today-risers-materiality,
// today-ytm-rounding-artifacts, today-capture-gaps-false,
// today-v-milestones-just-passed-stale, data-truth-stale-riser-and-digest-window,
// gap2-02 parity).
//
// Every VM here goes engine-shaped records → 045 write model → 046 notify lane
// → findings read model → the renderer adapter's normalizer, over the owner's
// REAL clone rows (tests/helpers/opt-w0-5-fixture.js).
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  freshDb, seedCaptures, rec, tup, publish, staleCrossing, LADDER_EV, RISE_EV, ACCT, YTM,
} = require('./helpers/opt-w0-5-fixture');
const { loadFindings } = require('../electron/v2/read-models/findings-read-model');
const fmt = require('../electron/menubar/format');

const ADAPTER_URL = pathToFileURL(
  path.join(__dirname, '..', 'renderer', 'social', 'adapters', 'findings-adapter.js'),
).href;

function memoryStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };
  return store;
}

const PANTOMIME_EV = [
  { k: 'weeklyDeltaMicros', vMicros: '12000000' }, { k: 'baselineMedianMicros', vMicros: '3791666' },
  { k: 'sustainedWeeksCount', vMicros: '2' }, { k: 'cadenceDays', vMicros: '7' },
];
const GAP_EV = (days) => [
  { k: 'medianCadenceDays', vMicros: '7' }, { k: 'thresholdDays', vMicros: '21' },
  { k: 'observedGapDays', vMicros: String(days) }, { k: 'cadenceSampleCount', vMicros: '25' },
];

/** A roster shaped like Elias Thorne's on 2026-09-21. */
function maxRoster() {
  const rows = [
    staleCrossing('fp-check', 0, 'Watch the Clock', '2025-03-25'),
    staleCrossing('fp-over', 1, 'The Daydreamer', '2025-04-14'),
    {
      record: rec('fp-gl', 2, 'notify', LADDER_EV(1000, 992, 1000)),
      tuple: tup('fp-gl', 'milestone-ladder', 'Amber Signal', 'youtubemusic', 'streams:youtubemusic', '2026-08-25', '2026-08-31', 'up', '1000000000'),
    },
    {
      record: rec('fp-ctm-5k', 3, 'badge', LADDER_EV(5000, 4900, 5000)),
      tuple: tup('fp-ctm-5k', 'milestone-ladder', 'Paper Lanterns', 'youtubemusic', 'streams:youtubemusic', '2026-08-25', '2026-08-31', 'up', '5000000000'),
    },
    {
      record: rec('fp-pantomime', 4, 'notify', PANTOMIME_EV),
      tuple: tup('fp-pantomime', 'cusum-quiet-gainer', 'Pantomime', 'youtubemusic', 'streams:youtubemusic', '2026-09-07', '2026-09-21', 'up'),
    },
    {
      record: rec('fp-eob', 5, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-eob', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up'),
    },
    {
      // The January riser "What changed" used to lead with.
      record: rec('fp-gl-jan', 6, 'notify', RISE_EV(1241, 251)),
      tuple: tup('fp-gl-jan', 'cusum-quiet-gainer', 'Amber Signal', 'spotify', 'streams:spotify', '2025-12-29', '2026-01-12', 'up'),
    },
    {
      record: rec('fp-ctm-gap', 7, 'notify', GAP_EV(97)),
      tuple: tup('fp-ctm-gap', 'relative-staleness', 'Paper Lanterns', 'spotify', 'streams:spotify', '2026-06-16', '2026-07-08', 'n/a'),
    },
    {
      // Suppressed, and a rate outlier: never counted as news.
      record: rec('fp-sup', 8, 'badge', [{ k: 'runLengthCount', vMicros: '1' }], 'suppressed'),
      tuple: tup('fp-sup', 'mad-rate-outlier', 'account:spotify', 'spotify', 'monthly_listeners', '2026-09-14', '2026-09-21', 'up'),
    },
  ];
  Object.keys(YTM).slice(0, 3).forEach((t, i) => rows.push({
    record: rec('fp-yt-' + i, 9 + i, 'notify', GAP_EV(119)),
    tuple: tup('fp-yt-' + i, 'relative-staleness', t, 'youtube', 'streams:youtube', '2026-05-25', '2026-06-16', 'n/a'),
  }));
  return rows;
}

async function renderedVM() {
  const db = freshDb();
  seedCaptures(db);
  const out = publish(db, maxRoster());
  assert.equal(out.ok, true, out.reason);
  const raw = loadFindings(ACCT, { db });
  db.close();
  const A = await import(ADAPTER_URL);
  A.resetLastLookSession();
  return { A, raw, vm: A.normalizeFindingsVM(ACCT, raw) };
}

test('BELL PARITY: Alerts, the bell and the Mac notification show the same rows, byte-equal sentences', async () => {
  memoryStorage();
  const { A, raw, vm } = await renderedVM();
  const rows = A.notifyTierRows(vm);
  const bell = fmt.bellRows(raw);
  assert.deepEqual(rows.map((r) => r.ttl), bell.map((f) => fmt.findingSentence(f, 2026)));
  // Real-data outcome: the stale Spotify crossings and the 2% Pantomime rise
  // are kept off; the material rise and one seat for the stopped YouTube lane
  // remain. 2026-09-25 optimize-16 w0r: Amber Signal's 992 → 1,000 crossing is
  // confirmed by its later readings (1,000, 1,000, 1,100), so it is a real
  // crossing and takes a seat (was: held back as a rounding step for good).
  assert.equal(rows.length, 3);
  // 2026-09-25 optimize-16 w0r fix round: an EQUAL later reading (1,000
  // again) cannot establish a rounded rung; Sep 21's 1,100 does, and is named.
  assert.equal(rows[0].ttl, '“Amber Signal” crossed 1,000 streams on YouTube Music (Aug 25 → Aug 31), confirmed by the Sep 21 reading of 1,100');
  assert.match(rows[1].ttl, /^“Middle of Nowhere” ran above its usual streams on YouTube Music/);
  assert.match(rows[2].ttl, /^“Pantomime” on YouTube: no new streams capture since May 25 \(119 days\)$/);
  assert.equal(rows[2].gap.days, 119, 'the gap bar reads the whole-unit day count');
  assert.equal(A.olderNotifyCount(vm), 3, 'two 2025 crossings and the January riser aged out');
  delete globalThis.localStorage;
});

test('DIGEST: counts what is new since the last look — distinct subjects, no suppressed rows, no archive', async () => {
  const store = memoryStorage();
  const { A, vm } = await renderedVM();

  // First visit: no stamp → the last 7 days of captures (Sep 14 → Sep 21).
  const first = A.passFamilies(vm);
  const byId = new Map(first.map((f) => [f.id, f]));
  assert.equal(byId.get('cusum-quiet-gainer').n, 1,
    'Middle of Nowhere; Pantomime (2% of the YTM week) is below the materiality floor');
  assert.match(byId.get('cusum-quiet-gainer').t, /in the last 7 days of captures$/);
  assert.equal(byId.has('mad-rate-outlier'), false, 'the suppressed outlier is not news');
  // 2026-09-25 optimize-16 w0i (r5 verifier): a rounded crossing becomes news
  // on the day a later reading CONFIRMS it. Amber Signal (window end Aug 31)
  // was confirmed by the Sep 21 reading of 1,100 — inside this window — so it
  // is new; Paper Lanterns (confirmed Sep 8) is older. Was: "Aug 31 crossings
  // are older than the window" (0), which printed "Nothing new" beside a
  // Milestones card that said "confirmed by the Sep 21 reading".
  assert.equal(byId.get('milestone-ladder').n, 1, 'Amber Signal, confirmed Sep 21, is new this week');
  assert.equal(byId.has('relative-staleness'), false, 'gaps that opened in June are not new this week');

  // 2026-09-25 optimize-16 w0r: READING never writes the stamp (was: the
  // first digest read wrote it). Only the explicit seen event does.
  assert.equal(store.get('sa.findings.lastLook.v1'), undefined);
  assert.equal(A.markLastLook(ACCT, vm), true);
  const saved = JSON.parse(store.get('sa.findings.lastLook.v1'));
  assert.deepEqual(saved[ACCT], { day: '2026-09-21', generation: 1 });
  // The look in progress keeps its baseline…
  assert.equal(A.passFamilies(vm).length, first.length);

  // …and the next visit, same data: nothing is new since you last looked.
  A.endLook(ACCT);
  assert.deepEqual(A.passFamilies(vm), []);
  const since = A.sinceLastLook(vm);
  assert.equal(since.kind, 'last-look');
  const state = A.findingsState(vm, 'digest');
  assert.equal(state.kind, 'none-new', 'recent findings exist; none is new since the look');
  assert.ok(state.onRecord > 0);
  delete globalThis.localStorage;
});

test('DIGEST: a stamp from before every window counts each subject once (a song\'s platforms fold)', async () => {
  const store = memoryStorage();
  store.set('sa.findings.lastLook.v1', JSON.stringify({ [ACCT]: { day: '2026-08-01', generation: null } }));
  const { A, vm } = await renderedVM();
  const byId = new Map(A.passFamilies(vm).map((f) => [f.id, f]));
  // 2026-09-25 optimize-16 w0r: the two recent crossings — Amber Signal
  // 992 → 1,000 and Paper Lanterns 4,900 → 5,000 on YouTube Music — sit on a
  // rounded rung, and later readings (1,000/1,100; 5,200+) confirm both, so
  // both count (the w0 fix round had held them back for good: 0).
  assert.equal(byId.get('milestone-ladder').n, 2);
  // Rises since Aug 1, inside 30 days and material: Middle of Nowhere only
  // (Pantomime is 2% of the YTM week; the Jan Spotify rise is archive).
  assert.equal(byId.get('cusum-quiet-gainer').n, 1);
  // Capture gaps: the Paper Lanterns Spotify row is covered by passive
  // captures (not a gap); the YouTube lane's June crossing predates Aug 1.
  assert.equal(byId.has('relative-staleness'), false);
  assert.match(byId.get('cusum-quiet-gainer').t, /since you last looked/);
  delete globalThis.localStorage;
});

test('MILESTONES: only the last 30 days, dated once; a rounded crossing counts once later readings confirm it', async () => {
  memoryStorage();
  const { A, vm } = await renderedVM();
  const c = A.crossings(vm);
  // 2026-09-25 optimize-16 w0r: both recent YouTube Music crossings are
  // confirmed by later readings and are "just passed" again (the w0 fix round
  // listed none). The 2025 Spotify crossings are aged.
  assert.deepEqual(c.rows.map((r) => r.ttl), [
    // 2026-09-25 optimize-16 w0r fix round: dated to the reading a full step
    // past the rung (Amber Signal's 1,000s on Sep 8/14 cannot establish it).
    '“Amber Signal” crossed 1,000 streams on YouTube Music, confirmed by the Sep 21 reading of 1,100',
    '“Paper Lanterns” crossed 5,000 streams on YouTube Music, confirmed by the Sep 8 reading of 5,200',
  ]);
  assert.deepEqual(c.awaiting, []);
  assert.equal(c.onRecord, 4, 'every crossing on record, listed or not');
  assert.match(c.rule, /last 30 days/);
  assert.match(c.rule, /rounding step/);
  assert.match(c.rule, /awaiting confirmation/);
  delete globalThis.localStorage;
});

test('RISERS: recent and material by default, ranked by share; every rise stays findable with { all }', async () => {
  memoryStorage();
  const { A, vm } = await renderedVM();
  const today = A.riserRows(vm);
  assert.deepEqual(today.map((r) => r.t), ['Middle of Nowhere'],
    'Pantomime (2% of the YTM week) and the January Spotify rise are not "what is growing"');
  assert.equal(today[0].shareText, '14%');
  const all = A.riserRows(vm, { all: true });
  assert.deepEqual(all.map((r) => r.t).sort(), ['Amber Signal', 'Middle of Nowhere', 'Pantomime']);
  const pantomime = all.find((r) => r.t === 'Pantomime');
  assert.equal(pantomime.material, false);
  assert.equal(pantomime.shareText, '2%');
  delete globalThis.localStorage;
});

test('CAPTURE LANES: gaps fold per lane, and a lane another source covers says so', async () => {
  memoryStorage();
  const { A, vm } = await renderedVM();
  const lanes = A.captureLaneRows(vm);
  // 2026-09-25 optimize-16 w0r: the format kernel (unit 0.6) now prints an
  // off-year date as "Jun 16, 2026"; the year is stripped either way.
  assert.deepEqual(lanes.map((l) => l.sentence.replace(/,? 2026/g, '')), [
    // 2026-09-25 optimize-16 w0 fix round: the continuing basis is named.
    'Spotify stream totals from manual entries stopped after Jun 16; rolling 28-day captures continue through Sep 20',
    'YouTube: no new streams capture since May 25 (3 songs)',
  ]);
  assert.equal(lanes[0].covered, true);
  assert.equal(lanes[1].covered, false);
  delete globalThis.localStorage;
});

test('WORTH KNOWING: one line per subject, last 30 days, bell rows first', async () => {
  memoryStorage();
  const { A, vm } = await renderedVM();
  const feed = A.worthKnowingRows(vm);
  const subjects = feed.map((r) => r.subject);
  assert.equal(new Set(subjects).size, subjects.length, 'no subject appears twice');
  assert.equal(feed[0].subject, 'Middle of Nowhere');
  assert.equal(feed[0].tier, 'notify');
  const gl = feed.find((r) => r.subject === 'Amber Signal');
  assert.ok(gl, 'Amber Signal appears once');
  assert.ok(!subjects.includes('Pantomime'), 'an immaterial rise is not on Today');
  assert.ok(!subjects.includes('account:spotify'), 'the suppressed outlier is not in the feed');
  assert.ok(!subjects.includes('Watch the Clock'), 'a 2025 crossing is not in a 30-day feed');
  delete globalThis.localStorage;
});

test('FALLBACK: a VM without the presentation block still applies suppression and the 30-day rule', async () => {
  const A = await import(ADAPTER_URL);
  A.resetLastLookSession();
  const mk = (fp, end, extra) => Object.assign({
    identityFp: fp, detectorId: 'milestone-ladder', entity: 'Song ' + fp, platform: 'spotify',
    metric: 'streams:spotify', direction: 'up', qualifier: '1000000000', presentedTier: 'notify',
    window: { start: end, end }, evidence: [],
  }, extra || {});
  const vm = { read: true, accountId: null, clock: '2026-09-21', findings: [
    mk('a', '2026-09-20'), mk('b', '2025-03-25'), mk('c', '2026-09-19', { status: 'suppressed' }),
  ] };
  assert.deepEqual(A.notifyTierRows(vm).map((r) => r.entity), ['Song a']);
  assert.deepEqual(A.crossings(vm).rows.map((r) => r.date), ['2026-09-20']);
});
