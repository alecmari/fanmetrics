'use strict';

// vf-today-streams: the Today Streams widget draws its breakdown (service bar at M,
// logo coverage row at S, bar + logo rows at L). Honesty phrases stay rendered in
// the ⓘ data-pop / title / aria; the text breakdown line is gone from the face.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const esm = (...p) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p));

const ACC = 'acc-vf';
function brief(mut, readings) {
  const db = new DatabaseSync(':memory:');
  db.exec(require('fs').readFileSync(path.join(__dirname, 'numbers17-u5-streams-surfaces.test.js'), 'utf8')
    .match(/const SCHEMA = `([\s\S]*?)`;/)[1]);
  db.prepare("INSERT INTO accounts (id, name) VALUES (?, 'Mix Artist')").run(ACC);
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('a', ?, 'Song a', '2025-01-01')").run(ACC);
  const put = (pk, day, n, pl) => db.prepare(
    `INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
     VALUES (?, 'a', ?, ?, ?, 'exact', ?)`).run(ACC, pk, `${day}T18:00:00.000Z`, n, pl ? JSON.stringify(pl) : null);
  if (readings) readings(put); else {
    put('spotify', '2026-10-03', 10000); put('spotify', '2026-10-12', 10800, { last7dStreams: 120 });
    put('apple', '2026-10-05', 20000); put('applemusic', '2026-10-12', 20300);
    put('amazon', '2026-10-12', 700);
  }
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: '2026-10-12T15:00:00Z' });
  if (mut) mut(b);
  return b;
}

async function widget() {
  await esm('screens', 'today', 'widgets', 'index.js');
  return (await esm('screens', 'today', 'board.js')).getWidget('streams');
}

test('M: hero + ONE service bar; no written breakdown line; the clauses sit in the ⓘ', async () => {
  const html = (await widget()).render({}, { size: '2x1' }, brief());
  assert.match(html, /wk-hero">[^<]*1,100/);
  assert.match(html, /class="sv-bar/);
  assert.match(html, /sv-bar-seg/);
  const visible = html.replace(/<[^>]*>/g, ' ');
  assert.doesNotMatch(visible, /Spotify|Apple Music|Amazon Music/, 'no service names printed on the face');
  assert.doesNotMatch(html, /across \d+ of \d+ services<\/div>/, 'coverage sentence is not printed on the face');
  const pop = html.match(/data-pop="([^"]*)"/);
  assert.ok(pop, 'the ⓘ exists');
  assert.match(pop[1], /Each service.s gain is over its own dates/);
  assert.match(pop[1], /Left out of the gain: Amazon Music/);
  assert.match(pop[1], /cross-check, not in the total/);
  assert.match(pop[1], /Total so far:/);
});

test('M: the left-out service is still drawn: dimmed logo, no dash placeholder, reason in its title', async () => {
  const html = (await widget()).render({}, { size: '2x1' }, brief());
  assert.match(html, /sv-logo--dim/);
  assert.doesNotMatch(html, /sv-chip--out|>—</, 'no placeholder dash');
  assert.match(html, /Amazon Music: no earlier reading/);
});

test('M: the total is one quiet figure; approximate mark kept when rounded', async () => {
  const w = await widget();
  const b = brief((x) => { x.ledger.filter((r) => r.kind === 'streams_platform').forEach((r) => { r.rounded = true; }); });
  const html = w.render({}, { size: '2x1' }, b);
  assert.match(html, /wk-hero">[^<]*≈/, 'hero keeps ≈');
  assert.match(html, /sv-chip-v n">≈/, 'legend keeps ≈');
});

test('S: a logo coverage row with n/m, the full breakdown stays in the title', async () => {
  const html = (await widget()).render({}, { size: '1x1' }, brief());
  assert.match(html, /class="wk-bk wk-vf" title="Spotify \+800/);
  assert.match(html, /sv-cov/);
  assert.match(html, /sv-cov-n[^>]*>2\/3</);
  assert.doesNotMatch(html, /\+\d+ more/);
  assert.ok((html.match(/<div/g) || []).length === (html.match(/<\/div>/g) || []).length, 'balanced markup');
});

test('S: a stale left-out service carries the reason in aria and the ⓘ', async () => {
  const w = await widget();
  const b = brief((x) => {
    const am = x.ledger.find((r) => r.kind === 'streams_platform' && /amazon/.test(r.platform));
    am.gain = { value: null, noGainText: 'Not read inside the latest window (last read Sep 1)' };
  });
  const html = w.render({}, { size: '1x1' }, b);
  assert.match(html, /left out: Amazon Music \(not read inside the latest window \(last read Sep 1\)\)/);
  assert.match(html, /sv-logo--dim/);
  assert.match(html, /data-pop="[^"]*Left out of the gain: Amazon Music \(not read inside/);
});

test('L: bar plus logo rows; names are visually hidden; cross-check row stays labelled', async () => {
  const html = (await widget()).render({}, { size: '2x2' }, brief());
  assert.match(html, /sv-bar-track/);
  assert.doesNotMatch(html, /sv-legend/, 'the rows are the legend at L');
  assert.match(html, /<span class="pp-vh">Spotify \+800/);
  assert.match(html, /cross-check, not in the total/);
  assert.match(html, /wk-lead">(?:<i[^>]*><\/i>)?<span class="sv-logo/);
  assert.doesNotMatch(html, />—</, 'left-out service is a dimmed logo, not a dash');
});

test('no gain at all: hero falls back to the lifetime, coverage logos dimmed, reason kept', async () => {
  const w = await widget();
  const b = brief((x) => {
    const tot = x.ledger.find((r) => r.key === 'streams_total');
    tot.gain = { value: null, noGainText: 'No service has an earlier reading to compare yet' };
    x.ledger.filter((r) => r.kind === 'streams_platform').forEach((r) => { r.gain = { value: null, noGainText: 'No earlier reading to compare yet' }; });
  });
  const html = w.render({}, { size: '2x1' }, b);
  assert.match(html, /streams so far/);
  assert.match(html, /sv-cov/);
  assert.doesNotMatch(html, /sv-bar-seg/);
  assert.match(html, /No service has an earlier reading to compare yet/);
});

test('hostile labels are escaped', async () => {
  const w = await widget();
  const b = brief((x) => { x.ledger.filter((r) => r.kind === 'streams_platform')[0].label = '<img src=x onerror=1>'; });
  for (const size of ['1x1', '2x1', '2x2']) {
    assert.doesNotMatch(w.render({}, { size }, b), /<img src=x/);
  }
});

test('three distinct windows (no common span): every window is printed, never hidden', async () => {
  const b = brief(null, (put) => {
    put('spotify', '2026-10-04', 10000); put('spotify', '2026-10-12', 10800);   // 8 days
    put('applemusic', '2026-09-27', 20000); put('applemusic', '2026-10-12', 20300); // 15 days
    put('amazon', '2026-10-05', 700); put('amazon', '2026-10-12', 900);          // 7 days
  });
  const w = await widget();
  for (const size of ['2x1', '2x2']) {
    const visible = w.render({}, { size }, b).replace(/<span class="pp-vh">[^<]*<\/span>/g, '').replace(/data-pop="[^"]*"/g, '').replace(/<[^>]*>/g, ' ');
    for (const d of ['8 days', '15 days', '7 days']) assert.ok(visible.includes(d), size + ' prints ' + d + ' in: ' + visible.replace(/\s+/g, ' '));
  }
});
