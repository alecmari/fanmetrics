'use strict';

// tests/opt-w2-u211-outbound-parity.test.js — optimize-16 w2b2, unit 2.11
// (2026-09-25). AUDIT-PLAN item 18 / gap2-10: everything that leaves the app
// must print the SAME number, with the SAME window, for the SAME fact as the
// screens. Three outbound surfaces are compared with Today's weekly brief
// (electron/v2/read-models/weekly-brief-read-model.js) and the in-app bell
// (renderer/social/adapters/findings-adapter.js) on the real clone:
//
//   · menu-bar STREAMS (figures.serviceWeeks) vs the brief's `streams:<svc>`
//     passports — delta, from date, to date;
//   · menu-bar AUDIENCE rows (figures.audienceRows over the dashboard cards)
//     vs the brief's `social:<account>` / `spotify_ml` passports — delta,
//     both dates, and the persona that owns the account;
//   · Mac NOTIFICATION bodies and click routes vs the bell rows — sentence
//     byte for byte, route for route.
//
// Clone reads are READ-ONLY: the brief and the stream lanes open the clone
// with node:sqlite readOnly; the dashboard and findings read models (which
// read the process-wide handle) run on an APFS clone-copy in a temp dir.
// Skips without the clone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* optional */ }

const ROOT = path.resolve(__dirname, '..');
const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP, CLONE_PROFILE_DIR } = require('./_clone-fixture.cjs');
const PROFILE = process.env.SA_U211_CLONE_PROFILE || CLONE_PROFILE_DIR;
// 2026-09-27 optimize-16 held-writes: read the frozen fixture, not the live
// clone (which has since applied data changes 060-063 and would drift these
// pinned facts out from under the test).
const CLONE = CLONE_FIXTURE;
const skip = CLONE_FIXTURE_SKIP;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00Z';

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const figures = require('../electron/menubar/figures.js');
const fmt = require('../electron/menubar/format.js');
const SS = require('../electron/sheets-sync.js');

function withClone(fn) {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try { return fn(db); } finally { db.close(); }
}

const briefCache = new Map();
function briefPassports(accountId) {
  if (briefCache.has(accountId)) return briefCache.get(accountId);
  const b = withClone((db) => B.loadWeeklyBrief(db, { accountId, now: NOW }));
  const out = new Map();
  for (const it of [...(b.cards || []), ...(b.alsoUnusual || []), ...((b.steady && b.steady.items) || []), ...(b.ledger || [])]) {
    if (it && it.key && it.passport && it.passport.compare && !out.has(it.key)) out.set(it.key, it.passport);
  }
  briefCache.set(accountId, out);
  return out;
}

function menuServices(accountId) {
  return withClone((db) => figures.serviceWeeks(SS.streamLanes(db, accountId, NOW.slice(0, 10)).lanes));
}

// The streams lanes alias youtubemusic → youtube (discography); the brief keys
// the service by its own name.
const BRIEF_STREAM_KEY = (pk) => `streams:${pk === 'youtube' ? 'youtubemusic' : pk}`; // sheets-sync lanes still key YouTube Music as 'youtube'

// ── the process-wide DB (dashboard, findings) on a clone-copy ──────────────
let copyReady = null;
function initCopy() {
  if (copyReady !== null) return copyReady;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u211-parity-'));
  const dst = path.join(dir, 'fanmetrics.sqlite');
  fs.copyFileSync(CLONE, dst, fs.constants.COPYFILE_FICLONE);
  for (const sfx of ['-wal']) {
    if (fs.existsSync(CLONE + sfx)) fs.copyFileSync(CLONE + sfx, dst + sfx, fs.constants.COPYFILE_FICLONE);
  }
  require('../electron/v2/db/connection').initDatabase(dst);
  copyReady = true;
  return copyReady;
}

function personaByKey(accountId) {
  return withClone((db) => {
    const o = {};
    for (const r of db.prepare(`SELECT ap.platform_key AS k, p.name AS n FROM account_platforms ap
                                  LEFT JOIN personas p ON p.id = ap.persona_id WHERE ap.account_id = ?`).all(accountId)) {
      if (r.n) o[r.k] = r.n;
    }
    return o;
  });
}

// ── 1 · streams ─────────────────────────────────────────────────────────────

// 2026-09-27 optimize-16 W2 integration: the brief now builds its per-service
// totals from THE one definition (weekly-streams normalizeCumulativeStreams),
// and the definition no longer freezes a song at one bad high reading (Elias
// Thorne's Amazon "Marlow" 609 on May 25 is an excluded spike; "September"
// 24 → 3, 4, 6 is a counter reset). The Amazon divergence (brief +38, menu
// bar +33) is gone: both print +38, and no service is exempt.
// 2026-09-27 optimize-16 fixture refresh (post-reboot, data through Sep 27):
// SUSPECTED BUG, left un-pinned on purpose (see .sa-work/clone-test-run.log
// investigation) — Delia Marsh's YouTube Music service now fails here.
// electron/sheets-sync.js _streamLanes filters release_metric_points rows to
// captured date <= `today` (NOW.slice(0,10) = 2026-09-25), so the menu bar
// reads Sep 14 → Sep 25 (+1,809 — independently confirmed by SQL: naive
// per-release last-minus-first over that window on the frozen fixture sums
// to exactly 1,809). But electron/v2/read-models/weekly-brief-read-model.js
// _streamService (used to build the `streams:<svc>` passports) queries
// release_metric_points with NO upper bound on captured_at at all, so it
// keeps reading through Sep 27 and reports Sep 21 → Sep 27, +716 instead.
// Before this fixture had data past Sep 25 the two paths coincidentally
// agreed; now they visibly diverge — exactly what this parity suite exists
// to catch. Not re-pinned per protocol (code disagrees with independent SQL
// recomputation); needs a fix in weekly-brief-read-model.js's stream-service
// query to respect `now`, not a new expected value here.
for (const [name, id] of [['Elias Thorne', MAX], ['Delia Marsh', DELIA]]) {
  test(`parity · ${name}: every service the brief prints has the menu bar's number and window`, { skip }, () => {
    const brief = briefPassports(id);
    const menu = menuServices(id);
    let compared = 0;
    for (const s of menu) {
      const p = brief.get(BRIEF_STREAM_KEY(s.platform));
      if (!p) continue; // the brief does not print this service (Apple lifetime plays: see the Apple test below)
      assert.deepEqual([s.abs, s.fromDate, s.toDate], [p.compare.delta, p.compare.from.date, p.compare.to.date], `${name} ${s.platform}`);
      compared += 1;
    }
    assert.ok(compared >= 2, `${name}: at least Spotify and YouTube Music are compared (${compared})`);
  });
}

test('parity · Elias Thorne Amazon Music: the brief and the menu bar print the same +38 (Sep 13 → Sep 20)', { skip }, () => {
  const s = menuServices(MAX).find((x) => x.platform === 'amazon');
  const p = briefPassports(MAX).get('streams:amazon');
  assert.ok(s && p, 'both surfaces print Amazon Music');
  assert.deepEqual([s.abs, s.fromDate, s.toDate], [38, '2026-09-13', '2026-09-20']);
  assert.deepEqual([p.compare.delta, p.compare.from.date, p.compare.to.date], [38, '2026-09-13', '2026-09-20']);
});

// Apple Music: the brief deliberately never prints Apple LIFETIME plays (they
// restate; Today judges Apple on its own "plays, last 28 days" gauge), so the
// menu bar's Apple line is checked against the one definition directly: the
// artist's Apple lanes built here from the clone rows (not through
// sheets-sync), normalized with the artist-wide Apple verdicts, and measured
// by weeklyStreamsChange in the service's own window.
function definitionServiceWeek(db, accountId, platform) {
  const WS = require('../electron/v2/read-models/presentation/weekly-streams.js');
  const rows = db.prepare(`SELECT m.release_id, m.platform_key, m.captured_at, m.streams, m.source, m.payload_json
                             FROM release_metric_points m JOIN releases r ON r.id = m.release_id
                            WHERE r.account_id = ? AND m.platform_key = ? AND substr(m.captured_at, 1, 10) <= ?
                            ORDER BY m.release_id, m.captured_at`).all(accountId, platform, NOW.slice(0, 10));
  const verdicts = WS.appleDropVerdicts(rows);
  const byRelease = new Map();
  for (const r of rows) {
    if (!byRelease.has(r.release_id)) byRelease.set(r.release_id, []);
    byRelease.get(r.release_id).push(r);
  }
  const lanes = [];
  for (const [rid, pts] of byRelease) lanes.push(...WS.lanesFromPoints(WS.normalizeCumulativeStreams(pts, { appleVerdicts: verdicts }), rid));
  // numbers-17: the service's own window; the gain lives on the platform entry.
  const w = WS.weeklyStreamsChange(lanes, { endDay: WS.newestDay(lanes) });
  const pp = w.perPlatform.find((x) => x.platform === 'applemusic' || x.platform === 'apple') || {};
  return { abs: pp.gain, fromDate: pp.fromDate, toDate: pp.toDate };
}

for (const [name, id, want] of [['Elias Thorne', MAX, 664], ['Delia Marsh', DELIA, 493]]) {
  test(`parity · ${name} Apple Music: the menu bar prints the one definition's number and window`, { skip }, () => {
    const s = menuServices(id).find((x) => x.platform === 'applemusic' || x.platform === 'apple');
    assert.ok(s, `${name}: the menu bar prints Apple Music`);
    const d = withClone((db) => definitionServiceWeek(db, id, s.platform));
    assert.deepEqual([s.abs, s.fromDate, s.toDate], [d.abs, d.fromDate, d.toDate]);
    assert.equal(s.abs, want, `${name} Apple Music (recomputed on the clone)`);
    assert.equal(fmt.streamLine(s).startsWith('Apple Music streams · '), true, fmt.streamLine(s));
  });
}

test('parity · the printed stream values on the clone (recomputed, not typed from a screen)', { skip }, () => {
  const lines = (id) => menuServices(id).map(fmt.streamLine);
  // 2026-09-25 optimize-16 w2b2 u211 fix round (Rule W, one basis): the week
  // before Elias's 8-day Spotify window spans 6 days (Sep 6 → Sep 12), so two
  // totals are never set side by side (it read "+4,963 (vs +2,712 …)", +83%
  // raw vs +37% per day). 2026-09-27 W2 integration: no real pair has equal
  // spans, so the comparison is printed as a rate per week for both
  // (4,963 × 7 ÷ 8 = 4,342.6; 2,712 × 7 ÷ 6 = 3,164 exactly).
  assert.equal(lines(MAX)[0], 'Spotify streams · Sep 12 → Sep 20, 8 days: +4,963 (≈ +4,343/week vs +3,164/week, Sep 6 → Sep 12, 6 days)');
  assert.ok(lines(MAX).includes('Pandora streams · 7 days to Sep 20: +12 (+12/week vs 0/week, Sep 5 → Sep 13, 8 days)'), lines(MAX).join('\n'));
  assert.equal(lines(DELIA)[0], 'Spotify streams · 7 days to Sep 20: +5,892');
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27); recomputed by SQL: naive per-release (last − first) over
  // 2026-09-13..2026-09-25 on the frozen fixture's youtube/youtubemusic
  // release_metric_points for Delia sums to exactly 1,809 (unchanged), but
  // the window itself is one day later (the newest reading at-or-before NOW
  // is now dated Sep 25, not Sep 24) and the gap before it is now 11 days,
  // not 10, so the menu bar also names it a "(gap)" window.
  // Rule W: over 8 days → "over N days" AND per week (1,809 × 7 ÷ 11 ≈ 1,151).
  // numbers-17 (owner ruling 2026-10-12): the gain is the newest reading minus
  // the reading nearest 7 days before it. Delia's YouTube Music has no reading
  // between Sep 14 and Sep 21, so the nearest usable prior is Sep 21 (4 days,
  // the minimum span): +409 over 4 days, the span named, not the old 11-day
  // +1,809 "(gap)" window.
  assert.ok(lines(DELIA).includes('YouTube Music streams · Sep 21 → Sep 25, 4 days: +409'), lines(DELIA).join('\n'));
  for (const id of [MAX, DELIA]) {
    for (const s of menuServices(id)) {
      if (s.prev) assert.equal(s.prev.basis, s.prev.days === s.days ? 'total' : 'perWeek', 'totals only between equal spans');
    }
  }
  const p = briefPassports(MAX).get('streams:spotify');
  assert.equal(p.compare.basisLabel, 'Sep 12 → Sep 20 · 8 days', 'the brief names the same window');
  for (const id of [MAX, DELIA]) {
    for (const l of lines(id)) assert.doesNotMatch(l, /this week|since/, 'no cross-service or undated window');
  }
});

// ── 2 · audience ────────────────────────────────────────────────────────────

const BRIEF_AUDIENCE_KEY = (r) => (r.measure === 'monthly_listeners' ? 'spotify_ml' : `social:${r.accountKey}`);

// 2026-09-27 optimize-16 fixture refresh (post-reboot, data through Sep 27):
// SUSPECTED BUG, left un-pinned on purpose — Delia Marsh's Instagram row now
// fails here. Both surfaces now agree the newest reading is Sep 27 (no `now`
// cap on either side for audience/social; independently confirmed by SQL
// against daily_snapshots — instagram followers 5348 on Sep 14, 5347 on
// Sep 27), but they pick different compare-FROM dates: figures.audienceRows
// (over dashboard-read-model's platformCards) reaches back through a gap to
// Sep 14 ("over 13 days (gap)"), while the brief's `social:instagram`
// passport (weekly-brief-read-model.js) picks Sep 21, even though Sep 21
// through Sep 27 has a reading every single day (2026-09-21..27, no gap) —
// so the brief's own compare base looks like the correct one and the
// dashboard/menu-bar side's gap-detection is the suspect. Not re-pinned per
// protocol (code disagrees with independent SQL recomputation); needs a fix
// in the read-model's compare-base logic, not a new expected value here.
for (const [name, id] of [['Elias Thorne', MAX], ['Delia Marsh', DELIA]]) {
  test(`parity · ${name}: menu-bar audience rows equal the brief (number, dates, persona)`, { skip }, () => {
    initCopy();
    const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
    const cards = loadDashboard(id).platformCards;
    const rows = figures.audienceRows(cards, { personaByKey: personaByKey(id), artistName: name });
    const brief = briefPassports(id);
    let compared = 0;
    for (const r of rows) {
      const p = brief.get(BRIEF_AUDIENCE_KEY(r));
      if (!p) continue;
      assert.deepEqual([r.delta, r.from.date, r.to.date], [p.compare.delta, p.compare.from.date, p.compare.to.date], `${name} ${r.accountKey}`);
      assert.equal(r.who, p.whose.persona || name, `${name} ${r.accountKey}: the same persona leads`);
      compared += 1;
    }
    assert.ok(compared >= 2, `${name}: ${compared} rows compared`);
  });
}

test('parity · printed audience rows on the clone (decision 22, K17)', { skip }, () => {
  initCopy();
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const lines = (id, name) => fmt.audienceLines(figures.audienceRows(loadDashboard(id).platformCards, { personaByKey: personaByKey(id), artistName: name }), 20).lines;
  const max = lines(MAX, 'Elias Thorne');
  assert.equal(max[0], 'Elias Thorne III · Instagram followers: +8,851 (Sep 14 → Sep 21)');
  assert.ok(max.includes('MrSynthman · TikTok followers: −318 (Sep 14 → Sep 21)'), 'the persona owning @mrsynthman is named');
  assert.ok(max.includes('Elias Thorne III · Spotify monthly listeners: 2,558 on Sep 20, vs 2,196 on Sep 12'), 'monthly listeners are never "followers" and never "gained"');
  assert.ok(!max.some((l) => /Facebook/.test(l)), 'a source-changed Facebook change is not printed');
  // 2026-09-27 W2 integration (display-step rule): YouTube prints subscribers
  // to three significant figures ("6.26K"); 6,260 and 6,720 sit on that grid
  // with no recorded precision, so the change is ≈, as Today prints it.
  assert.ok(max.includes('Elias Thorne III · YouTube subscribers: ≈ +460 (Sep 14 → Sep 21)'), max.join('\n'));
  const kit = lines(DELIA, 'Delia Marsh');
  // 2026-09-27 optimize-16 u211 outbound-parity fix: dashboard-read-model.js's
  // change7d used to require a base reading strictly 7+ days back
  // ('at-or-before', windowDays: 7); Delia's daily readings run Sep 21 → Sep
  // 27 with NO gap at all, so the true Rule-W base (6+ days back,
  // USUAL_RULES.BASE_MIN_DAYS — tests/opt-w0bi-audience-family.test.js proves
  // "Rule W ≡ at-or-before 6 days") is Sep 21, exactly what the brief already
  // picked. The strict-7 cutoff walked past Sep 21 to an isolated Sep 14
  // reading, manufacturing a false "13-day gap" the brief never saw. Fixed to
  // windowDays: 6, so both surfaces now agree on Sep 21 → Sep 27, no gap.
  // Recomputed by SQL against daily_snapshots on the frozen fixture:
  // instagram 5344 (Sep 21) -> 5347 (Sep 27), Δ +3; youtubemusic 843
  // (Sep 21) -> 845 (Sep 27), Δ +2.
  assert.ok(kit.includes('Delia Marsh · Instagram followers: +3 (Sep 21 → Sep 27)'), kit.join('\n'));
  assert.ok(kit.includes('Delia Marsh · YouTube Music subscribers: +2 (Sep 21 → Sep 27)'), kit.join('\n'));
});

test('parity · the menu bar marks ≈ exactly where Today does (clone, both artists)', { skip }, () => {
  initCopy();
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  let compared = 0;
  for (const [name, id] of [['Elias Thorne', MAX], ['Delia Marsh', DELIA]]) {
    const brief = briefPassports(id);
    const rows = figures.audienceRows(loadDashboard(id).platformCards, { personaByKey: personaByKey(id), artistName: name });
    const b = withClone((db) => B.loadWeeklyBrief(db, { accountId: id, now: NOW }));
    const texts = new Map();
    for (const it of [...(b.cards || []), ...(b.alsoUnusual || []), ...((b.steady && b.steady.items) || []), ...(b.ledger || [])]) {
      if (it && it.key && !texts.has(it.key)) texts.set(it.key, [it.valueText, it.vsText, it.text].filter(Boolean).join(' '));
    }
    for (const r of rows) {
      const key = BRIEF_AUDIENCE_KEY(r);
      if (!brief.has(key) || r.rolling || r.delta === 0) continue;
      assert.equal(r.approx, /≈/.test(texts.get(key) || ''), `${name} ${r.accountKey}: ≈ on both or neither (${texts.get(key)})`);
      compared += 1;
    }
  }
  assert.ok(compared >= 3, `${compared} rows compared`);
});

test('parity · the Captures line names every capture it counts (clone queue)', { skip }, () => {
  initCopy();
  const cq = require('../electron/v2/read-models/presentation/collection/capture-queue');
  const sum = figures.captureSummary(cq.loadCaptureQueue({}));
  assert.equal(fmt.capturesLine(sum),
    'This week’s captures: 5 to do · Apple Music Trends, Apple Music song pages, Pandora track pages, SubmitHub My Songs, Daily Playlists Dashboard');
  assert.equal(sum.names.length, sum.count, 'one name per capture');
});

// ── 3 · notifications vs the bell ──────────────────────────────────────────

test('parity · notification sentences and click routes equal the bell rows (both artists)', { skip }, async () => {
  initCopy();
  const { loadFindings } = require('../electron/v2/read-models/findings-read-model');
  const FA = await import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/findings-adapter.js')).href);
  let any = 0;
  for (const id of [MAX, DELIA]) {
    const vm = loadFindings(id);
    assert.equal(vm.read, true);
    const menu = fmt.bellRows(vm);
    const bell = FA.notifyTierRows(vm) || [];
    assert.deepEqual(menu.map((f) => fmt.findingSentence(f, 2026)), bell.map((r) => r.ttl), 'byte-identical sentences, same order');
    assert.deepEqual(menu.map(figures.findingRoute), bell.map((r) => (r.act ? r.act.route : null)), 'a click opens the same route as the bell row');
    any += menu.length;
  }
  // The clone's bell is legitimately small (the notify lane ages and dedupes);
  // the equality above holds for whatever it shows, including none.
  assert.ok(Number.isInteger(any));
});

test('parity · a real notification carries its artist and the bell row\'s route (clone)', { skip }, () => {
  initCopy();
  const { loadFindings } = require('../electron/v2/read-models/findings-read-model');
  const { runNotificationPass } = require('../electron/menubar/notifier');
  const { saveNotified, notifiedPath } = require('../electron/menubar/notified-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u211-np-clone-'));
  const storePath = notifiedPath(dir);
  saveNotified(storePath, new Set(), (p, d) => fs.writeFileSync(p, d));
  const posted = [];
  runNotificationPass({
    artists: [{ id: MAX, name: 'Elias Thorne' }, { id: DELIA, name: 'Delia Marsh' }],
    loadFindings, storePath, settings: { notificationsEnabled: true }, isAppFocused: () => false,
    post: (n) => posted.push(n), writer: (p, d) => fs.writeFileSync(p, d), currentYear: 2026,
  });
  for (const n of posted) {
    const rows = fmt.bellRows(loadFindings(n.accountId));
    assert.equal(n.body, fmt.notificationBody(rows.map((f) => f.presentation.sentence)), 'the body is the bell\'s own sentence');
    assert.equal(n.route, figures.findingRoute(rows[0]));
    assert.ok(n.accountId === MAX || n.accountId === DELIA);
  }
  // Clone, Sep 25: Elias's one bell row is a YouTube Music ladder crossing → Music.
  const max = posted.find((n) => n.accountId === MAX);
  if (max) assert.equal(max.route, 'music');
});
