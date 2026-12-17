'use strict';

// optimize-16 · U17 (2026-09-24) — ASK: FREE TEXT → A QUESTION.
//
// The matcher is LOCAL and DETERMINISTIC (keyword sets + the workspace's own
// release/song titles; no network, no model). It never answers — it proposes a
// question the reader confirms or edits as chips. These pin the owner's own
// example ("why did amber signal go up") and the honesty notes it must add
// when the closest askable question is not exactly what was typed.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));
const ask = () => esm('screens', 'explore', 'ask.js');

const RELEASES = [
  { id: 'r-gl', title: 'Amber Signal', date: '2025-05-01', ok: true },
  { id: 'r-ctm', title: 'Paper Lanterns', date: '2024-02-01', ok: true },
  { id: 'r-nodate', title: 'Undated Thing', date: null, ok: false },
];
const SONGS = [
  { id: 's-marlow', title: 'Marlow', ok: false },
  { id: 's-sept', title: 'September (feat. Ava Lindqvist)', ok: true },
];

test('"why did amber signal go up" → potential drivers on streams, focused on Amber Signal', async () => {
  const { matchIntent } = await ask();
  const m = matchIntent('why did amber signal go up', { releases: RELEASES, songs: SONGS });
  assert.equal(m.ok, true);
  assert.equal(m.family, 'timing');
  assert.deepEqual(m.params, { metric: 'streams', sens: 'balanced' });
  assert.deepEqual(m.focus, { kind: 'release', title: 'Amber Signal', id: 'r-gl' });
  // Deterministic: same text, same catalog, same interpretation.
  assert.deepEqual(matchIntent('why did amber signal go up', { releases: RELEASES, songs: SONGS }), m);
  // Case and punctuation do not matter.
  assert.equal(matchIntent('Why did "Amber Signal" go UP?!', { releases: RELEASES, songs: SONGS }).focus.id, 'r-gl');
});

test('windows map onto the family\'s own chip, and an inexact window says so', async () => {
  const { matchIntent } = await ask();
  const exact = matchIntent('top releases last 30 days', { releases: RELEASES });
  assert.equal(exact.family, 'growth');
  assert.equal(exact.params.win, '30');
  assert.equal(exact.notes.length, 0);
  const near = matchIntent('which releases grew most this week', { releases: RELEASES });
  assert.equal(near.params.win, '30');
  assert.ok(near.notes.some((n) => /nearest/.test(n)), 'the reader is told 7 days is not a growth window');
  assert.equal(matchIntent('fastest growing releases this year').params.rank, 'pct');
  assert.equal(matchIntent('fastest growing releases this year').params.win, '365');
});

test('compare needs two RELEASES; one release + a track is refused with a reason', async () => {
  const { matchIntent } = await ask();
  const two = matchIntent('compare amber signal and paper lanterns', { releases: RELEASES, songs: SONGS });
  assert.equal(two.ok, true);
  assert.equal(two.seg, 'compare');
  assert.deepEqual(two.compare, { mode: 'releases', ids: ['r-gl', 'r-ctm'] });
  const one = matchIntent('compare amber signal and marlow', { releases: RELEASES, songs: SONGS });
  assert.equal(one.ok, false);
  assert.ok(one.notes[0].includes('Amber Signal') && one.notes[0].includes('Marlow'));
});

test('geography with no song named proposes the first captured song — stated, not silent', async () => {
  const { matchIntent } = await ask();
  const m = matchIntent('where are my listeners', { releases: RELEASES, songs: SONGS });
  assert.equal(m.family, 'geo');
  assert.equal(m.params.song, 's-sept');
  assert.ok(m.notes.some((n) => /showing September/.test(n)));
  const none = matchIntent('where are my listeners', { releases: RELEASES, songs: [] });
  assert.equal(none.params.song, undefined, 'nothing captured → no song is invented');
  assert.ok(none.notes.some((n) => /cannot be answered today/.test(n)));
});

test('the closest askable question carries its caveat (pitching has no listener payoff)', async () => {
  const { matchIntent } = await ask();
  const m = matchIntent('which playlists brought the most listeners');
  assert.equal(m.family, 'pitching');
  assert.equal(m.params.view, 'concentration');
  assert.ok(m.notes.some((n) => /not listeners gained/.test(n)));
});

test('lift anchors only on a dated release; a track or an undated release says why', async () => {
  const { matchIntent } = await ask();
  const ok = matchIntent('did amber signal lift my streams after release', { releases: RELEASES, songs: SONGS });
  assert.equal(ok.family, 'lift');
  assert.equal(ok.params.release, 'r-gl');
  const undated = matchIntent('did undated thing lift my streams', { releases: RELEASES, songs: SONGS });
  assert.equal(undated.params.release, undefined);
  assert.ok(undated.notes.some((n) => /no release date/.test(n)));
  const track = matchIntent('did marlow lift my streams', { releases: RELEASES, songs: SONGS });
  assert.equal(track.params.release, undefined);
  assert.ok(track.notes.some((n) => /is a track/.test(n)));
});

test('posts: outliers above/below, and "first week" → trajectories', async () => {
  const { matchIntent } = await ask();
  assert.deepEqual(matchIntent('which posts did best').params, { thr: '3', dir: 'above' });
  assert.equal(matchIntent('which videos flopped').params.dir, 'below');
  assert.equal(matchIntent('how do my posts behave in the first 14 days').family, 'trajectories');
  assert.equal(matchIntent('how do my posts behave in the first 14 days').params.days, '14');
});

test('nonsense is refused, never guessed', async () => {
  const { matchIntent } = await ask();
  assert.equal(matchIntent('banana').ok, false);
  assert.equal(matchIntent('   ').ok, false);
});

test('the read-back card escapes the typed question and shows the question as editable chips', async () => {
  await esm('screens', 'explore', 'index.js');
  const { renderExploreView } = await esm('screens', 'explore', 'view.js');
  const { matchIntent } = await ask();
  const hostile = 'why did <img src=x onerror=alert(1)> go up';
  const interp = matchIntent(hostile, { releases: RELEASES });
  const html = renderExploreView({ families: {} }, {
    exploreSeg: 'investigations', exploreFamily: 'timing',
    exploreParams: null, exploreReleases: RELEASES, exploreSongs: SONGS,
    exploreAsk: { view: 'home', family: 'timing', text: hostile, interp },
  });
  assert.ok(!html.includes('<img src=x'), 'the typed text never reaches the page as markup');
  // 2026-09-27 optimize-16: the landing is the Questions library; typing
  // happens in ⌘K (whose read-back is the answer sheet's), so the page never
  // echoes a typed question at all.
  assert.match(html, /data-questions-library/);
  assert.match(html, /class="qlib-ask" data-action="search"/);
});
