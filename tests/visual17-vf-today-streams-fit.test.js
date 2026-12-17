'use strict';

// vf-today-streams round 2: the Today Streams widget draws its breakdown (service bar at M,
// logo coverage row at S, bar + logo rows at L). Honesty phrases stay rendered in
// the ⓘ data-pop / title / aria; the text breakdown line is gone from the face.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const esm = (...p) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p));

const ACC = 'acc-vf';
function brief(mut) {
  const db = new DatabaseSync(':memory:');
  db.exec(require('fs').readFileSync(path.join(__dirname, 'numbers17-u5-streams-surfaces.test.js'), 'utf8')
    .match(/const SCHEMA = `([\s\S]*?)`;/)[1]);
  db.prepare("INSERT INTO accounts (id, name) VALUES (?, 'Mix Artist')").run(ACC);
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('a', ?, 'Song a', '2025-01-01')").run(ACC);
  const put = (pk, day, n, pl) => db.prepare(
    `INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
     VALUES (?, 'a', ?, ?, ?, 'exact', ?)`).run(ACC, pk, `${day}T18:00:00.000Z`, n, pl ? JSON.stringify(pl) : null);
  put('spotify', '2026-10-03', 10000); put('spotify', '2026-10-12', 10800, { last7dStreams: 120 });
  put('apple', '2026-10-05', 20000); put('applemusic', '2026-10-12', 20300);
  put('amazon', '2026-10-12', 700);
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: '2026-10-12T15:00:00Z' });
  if (mut) mut(b);
  return b;
}

async function widget() {
  await esm('screens', 'today', 'widgets', 'index.js');
  return (await esm('screens', 'today', 'board.js')).getWidget('streams');
}

test('M: the logo legend is on the face, colour-keyed to the bar, ONE legend line, the single ⓘ at its end', async () => {
  const html = (await widget()).render({}, { size: '2x1' }, brief());
  assert.match(html, /vf-legrow/);
  assert.equal((html.match(/class="vf-sw"/g) || []).length, 2, 'a colour key per bar segment');
  assert.match(html, /sv-chip-v n">\+800/);
  assert.match(html, /vf-total[^>]*>[^<]*31,800<small>in total/);
  assert.equal((html.match(/class="fk-tip"/g) || []).length, 1, 'one ⓘ on the face');
  assert.doesNotMatch(html, /Most services:/, 'no leftover span fragment');
  assert.match(html, /<span class="sv-bar-seg" data-svc="spotify"[^>]*--sv-c:var\(--svc-spotify/);
});

test('S: no ring on a current service; the hero and the coverage row only', async () => {
  const html = (await widget()).render({}, { size: '1x1' }, brief());
  assert.doesNotMatch(html, /sv-logo--(behind|stale)/, 'a ring means an exception, not every logo');
  assert.doesNotMatch(html, /class="wk-sup"/, 'no extra text line at S');
  assert.match(html, /data-pop="[^"]*Total so far: 31,800/, 'the total is in the ⓘ');
});

test('a lagging service (7+ days older) is ringed; a fully measured, same-week one is not', async () => {
  const w = await widget();
  const b = brief((x) => {
    const am = x.ledger.find((r) => r.kind === 'streams_platform' && /apple/.test(r.platform));
    am.asOf = '2026-09-20';
  });
  const html = w.render({}, { size: '1x1' }, b);
  assert.equal((html.match(/sv-logo--behind/g) || []).length, 1);
});

test('L: compact rows: the visible label is only the exception; the cross-check keeps its words', async () => {
  const html = (await widget()).render({}, { size: '2x2' }, brief());
  assert.doesNotMatch(html, /<span class="wk-lbl">left out<\/span>/, 'no "left out" word: a dimmed logo on the tail row');
  assert.ok((html.match(/<li>/g) || []).length <= 5, 'five rows at most, so the card never clips one');
  assert.match(html, /own 7 days · cross-check/);
  assert.match(html, /pp-vh">Spotify&#39;s own 7-day figure, cross-check, not in the total/);
  assert.equal((html.match(/class="fk-tip"/g) || []).length, 1);
  assert.doesNotMatch(html, /tracks measured<|per 7 days<\/span><\/span>/, 'no long clauses printed in the rows');
});

test('L: more than three services: top three are pairs in bar order, the rest one logo tail row, windows that differ stay visible', async () => {
  const w = await widget();
  const b = brief((x) => {
    const mk = (platform, label, value, from) => ({
      kind: 'streams_platform', platform, label, latest: 5000, latestText: '5,000', asOf: '2026-10-12', rounded: false, tracksText: '',
      gain: { value, spanDays: from, spanMinDays: from, spanMaxDays: from, fromDate: '2026-10-05', toDate: '2026-10-12' },
    });
    x.ledger.push(mk('youtube', 'YouTube Music', 90, 15), mk('pandora', 'Pandora', 40, 12), mk('soundcloud', 'SoundCloud', 20, 7));
  });
  const html = w.render({}, { size: '2x2' }, b);
  assert.ok((html.match(/<li>/g) || []).length <= 5);
  assert.match(html, /class="vf-tail"/);
  const tail = html.slice(html.indexOf('class="vf-tail"'));
  assert.match(tail, /sv-chip-s">12 days/, 'a differing window stays visible on the tail');
});
