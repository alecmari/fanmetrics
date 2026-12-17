'use strict';

// tests/r19-d-today-wb-honest.test.js — 1.9 Plan D, Today whole-branch fix
// wave, commit 1 (reports/TODAY-WB-review.md I-1, I-3, M-7, M-12).
//   · A rounded service (YouTube Music under any spelling, in `streams:`,
//     `release:` and `audience:` refs) is never an unusual move: it is left
//     out of the tile, its bars, "Review N" and the review sheet, in the one
//     list they all read, so nothing on Today draws a weekly change or a
//     percent for it. What changed › Audience then keeps its row ("≈", no
//     change), so the move is never in neither tile.
//   · Needs you's pitch counts say when the statuses were last checked (the
//     read model's per-artist `basis`), escaped: in the row's sub line with
//     one artist chosen, once under the per-artist lines under All artists
//     (per artist where they differ).
//   · The review sheet labels each figure with its own window (M-7).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let UN; let RV; let NE; let CH; let CTX; let WS;
test.before(async () => {
  await import(url('screens', 'today', 'widgets', 'index.js'));
  UN = await import(url('screens', 'today', 'widgets', 'desk-unusual.js'));
  RV = await import(url('screens', 'today', 'unusual-review.js'));
  NE = await import(url('screens', 'today', 'widgets', 'desk-needs.js'));
  CH = await import(url('screens', 'today', 'widgets', 'desk-changed.js'));
  CTX = await import(url('screens', 'today', 'desk-context.js'));
  WS = await import(url('screens', 'today', 'workspace.js'));
});
test.beforeEach(() => {
  CTX.resetDeskContextForTest();
  WS.setWorkspaces([{ id: 'a', name: 'Juniper Vale' }, { id: 'b', name: 'Other' }], 'a');
});
test.afterEach(() => { CTX.resetDeskContextForTest(); WS.resetWorkspacesForTest(); });

const WEEK = { from: '2026-11-09', to: '2026-11-15', days: 7 };
const SPELLINGS = ['youtubemusic', 'youtubeMusic', 'youtube_music', 'youtube_music_2'];
const REFS = (svc) => ['streams:' + svc, 'release:' + svc + ':r1', 'audience:' + svc];

const move = (id, platform, distance, value, level, extra = {}) => ({
  id, kind: /^audience:/.test(id) ? 'subscribers' : 'streams', distance, platform,
  kicker: { platform, platformName: platform, account: '' },
  headline: id + ' moved past its usual range.',
  change: { value, pct: '+8%', rounded: /youtube/i.test(String(platform)) },
  readings: { text: 'Nov 8 → Nov 15', new: { date: '2026-11-15', value: level } },
  usualLine: 'Usual week: +100 to +400',
  door: { route: 'explore', params: { series: id }, label: 'Open the readings' }, ...extra,
});
const also = (id, platform, value) => ({
  id, kind: 'streams', rank: 6, platform, kicker: { platform, platformName: platform },
  change: { value, rounded: /youtube/i.test(String(platform)) }, sentence: id + ' also moved.', sub: 'Nov 8 → Nov 15', door: { route: 'explore' },
});
const briefOf = (cards, alsoRows = []) => ({
  briefs: [{ artistId: 'a', artistName: 'Juniper Vale', brief: { ok: true, week: WEEK, cards, alsoUnusual: alsoRows, moreUnusual: 0, moreUnusualList: [] } }],
  whatChanged: { top: cards[0], more: cards.slice(1), also: alsoRows }, errors: [],
});
const SCOPE = { artistId: 'a', artistName: 'Juniper Vale' };

// ── I-1: a rounded service is never an unusual move ──────────────────────────

test('every spelling, every ref kind: the rounded move is left out of the bars, Review N and the sheet', () => {
  for (const svc of SPELLINGS) {
    for (const ref of REFS(svc)) {
      const spotify = move('streams:spotify', 'spotify', 1.5, 1200, 9000);
      const b = briefOf([move(ref, svc, 4, 3000, 41000), spotify], [also(ref + ':also', svc, 2000), also('streams:amazon', 'amazon', 90)]);
      const vm = UN.unusualModel(b, SCOPE);
      assert.deepEqual(vm.moves.map((m) => m.id), ['streams:spotify'], ref);
      const rm = UN.unusualReviewModel(b, SCOPE);
      assert.equal(rm.lead.id, 'streams:spotify', ref);
      assert.equal(rm.moves.length, 0, ref);
      assert.deepEqual(rm.also.map((r) => r.id), ['streams:amazon'], ref);
      // N equals the rows listed, on the button and in the sheet.
      assert.equal(vm.total, 2, ref);
      assert.equal(rm.count, 2, ref);
      assert.match(UN.deskUnusualHead(vm), />Review 2 ›</, ref);
      const v = RV.unusualReviewView(rm);
      assert.equal((v.body.match(/data-review-row=/g) || []).length, 2, ref);
      assert.ok(!v.body.includes(ref), ref + ' is not in the sheet');
      // Nothing for the rounded service: no change, no percent, no "≈".
      CTX.setDeskContext({ brief: b, activeArtistId: 'a' });
      for (const size of ['1x1', '2x1']) {
        const tile = UN.deskUnusualBody(UN.unusualFromContext(), { size });
        assert.ok(!tile.includes(ref), ref + ' has no bar');
        assert.doesNotMatch(tile, /3,000|41,000|≈|\+8%/, ref + ' ' + size);
      }
      assert.doesNotMatch(v.body, /3,000|2,000|41,000|≈|\+8%/, ref + ' sheet');
    }
  }
});

test('the service is read from the ref alone, or from the kicker alone', () => {
  const byRef = move('release:youtube_music_2:r9', '', 3, 500, 9000, { kicker: { platformName: 'YouTube Music' } });
  const byKicker = move('streams:lane-7', null, 3, 500, 9000, { kicker: { platform: 'youtubeMusic', platformName: 'YouTube Music' } });
  const keep = move('audience:youtube', 'youtube', 2, 40, 1200, { change: { value: 40, rounded: true } });
  const vm = UN.unusualModel(briefOf([byRef, byKicker, keep]), SCOPE);
  assert.deepEqual(vm.moves.map((m) => m.id), ['audience:youtube'], 'YouTube (not Music) stays: only a rounded service is left out');
  assert.equal(vm.total, 1);
});

test('a brief with only a rounded move: no bars, no Review button, the empty line', () => {
  const b = briefOf([move('audience:youtubemusic', 'youtubemusic', 5, 3000, 41000)]);
  CTX.setDeskContext({ brief: b, activeArtistId: 'a' });
  const vm = UN.unusualFromContext();
  assert.equal(vm.moves.length, 0);
  assert.equal(vm.total, 0);
  assert.equal(UN.deskUnusualHead(vm), '');
  const tile = UN.deskUnusualBody(vm, { size: '2x1' });
  assert.match(tile, /No unusual moves in the latest captures\./);
  assert.doesNotMatch(tile, /3,000|≈|%|Each one is listed/);
});

test('What changed › Audience keeps the rounded account (≈, no change), so the move is never in neither tile', () => {
  const b = briefOf([move('audience:youtubemusic', 'youtubemusic', 5, 3000, 41000), move('audience:tiktok', 'tiktok', 2, 300, 2800, { kind: 'followers' })]);
  assert.deepEqual(CH.unusualFromBrief(b, 'a'), [{ platformKey: 'tiktok', measure: 'followers' }]);
});

test('the composed fallback (no per-artist brief) leaves a rounded move out too', () => {
  const b = { briefs: [], errors: [], whatChanged: {
    top: move('streams:youtube_music', 'youtube_music', 4, 3000, 41000, { artistId: 'a' }),
    more: [move('streams:spotify', 'spotify', 2, 100, 900, { artistId: 'a' })],
    also: [also('audience:youtubemusic', 'youtubemusic', 50)],
  }, week: WEEK };
  const vm = UN.unusualModel(b, SCOPE);
  assert.deepEqual(vm.moves.map((m) => m.id), ['streams:spotify']);
  assert.equal(vm.total, 1);
  assert.equal(UN.unusualReviewModel(b, SCOPE).count, 1);
});

// ── I-3: the pitch counts say when they were checked ────────────────────────

const BASIS_A = 'Statuses last checked: Spotify Nov 12 · ages from the pitch date to Nov 17';
const BASIS_B = 'Statuses last checked: SubmitHub Nov 10 <b>x</b> · ages from the pitch date to Nov 17';
const pitch = (artistId, artistName, total, basis, bands = [{ key: 'under_30', label: 'Under 30 days', count: total }]) => ({
  key: 'pitches', total, artistId, artistName, bands, basis,
});
const rowOf = (html, words) => new RegExp('<li class="dk-need"[^>]*>[\\s\\S]*?' + words + '[\\s\\S]*?</li>').exec(html)[0];

test('one artist chosen: the pitch row says when the statuses were last checked, under the age bands', () => {
  const needs = { pitchesWaiting: [pitch('a', 'Juniper Vale', 3, BASIS_A), pitch('b', 'Other', 1, BASIS_B)], results: [], goalsOffPace: [], openTasks: [] };
  const row = rowOf(NE.deskNeedsBody(needs, { artistId: 'a', size: '1x2' }), '3 pitches waiting');
  // Live look fix wave: one quiet short line; the full sentence stays on the row.
  assert.match(row, /Under 30 days: 3<\/span><span class="dk-need__sub dk-need__basis" aria-hidden="true">Statuses checked Spotify Nov 12<\/span><span class="kit-vh">Statuses last checked: Spotify Nov 12 · ages from the pitch date to Nov 17<\/span>/);
  assert.doesNotMatch(row, /SubmitHub/, 'only this artist’s basis');
  const rowB = rowOf(NE.deskNeedsBody(needs, { artistId: 'b', size: '1x2' }), '1 pitch waiting');
  assert.match(rowB, /SubmitHub Nov 10 &lt;b&gt;x&lt;\/b&gt;/, 'escaped');
  assert.doesNotMatch(rowB, /<b>x/);
});

test('All artists, one basis for every artist: said once, under the per-artist lines', () => {
  const needs = { pitchesWaiting: [pitch('a', 'Juniper Vale', 3, BASIS_A), pitch('b', 'Other', 1, BASIS_A)], results: [], goalsOffPace: [], openTasks: [] };
  const row = rowOf(NE.deskNeedsBody(needs, { artistId: null, size: '2x2' }), '4 pitches waiting');
  assert.equal(row.split('dk-need__basis').length - 1, 1, 'once');
  assert.ok(row.indexOf('Other: 1') < row.indexOf('dk-need__basis'), 'under the per-artist lines');
});

test('All artists, bases that differ: one per artist, named and escaped', () => {
  const needs = { pitchesWaiting: [pitch('a', 'Juniper Vale', 3, BASIS_A), pitch('b', 'Other <Artist>', 1, BASIS_B)], results: [], goalsOffPace: [], openTasks: [] };
  const row = rowOf(NE.deskNeedsBody(needs, { artistId: null, size: '2x2' }), '4 pitches waiting');
  assert.match(row, /Juniper Vale: Statuses last checked: Spotify Nov 12/);
  assert.match(row, /Other &lt;Artist&gt;: Statuses last checked: SubmitHub Nov 10 &lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(row, /<b>x|<Artist>/);
});

test('no basis from the read model: nothing is made up', () => {
  const needs = { pitchesWaiting: [pitch('a', 'Juniper Vale', 3, null)], results: [], goalsOffPace: [], openTasks: [] };
  const one = rowOf(NE.deskNeedsBody(needs, { artistId: 'a', size: '1x2' }), '3 pitches waiting');
  const all = rowOf(NE.deskNeedsBody(needs, { artistId: null, size: '1x2' }), '3 pitches waiting');
  assert.doesNotMatch(one + all, /last checked/);
});

// ── M-7: each figure in the sheet names its own window ──────────────────────

test('the sheet labels a move with its own readings window, and the lead post’s views as a level to its date', () => {
  const post = {
    id: 'post:77', kind: 'post', distance: 9, platform: 'instagram', kicker: { platform: 'instagram', platformName: 'Instagram' },
    headline: 'A post reached 9× its usual views.', change: null, readings: null,
    post: { figure: { value: 5440, label: 'views', date: '2026-11-14' }, ratio: 9 }, door: { route: 'content' },
  };
  const b = briefOf([post, move('audience:tiktok', 'tiktok', 2, 300, 2800, { readings: { text: 'Nov 8 → Nov 15', new: { date: '2026-11-15', value: 2800 } } })]);
  const v = RV.unusualReviewView(UN.unusualReviewModel(b, SCOPE));
  const lead = /<article[^>]*data-review-row="post:77"[\s\S]*?<\/article>/.exec(v.body)[0];
  assert.match(lead, /data-num-label="[^"]*\(Juniper Vale, to Nov 14\)"/);
  const row = /data-review-row="audience:tiktok"[\s\S]*?<\/li>/.exec(v.body)[0];
  assert.match(row, /data-num-label="[^"]*\(Juniper Vale, Nov 8 → Nov 15\)"/);
});

// ── M-12: no stale comment naming a container that is gone ───────────────────

test('20-today.css names no `.tb-brief` container (the band is gone)', () => {
  const css = fs.readFileSync(path.join(SOCIAL, 'styles', '20-today.css'), 'utf8');
  assert.doesNotMatch(css, /tb-brief/);
});
