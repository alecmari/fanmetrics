'use strict';

// opt-w1f-u1fi-display-step.test.js — optimize-16 w1f INTEGRATION round
// (2026-09-25). Four fixes the verifier asked for, held together:
//
//  (A) THE DISPLAY STEP. displayRoundingStep used "3 significant figures",
//      which gave 864,100 a step of 1,000 — so Elias Thorne's tiktok_2
//      (@mrsynthman) 864,100 / 864,200 … untagged Apr–May 2026 were never
//      marked, though they are the platform's "864.1K". The candidates are now
//      100 (one decimal of K, 10,000–999,999), 1,000 (whole K), 100,000 (one
//      decimal of M) and 1,000,000 (whole M); the inferred step is the LARGEST
//      candidate the value is a multiple of. Both twins, one answer.
//  (B) THE LIVE PATHS. dashboard change7d (→ menu bar "≈ "), the renderer's
//      platformAudienceChange / formatAudienceChange and the trends adapter's
//      `audience` records all carry the mark.
//  (C) usual.js: an INFERRED rounding is "the rounding these readings appear
//      to use", never "TikTok's rounding".
//  (D) evidence from the FULL series: approxEvidence() → { offSteps } lets a
//      range that ends before the first exact reading still be marked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const AC = require(path.join(ROOT, 'electron/v2/read-models/presentation/audience-change.js'));
const PP = () => import('file://' + path.join(ROOT, 'renderer/social/adapters/_shared/passport.js'));
const RC = () => import('file://' + path.join(ROOT, 'renderer/social/adapters/_shared/audience-change.js'));
const { CLONE_DB } = require('./_clone-fixture.cjs');
const DB = process.env.SA_CLONE_DB || CLONE_DB;

const pts = (rows) => rows.map(([date, value, source]) => ({ date, value, source }));

// Real clone rows (daily_snapshots, Elias Thorne a622d8bb…, platform 'tiktok_2').
// Note May 25–29: 'exact'-tagged yet round — a tagged reading is never marked.
const TIKTOK_2 = pts([
  ['2026-04-13', 863700, 'unknown'], ['2026-04-19', 864100, null], ['2026-04-20', 864100, 'unknown'],
  ['2026-04-21', 864200, null], ['2026-04-23', 864200, null], ['2026-04-25', 864300, null],
  ['2026-04-27', 864200, 'unknown'], ['2026-04-28', 864200, null], ['2026-05-01', 864800, null],
  ['2026-05-04', 865200, 'unknown'], ['2026-05-11', 870200, 'unknown'], ['2026-05-12', 871400, null],
  ['2026-05-18', 876600, 'unknown'], ['2026-05-25', 879100, 'exact'], ['2026-05-28', 879600, 'exact'],
  ['2026-05-29', 879600, 'exact'], ['2026-05-31', 879981, 'exact'], ['2026-06-01', 880037, 'exact'],
  ['2026-06-02', 880046, 'exact'], ['2026-06-03', 880084, 'exact'],
]);
// Real clone rows (Elias Thorne, platform 'tiktok').
const TIKTOK = pts([
  ['2026-04-13', 88300, 'unknown'], ['2026-04-19', 88300, null], ['2026-04-21', 88200, null],
  ['2026-05-12', 88100, null], ['2026-05-18', 88100, 'unknown'], ['2026-05-25', 88000, 'exact'],
  ['2026-05-31', 87995, 'exact'], ['2026-06-01', 87981, 'exact'], ['2026-09-14', 87339, 'exact'],
  ['2026-09-21', 87479, 'exact'],
]);

// ── (A) the display step ────────────────────────────────────────────────────

test('A · displayRoundingStep: the largest K/M display step the value is a multiple of — both twins', async () => {
  const P = await PP();
  const cases = [
    [864100, 100], [864200, 100], [88300, 100], [999900, 100], [10100, 100],
    [864000, 1000], [842000, 1000], [88000, 1000], [10000, 1000], [1234000, 1000],
    [1200000, 100000], [1000000, 1000000], [3000000, 1000000],
    [879981, 0], [1234500, 0], [9900, 0], [0, 0], [null, 0], ['', 0], [-864100, 100],
  ];
  for (const [v, want] of cases) {
    assert.equal(AC.displayRoundingStep(v), want, 'main ' + v);
    assert.equal(P.displayRoundingStep(v), want, 'renderer ' + v);
  }
  assert.deepEqual(AC.DISPLAY_STEPS.map((c) => c.step), P.DISPLAY_STEPS.map((c) => c.step));
});

test('A · tiktok_2 (@mrsynthman): every untagged Apr–May reading is ≈ at step 100; no exact-tagged one is', async () => {
  const P = await PP();
  for (const p of TIKTOK_2) {
    const main = AC.approxReadingStep(p.value, p.source, TIKTOK_2);
    const ren = P.untaggedRoundedStep(p.value, p.source, TIKTOK_2);
    assert.equal(ren, main, JSON.stringify(p));
    if (p.source === 'exact') assert.equal(main, 0, 'exact-tagged is never marked: ' + p.date);
    else assert.equal(main, 100, 'untagged display-rounded: ' + p.date);
  }
  // The verifier's probe: 864,100 was step 1,000 and unmarked before.
  assert.equal(AC.approxReadingStep(864100, null, TIKTOK_2), 100);
  // A change from Apr 19 to May 31 is ≈ −… from an approximate base.
  const r = AC.markChangeExactness(AC.audienceChange(TIKTOK_2.filter((p) => p.source !== 'unknown'), {}), TIKTOK_2);
  assert.equal(r.rounded, true);
  assert.equal(r.fromStep, 100);
  assert.equal(r.toStep, 0);
});

test('A · tiktok: unchanged answer (step 100 Apr–May; exact from May 25 unmarked)', async () => {
  const P = await PP();
  assert.deepEqual(TIKTOK.map((p) => P.untaggedRoundedStep(p.value, p.source, TIKTOK)),
    [100, 100, 100, 100, 100, 0, 0, 0, 0, 0]);
  assert.deepEqual(TIKTOK.map((p) => AC.approxReadingStep(p.value, p.source, TIKTOK)),
    [100, 100, 100, 100, 100, 0, 0, 0, 0, 0]);
});

// ── (D) evidence from the full series ──────────────────────────────────────

test('D · approxEvidence: the compact form answers exactly like the full series, in both twins', async () => {
  const P = await PP();
  const evMain = AC.approxEvidence(TIKTOK_2);
  const evRen = P.approxEvidence(TIKTOK_2);
  assert.deepEqual(evMain, evRen);
  assert.deepEqual(evMain.offSteps, [1000000, 100000, 1000, 100]);
  for (const p of TIKTOK_2) {
    assert.equal(AC.approxReadingStep(p.value, p.source, evMain), AC.approxReadingStep(p.value, p.source, TIKTOK_2));
    assert.equal(P.untaggedRoundedStep(p.value, p.source, evRen), P.untaggedRoundedStep(p.value, p.source, TIKTOK_2));
  }
  assert.deepEqual(AC.approxEvidence([{ value: 88000, source: 'exact' }]).offSteps, [1000000, 100000],
    'a round exact reading is evidence only against the larger steps');
  assert.equal(AC.approxEvidence(evMain), evMain, 'an evidence object passes through');
});

test('D · a range that ends before the first exact reading is still ≈ when it carries the full-series evidence', async () => {
  const R = await RC();
  const P = await PP();
  const aprMay = TIKTOK_2.filter((p) => p.date < '2026-05-25' && p.source !== 'unknown');
  const bare = R.platformAudienceChange({ basePlatform: 'tiktok', platformKey: 'tiktok_2', followerSeries: { points: aprMay } }, {});
  assert.equal(bare.rounded, false, 'the window alone holds no exact reading: no evidence');
  const withEv = R.platformAudienceChange({
    basePlatform: 'tiktok', platformKey: 'tiktok_2',
    followerSeries: { points: aprMay, evidence: P.approxEvidence(TIKTOK_2) },
  }, {});
  assert.equal(withEv.ok, true);
  assert.equal(withEv.rounded, true);
  assert.equal(withEv.change, 871400 - 864100, 'the change itself is untouched');
  const viaOpt = R.platformAudienceChange({ basePlatform: 'tiktok', platformKey: 'tiktok_2', followerSeries: { points: aprMay } },
    { evidence: TIKTOK_2 });
  assert.equal(viaOpt.rounded, true, 'opts.evidence works the same');
});

// ── (B) the renderer's live paths ──────────────────────────────────────────

test('B · formatAudienceChange: ≈ and a whole percent when rounded; exact changes unchanged', async () => {
  const R = await RC();
  const captured = TIKTOK.filter((p) => p.source !== 'unknown');
  const ch = R.platformAudienceChange({ basePlatform: 'tiktok', platformKey: 'tiktok', followerSeries: { points: captured } }, {});
  assert.equal(ch.rounded, true);
  const f = R.formatAudienceChange(ch);
  assert.equal(f.approx, true);
  assert.equal(f.value, '≈ −821');
  assert.equal(f.label, '≈ −821 followers');
  assert.equal(f.pct, '≈ −1%', 'a whole percent');
  const exact = R.platformAudienceChange({ basePlatform: 'tiktok', platformKey: 'tiktok', followerSeries: { points: TIKTOK.slice(-2) } }, {});
  const fe = R.formatAudienceChange(exact);
  assert.equal(fe.approx, false);
  assert.equal(fe.value, '+140');
  assert.equal(fe.pct, '+0.2%');
  const none = R.formatAudienceChange(null);
  assert.equal(none.approx, false);
  assert.equal(none.pct, null);
});

test('B · trends adapter: the audience records are marked (and read the read model\'s evidence when sent)', async () => {
  const calls = [];
  globalThis.window = { api: { data: { history: async (id, payload) => { calls.push(payload); return {
    artist: { id: 'max', name: 'Elias Thorne' },
    platforms: [{
      platformKey: 'tiktok_2', basePlatform: 'tiktok', label: 'TikTok',
      followerSeries: { currentValue: 871400, firstValue: 864100, changePct: 0.8,
        points: TIKTOK_2.filter((p) => p.date < '2026-05-25' && p.source !== 'unknown'),
        evidence: { offSteps: [1000000, 100000, 1000, 100] } },
      points: [],
    }, {
      platformKey: 'tiktok', basePlatform: 'tiktok', label: 'TikTok',
      followerSeries: { currentValue: 87479, firstValue: 88300, changePct: -0.9, points: TIKTOK.filter((p) => p.source !== 'unknown') },
      points: [],
    }],
  }; } } } };
  try {
    const T = await import('file://' + path.join(ROOT, 'renderer/social/adapters/trends-adapter.js'));
    const vm = await T.loadTrendsVM('max');
    const [tt2, tt] = vm.platforms;
    assert.equal(tt2.audience.followers.rounded, true, 'range before the first exact: marked from the sent evidence');
    assert.deepEqual(tt2.followerSeries.evidence, { offSteps: [1000000, 100000, 1000, 100] });
    assert.equal(tt.audience.followers.rounded, true, 'no evidence sent: the loaded points are the evidence');
    assert.equal(tt.audience.followers.change, 87479 - 88300);
    assert.equal(tt.audience.monthlyListeners, null);
  } finally {
    delete globalThis.window;
  }
});

// ── (C) usual.js wording ────────────────────────────────────────────────────

test('C · an inferred rounding is "the rounding these readings appear to use", never "TikTok\'s rounding"', async () => {
  const P = await PP();
  // Weekly untagged readings that sit on 100s and barely move, then exact
  // readings off the step: the usual week is smaller than the (inferred) step.
  const rows = pts([
    ['2026-03-30', 88300, null], ['2026-04-06', 88300, null], ['2026-04-13', 88300, null],
    ['2026-04-20', 88200, null], ['2026-04-27', 88200, null], ['2026-05-04', 88200, null],
    ['2026-05-11', 88100, null], ['2026-05-18', 88100, null],
  ]);
  const series = rows.concat(pts([['2026-06-01', 87981, 'exact']]));
  const c = P.compareFor(rows, { kind: 'audience', platform: 'tiktok', series });
  assert.equal(c.rounded, true);
  assert.ok(c.usualText, 'a usual sentence is printed');
  assert.ok(!/TikTok’s rounding|TikTok's rounding/.test(c.usualText + ' ' + (c.ladder || '')), c.usualText);
  assert.match(c.usualText, /^A usual week is smaller than the rounding these readings appear to use \(nearest 100\)$/);
  // A recorded rounding keeps the platform's name.
  const U = await import('file://' + path.join(ROOT, 'renderer/social/adapters/_shared/usual.js'));
  const u = { ok: true, allWithinStep: true, step: 10, kind: 'audience', k: 8, need: 4 };
  assert.match(U.usualSentence(u, { platform: 'youtube' }), /YouTube’s rounding \(nearest 10\)/);
  assert.match(U.usualSentence(u, { platform: 'youtube', roundingInferred: true }), /the rounding these readings appear to use \(nearest 10\)/);
});

// ── (B) dashboard change7d → menu bar ──────────────────────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'w1fi-dash-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

test('B · dashboard change7d carries rounded / fromStep / toStep, and the menu bar prints "≈ "', () => {
  const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const fmt = require('../electron/menubar/format.js');
  const NOW = '2026-05-26T12:00:00.000Z';
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'w1fi.sqlite'));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('max', 'Elias Thorne', NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
              VALUES (?,?,?,1,?,?)`).run('max', 'tiktok', 'tiktok', NOW, NOW);
  // The real May 12 (untagged 88,100) → May 25 ('exact' 88,000) seam, plus
  // one exact reading off the step for evidence inside the 30-day history.
  for (const [d, f, src] of [['2026-05-12', 88100, null], ['2026-05-16', 87995, 'exact'], ['2026-05-18', 88100, null], ['2026-05-25', 87981, 'exact']]) {
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source, payload_json)
                VALUES (?,?,?,?,?,?,?,'{}')`).run('max', 'tiktok', 'tiktok', d, d + 'T12:00:00.000Z', f, src);
  }
  const card = loadDashboard('max').platformCards.find((c) => c.platform === 'tiktok');
  assert.equal(card.change7d.ok, true);
  assert.equal(card.change7d.from.date, '2026-05-18');
  assert.equal(card.delta7dAbs, 87981 - 88100, 'the number is unchanged');
  assert.equal(card.change7d.rounded, true);
  assert.equal(card.change7d.fromStep, 100);
  assert.equal(card.change7d.toStep, 0);
  // 2026-09-25 optimize-16 w2b2 (u211): one menu row per account, persona
  // first (figures.audienceRows + format.audienceLine); the ≈ rule is kept.
  const figures = require('../electron/menubar/figures.js');
  const lines = (c) => fmt.audienceLines(figures.audienceRows([c], { artistName: 'Elias Thorne' })).lines;
  assert.deepEqual(lines(card), ['Elias Thorne · TikTok followers: ≈ −119 (May 18 → May 25)']);
  // An exact change carries no mark.
  const exactCard = { ...card, change7d: { ...card.change7d, rounded: false } };
  assert.deepEqual(lines(exactCard), ['Elias Thorne · TikTok followers: −119 (May 18 → May 25)']);
  closeDatabase();
});

// ── clone census: every series, not just TikTok ────────────────────────────

test('clone census: the marked series are exactly the display-rounded ones, and no exact-tagged reading is marked', { skip: !fs.existsSync(DB) && 'clone DB not present' }, async () => {
  const P = await PP();
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DB, { readOnly: true });
  const rows = db.prepare(`SELECT a.name AS acct, d.platform_key AS pk, d.snapshot_date AS date,
      d.followers AS value, d.followers_source AS source
    FROM daily_snapshots d JOIN accounts a ON a.id = d.account_id
    WHERE d.followers IS NOT NULL ORDER BY 1, 2, 3`).all().map((r) => ({ ...r }));
  db.close();
  const series = new Map();
  for (const r of rows) {
    const k = r.acct + '|' + r.pk;
    if (!series.has(k)) series.set(k, []);
    series.get(k).push(r);
  }
  const marked = {};
  for (const [k, list] of series) {
    let n = 0;
    for (const p of list) {
      const main = AC.approxReadingStep(p.value, p.source, list);
      assert.equal(P.untaggedRoundedStep(p.value, p.source, list), main, k + ' ' + p.date);
      if (main && /^(exact|graph)$/i.test(p.source || '')) assert.fail('exact-tagged reading marked: ' + k + ' ' + p.date);
      if (main) n += 1;
    }
    if (n) marked[k] = n;
  }
  // 2026-09-25 clone: Facebook "13K" (step 1,000), Instagram "27.7K" (100),
  // Instagram 2 "321K" (1,000; incl. one untagged 347,000 amid exact reads),
  // TikTok "88.3K" (100) and TikTok 2 "864.1K" (100) / "842K" (1,000).
  assert.deepEqual(Object.keys(marked).sort(), [
    'Elias Thorne|facebook', 'Elias Thorne|instagram', 'Elias Thorne|instagram_2', 'Elias Thorne|tiktok', 'Elias Thorne|tiktok_2',
  ]);
  assert.equal(marked['Elias Thorne|tiktok_2'], 63, 'every untagged tiktok_2 reading');
  assert.equal(marked['Elias Thorne|tiktok'], 64);
});

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* ok */ }
});
