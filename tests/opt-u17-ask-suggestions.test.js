'use strict';

// optimize-16 · U17 (2026-09-24) — ASK: SUGGESTED QUESTIONS.
//
// The landing ranks suggested questions from what is interesting in THIS
// artist's data. These tests pin the ranking rules and the honesty rules:
//   · a sustained rise on a release becomes a "Why did X rise?" card, the
//     newest window per release, ranked by recency against the roster's own
//     newest window (never the wall clock);
//   · a "hollow" rise (measured week not above its baseline) and an
//     account-level rise never become a card;
//   · a family card's teaser IS the family's own answer figure, and a measured
//     zero is not suggested;
//   · no source read → no card (never a placeholder).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));
const ask = () => esm('screens', 'explore', 'ask.js');

const M = (n) => String(Math.round(n * 1e6));

function rise(entity, start, end, weekly, base, platform = 'youtubemusic') {
  return {
    identityFp: 'fp-' + entity + end + platform,
    detectorId: 'cusum-quiet-gainer', entity, platform, metric: 'streams:' + platform,
    direction: 'up', qualifier: '', window: { start, end },
    evidence: [{ k: 'weeklyDeltaMicros', vMicros: M(weekly) }, { k: 'baselineMedianMicros', vMicros: M(base) }],
  };
}
function crossing(entity, end, rung, platform = 'youtubemusic') {
  return {
    identityFp: 'fpx-' + entity + end, detectorId: 'milestone-ladder', entity, platform,
    metric: 'streams:' + platform, direction: 'up', qualifier: M(rung), window: { start: end, end },
    evidence: [{ k: 'thresholdMicros', vMicros: M(rung) }, { k: 'currentValueMicros', vMicros: M(rung) }],
  };
}
const roster = (findings) => ({ read: true, findings });

function growthRow(id, title, gained, lifetime, latestAt = '2026-09-21') {
  return {
    // 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum),
    // so a fixture row carries its one service lane as the read model's weekly.perPlatform does.
    services: [{ platform: 'spotify', abs: gained, current: lifetime, prior: lifetime - gained, from: '2026-06-21', to: latestAt }],
    id, title, type: 'single', date: '2025-01-01', lifetime, gained, youngGuard: false,
    anchorDate: null, spark: [], isGroup: false, artworkUrl: null, latestAt,
  };
}
const growthRaw = (rows) => ({ unread: false, byWindow: { 30: rows, 90: rows, 180: rows, 365: rows } });

test('a sustained rise becomes a "Why did X rise?" card — newest window per release, recency-ranked', async () => {
  const { buildSuggestions } = await ask();
  const findings = roster([
    rise('Amber Signal', '2026-08-17', '2026-08-31', 8, 1),
    rise('Amber Signal', '2026-05-11', '2026-05-25', 47, 1, 'soundcloud'),
    rise('Pantomime', '2026-08-31', '2026-09-14', 7, 1),
  ]);
  const cards = buildSuggestions({ findings, families: {} }, { releases: [{ id: 'r1', title: 'Amber Signal', ok: true }] });
  const rises = cards.filter((c) => c.kind === 'rise');
  assert.deepEqual(rises.map((c) => c.focus.title), ['Pantomime', 'Amber Signal'], 'newer window first');
  const gl = rises[1];
  assert.equal(gl.q, 'Why did Amber Signal rise on YouTube Music?', 'the NEWEST Amber Signal window wins (YouTube Music, not SoundCloud)');
  assert.equal(gl.family, 'timing');
  assert.deepEqual(gl.params, { metric: 'streams', sens: 'balanced' });
  assert.equal(gl.focus.kind, 'release', 'a title in the catalog focuses as a release');
  assert.equal(rises[0].focus.kind, 'song', 'a title not in the catalog is a track');
  assert.match(gl.teaser, /8× its baseline pace/);
});

test('a hollow rise and an account-level rise never become a card', async () => {
  const { buildSuggestions } = await ask();
  const findings = roster([
    rise('Hollow Song', '2026-09-01', '2026-09-14', 0, 0),
    rise('account:spotify', '2026-09-01', '2026-09-14', 9, 1),
  ]);
  const cards = buildSuggestions({ findings, families: {} }, {});
  assert.equal(cards.length, 0);
});

test('a crossing on a RELEASE asks how much it grew; on a TRACK it asks what came before', async () => {
  const { buildSuggestions } = await ask();
  const findings = roster([crossing('Temptation', '2026-07-14', 5000)]);
  const asTrack = buildSuggestions({ findings, families: {} }, { releases: [] });
  assert.equal(asTrack[0].family, 'timing');
  assert.match(asTrack[0].q, /^What came before Temptation crossed 5,000 streams\?$/);
  const asRelease = buildSuggestions({ findings, families: {} }, { releases: [{ id: 'r', title: 'Temptation', ok: true }] });
  assert.equal(asRelease[0].family, 'growth');
  assert.match(asRelease[0].q, /How much did Temptation grow/);
  assert.match(asRelease[0].teaser, /Crossed 5,000 streams on YouTube Music/);
});

test('a family card\'s teaser is the family\'s own answer figure — and a measured zero is not suggested', async () => {
  const { buildSuggestions } = await ask();
  const { investigationAnswer } = await esm('screens', 'explore', 'answer.js');
  const growth = growthRaw([growthRow('a', 'Alpha', 500, 9000), growthRow('b', 'Beta', 120, 4000)]);
  const cards = buildSuggestions({ findings: null, families: { growth } }, {});
  const g = cards.filter((c) => c.id === 'ans:growth-30')[0];
  assert.ok(g, 'the growth card is offered');
  const ans = investigationAnswer('growth', growth, { win: '30', rank: 'gained' });
  assert.equal(g.teaser, '+500 ' + ans.unit, 'the teaser is the answer figure + unit, verbatim');
  // No release grew → the growth answer is unanswerable → no card.
  const none = buildSuggestions({ findings: null, families: { growth: growthRaw([growthRow('a', 'Alpha', 0, 9000)]) } }, {});
  assert.equal(none.filter((c) => c.family === 'growth').length, 0);
});

test('no source read → no card, never a placeholder; the list is capped and ordered by rank', async () => {
  const { buildSuggestions } = await ask();
  assert.deepEqual(buildSuggestions({}, {}), []);
  const findings = roster([
    rise('A', '2026-09-01', '2026-09-14', 9, 1), rise('B', '2026-08-01', '2026-08-14', 9, 1),
    rise('C', '2026-07-01', '2026-07-14', 9, 1), crossing('D', '2026-09-10', 1000),
  ]);
  const growth = growthRaw([growthRow('a', 'Alpha', 500, 9000)]);
  const cards = buildSuggestions({ findings, families: { growth } }, { limit: 3 });
  assert.equal(cards.length, 3);
  // 2026-09-24 optimize-16 fix-loop B (overfit M3): hand-set scores replaced by tier → recency →
  // relative magnitude; B's window ended >30 days before the roster date, so the stale rise now
  // ranks below the current answer and falls out of a 3-card list. At most two rise cards still holds.
  assert.ok(cards.filter((c) => c.kind === 'rise').length <= 2, 'at most two rise cards, for variety');
  assert.ok(!cards.some((c) => c.focus && c.focus.title === 'B'), 'a stale rise never outranks a current answer');
  const { compareSuggestions } = await ask();
  for (let i = 1; i < cards.length; i += 1) assert.ok(compareSuggestions(cards[i - 1], cards[i]) <= 0);
});

test('Browse lists every OFFERED family and no retired one; an unpreset family still appears', async () => {
  const { browseGroups } = await ask();
  const fam = await esm('screens', 'explore', 'families.js');
  const groups = browseGroups({ releases: [{ id: 'r1', title: 'Newest', ok: true }], songs: [] });
  const families = new Set(groups.flatMap((g) => g.items.map((i) => i.family)));
  for (const inv of fam.offeredFamilies()) assert.ok(families.has(inv.id), inv.id + ' is reachable from Browse');
  for (const id of ['surges', 'crossplat', 'milestones']) assert.ok(!families.has(id), id + ' is not offered');
  assert.deepEqual(groups.map((g) => g.label).filter((l) => ['Growth', 'Audience', 'Content', 'Pitching', 'Geography'].includes(l)),
    groups.map((g) => g.label));
  const lift = groups.flatMap((g) => g.items).filter((i) => i.family === 'lift')[0];
  assert.equal(lift.params.release, 'r1', 'the "latest release" preset names the release it picked');
  assert.match(lift.q, /Did Newest lift my streams/);
  // A family registered with no preset gets its default question.
  const extra = [...fam.INV, { id: 'zeta', k: 'zeta · test', group: 'social', tpl: ['Zeta?'], s: '' }];
  const g2 = browseGroups({ registry: extra });
  assert.ok(g2.flatMap((g) => g.items).some((i) => i.family === 'zeta'));
});
