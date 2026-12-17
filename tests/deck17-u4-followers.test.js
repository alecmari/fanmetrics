'use strict';

// deck-17 · U4 — the Followers board (electron/v2/report/deck-followers.js).
// Real-fixture test on the frozen 2026-10-12 fixture, opened read-only:
//   · Elias Thorne has a row for every platform with follower snapshots (9),
//     Delia Marsh 4;
//   · each live row's usual equals the median of the prior weekly changes,
//     recomputed here from daily_snapshots with an independent chain;
//   · stale / not-comparable rows carry the status word, dimmed:true, change null;
//   · no cross-platform total field anywhere;
//   · the renderer slide draws the rows (escaped, dimmed logos, ⓘ).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const FIXTURE = path.resolve(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const skip = fs.existsSync(FIXTURE) ? false : 'the frozen fixture is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-10-12T15:00:00Z';

let db = null; let B = null; let F = null;
if (!skip) {
  db = new DatabaseSync(FIXTURE, { readOnly: true });
  const connPath = require.resolve('../electron/v2/db/connection.js');
  require.cache[connPath] = {
    id: connPath, filename: connPath, loaded: true,
    exports: { initDatabase: () => db, getDb: () => db, getDatabasePath: () => FIXTURE, checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {} },
  };
  B = require('../electron/v2/read-models/weekly-brief-read-model');
  F = require('../electron/v2/report/deck-followers');
}
process.on('exit', () => { try { if (db) db.close(); } catch (_) { /* best effort */ } });

function board(accountId) {
  const brief = B.loadWeeklyBrief(db, { accountId, now: NOW });
  const out = F.build(db, { ok: true, sections: [] }, brief, { accountId });
  assert.ok(Array.isArray(out) && out.length === 1, 'one slide');
  return { slide: out[0], brief };
}

const DAY = 86400000;
const dn = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / DAY);
function median(a) { const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

// Independent recomputation of the prior weekly changes (per-week normalised),
// from the stored readings: base = newest reading >= 6 days before the newest;
// each earlier anchor = the reading nearest (anchor - 7) inside [-10, -6], ties
// to the older one; up to 8 hops.
function independentUsual(accountKey, until) {
  const rows = db.prepare('SELECT snapshot_date AS d, followers AS v FROM daily_snapshots WHERE account_id=? AND platform_key=? AND followers IS NOT NULL AND snapshot_date<=? ORDER BY snapshot_date')
    .all(F._testAccount, accountKey, until).map((r) => ({ d: r.d, n: dn(r.d), v: r.v }));
  const newest = rows[rows.length - 1];
  let bi = -1;
  for (let i = rows.length - 2; i >= 0; i -= 1) if (newest.n - rows[i].n >= 6) { bi = i; break; }
  const hops = [];
  let cur = bi;
  while (cur > 0 && hops.length < 8) {
    const target = rows[cur].n - 7;
    let best = -1;
    for (let i = cur - 1; i >= 0; i -= 1) {
      const gap = rows[cur].n - rows[i].n;
      if (gap > 10) break;
      if (gap < 6) continue;
      if (best < 0 || Math.abs(rows[i].n - target) <= Math.abs(rows[best].n - target)) best = i;
    }
    if (best < 0) break;
    const days = rows[cur].n - rows[best].n;
    hops.push((rows[cur].v - rows[best].v) / days * 7);
    cur = best;
  }
  return hops;
}

test('Elias Thorne: one row per platform with follower snapshots (9); Delia Marsh: 4', { skip }, () => {
  const m = board(MAX).slide;
  const k = board(DELIA).slide;
  assert.equal(m.kind, 'followers-board');
  assert.equal(m.key, 'followers-board');
  const want = (id) => db.prepare("SELECT COUNT(DISTINCT CASE WHEN instr(platform_key,'_')>0 THEN substr(platform_key,1,instr(platform_key,'_')-1) ELSE platform_key END) AS n FROM daily_snapshots WHERE account_id=? AND followers IS NOT NULL").get(id).n;
  assert.equal(m.rows.length, want(MAX));
  assert.equal(m.rows.length, 9);
  assert.equal(k.rows.length, want(DELIA));
  assert.equal(k.rows.length, 4);
  assert.deepEqual(new Set(m.rows.map((r) => r.platform)).size, 9, 'platforms are unique');
  for (const r of [...m.rows, ...k.rows]) {
    assert.ok(r.accountKey && Array.isArray(r.points) && r.points.length > 0, r.platform + ' carries points + accountKey');
    assert.ok(r.platformName && r.valueText);
  }
});

test('the usual equals the median of the prior weekly changes, recomputed independently', { skip }, () => {
  F._testAccount = MAX;
  let checked = 0;
  for (const id of [MAX, DELIA]) {
    F._testAccount = id;
    const { slide, brief } = board(id);
    for (const r of slide.rows) {
      if (r.dimmed || !r.usual.ok) continue;
      const hops = independentUsual(r.accountKey, brief.week.to);
      if (hops.length < 4) continue;
      // Rows on one clean source family agree exactly; a row whose series
      // crosses a source switch is judged by the truth layer on a shorter run.
      if (hops.length === r.usual.k) {
        assert.ok(Math.abs(median(hops) - r.usual.median) < 1e-6, `${id.slice(0, 4)} ${r.accountKey}: ${median(hops)} vs ${r.usual.median}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 5, 'at least five rows were independently confirmed, got ' + checked);
});

test('stale or not-comparable rows: status word, dimmed, change null (never 0); live rows have a verdict', { skip }, () => {
  const status = new Set(Object.values(require('../electron/v2/report/deck-followers')._STATUS));
  let dimmed = 0; let live = 0;
  for (const id of [MAX, DELIA]) {
    F._testAccount = id;
    for (const r of board(id).slide.rows) {
      if (r.dimmed) {
        dimmed += 1;
        assert.equal(r.change, null);
        assert.equal(r.changeText, null);
        assert.equal(r.perWeek, null);
        assert.equal(r.barPct, null);
        assert.equal(r.verdict, null);
        assert.ok(status.has(r.statusText), r.statusText);
        assert.ok(r.excludedReason);
      } else {
        live += 1;
        assert.equal(typeof r.change, 'number');
        assert.equal(r.statusText, null);
        if (r.usual.ok) assert.ok(['above', 'usual', 'below'].includes(r.verdict));
        else assert.equal(r.verdict, null);
        assert.ok(r.barPct != null);
      }
    }
  }
  assert.ok(live > 0);
  process.stderr.write(`[u4] live ${live}, dimmed ${dimmed}\n`);
});

test('no cross-platform total anywhere on the slide', { skip }, () => {
  const s = board(MAX).slide;
  const walk = (o, p) => {
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
      assert.ok(!/^(total|sum|combined|all)/i.test(k) || k === 'allWithin', 'no total-like field: ' + p + '.' + k);
      walk(v, p + '.' + k);
    }
  };
  walk(s, 'slide');
  assert.deepEqual(Object.keys(s.counts).sort(), ['above', 'below', 'excluded', 'live', 'rows']);
});

test('a hand-built stale series is dimmed with null change; a missing week skips', () => {
  const { DatabaseSync: DS } = require('node:sqlite');
  const m = new DS(':memory:');
  m.exec(`CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT, followers INTEGER, followers_source TEXT, payload_json TEXT);
          CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, persona_id TEXT);
          CREATE TABLE personas (id TEXT, is_primary INTEGER);`);
  const ins = m.prepare("INSERT INTO daily_snapshots VALUES ('a', ?, ?, ?, ?, ?, NULL, '{}')");
  for (let i = 0; i < 10; i += 1) {
    const d = new Date(Date.parse('2026-08-02T00:00:00Z') + i * 7 * DAY).toISOString().slice(0, 10);
    ins.run('instagram', 'instagram', d, d + 'T20:00:00Z', 1000 + i * 10);
    if (i < 6) ins.run('tiktok', 'tiktok', d, d + 'T20:00:00Z', 500 + i * 5);   // stops Sep 6
  }
  const F2 = require('../electron/v2/report/deck-followers');
  const [s] = F2.build(m, {}, { week: { from: '2026-10-05', to: '2026-10-11' } }, { accountId: 'a' });
  const ig = s.rows.find((r) => r.platform === 'instagram');
  const tt = s.rows.find((r) => r.platform === 'tiktok');
  assert.equal(ig.dimmed, true, 'instagram last read Oct 4, before the week');
  assert.equal(tt.dimmed, true);
  assert.equal(tt.change, null);
  assert.equal(F2.build(m, {}, { week: null }, { accountId: 'a' })[0].skip.length > 0, true);
  m.close();
});

test('renderer slide: logo rows, change bar + usual tick, verdict chip, dimmed logos, ⓘ; values escaped', async () => {
  const mod = await import('../renderer/social/screens/present/slides/followers.js');
  const fn = (mod.SLIDES || mod.default || mod)['followers-board'];
  assert.equal(typeof fn, 'function');
  const row = (o) => ({
    platform: 'instagram', platformName: 'Instagram', accountKey: 'instagram', noun: 'followers', value: 1, valueText: '36,802',
    change: 10, changeText: '+10', perWeek: 10, spanText: 'over 7 days', dir: 'up',
    usual: { ok: true, median: 5, medianText: '+5', k: 8, need: 4 }, verdict: 'above', verdictText: 'Above usual',
    barPct: 60, usualPct: 30, geo: { zeroPct: 0, fillFrom: 0, fillTo: 70, tickPct: 30, bands: [{ from: 10, to: 50 }] }, dimmed: false, statusText: null, throughText: 'through Oct 5', infoText: 'Compared with Sep 28 <b>', points: [], otherAccounts: 1, ...o,
  });
  const html = fn({
    headline: 'Followers by platform', weekText: 'Sep 29–Oct 5',
    rows: [row({}), row({ platform: 'tiktok', platformName: 'TikTok', dimmed: true, change: null, changeText: null, barPct: null, usualPct: null, geo: null, verdict: null, verdictText: null, statusText: 'No recent reading<script>' })],
    counts: { rows: 2, live: 1, excluded: 1, above: 1, below: 0 },
  }, { artistName: 'Elias <Thorne>', weekText: 'Sep 29–Oct 5', countText: '12 / 20' });
  assert.match(html, /pr-fb-row/);
  assert.match(html, /36,802/);
  assert.match(html, /Above usual/);
  assert.match(html, /is-dimmed/);
  assert.match(html, /pr-fb-tick/);
  assert.match(html, /pr-fb-band/);
  assert.ok(!/\. through/.test(html), 'tooltip sentences start capitalised');
  assert.ok(!/<script>/.test(html) && !/<b>/.test(html), 'values are escaped');
  assert.match(html, /Elias &lt;Thorne&gt;/);
});

test('the bar agrees with the chip: a Usual fill ends inside a usual band, an Above/Below fill ends outside every band', { skip }, () => {
  let usual = 0; let off = 0;
  for (const id of [MAX, DELIA]) {
    F._testAccount = id;
    for (const r of board(id).slide.rows) {
      if (r.dimmed || !r.verdict) continue;
      assert.ok(r.geo && Array.isArray(r.geo.bands), r.platform + ' has geometry');
      const end = r.change >= 0 ? r.geo.fillTo : r.geo.fillFrom;
      const inBand = r.geo.bands.some((b) => end >= b.from - 0.8 && end <= b.to + 0.8);
      if (r.verdict === 'usual') { assert.ok(inBand, `${id.slice(0, 4)} ${r.platform}: usual fill must sit in the band`); usual += 1; }
      else { assert.ok(!inBand, `${id.slice(0, 4)} ${r.platform}: ${r.verdict} fill must sit outside the band`); off += 1; }
    }
  }
  assert.ok(usual > 0);
  process.stderr.write(`[u4] bar/chip agree: ${usual} usual, ${off} off-usual\n`);
});

test('hidden spans are dropped from the readings before the comparison', () => {
  const { DatabaseSync: DS } = require('node:sqlite');
  const m = new DS(':memory:');
  m.exec(`CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT, followers INTEGER, followers_source TEXT, payload_json TEXT);
          CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, persona_id TEXT);
          CREATE TABLE personas (id TEXT, is_primary INTEGER);
          CREATE TABLE chart_hidden_spans (id TEXT, account_id TEXT, platform_key TEXT, from_day TEXT, to_day TEXT, shown_at TEXT);`);
  const ins = m.prepare("INSERT INTO daily_snapshots VALUES ('a', 'instagram', 'instagram', ?, ?, ?, NULL, '{}')");
  const days = [];
  for (let i = 0; i < 12; i += 1) days.push(new Date(Date.parse('2026-07-26T00:00:00Z') + i * 7 * DAY).toISOString().slice(0, 10));
  days.forEach((d, i) => ins.run(d, d + 'T20:00:00Z', 1000 + i * 10 + (i === 11 ? 5000 : 0)));
  const week = { week: { from: '2026-10-05', to: '2026-10-11' } };
  const F2 = require('../electron/v2/report/deck-followers');
  const before = F2.build(m, {}, week, { accountId: 'a' })[0].rows[0];
  assert.equal(before.change, 5010);
  // hide the newest day: the board must now compare from the last shown reading
  m.prepare("INSERT INTO chart_hidden_spans VALUES ('h','a','instagram',?,?,NULL)").run(days[11], days[11]);
  const after = F2.build(m, {}, week, { accountId: 'a' })[0].rows[0];
  assert.ok(!after.points.some((p) => p.date === days[11]), 'hidden day not in points');
  assert.notEqual(after.value, before.value);
  assert.ok(after.infoText.includes('hid'), 'the info says days were left out');
  m.close();
});
